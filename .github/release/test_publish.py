import hashlib
import io
import json
from pathlib import Path
import sys
import unittest
from unittest.mock import patch
import zipfile

sys.path.insert(0, str(Path(__file__).resolve().parent))
import publish as p

SHA = 'a' * 40
NEXT = 'b' * 40
REV = SHA + '-23-1'
REPO = dict(id=1, full_name=p.REPO, default_branch='main')
RUN = dict(event='push', head_sha=SHA, head_branch='main', head_repository=REPO, path=p.CI,
           created_at='2026-12-01T00:00:04Z',
           status='completed', conclusion='success', workflow_id=17, id=43, run_attempt=2)
ENV = dict(GITHUB_EVENT_NAME='workflow_run', GITHUB_REF=p.MAIN, GITHUB_SHA=SHA, GITHUB_REPOSITORY=p.REPO)


def tip():
    pr = dict(merged=True, mergedAt='2026-12-01T00:00:00Z', baseRefName='main',
              baseRepository={'databaseId': 1}, mergeCommit={'oid': SHA})
    commit = dict(oid=SHA, associatedPullRequests=dict(nodes=[pr], totalCount=1))
    rule = dict(allowsForcePushes=False, allowsDeletions=False)
    return dict(databaseId=1, defaultBranchRef=dict(name='main', target=commit, refUpdateRule=rule))


class Provenance(unittest.TestCase):
    def test_current_successful_main_build_only(self):
        event = dict(action='completed', workflow_run=RUN, repository=REPO)
        self.assertEqual(p.source(event, ENV), RUN)
        for wrong in [dict(head_sha=NEXT), dict(event='pull_request'), dict(head_branch='other'),
                      dict(conclusion='failure'), dict(path='.github/workflows/preview.yml'),
                      dict(head_repository=dict(REPO, id=2)), dict(run_attempt=0)]:
            with self.subTest(wrong=wrong), self.assertRaises(RuntimeError):
                p.source(dict(event, workflow_run=dict(RUN, **wrong)), ENV)
        with self.assertRaises(RuntimeError):
            p.source(event, dict(ENV, GITHUB_REF='refs/tags/test'))

    def test_direct_push_and_superseded_merges_rejected(self):
        self.assertTrue(p.merged_tip(tip(), RUN))
        for count in [0, 2]:
            state = tip()
            state['defaultBranchRef']['target']['associatedPullRequests']['totalCount'] = count
            self.assertFalse(p.merged_tip(state, RUN))
        self.assertFalse(p.merged_tip(tip(), dict(RUN, head_sha=NEXT)))
        for fields in [dict(merged=False), dict(mergeCommit=None), dict(mergeCommit={'oid': NEXT}),
                       dict(baseRefName='other'), dict(baseRepository={'databaseId': 2})]:
            state = tip()
            state['defaultBranchRef']['target']['associatedPullRequests']['nodes'][0].update(fields)
            self.assertFalse(p.merged_tip(state, RUN))

    @patch.object(p, 'request')
    def test_rerun_cannot_use_previous_attempt(self, request):
        request.return_value = dict(RUN, run_attempt=3)
        with self.assertRaises(RuntimeError):
            p.current(RUN)

    def test_old_merge_and_rewritable_main_are_not_authority(self):
        replay = dict(RUN, id=44, created_at='2026-12-02T00:00:00Z')
        self.assertFalse(p.merged_tip(tip(), replay))
        for field in ['allowsForcePushes', 'allowsDeletions']:
            state = tip()
            state['defaultBranchRef']['refUpdateRule'][field] = True
            self.assertFalse(p.merged_tip(state, RUN))
        state = tip()
        state['defaultBranchRef']['refUpdateRule'] = None
        self.assertFalse(p.merged_tip(state, RUN))

    @patch.object(p.subprocess, 'run')
    @patch.object(p, 'request')
    def test_second_push_of_the_same_merge_is_rejected_but_ci_retry_is_allowed(self, request, gh):
        gh.return_value.stdout = json.dumps({'data': {'repository': tip()}})
        request.side_effect = [RUN, dict(total_count=1, workflow_runs=[RUN])]
        p.current(RUN)
        replay = dict(RUN, id=44)
        request.side_effect = [replay, dict(total_count=2, workflow_runs=[replay, RUN])]
        with self.assertRaises(RuntimeError):
            p.current(replay)

    def test_release_bundle_keeps_production_robots(self):
        files = {k: b'file' for k in ('index.html', 'download.html', 'get-mac.html', 'privacy.html',
                                       'changelog.html', 'base.css', 'home.css', 'language-preference.js',
                                       'sitemap.xml', 'robots.txt')}
        files['robots.txt'] = b'Sitemap: https://voxloom.app/sitemap.xml\n'
        result = io.BytesIO()
        with zipfile.ZipFile(result, 'w') as z:
            for key, data in files.items():
                z.writestr(key, data)
            z.writestr('preview-files.json', json.dumps(list(files)))
        raw = result.getvalue()
        item = dict(id=10, name='release-43-2', digest='sha256:' + hashlib.sha256(raw).hexdigest(),
                    workflow_run=dict(id=43, head_sha=SHA, head_repository_id=1), expired=False,
                    size_in_bytes=len(raw))
        with patch.object(p, 'request', side_effect=[dict(total_count=1, artifacts=[item]), raw]):
            self.assertEqual(p.artifact(RUN), files)
        for wrong in [dict(digest='bad'), dict(name='preview-43-2'), dict(expired=True),
                      dict(workflow_run=dict(item['workflow_run'], head_sha=NEXT))]:
            response = dict(total_count=1, artifacts=[dict(item, **wrong)])
            with patch.object(p, 'request', side_effect=[response, raw]), self.assertRaises(RuntimeError):
                p.artifact(RUN)

    def test_mime_and_cache(self):
        self.assertEqual(p.metadata('index.html'), ('text/html; charset=utf-8', 'public, max-age=0, s-maxage=60, must-revalidate'))
        self.assertEqual(p.metadata('base.css'), ('text/css; charset=utf-8', 'public, max-age=0, s-maxage=600, must-revalidate'))


