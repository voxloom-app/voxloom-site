"""Promote an already tested website. Never build or extract an artifact here."""
import base64
from concurrent.futures import ThreadPoolExecutor
import hashlib
import http.client
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import time

# Only import trusted helpers checked out from main, not downloaded files.
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'preview'))
from delivery import LIMIT, MIME, bundle, marker, revision
from github_api import CI, REPO, request

MAIN = 'refs/heads/main'
MERGE = '''query {
  repository(owner: "voxloom-app", name: "voxloom-site") {
    databaseId defaultBranchRef { name target { oid ... on Commit {
      associatedPullRequests(first: 1) { totalCount nodes {
        merged baseRefName baseRepository { databaseId } mergeCommit { oid }
      } }
    } } }
  }
}'''


def require(ok, message):
    if not ok:
        raise RuntimeError(message)


def source(event, env):
    run = event['workflow_run']
    repo = event['repository']
    require(env['GITHUB_EVENT_NAME'] == 'workflow_run' and event['action'] == 'completed'
            and env['GITHUB_REF'] == MAIN and env['GITHUB_REPOSITORY'] == REPO
            and repo['full_name'] == REPO and repo['default_branch'] == 'main'
            and run['head_repository']['full_name'] == REPO and run['head_repository']['id'] == repo['id']
            and run['event'] == 'push' and run['path'] == CI and run['head_branch'] == 'main'
            and run['status'] == 'completed' and run['conclusion'] == 'success'
            and run['head_sha'] == env['GITHUB_SHA'] and re.fullmatch('[a-f0-9]{40}', run['head_sha'])
            and all(type(run[k]) is int and run[k] > 0 for k in ('id', 'run_attempt', 'workflow_id')),
            'Unexpected trigger')
    return run


def merged_tip(repo, run):
    branch = repo['defaultBranchRef']
    tip = branch['target']
    linked = tip['associatedPullRequests']
    if (repo['databaseId'] != run['head_repository']['id'] or branch['name'] != 'main'
            or tip['oid'] != run['head_sha'] or linked['totalCount'] != 1 or len(linked['nodes']) != 1):
        return False
    pr = linked['nodes'][0]
    return (pr['merged'] is True and pr['baseRefName'] == 'main'
            and pr['baseRepository']['databaseId'] == repo['databaseId']
            and (pr.get('mergeCommit') or {}).get('oid') == tip['oid'])


def current(run):
    live = request(f"actions/runs/{run['id']}")
    require(all(live[k] == run[k] for k in ('id', 'workflow_id', 'run_attempt', 'event', 'path',
                                            'head_sha', 'head_branch', 'status', 'conclusion'))
            and live['head_repository']['id'] == run['head_repository']['id'], 'CI run changed')
    result = subprocess.run(['gh', 'api', '--hostname', 'github.com', 'graphql', '-f', 'query=' + MERGE],
                            capture_output=True, check=True, timeout=20)
    data = json.loads(result.stdout)
    require(not data.get('errors') and merged_tip(data['data']['repository'], run), 'Not the current merged PR')


def artifact(run):
    name = f"release-{run['id']}-{run['run_attempt']}"
    result = request(f"actions/runs/{run['id']}/artifacts?name={name}")
    item, = result['artifacts']
    origin = item['workflow_run']
    require(result['total_count'] == 1 and not item['expired'] and item['name'] == name
            and origin['id'] == run['id'] and origin['head_sha'] == run['head_sha']
            and origin['head_repository_id'] == run['head_repository']['id']
            and 0 < item['size_in_bytes'] <= LIMIT, 'Wrong artifact')
    raw = request(f"actions/artifacts/{int(item['id'])}/zip", download=True)
    require(len(raw) == item['size_in_bytes'] and 'sha256:' + hashlib.sha256(raw).hexdigest() == item['digest'],
            'Wrong artifact checksum')
    files = bundle(raw)
    require({'index.html', 'download.html', 'get-mac.html', 'privacy.html', 'changelog.html',
             'base.css', 'home.css', 'language-preference.js', 'sitemap.xml', 'robots.txt'} <= files.keys(),
            'Incomplete site')
    return files


def metadata(key):
    ext = key.rsplit('.', 1)[1]
    mime = MIME[ext] + ('; charset=utf-8' if ext in ('html', 'js', 'css', 'webmanifest', 'xml', 'txt') else '')
    ttl = 60 if ext in ('html', 'xml', 'txt') else 600
    return mime, f'public, max-age=0, s-maxage={ttl}, must-revalidate'


def aws(*args):
    result = subprocess.run(['aws', *args, '--output', 'json', '--no-cli-pager'],
                            capture_output=True, timeout=40, check=True)
    return json.loads(result.stdout)


