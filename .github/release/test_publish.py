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
           status='completed', conclusion='success', workflow_id=17, id=43, run_attempt=2)
ENV = dict(GITHUB_EVENT_NAME='workflow_run', GITHUB_REF=p.MAIN, GITHUB_SHA=SHA, GITHUB_REPOSITORY=p.REPO)


def tip():
    pr = dict(merged=True, baseRefName='main', baseRepository={'databaseId': 1}, mergeCommit={'oid': SHA})
    commit = dict(oid=SHA, associatedPullRequests=dict(nodes=[pr], totalCount=1))
    return dict(databaseId=1, defaultBranchRef=dict(name='main', target=commit))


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
        self.addCleanup(patch.stopall)

    def run_deploy(self):
        p.deploy(self.store, RUN, REV, self.files)

    def test_immutable_trial_before_confirmation(self):
        self.run_deploy()
        trial, confirmed = self.store.changes
        self.assertEqual(trial['live'], 'origin')
        self.assertEqual(trial['trial'], REV)
        self.assertTrue(trial['until'] > p.time.time())
        self.assertEqual(confirmed, {'live': REV, 'previous': 'origin'})
        self.assertTrue(self.store.staged[1]['index.html'].endswith(p.marker(REV)))
        self.verify.assert_called_once_with(self.files)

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
        self.check.side_effect = [None, RuntimeError]
        with self.assertRaises(RuntimeError):
            self.run_deploy()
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
