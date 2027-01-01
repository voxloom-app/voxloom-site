"""Serialize promotion, retirement, and repair using the trusted default branch."""
import json
import os
from pathlib import Path
import re
import sys

from delivery import LIMIT, Store, marker, mounted, number, revision, url
from github_api import CI, GitHub, REPO, check_pr


def internal(run):
    return (run['event'] == 'pull_request' and run['status'] == 'completed'
            and check_pr(run) is not None
            and run['path'] == CI and (run['head_repository'] or {}).get('full_name') == REPO
            and re.fullmatch('[0-9a-f]{40}', run['head_sha'])
            and not run['head_branch'].startswith('dependabot/'))


def current(gh, pr, run):
    data = gh.pull(pr)
    return (str(data['number']) == pr == check_pr(run) and data['state'] == 'open'
            and data['user']['type'] == 'User'
            and data['base']['ref'] == 'main' and data['base']['repo']['full_name'] == REPO
            and (data['head']['repo'] or {}).get('full_name') == REPO
            and data['head']['ref'] == run['head_branch'] and data['head']['sha'] == run['head_sha']
            and gh.latest(run))


def eligible(data):
    return data['state'] == 'open' and data['base']['ref'] == 'main'


def report(gh, store, pr, active, notice, head):
    # Reconstruct the link from the actual pointer, never from queued Markdown.
    status = (f'[Open preview]({url(pr)}) · Live commit `{active[:12]}` · Public link'
              if active else 'No preview is live.')
    failed = re.fullmatch(r'(checks|deploy):([0-9a-f]{40}):([1-9][0-9]*)', notice)
    show_failure = failed is not None and failed[2] == head
    if failed and show_failure:
        reason = 'Checks did not pass' if failed[1] == 'checks' else 'Preview deployment failed'
        status += (f'\n\n{reason} for `{head[:12]}`. '
                   f'[View checks](https://github.com/{REPO}/actions/runs/{failed[3]})')
    if active or show_failure:
        gh.comment(pr, status)
    else:
        gh.comment(pr, status, create=False)
    store.remember(pr, None)


def failure(gh, store, pr, run, active, kind):
    notice = f"{kind}:{run['head_sha']}:{run['id']}"
    store.remember(pr, notice)
    report(gh, store, pr, active, notice, run['head_sha'])


def recover(store, pr, active, notice):
    # An interrupted rollout is not a verified publication. Restore the last
    # good route even if an earlier rollback stopped halfway through.
    if notice.startswith(('switch:', 'rollback:')):
        _, proposed, previous, source = notice.split(':')
        previous = revision(previous) if previous else None
        # A timed-out conditional route write can still land. Changing the
        # journal advances the same store ETag; only then trust a route read.
        if notice.startswith('switch:'):
            store.remember(pr, 'rollback:' + notice.removeprefix('switch:'))
        active = store.routes().get(pr)
        if active == revision(proposed):
            store.switch(pr, active, previous)
        elif active != previous:
            raise RuntimeError('Unexpected route during recovery')
        active = previous
        # Keep the producing check run in the journal until rollback and the
        # GitHub update have both succeeded, even across multiple sweeps.
        notice = f'deploy:{proposed[:40]}:{source}'
    elif notice.startswith(('retire:', 'restore:')):
        # Reopen can race a batch deletion. Restore only a verified revision
        # whose full immutable inventory is still intact.
        if notice.startswith('retire:'):
            notice = 'restore:' + notice.removeprefix('retire:')
            store.remember(pr, notice)
        active = store.routes().get(pr)
        _, retiring, verified, snapshot = notice.split(':')
        fallback = revision(verified) if verified else None
        if fallback and (not snapshot or store.inventory(pr, fallback) != snapshot):
            fallback = None
        if active not in (None, retiring, fallback):
            raise RuntimeError('Unexpected route during retirement')
        if active != fallback:
            store.switch(pr, active, fallback)
        active = fallback
    if active:
        store.verify(pr, None, expected_revision=active)
    else:
        store.verify(pr, None)
    return active, notice


def announce(gh, store, pr, rev):
    # A push during verification changes the head, not the just-verified route.
    data = gh.pull(pr)
    if eligible(data):
        report(gh, store, pr, rev, 'live', data['head']['sha'])
    else:
        retire(gh, store, pr)


def publish(gh, store, pr, run):
    if not internal(run) or not current(gh, pr, run):
        return
    old = store.routes().get(pr)
    notice = store.pending().get(pr, '')
    if notice.startswith(('switch:', 'rollback:', 'retire:', 'restore:')) or notice == 'retired':
        old, notice = recover(store, pr, old, notice)
        if not current(gh, pr, run):
            return
    if run['conclusion'] != 'success':
        failure(gh, store, pr, run, old, 'checks')
        return
    # A rerun of this publisher is distinct from a rerun of the producing CI job.
    rev = revision(f"{run['head_sha']}-{os.environ['GITHUB_RUN_ID']}-{os.environ['GITHUB_RUN_ATTEMPT']}")
    # A successful attempt may have failed only at the comment step. The
    # original artifact can expire; do not fetch or republish it on that retry.
    if (old and notice in ('', 'live') and old.rsplit('-', 1)[0] == rev.rsplit('-', 1)[0]):
        store.verify(pr, None, expected_revision=old)
        announce(gh, store, pr, old)
        return
    try:
        files = mounted(pr, gh.artifact(run))
        files['index.html'] += marker(rev)
        if sum(map(len, files.values())) > LIMIT:
            raise ValueError('Mounted preview exceeds size limit')
        if old != rev:
            store.put(pr, rev, files)
            if not current(gh, pr, run):
                return
            store.remember(pr, f"switch:{rev}:{old or ''}:{run['id']}")
            if not current(gh, pr, run):
                # No route mutation was sent. Preserve any prior pending status.
                store.remember(pr, notice or None)
                return
            store.switch(pr, old, rev)
        samples = {k: files[k] for k in ('base.css', 'fr/index.html') if k in files}
        store.verify(pr, files['index.html'], samples)
    except Exception:
        active = store.routes().get(pr)
        intent = store.pending().get(pr, '')
        if intent.startswith(('switch:', 'rollback:')):
            active, _ = recover(store, pr, active, intent)
        if current(gh, pr, run):
            failure(gh, store, pr, run, active, 'deploy')
        raise
    store.remember(pr, 'live')
    announce(gh, store, pr, rev)