class Store:
    def __init__(self):
        bucket, kvs, prefix = (os.environ['PRODUCTION_' + k] for k in ('BUCKET', 'ROUTES', 'PREFIX'))
        match = re.fullmatch(r'arn:aws:cloudfront::([0-9]{12}):key-value-store/[0-9a-f-]{36}', kvs)
        require(match and re.fullmatch(r'[a-z0-9-]{3,63}', bucket)
                and re.fullmatch(r'web/[a-f0-9]{40}/releases/', prefix), 'Invalid production configuration')
        self.bucket = ('--bucket', bucket, '--expected-bucket-owner', match[1])
        self.prefix = prefix
        self.kvs = ('--kvs-arn', kvs)

    def stage(self, rev, files):
        prefix = self.prefix + revision(rev) + '/'

        def put(name):
            value = files[name]
            mime, cache = metadata(name)
            digest = base64.b64encode(hashlib.sha256(value).digest()).decode('ascii')
            obj = (*self.bucket, '--key', prefix + name)
            with tempfile.NamedTemporaryFile() as f:
                f.write(value)
                f.flush()
                uploaded = aws('s3api', 'put-object', *obj, '--if-none-match', '*', '--body', f.name,
                               '--content-type', mime, '--cache-control', cache, '--checksum-sha256', digest)
            head = aws('s3api', 'head-object', *obj, '--checksum-mode', 'ENABLED')
            require(uploaded['ChecksumSHA256'] == head['ChecksumSHA256'] == digest and head['ContentLength'] == len(value)
                    and head['ContentType'] == mime and head['CacheControl'] == cache, 'Staging readback failed')

        with ThreadPoolExecutor(max_workers=6) as pool:
            list(pool.map(put, [name for name in files if name != 'index.html']))
        put('index.html')

    def read(self):
        etag = aws('cloudfront-keyvaluestore', 'describe-key-value-store', *self.kvs)['ETag']
        value = aws('cloudfront-keyvaluestore', 'get-key', *self.kvs, '--key', 'release')['Value']
        return etag, json.loads(value)

    def change(self, tag, value):
        result = aws('cloudfront-keyvaluestore', 'put-key', *self.kvs, '--key', 'release',
                     '--if-match', tag, '--value', json.dumps(value, separators=(',', ':')))
        return result['ETag']


def probe(files):
    for path, key in [('/', 'index.html'), ('/base.css', 'base.css'), ('/home.css', 'home.css'),
                      ('/language-preference.js', 'language-preference.js'), ('/get-mac.html', 'get-mac.html')]:
        conn = http.client.HTTPSConnection('voxloom.app', timeout=5)
        try:
            conn.request('GET', path)
            response = conn.getresponse()
            if (response.status != 200 or response.read(len(files[key]) + 1) != files[key]
                    or ('noindex' in response.getheader('X-Robots-Tag', '').lower()) != (key == 'get-mac.html')):
                return False
        finally:
            conn.close()
    return True


def verify(files):
    streak = 0
    deadline = time.monotonic() + 90
    while time.monotonic() < deadline:
        try:
            streak = streak + 1 if probe(files) else 0
        except (OSError, http.client.HTTPException):
            streak = 0
        if streak == 3:
            return
        time.sleep(3)
    raise RuntimeError('Live verification failed')


def deploy(store, run, rev, files):
    require(revision(rev).split('-')[0] == run['head_sha'], 'Wrong release')
    etag, state = store.read()
    previous = state['live']
    require(previous == 'origin' or revision(previous), 'Unexpected release state')
    # A cancelled trial cannot be mistaken for a verified release. Fence its
    # old ETag even if the interrupted worker has not returned from a write.
    if 'trial' in state:
        etag = store.change(etag, {'live': previous})
    files['index.html'] += marker(rev)
    store.stage(rev, files)
    current(run)
    trial = {'live': previous, 'trial': rev, 'until': int(time.time()) + 300}
    # A temporary route expires at the edge even if the runner is killed.
    trial_tag = store.change(etag, trial)
    try:
        verify(files)
        current(run)
        require(time.time() < trial['until'] - 45, 'Trial nearly expired')
        tag = store.change(trial_tag, {'live': rev, 'previous': previous})
    except Exception:
        # A concurrent change (including manual rollback) wins, never overwrite it.
        store.change(trial_tag, {'live': previous})
        raise
    require(store.read() == (tag, {'live': rev, 'previous': previous}), 'Confirm route before retrying')
    print('Verified website release:', rev)


def main():
    event = json.loads(Path(os.environ['GITHUB_EVENT_PATH']).read_bytes())
    run = source(event, os.environ)
    current(run)
    if sys.argv[1:] == ['check']:
        return
    require(sys.argv[1:] == ['publish'], 'Unknown operation')
    rev = revision(f"{run['head_sha']}-{os.environ['GITHUB_RUN_ID']}-{os.environ['GITHUB_RUN_ATTEMPT']}")
    deploy(Store(), run, rev, artifact(run))


if __name__ == '__main__':
    try:
        main()
    except Exception as exc:
        # Raw API errors can include signed URLs or infrastructure identifiers.
        print('Website deployment stopped:', type(exc).__name__, file=sys.stderr)
        sys.exit(1)
