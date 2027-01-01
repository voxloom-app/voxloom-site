"""Serialize promotion, retirement, and repair using the trusted default branch."""
import json
import os
from pathlib import Path
import re
import sys

from delivery import Store, mounted, number, revision, url
from github_api import CI, GitHub, REPO


def internal(run):
    return (run['event'] == 'pull_request' and run['status'] == 'completed'
            and run['path'] == CI and (run['head_repository'] or {}).get('full_name') == REPO
            and re.fullmatch('[0-9a-f]{40}', run['head_sha'])
            and not run['head_branch'].startswith('dependabot/'))


def current(gh, pr, run):
    data = gh.pull(pr)
    return (str(data['number']) == pr and data['state'] == 'open' and data['user']['type'] == 'User'
            and data['base']['ref'] == 'main' and data['base']['repo']['full_name'] == REPO
            and (data['head']['repo'] or {}).get('full_name') == REPO
            and data['head']['ref'] == run['head_branch'] and data['head']['sha'] == run['head_sha']
            and gh.latest(run))


def report(gh, pr, run, active, failure=None):
    sha = run['head_sha']
    status = (f'[Open preview]({url(pr)}) · Live commit `{active[:12]}` · Public link'
              if active else 'No preview is live.')
    if failure:
        status += (f"\n\n{failure} for `{sha[:12]}`. "
                   f"[View checks](https://github.com/{REPO}/actions/runs/{run['id']})")
    gh.comment(pr, status)


def publish(gh, store, pr, run):
    if not internal(run) or not current(gh, pr, run):
        return
    old = store.routes().get(pr)
    if run['conclusion'] != 'success':
        report(gh, pr, run, old, 'Checks did not pass')
        return
    rev = revision(f"{run['head_sha']}-{run['id']}-{run['run_attempt']}")
    try:
        files = mounted(pr, gh.artifact(run))
        if old != rev:
            store.put(pr, rev, files)
            if not current(gh, pr, run):
                return
            store.switch(pr, old, rev)
        store.verify(pr, files['index.html'])
    except Exception:
        active = store.routes().get(pr)
        if active == rev and old != rev:
            store.switch(pr, rev, old)
            active = old
        if current(gh, pr, run):
            report(gh, pr, run, active, 'Preview deployment failed')
        raise
    if current(gh, pr, run):
        report(gh, pr, run, rev)
    else:
        retire(gh, store, pr)


def retire(gh, store, pr):
    data = gh.pull(number(pr))
    if data['state'] != 'closed' and data['base']['ref'] == 'main':
        return
    old = store.routes().get(pr)
    if old:
        store.switch(pr, old, None)
        store.verify(pr, None)
    latest = gh.pull(pr)
    if latest['state'] != 'closed' and latest['base']['ref'] == 'main':
        return
    store.remove(pr)
    gh.comment(pr, 'Preview retired.', create=False)


def sweep(gh, store):
    errors = []
    for pr in sorted(store.prefixes() | set(store.routes())):
        try:
            retire(gh, store, pr)
        except Exception:
            errors.append(pr)
    if errors:
        raise RuntimeError('Preview cleanup incomplete for ' + ', '.join(errors))


def main():
    event = json.loads(Path(os.environ['GITHUB_EVENT_PATH']).read_text())
    if event['repository']['full_name'] != REPO or os.environ['GITHUB_REF'] != 'refs/heads/main':
        raise RuntimeError('Unexpected publisher context')
    gh, store = GitHub(), Store()
    trigger = os.environ['GITHUB_EVENT_NAME']
    if trigger == 'workflow_run' and event['action'] == 'completed':
        run = event['workflow_run']
        if internal(run):
            pr = gh.candidate(run)
            if pr:
                publish(gh, store, pr, run)
    elif trigger == 'pull_request_target' and event['action'] in ('closed', 'edited'):
        retire(gh, store, number(str(event['number'])))
    elif trigger == 'schedule':
        sweep(gh, store)
    else:
        raise RuntimeError('Unexpected preview trigger')


if __name__ == '__main__':
    try:
        main()
    except Exception as exc:
        # Never print raw exceptions from the network, artifact or temporary credentials.
        print('Preview operation failed:', type(exc).__name__, file=sys.stderr)
        sys.exit(1)