def retirement(store, pr, active, notice):
    # Never replace the original inventory with a partially deleted snapshot.
    if notice.startswith('restore:'):
        return 'retire:' + notice.removeprefix('restore:')
    if notice.startswith('retire:') or notice == 'retired':
        return notice
    retiring = verified = active or ''
    if notice.startswith(('switch:', 'rollback:')):
        # The proposal can land between the first route read and this journal
        # write. Both are possible pointers, but only the predecessor is safe.
        _, retiring, verified, _ = notice.split(':')
        if (active or '') not in (retiring, verified):
            raise RuntimeError('Unexpected route during interrupted publication')
    snapshot = store.inventory(pr, verified) if verified else ''
    return f'retire:{retiring}:{verified}:{snapshot}'


def retire(gh, store, pr):
    data = gh.pull(number(pr))
    if eligible(data):
        return
    old = store.routes().get(pr)
    notice = retirement(store, pr, old, store.pending().get(pr, ''))
    store.remember(pr, notice)
    old = store.routes().get(pr)
    if old:
        store.switch(pr, old, None)
    # A missing pointer can also mean the previous 404 check timed out.
    store.verify(pr, None)

    def still_closed():
        return not eligible(gh.pull(pr))

    def authorize_batch(objects):
        nonlocal notice
        if not still_closed():
            return False
        if notice == 'retired':
            return True
        _, _, verified, _ = notice.split(':')
        prefix = f'pr/{pr}/{verified}/'
        if verified and any(item['Key'].startswith(prefix) for item in objects):
            # A timed-out DELETE can finish after the next inventory read.
            # Before sending it, durably prevent recovery of this revision.
            store.remember(pr, 'retired')
            try:
                confirmed = still_closed()
            except Exception:
                store.remember(pr, notice)
                raise
            if not confirmed:
                # No request has been submitted for this revision yet.
                store.remember(pr, notice)
                return False
            notice = 'retired'
        return True

    removed = still_closed() and store.remove(pr, authorize_batch)
    if not still_closed():
        active, _ = recover(store, pr, None, notice)
        latest = gh.pull(pr)
        if not eligible(latest):
            raise RuntimeError('Eligibility changed again during restoration')
        report(gh, store, pr, active, 'live', latest['head']['sha'])
        return
    if not removed:
        # Reopened during listing, then closed again. Retry with the journal.
        raise RuntimeError('Eligibility changed again during cleanup')
    gh.comment(pr, 'Preview retired.', create=False)
    store.remember(pr, None)


def sweep(gh, store):
    errors = []
    pending = store.pending()
    routes = store.routes()
    for pr in sorted(store.prefixes() | set(routes) | set(pending)):
        try:
            data = gh.pull(pr)
            if not eligible(data):
                retire(gh, store, pr)
            elif pr in pending:
                active, notice = recover(store, pr, routes.get(pr), pending[pr])
                latest = gh.pull(pr)
                if eligible(latest):
                    report(gh, store, pr, active, notice, latest['head']['sha'])
                else:
                    retire(gh, store, pr)
        except Exception:
            errors.append(pr)
    if errors:
        raise RuntimeError('Preview cleanup incomplete for ' + ', '.join(errors))


def lifecycle(gh, store, run):
    # The PR owns this signal, including its title. Do not trust a PR number
    # alone or download an artifact. A missed signal is covered by the sweep.
    match = re.fullmatch(r'Recheck preview ([1-9][0-9]{0,9})', run.get('display_title') or '')
    if not match or run['conclusion'] != 'success':
        return
    pr = match[1]
    # A closed PR can be absent from the linked PRs. Unlike publication,
    # this only requests a live eligibility check for its own source branch.
    data = gh.pull(pr)
    if (str(data['number']) == pr and (data['head']['repo'] or {}).get('full_name') == REPO
            and data['head']['ref'] == run['head_branch']):
        retire(gh, store, pr)


def main():
    event = json.loads(Path(os.environ['GITHUB_EVENT_PATH']).read_text())
    if (os.environ['GITHUB_REPOSITORY'] != REPO or os.environ['GITHUB_REF'] != 'refs/heads/main'
            or event.get('repository', {}).get('full_name', REPO) != REPO):
        raise RuntimeError('Unexpected publisher context')
    gh, store = GitHub(), Store()
    trigger = os.environ['GITHUB_EVENT_NAME']
    if trigger == 'workflow_run' and event['action'] == 'completed':
        run = event['workflow_run']
        if run['status'] != 'completed' or (run['head_repository'] or {}).get('full_name') != REPO:
            return
        if run['event'] == 'push' and run['path'] == CI and run['head_branch'] == 'main':
            # Merged PRs do not always deliver a usable close event.
            sweep(gh, store)
        elif run['event'] == 'pull_request' and run['path'] == '.github/workflows/preview-signal.yml':
            lifecycle(gh, store, run)
        elif internal(run):
            pr = gh.candidate(run)
            if pr:
                publish(gh, store, pr, run)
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
