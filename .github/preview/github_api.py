"""GitHub metadata, comments and bounded artifact downloads for the trusted job."""
import hashlib
import http.client
import json
import os
import re
import ssl
from urllib.parse import urlencode, urlsplit

from delivery import LIMIT, bundle, number

REPO = 'voxloom-app/voxloom-site'
CI = '.github/workflows/ci.yml'
MARKER = '<!-- voxloom-site-preview -->'
BOT = 'github-actions[bot]'


def check_pr(run):
    # Run titles identify the triggering PR, not just a reusable branch/SHA.
    # Never take a title over conflicting GitHub association data.
    match = re.fullmatch(r'Site checks for PR ([1-9][0-9]{0,9})', run.get('display_title') or '')
    if not match:
        return None
    linked = run.get('pull_requests') or []
    if linked and (len(linked) != 1 or str(linked[0]['number']) != match[1]):
        return None
    return match[1]


def request(path, method='GET', body=None, download=False):
    headers = {'Authorization': 'Bearer ' + os.environ['GH_TOKEN'],
               'User-Agent': 'voxloom-preview', 'Accept': 'application/vnd.github+json'}
    client = http.client.HTTPSConnection('api.github.com', timeout=25)
    try:
        if body is not None:
            headers['Content-Type'] = 'application/json'
        client.request(method, f'/repos/{REPO}/{path}', json.dumps(body) if body else None, headers)
        response = client.getresponse()
        if download and response.status == 302:
            return download_blob(response.getheader('Location'))
        if response.status not in (200, 201) or download:
            raise RuntimeError(f'GitHub {method} returned HTTP {response.status}')
        return json.load(response)
    finally:
        client.close()


def download_blob(location):
    # Do not forward the API token or log a signed redirect URL.
    target = urlsplit(location)
    host = target.hostname or ''
    if (target.scheme != 'https' or target.port not in (None, 443) or target.username
            or not host.endswith(('.blob.core.windows.net', '.githubusercontent.com',
                                  '.actions.githubusercontent.com', '.github.com'))):
        raise ValueError('Unexpected artifact storage location')
    client = http.client.HTTPSConnection(host, timeout=45, context=ssl.create_default_context())
    try:
        client.request('GET', target.path + '?' + target.query)
        response = client.getresponse()
        if response.status != 200:
            raise RuntimeError(f'Artifact download returned HTTP {response.status}')
        return response.read(LIMIT + 1)
    finally:
        client.close()


def pages(path, **filters):
    page = 1
    while True:
        rows = request(path + '?' + urlencode(dict(filters, per_page=100, page=page)))
        if not isinstance(rows, list) or not all(isinstance(row, dict) for row in rows):
            raise ValueError('Invalid GitHub page')
        yield from rows
        if len(rows) < 100:
            return
        page += 1


def owned(comment):
    user = comment['user']
    return (user['type'] == 'Bot' and user['login'] == BOT
            and (comment.get('body') or '').startswith(MARKER + '\n'))


class GitHub:
    def pull(self, pr):
        return request('pulls/' + number(pr))

    def candidate(self, run):
        pr = check_pr(run)
        if not pr or run.get('pull_requests'):
            return pr
        # An empty association is usable only for an unambiguous head. Include
        # closed and retargeted PRs as well, so a sibling can't inherit a run.
        owner = REPO.split('/')[0]
        matches = [str(row['number']) for row in pages('pulls', state='all',
                                                       head=owner + ':' + run['head_branch'])
                   if row['head']['sha'] == run['head_sha'] and row['head']['ref'] == run['head_branch']
                   and (row['head']['repo'] or {}).get('full_name') == REPO]
        return pr if matches == [pr] else None

    def latest(self, run):
        pr = self.candidate(run)
        if not pr:
            return False
        query = urlencode({'event': 'pull_request', 'head_sha': run['head_sha'],
                           'branch': run['head_branch'], 'per_page': 100})
        result = request('actions/workflows/ci.yml/runs?' + query)
        if not isinstance(result, dict) or result['total_count'] > 100:
            raise RuntimeError('Ambiguous CI history')
        fields = ('id', 'run_attempt', 'head_sha', 'workflow_id', 'status', 'conclusion')
        found = False
        for row in result['workflow_runs']:
            if ((row.get('head_repository') or {}).get('full_name') != REPO or row['path'] != CI
                    or row['head_branch'] != run['head_branch'] or row['head_sha'] != run['head_sha']
                    or row['run_number'] < run['run_number'] or row.get('display_title') == 'Metadata edit only'):
                continue
            # Only a positively identified sibling can be ignored. A title and
            # association that disagree are not proof the older run is current.
            owner = self.candidate(row)
            if not owner:
                raise RuntimeError('Ambiguous CI ownership')
            if owner == pr:
                if not all(run[k] == row[k] for k in fields):
                    return False
                found = True
        return found

    def artifact(self, run):
        name = f"preview-{run['id']}-{run['run_attempt']}"
        data = request(f"actions/runs/{run['id']}/artifacts?name={name}")
        artifact, = data['artifacts']
        source = artifact['workflow_run']
        if (data['total_count'] != 1 or artifact['expired'] or artifact['name'] != name
                or artifact['size_in_bytes'] > LIMIT or source['id'] != run['id']
                or source['head_sha'] != run['head_sha'] or source['head_repository_id'] != run['head_repository']['id']):
            raise ValueError('Unexpected artifact provenance')
        raw = request(f"actions/artifacts/{artifact['id']}/zip", download=True)
        if 'sha256:' + hashlib.sha256(raw).hexdigest() != artifact['digest']:
            raise ValueError('Artifact checksum mismatch')
        files = bundle(raw)
        # Let crawlers see the HTTP noindex directive. Don't advertise a sitemap.
        files['robots.txt'] = b'User-agent: *\nAllow: /\n'
        return files

    def comment(self, pr, message, create=True):
        path = f'issues/{number(pr)}/comments'
        previous = next((c for c in pages(path) if owned(c)), None)
        body = {'body': MARKER + '\n' + message}
        if previous:
            if previous['body'] == body['body']:
                return
            result = request(f"issues/comments/{previous['id']}", 'PATCH', body)
        elif create:
            result = request(path, 'POST', body)
        else:
            return
        saved = request(f"issues/comments/{result['id']}")
        if not owned(saved) or saved['body'] != body['body']:
            raise RuntimeError('Could not verify the preview comment')