class Store:
    def __init__(self):
        self.state = {'live': 'origin'}
        self.tag = 1
        self.changes = []

    def read(self):
        return self.tag, self.state

    def stage(self, rev, files):
        self.staged = (rev, dict(files))

    def change(self, tag, state):
        if tag != self.tag:
            raise RuntimeError('Concurrent change')
        self.tag += 1
        self.changes.append(state)
        self.state = state
        return self.tag


class Promotion(unittest.TestCase):
    def setUp(self):
        self.store = Store()
        self.files = {'index.html': b'home', 'home.css': b'new'}
        self.check = patch.object(p, 'current').start()
        self.verify = patch.object(p, 'verify').start()
        self.log = patch.object(sys, 'stderr', new_callable=io.StringIO).start()
        self.addCleanup(patch.stopall)

    def run_deploy(self):
        p.deploy(self.store, RUN, REV, self.files)

    def test_immutable_trial_before_confirmation(self):
        self.run_deploy()
        pending, trial, confirmed = self.store.changes
        self.assertEqual(pending, {'live': 'origin', 'pending': REV})
        self.assertEqual(trial['live'], 'origin')
        self.assertEqual(trial['trial'], REV)
        self.assertTrue(trial['until'] > p.time.time())
        self.assertEqual(confirmed, {'live': REV, 'previous': 'origin'})
        self.assertTrue(self.store.staged[1]['index.html'].endswith(p.marker(REV)))
        self.verify.assert_called_once_with(self.store.staged[1])
        self.assertEqual(self.files['index.html'], b'home')

    def test_failed_staging_never_switches(self):
        with patch.object(self.store, 'stage', side_effect=RuntimeError), self.assertRaises(RuntimeError):
            self.run_deploy()
        self.assertFalse(self.store.changes)

    def test_newer_head_before_promotion(self):
        self.check.side_effect = RuntimeError
        with self.assertRaises(RuntimeError):
            self.run_deploy()
        self.assertFalse(self.store.changes)

    def test_head_changed_during_verification(self):
        self.check.side_effect = [None, None, RuntimeError]
        with self.assertRaises(RuntimeError):
            self.run_deploy()
        self.verify.assert_called_once()
        self.assertEqual(self.store.state, {'live': 'origin'})

    def test_superseded_pending_release_never_serves(self):
        def check(run):
            if self.store.state.get('pending') == REV:
                raise RuntimeError('A newer PR merged')

        self.check.side_effect = check
        with self.assertRaises(RuntimeError):
            self.run_deploy()
        self.assertFalse(any('trial' in state for state in self.store.changes))
        self.verify.assert_not_called()
        self.assertEqual(self.store.state, {'live': 'origin'})

    def test_failed_probes_revert_to_previous(self):
        prior = NEXT + '-18-2'
        self.store.state = {'live': prior}
        self.verify.side_effect = RuntimeError
        with self.assertRaises(RuntimeError):
            self.run_deploy()
        self.assertEqual(self.store.state, {'live': prior})

    def test_interruption_preserves_verified_pointer(self):
        self.verify.side_effect = KeyboardInterrupt
        with self.assertRaises(KeyboardInterrupt):
            self.run_deploy()
        self.assertEqual(self.store.state['live'], 'origin')
        self.assertEqual(self.store.state['trial'], REV)
        with patch.object(self.store, 'stage', side_effect=RuntimeError), self.assertRaises(RuntimeError):
            self.run_deploy()
        self.assertEqual(self.store.state, {'live': 'origin'})

    def test_out_of_band_rollback_wins(self):
        other = {'live': NEXT + '-999-1'}
        self.verify.side_effect = lambda _: self.store.change(self.store.tag, other)
        with self.assertRaises(RuntimeError):
            self.run_deploy()
        self.assertEqual(self.store.state, other)

    def test_confirmation_applied_while_rollback_in_flight(self):
        change = self.store.change
        delayed = []

        def write(tag, state):
            if state.get('live') == REV:
                delayed.append((tag, state))
                raise TimeoutError
            if delayed:
                change(*delayed.pop())
            return change(tag, state)

        self.store.change = write
        self.run_deploy()
        self.assertEqual(self.store.state, {'live': REV, 'previous': 'origin'})

    def test_delayed_confirmation_cannot_replace_completed_rollback(self):
        change = self.store.change
        delayed = []

        def write(tag, state):
            if state.get('live') == REV:
                delayed.append((tag, state))
                raise TimeoutError
            return change(tag, state)

        self.store.change = write
        with self.assertRaises(TimeoutError):
            self.run_deploy()
        with self.assertRaises(RuntimeError):
            change(*delayed.pop())
        self.assertEqual(self.store.state, {'live': 'origin'})

    def supersede_after_confirmation(self, run):
        if self.store.state['live'] == REV:
            raise RuntimeError('Superseded')

    def test_confirmation_lands_during_readback_then_main_changes(self):
        read = self.store.read
        self.lose_reply('live')
        mixed = []

        def racing_read():
            if self.store.state['live'] == REV and not mixed:
                mixed.append(True)
                raise RuntimeError('Route changed during read')
            return read()

        self.store.read = racing_read
        self.check.side_effect = self.supersede_after_confirmation
        with self.assertRaisesRegex(RuntimeError, 'Superseded'):
            self.run_deploy()
        self.assertTrue(mixed)
        self.assertEqual(self.store.state, {'live': 'origin'})

    def test_operator_wins_during_confirmation_readback_retry(self):
        operator = {'live': NEXT + '-2-1'}
        read = self.store.read
        self.lose_reply('live')

        def racing_read():
            if self.store.state['live'] == REV:
                self.store.change(self.store.tag, operator)
                raise RuntimeError('Route changed during read')
            return read()

        self.store.read = racing_read
        with self.assertRaises(RuntimeError):
            self.run_deploy()
        self.assertEqual(self.store.state, operator)
        self.assertIn('failed during confirmation.', self.log.getvalue())

    def test_failed_post_confirmation_rollback_retries_original_version(self):
        change = self.store.change
        tags = []

        def write(tag, state):
            if self.store.state['live'] == REV:
                tags.append(tag)
                if len(tags) == 1:
                    raise TimeoutError
            return change(tag, state)

        self.store.change = write
        self.check.side_effect = self.supersede_after_confirmation
        with self.assertRaisesRegex(RuntimeError, 'Superseded'):
            self.run_deploy()
        self.assertEqual(len(tags), 2)
        self.assertEqual(tags[0], tags[1])
        self.assertEqual(self.store.state, {'live': 'origin'})

    def test_operator_action_between_rollback_attempts_wins(self):
        change = self.store.change
        operator = {'live': NEXT + '-49-2'}

        def write(tag, state):
            if self.store.state['live'] == REV:
                change(tag, operator)
                raise TimeoutError
            return change(tag, state)

        self.store.change = write
        self.check.side_effect = self.supersede_after_confirmation
        with self.assertRaises(RuntimeError):
            self.run_deploy()
        self.assertEqual(self.store.state, operator)
        self.assertIn('failed during post-confirmation rollback.', self.log.getvalue())

    def test_same_state_operator_rollback_never_authorizes_a_new_trial(self):
        previous = NEXT + '-12-1'
        for intent in ({'pending': previous}, {'trial': previous, 'until': 1}):
            with self.subTest(intent=intent):
                self.store = Store()
                stable = {'live': NEXT + '-11-1', 'previous': 'origin'}
                self.store.state = dict(stable, **intent)
                change = self.store.change

                def race(tag, state):
                    if self.store.tag == 1:
                        change(tag, stable)  # Operator wins with identical bytes.
                    return change(tag, state)

                self.store.change = race
                with self.assertRaises(RuntimeError):
                    self.run_deploy()
                self.assertEqual(self.store.changes, [stable])
                self.assertFalse(hasattr(self.store, 'staged'))

    def test_lost_recovery_reply_does_not_grant_a_new_version(self):
        self.store.state = {'live': 'origin', 'trial': NEXT + '-4-1', 'until': 1}
        change = self.store.change

        def lose_reply(tag, state):
            saved = change(tag, state)
            if state == {'live': 'origin'}:
                raise TimeoutError
            return saved

        self.store.change = lose_reply
        with self.assertRaises((RuntimeError, TimeoutError)):
            self.run_deploy()
        self.assertEqual(self.store.changes, [{'live': 'origin'}])
        self.assertFalse(hasattr(self.store, 'staged'))

    def test_failed_or_interrupted_release_keeps_previous_target(self):
        stable = {'live': NEXT + '-9-2', 'previous': 'origin'}
        self.store.state = stable.copy()
        self.verify.side_effect = RuntimeError
        with self.assertRaises(RuntimeError):
            self.run_deploy()
        self.assertEqual(self.store.state, stable)
        self.verify.side_effect = KeyboardInterrupt
        with self.assertRaises(KeyboardInterrupt):
            self.run_deploy()
        self.assertEqual(self.store.state['previous'], 'origin')
        with patch.object(self.store, 'stage', side_effect=RuntimeError), self.assertRaises(RuntimeError):
            self.run_deploy()
        self.assertEqual(self.store.state, stable)

    def lose_reply(self, field):
        change = self.store.change

        def write(tag, state):
            saved = change(tag, state)
            if state.get(field) == REV:
                raise TimeoutError
            return saved

        self.store.change = write

    def test_lost_trial_reply_restores_immediately(self):
        self.lose_reply('trial')
        with self.assertRaises(TimeoutError):
            self.run_deploy()
        self.assertEqual(self.store.state, {'live': 'origin'})
        self.verify.assert_not_called()

    def test_lost_confirmation_reply_reconciles_verified_release(self):
        self.lose_reply('live')
        self.run_deploy()
        self.assertEqual(self.store.state, {'live': REV, 'previous': 'origin'})

    def test_unaccepted_trial_write_cannot_arrive_after_cleanup(self):
        change = self.store.change
        delayed = []

        def write(tag, state):
            if 'trial' in state:
                delayed.append((tag, state))
                raise TimeoutError
            return change(tag, state)

        self.store.change = write
        with self.assertRaises(TimeoutError):
            self.run_deploy()
        with self.assertRaises(RuntimeError):
            change(*delayed[0])
        self.assertEqual(self.store.state, {'live': 'origin'})

    def test_successor_fences_interrupted_activation_landing_during_recovery(self):
        change = self.store.change
        delayed = []

        def interrupt(tag, state):
            if 'trial' in state:
                delayed.append((tag, state))
                raise KeyboardInterrupt
            return change(tag, state)

        self.store.change = interrupt
        with self.assertRaises(KeyboardInterrupt):
            self.run_deploy()

        def race(tag, state):
            if delayed:
                change(*delayed.pop())
            return change(tag, state)

        self.store.change = race
        other = SHA + '-24-1'
        p.deploy(self.store, RUN, other, {'index.html': b'next'})
        self.assertEqual(self.store.state, {'live': other, 'previous': 'origin'})

    def test_cleanup_never_undoes_a_concurrent_operator_write(self):
        rollback = {'live': NEXT + '-873-2'}
        change = self.store.change

        def race(tag, state):
            if 'trial' in state:
                change(tag, rollback)
                raise TimeoutError
            return change(tag, state)

        self.store.change = race
        with self.assertRaises((TimeoutError, RuntimeError)):
            self.run_deploy()
        self.assertEqual(self.store.state, rollback)

    def test_main_changes_while_confirmation_is_in_flight(self):
        self.check.side_effect = self.supersede_after_confirmation
        with self.assertRaises(RuntimeError):
            self.run_deploy()
        self.assertEqual(self.store.state, {'live': 'origin'})

    def test_operator_wins_during_post_confirmation_check(self):
        other = {'live': NEXT + '-13-2'}

        def check(run):
            if self.store.state['live'] == REV:
                self.store.change(self.store.tag, other)
                raise RuntimeError('Superseded')

        self.check.side_effect = check
        with self.assertRaises(RuntimeError):
            self.run_deploy()
        self.assertEqual(self.store.state, other)
