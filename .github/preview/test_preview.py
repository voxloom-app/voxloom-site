import hashlib
import io
import json
import os
from pathlib import Path
import stat
import tempfile
import unittest
import warnings
import zipfile
import zlib
from unittest.mock import ANY, Mock, patch

import preview
from delivery import Store, bundle, revision, mounted, url
from github_api import GitHub, MARKER, BOT


def archive(entries):
    data = io.BytesIO()
    with zipfile.ZipFile(data, 'w') as z:
        for path, content in entries:
            z.writestr(path, content)
    return data.getvalue()


def artifact(entries, names=None):
    if names is None:
        names = [name for name, _ in entries]
    return archive(entries + [('preview-files.json', json.dumps(names))])


class ArtifactTests(unittest.TestCase):
    def test_deflated_data_honours_the_actual_output_budget(self):
        data = io.BytesIO()
        with zipfile.ZipFile(data, 'w', zipfile.ZIP_DEFLATED) as z:
            z.writestr('index.html', b'page')
            z.writestr('preview-files.json', '["index.html"]')
        raw = data.getvalue()
        self.assertEqual(bundle(raw), {'index.html': b'page'})
        # Model inconsistent size metadata with a tiny in-memory fixture.
        original = zipfile.ZipFile.infolist

        def inconsistent(archive):
            info = archive.getinfo('index.html')
            info.file_size = 2
            info.CRC = zlib.crc32(b'pa')
            return original(archive)

        with patch.object(zipfile.ZipFile, 'infolist', inconsistent), self.assertRaises(ValueError):
            bundle(raw)

    def test_deflate_limit_includes_one_overflow_byte_and_requires_eof(self):
        data = io.BytesIO()
        with zipfile.ZipFile(data, 'w', zipfile.ZIP_DEFLATED) as z:
            z.writestr('index.html', b'page')
            z.writestr('preview-files.json', '["index.html"]')
        decoder = Mock(eof=False, unused_data=b'', unconsumed_tail=b'')
        decoder.decompress.return_value = b'page'
        with patch.object(zlib, 'decompressobj', return_value=decoder), self.assertRaises(ValueError):
            bundle(data.getvalue())
        decoder.decompress.assert_called_once_with(ANY, 5)
        decoder.flush.assert_not_called()

    def test_mount_only_local_root_links(self):
        page = (b'<a href="/fr/index.html?x=2#more"><script src="/language-preference.js">'
                b'<a href="//example.org"><a href="https://example.org/"><a href="guide.html">')
        files = {'fr/index.html': page, 'icon.png': b'/icon'}
        result = mounted('42', files)
        self.assertEqual(result['fr/index.html'], page.replace(b'"/fr/', b'"/pr-42/fr/')
                         .replace(b'"/language-', b'"/pr-42/language-'))
        self.assertEqual(result['icon.png'], b'/icon')
        self.assertEqual(files['fr/index.html'], page)
        with patch.dict(os.environ, PREVIEW_HOST='voxloom.app'), self.assertRaises(ValueError):
            url('42')

    def test_only_regular_expected_files(self):
        names = ['index.html', 'fr/index.html']
        good = [(n, b'page') for n in names]
        self.assertEqual(bundle(artifact(good)), dict(good))
        link = zipfile.ZipInfo('index.html')
        link.external_attr = (stat.S_IFLNK | 0o777) << 16
        for bad in [good[:1], good + [('../x', b'bad')], good + [('.env', b'bad')],
                    [(link, b'target'), good[1]], [good[0], ('fr/index.html', b'')]]:
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                bundle(artifact(bad, names))

    @patch('github_api.request')
    def test_exact_head_manifest_can_add_or_remove_assets_pages_and_locales(self, request):
        run = {'id': 10, 'run_attempt': 2, 'head_sha': 'a'*40, 'head_repository': {'id': 123}}
        source = {'id': 10, 'head_sha': run['head_sha'], 'head_repository_id': 123}
        for files in [['index.html', 'new.css', 'assets/art.png', 'it/new.html', 'new.html'],
                      ['index.html', 'renamed.css']]:
            raw = artifact([(name, b'data') for name in files])
            metadata = {'id': 5, 'name': 'preview-10-2', 'workflow_run': source,
                        'size_in_bytes': len(raw), 'expired': False,
                        'digest': 'sha256:' + hashlib.sha256(raw).hexdigest()}
            request.side_effect = [{'total_count': 1, 'artifacts': [metadata]}, raw]
            self.assertEqual(set(GitHub().artifact(run)), set(files) | {'robots.txt'})
            request.side_effect = [{'total_count': 1, 'artifacts': [metadata]}, raw + b'bad']
            with self.assertRaisesRegex(ValueError, 'checksum'):
                GitHub().artifact(run)

    def test_manifest_is_not_authority_to_publish_arbitrary_files(self):
        good = [('index.html', b'page')]
        for path in ['../bad.js', 'scripts/tool.js', 'nested/fr/page.html', 'a.exe',
                     'private.txt', 'data.json', '.env', 'index.html', 'preview-files.json']:
            with self.subTest(path=path), warnings.catch_warnings(), self.assertRaises(ValueError):
                warnings.simplefilter('ignore', UserWarning)
                bundle(artifact(good + [(path, b'bad')]))
        for raw in [archive(good), artifact([('new.css', b'css')]),
                    artifact(good, ['index.html', 'index.html']),
                    artifact(good, ['index.html', 'lost.html']),
                    artifact(good + [('extra.css', b'css')], ['index.html']),
                    artifact(good + [(f'p{i}.html', b'x') for i in range(400)])]:
            with self.assertRaises(ValueError):
                bundle(raw)

    def test_invalid_revision(self):
        for value in ['../', 'a'*40 + '-1-0', 'A'*40 + '-1-2']:
            with self.assertRaises(ValueError):
                revision(value)


class EdgeTests(unittest.TestCase):
    @patch.dict(os.environ, PREVIEW_HOST='dexample.cloudfront.net')
    @patch('delivery.time.sleep')
    @patch('delivery.http.client.HTTPSConnection')
    def test_one_good_response_does_not_mean_rollout_is_ready(self, client, sleep):
        for target, ready, stale in [(b'new', 200, 404), (None, 404, 200)]:
            client.reset_mock()
            response = Mock()
            response.read.return_value = b'new'
            response.getheader.side_effect = lambda key, _: {
                'X-Robots-Tag': 'noindex, nofollow, noarchive', 'Cache-Control': 'no-store'
            }[key]
            statuses = iter([ready, stale, ready, ready, ready])

            def fetch():
                response.status = next(statuses)
                return response

            client.return_value.getresponse.side_effect = fetch
            Store.verify('42', target)
            self.assertEqual(client.call_count, 5)

    @patch.dict(os.environ, PREVIEW_HOST='dexample.cloudfront.net')
    @patch('delivery.time.sleep')
    @patch('delivery.http.client.HTTPSConnection')
    def test_repair_requires_active_marker_and_samples_must_match(self, client, sleep):
        rev = 'a'*40 + '-1-1'
        home = b'page' + preview.marker(rev)
        response = client.return_value.getresponse.return_value
        response.status = 200
        response.getheader.side_effect = lambda name, _: {'X-Robots-Tag': 'noindex',
                                                          'Cache-Control': 'no-store'}[name]
        response.read.side_effect = [b'page', home, home, home]
        Store.verify('42', None, expected_revision=rev)
        self.assertEqual(client.call_count, 4)
        response.read.side_effect = [home, b'stale'] + [home, b'fresh'] * 3
        Store.verify('42', home, {'base.css': b'fresh'})
        self.assertEqual(client.return_value.request.call_args.args, ('GET', '/pr-42/base.css'))


class StorageTests(unittest.TestCase):
    @patch('delivery.aws')
    def test_inventory_detects_partial_removal_and_rechecks_before_each_delete(self, aws):
        store = Store.__new__(Store)
        store.bucket = ('--bucket', 'fixture', '--expected-bucket-owner', 'fixture-owner')
        rev = 'a'*40 + '-1-1'
        prefix = 'pr/42/' + rev + '/'
        rows = [{'Key': prefix + name, 'ETag': 'x', 'Size': 7} for name in ('index.html', 'art.png')]
        aws.return_value = {'Contents': rows}
        snapshot = store.inventory('42', rev)
        self.assertTrue(snapshot)
        self.assertIn(prefix, aws.call_args.args)
        rows.pop()
        self.assertNotEqual(snapshot, store.inventory('42', rev))
        aws.reset_mock()
        aws.side_effect = [{'Contents': rows}, {}, {'Contents': rows}]
        allowed = Mock(side_effect=[True, False])
        store.remove('42', allowed)
        self.assertEqual(allowed.call_count, 2)
        self.assertEqual([c.args[1] for c in aws.call_args_list],
                         ['list-objects-v2', 'delete-objects', 'list-objects-v2'])

    @patch('delivery.aws')
    def test_pending_notice_is_never_a_route_and_changes_use_current_etag(self, aws):
        state = {}

        def kv(service, command, *args):
            self.assertEqual(service, 'cloudfront-keyvaluestore')
            if command == 'list-keys':
                return {'Items': [{'Key': k, 'Value': v} for k, v in state.items()]}
            if command == 'describe-key-value-store':
                return {'ETag': str(len(state))}
            self.assertEqual(args[args.index('--if-match') + 1], str(len(state)))
            key = args[args.index('--key') + 1]
            if command == 'put-key':
                state[key] = args[args.index('--value') + 1]
            else:
                self.assertEqual(command, 'delete-key')
                del state[key]

        aws.side_effect = kv
        store = Store.__new__(Store)
        store.kvs = ('--kvs-arn', 'fixture')
        rev = 'a'*40 + '-1-1'
        store.remember('42', 'live')
        self.assertEqual(store.routes(), {})
        store.switch('42', None, rev)
        self.assertEqual(store.routes(), {'42': rev})
        self.assertEqual(store.pending(), {'42': 'live'})
        with self.assertRaises(RuntimeError):
            store.switch('42', None, rev)
        store.remember('42', 'retired')
        store.switch('42', rev, None)
        self.assertEqual(state, {'notice-42': 'retired'})
        store.remember('42', None)
        self.assertEqual(state, {})


class CommentTests(unittest.TestCase):
    @patch('github_api.request')
    def test_create_update_and_retire_one_bot_comment(self, request):
        rows = [{'id': 7, 'user': {'type': 'User', 'login': 'other'}, 'body': MARKER + '\nold'}]

        def api(path, method='GET', body=None):
            if path.startswith('issues/42/comments?'):
                return rows
            if method == 'POST':
                assert body is not None
                self.assertEqual(path, 'issues/42/comments')
                rows.append({'id': 8, 'user': {'type': 'Bot', 'login': BOT}, **body})
            else:
                self.assertEqual(path, 'issues/comments/8')
                if method == 'PATCH':
                    assert body is not None
                    rows[1].update(body)
            return rows[1]

        request.side_effect = api
        gh = GitHub()
        gh.comment('42', 'retired', create=False)
        self.assertEqual(len(rows), 1)
        for text in ['first', 'second', 'second', 'retired']:
            gh.comment('42', text, create=text != 'retired')
            self.assertEqual(len(rows), 2)
            self.assertEqual(rows[1]['body'], MARKER + '\n' + text)
        self.assertEqual(rows[0]['body'], MARKER + '\nold')


class TriggerTests(unittest.TestCase):
    def dispatch(self, trigger, event, ref='refs/heads/main'):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / 'event.json'
            path.write_text(json.dumps(event))
            with patch.dict(os.environ, GITHUB_REF=ref, GITHUB_REPOSITORY=preview.REPO,
                            GITHUB_EVENT_NAME=trigger, GITHUB_EVENT_PATH=str(path)):
                preview.main()

    @patch('preview.GitHub')
    @patch('preview.Store')
    def test_retarget_signal_only_rechecks_eligibility_on_main(self, store, gh):
        workflows = Path(__file__).resolve().parents[1] / 'workflows'
        signal = (workflows / 'preview-signal.yml').read_text()
        publisher = (workflows / 'preview.yml').read_text()
        self.assertIn('  pull_request:\n', signal)
        self.assertNotIn('pull_request_target', signal + publisher)
        self.assertIn("github.event.workflow_run.event == 'pull_request'", publisher)
        self.assertIn('types: [closed, edited]', signal)
        self.assertNotIn('branches:', signal)
        self.assertIn('permissions: {}', signal)
        self.assertNotIn('uses:', signal)
        self.assertIn('workflows: [Site checks, Preview lifecycle]', publisher)
        run = {'path': '.github/workflows/preview-signal.yml', 'status': 'completed',
               'conclusion': 'success', 'event': 'pull_request', 'head_branch': 'feature',
               'head_repository': {'full_name': preview.REPO}, 'display_title': 'Recheck preview 42'}
        event = {'repository': {'full_name': preview.REPO}, 'action': 'completed', 'workflow_run': run}
        pr = {'state': 'open', 'number': 42, 'base': {'ref': 'main'},
              'head': {'repo': {'full_name': preview.REPO}, 'ref': 'feature'}}
        gh.return_value.pull.return_value = pr
        store.return_value.routes.return_value = {}
        store.return_value.pending.return_value = {}
        with self.assertRaises(RuntimeError):
            self.dispatch('workflow_run', event, ref='refs/heads/other')
        store.assert_not_called()
        self.dispatch('workflow_run', event)
        store.return_value.remove.assert_not_called()
        pr['base']['ref'] = 'other'
        for key, val in [('display_title', 'Recheck preview ../42'), ('path', 'wrong.yml'),
                         ('head_repository', {'full_name': 'fork/site'}), ('event', 'push'),
                         ('event', 'pull_request_target'), ('head_branch', 'unrelated'),
                         ('conclusion', 'skipped')]:
            with patch.dict(run, {key: val}):
                self.dispatch('workflow_run', event)
        with patch.dict(pr['head'], repo={'full_name': 'fork/site'}):
            self.dispatch('workflow_run', event)
        store.return_value.remove.assert_not_called()
        store.return_value.switch.assert_not_called()
        store.return_value.remember.assert_not_called()
        # A closed or retargeted PR can disappear from the list of linked PRs.
        # Removal is based on a fresh live check, never on that list.
        with patch.dict(run, pull_requests=[{'number': 43}]):
            self.dispatch('workflow_run', event)
        store.return_value.remove.assert_called_once_with('42', ANY)
        gh.return_value.artifact.assert_not_called()

    @patch('preview.GitHub')
    @patch('preview.Store')
    @patch('preview.sweep')
    def test_merge_reconciles_even_if_no_pr_signal_was_delivered(self, sweep, store, gh):
        run = {'path': preview.CI, 'status': 'completed', 'event': 'push',
               'head_branch': 'main', 'head_repository': {'full_name': preview.REPO}}
        event = {'repository': {'full_name': preview.REPO}, 'action': 'completed', 'workflow_run': run}
        for key, value in [('head_branch', 'other'), ('path', 'other.yml'),
                           ('head_repository', {'full_name': 'fork/site'})]:
            with patch.dict(run, {key: value}):
                self.dispatch('workflow_run', event)
        sweep.assert_not_called()
        self.dispatch('workflow_run', event)
        sweep.assert_called_once_with(gh.return_value, store.return_value)
        gh.return_value.artifact.assert_not_called()

    @patch('preview.GitHub')
    @patch('preview.Store')
    @patch('preview.sweep')
    def test_schedule_dispatch_uses_runner_identity(self, sweep, store, gh):
        self.dispatch('schedule', {'schedule': '37 5 * * *'})
        sweep.assert_called_once_with(gh.return_value, store.return_value)
        with self.assertRaises(RuntimeError):
            self.dispatch('schedule', {'repository': {'full_name': 'other/site'}})

    def test_retarget_runs_ci_without_letting_title_edits_displace_it(self):
        workflow = Path(__file__).resolve().parents[1] / 'workflows' / 'ci.yml'
        ci = workflow.read_text()
        self.assertIn('types: [opened, synchronize, reopened, edited]', ci)
        self.assertIn('github.event.changes.base.ref.from', ci)
        self.assertIn('Metadata edit only', ci)
        self.assertIn("format('Site checks for PR {0}', github.event.number)", ci)
        run = {'id': 20, 'workflow_id': 5, 'run_number': 2, 'run_attempt': 1,
               'path': preview.CI, 'event': 'pull_request', 'head_branch': 'feature',
               'head_sha': 'a'*40, 'head_repository': {'full_name': preview.REPO},
               'status': 'completed', 'conclusion': 'success', 'display_title': 'Site checks for PR 42',
               'pull_requests': [{'number': 42}]}
        edit = dict(run, id=21, run_number=3, display_title='Metadata edit only')
        with patch('github_api.request', return_value={'total_count': 2, 'workflow_runs': [edit, run]}):
            self.assertTrue(GitHub().latest(run))
            self.assertFalse(preview.internal(edit))
            edit['display_title'] = run['display_title']
            self.assertFalse(GitHub().latest(run))

    def test_same_commit_on_another_pr_cannot_claim_or_supersede_a_run(self):
        run = {'id': 20, 'workflow_id': 5, 'run_number': 2, 'run_attempt': 1,
               'path': preview.CI, 'event': 'pull_request', 'head_branch': 'feature',
               'head_sha': 'a'*40, 'head_repository': {'full_name': preview.REPO},
               'status': 'completed', 'conclusion': 'failure', 'display_title': 'Site checks for PR 42',
               'pull_requests': [{'number': 42}]}
        other = dict(run, id=21, run_number=3, pull_requests=[{'number': 43}],
                     display_title='Site checks for PR 43')
        gh = GitHub()
        pr = {'number': 42, 'head': {'sha': run['head_sha'], 'ref': 'feature',
                                    'repo': {'full_name': preview.REPO}}}
        with patch('github_api.pages', return_value=[dict(pr, number=43)]) as rows:
            self.assertIsNone(gh.candidate(dict(run, pull_requests=other['pull_requests'])))
            self.assertIsNone(gh.candidate(dict(run, pull_requests=[{'number': 42}, {'number': 43}])))
            self.assertIsNone(gh.candidate(dict(run, pull_requests=[])))
            rows.return_value = [pr, dict(pr, number=43)]
            self.assertIsNone(gh.candidate(dict(run, pull_requests=[])))
            rows.return_value = [pr]
            self.assertEqual(gh.candidate(dict(run, pull_requests=[])), '42')
            self.assertEqual(rows.call_args.kwargs['state'], 'all')
            self.assertEqual(gh.candidate(run), '42')
        with patch('github_api.request', return_value={'total_count': 2, 'workflow_runs': [other, run]}):
            self.assertTrue(gh.latest(run))
            other['display_title'] = run['display_title']
            with self.assertRaisesRegex(RuntimeError, 'Ambiguous'):
                gh.latest(run)
            with patch('github_api.pages', return_value=[pr, dict(pr, number=43)]):
                for associations in [[], [{'number': 42}, {'number': 43}]]:
                    other['pull_requests'] = associations
                    with self.assertRaisesRegex(RuntimeError, 'Ambiguous'):
                        gh.latest(run)


class LifecycleTests(unittest.TestCase):
    def setUp(self):
        host = patch.dict(os.environ, PREVIEW_HOST='dexample.cloudfront.net',
                          GITHUB_RUN_ID='99', GITHUB_RUN_ATTEMPT='1')
        host.start()
        self.addCleanup(host.stop)
        self.sha = 'a' * 40
        self.pr = {'number': 42, 'state': 'open', 'user': {'type': 'User'},
                   'head': {'repo': {'full_name': preview.REPO}, 'ref': 'feature', 'sha': self.sha},
                   'base': {'repo': {'full_name': preview.REPO}, 'ref': 'main'}}
        self.build = {'id': 10, 'run_attempt': 2, 'head_branch': 'feature', 'head_sha': self.sha,
                    'status': 'completed', 'conclusion': 'success', 'event': 'pull_request',
                    'display_title': 'Site checks for PR 42', 'pull_requests': [{'number': 42}],
                    'head_repository': {'full_name': preview.REPO}, 'path': '.github/workflows/ci.yml'}
        self.old = 'b' * 40 + '-9-1'
        self.store = Mock()
        self.store.inventory.return_value = 'd'*64
        self.store.routes.return_value = {'42': self.old}
        self.store.prefixes.return_value = set()
        self.notes = {}
        self.store.pending.return_value = self.notes

        def remember(pr, value):
            if value is None:
                self.notes.pop(pr, None)
            else:
                self.notes[pr] = value

        self.store.remember.side_effect = remember

        def switch(pr, expected, new):
            routes = self.store.routes.return_value
            self.assertEqual(routes.get(pr), expected)
            if new is None:
                routes.pop(pr)
            else:
                routes[pr] = new

        self.store.switch.side_effect = switch
        self.gh = Mock()
        self.gh.pull.return_value = self.pr
        self.gh.latest.return_value = True
        self.gh.artifact.return_value = {'index.html': b'hello'}

    def deploy(self):
        preview.publish(self.gh, self.store, '42', self.build)

    def test_fork_stale_bot_and_wrong_base_ignored(self):
        for obj, key, value in [(self.pr['head'], 'repo', None), (self.pr['head'], 'sha', 'c'*40),
                                (self.pr['base'], 'ref', 'other'), (self.pr['user'], 'type', 'Bot'),
                                (self.build, 'path', 'other'), (self.build, 'event', 'push'),
                                (self.build, 'pull_requests', [{'number': 43}]),
                                (self.build, 'display_title', 'Site checks for PR 43'),
                                (self.build, 'head_repository', {'full_name': 'fork/site'})]:
            original = obj[key]
            obj[key] = value
            self.deploy()
            obj[key] = original
        self.gh.latest.return_value = False
        self.deploy()
        self.store.put.assert_not_called()
        self.store.switch.assert_not_called()
        self.gh.artifact.assert_not_called()

    def test_failure_keeps_good_revision_and_names_both_commits(self):
        self.build['conclusion'] = 'failure'
        self.deploy()
        self.store.switch.assert_not_called()
        self.store.remove.assert_not_called()
        text = self.gh.comment.call_args.args[1]
        self.assertIn(self.sha[:8], text)
        self.assertIn(self.old[:8], text)

    def test_close_or_new_push_during_upload_cannot_promote(self):
        for changes in [{'state': 'closed'}, {'head': dict(self.pr['head'], sha='c'*40)}]:
            self.gh.pull.side_effect = [self.pr, dict(self.pr, **changes)]
            self.deploy()
        self.store.switch.assert_not_called()
        self.gh.comment.assert_not_called()

    def test_closed_cleaned_reopened_recreated(self):
        self.pr['state'] = 'closed'
        preview.retire(self.gh, self.store, '42')
        self.store.switch.assert_called_once_with('42', self.old, None)
        self.store.remove.assert_called_once_with('42', ANY)
        self.pr['state'] = 'open'
        self.store.routes.return_value = {}
        preview.retire(self.gh, self.store, '42')
        self.store.remove.assert_called_once_with('42', ANY)
        self.deploy()
        self.store.switch.assert_called_with('42', None, self.sha+'-99-1')
        self.assertIn('https://dexample.cloudfront.net/pr-42/', self.gh.comment.call_args.args[1])

    def test_failed_edge_check_rolls_back(self):
        self.store.verify.side_effect = [RuntimeError('unhealthy'), None]
        with self.assertRaises(RuntimeError):
            self.deploy()
        self.store.switch.assert_called_with('42', self.sha+'-99-1', self.old)
        self.store.remove.assert_not_called()
        self.assertIn(self.old[:8], self.gh.comment.call_args.args[1])

    def test_sweep_rechecks_orphan_prefixes_and_keeps_open(self):
        self.store.prefixes.return_value = {'42', '43'}
        self.gh.pull.side_effect = lambda pr: dict(self.pr, state='open' if pr == '42' else 'closed')
        preview.sweep(self.gh, self.store)
        self.store.remove.assert_called_once_with('43', ANY)
        self.store.switch.assert_not_called()

    def test_push_changes_content_at_same_link(self):
        self.deploy()
        self.store.switch.assert_called_once_with('42', self.old, self.sha + '-99-1')
        self.assertIn(self.sha[:12], self.gh.comment.call_args.args[1])
        self.assertIn(url('42'), self.gh.comment.call_args.args[1])

    @patch('delivery.aws')
    def test_rerun_after_partial_upload_or_rollback_uses_new_immutable_keys(self, aws):
        backend = Store.__new__(Store)
        backend.bucket = ('--bucket', 'fixture', '--expected-bucket-owner', 'fixture-owner')
        self.store.put.side_effect = backend.put
        self.gh.artifact.return_value['base.css'] = b'body{}'
        objects = {}

        def upload(service, command, *args):
            self.assertEqual((service, command), ('s3api', 'put-object'))
            self.assertEqual(args[args.index('--if-none-match') + 1], '*')
            key = args[args.index('--key') + 1]
            self.assertNotIn(key, objects)
            if key.endswith('-99-1/index.html'):
                raise RuntimeError('interruption')
            objects[key] = Path(args[args.index('--body') + 1]).read_bytes()
            return {'ChecksumSHA256': args[args.index('--checksum-sha256') + 1]}

        aws.side_effect = upload
        with self.assertRaisesRegex(RuntimeError, 'interruption'):
            self.deploy()
        self.assertEqual(self.store.routes()['42'], self.old)
        self.store.verify.side_effect = [RuntimeError('edge timeout'), None, None]
        with patch.dict(os.environ, GITHUB_RUN_ATTEMPT='2'), self.assertRaisesRegex(RuntimeError, 'edge timeout'):
            self.deploy()
        self.assertEqual(self.store.routes()['42'], self.old)
        with patch.dict(os.environ, GITHUB_RUN_ATTEMPT='3'):
            self.deploy()
        self.assertEqual(self.store.routes()['42'], self.sha + '-99-3')
        self.assertEqual(len({key.split('/')[2] for key in objects}), 3)

    @patch('delivery.time.sleep')
    @patch('delivery.http.client.HTTPSConnection')
    def test_stale_home_cannot_confirm_a_css_only_publication(self, client, sleep):
        self.deploy()
        stale = self.store.put.call_args.args[2]['index.html']
        self.pr['head']['sha'] = self.build['head_sha'] = 'd'*40
        self.gh.artifact.return_value['base.css'] = b'changed'
        response = client.return_value.getresponse.return_value
        response.status = 200
        response.read.side_effect = [stale] * 23
        response.getheader.side_effect = lambda name, _: {'X-Robots-Tag': 'noindex',
                                                          'Cache-Control': 'no-store'}[name]
        self.store.verify.side_effect = Store.verify
        with patch.dict(os.environ, GITHUB_RUN_ID='100'), self.assertRaisesRegex(RuntimeError, 'converge'):
            self.deploy()
        self.assertNotEqual(stale, self.store.put.call_args.args[2]['index.html'])
        self.assertEqual(self.store.routes()['42'], self.sha + '-99-1')

    def test_new_push_during_verification_reports_actual_live_commit(self):
        self.store.verify.side_effect = lambda *_: self.pr['head'].update(sha='c'*40)
        self.deploy()
        self.assertIn(self.sha[:12], self.gh.comment.call_args.args[1])
        self.assertEqual(self.store.routes()['42'], self.sha + '-99-1')

    def test_interruption_after_switch_restores_previous_route_before_announcing(self):
        self.store.verify.side_effect = [KeyboardInterrupt(), None]
        with self.assertRaises(KeyboardInterrupt):
            self.deploy()
        self.assertEqual(self.store.routes()['42'], self.sha + '-99-1')
        self.gh.comment.assert_not_called()
        preview.sweep(self.gh, self.store)
        self.assertEqual(self.store.routes()['42'], self.old)
        self.assertIn(self.old[:12], self.gh.comment.call_args.args[1])
        self.assertFalse(self.notes)

    def test_timed_out_switch_lands_after_first_recovery_read(self):
        remember = self.store.remember.side_effect
        switch = self.store.switch.side_effect
        proposed = self.sha + '-99-1'

        def late_commit(pr, value):
            if self.notes.get(pr, '').startswith('switch:'):
                self.store.routes.return_value[pr] = proposed
            remember(pr, value)

        def timeout(pr, expected, new):
            if new == proposed:
                raise TimeoutError('unknown result')
            switch(pr, expected, new)

        self.store.remember.side_effect = late_commit
        self.store.switch.side_effect = timeout
        with self.assertRaises(TimeoutError):
            self.deploy()
        self.assertEqual(self.store.routes(), {'42': self.old})
        self.store.verify.assert_called_with('42', None, expected_revision=self.old)
        self.assertIn(self.old[:12], self.gh.comment.call_args.args[1])
        self.assertFalse(self.notes)

    def test_head_change_while_writing_intent_does_not_promote(self):
        remember = self.store.remember.side_effect

        def push(pr, value):
            remember(pr, value)
            if value and value.startswith('switch:'):
                self.pr['head']['sha'] = 'c'*40

        self.store.remember.side_effect = push
        self.deploy()
        self.store.switch.assert_not_called()
        self.gh.comment.assert_not_called()
        self.assertEqual(self.store.routes(), {'42': self.old})
        self.assertFalse(self.notes)

    def test_next_failed_build_cannot_adopt_an_unverified_first_publication(self):
        self.store.routes.return_value = {}
        self.store.verify.side_effect = [KeyboardInterrupt(), None]
        with self.assertRaises(KeyboardInterrupt):
            self.deploy()
        self.build['conclusion'] = 'failure'
        self.deploy()
        self.assertFalse(self.store.routes())
        self.store.verify.assert_called_with('42', None)
        self.assertNotIn('Open preview', self.gh.comment.call_args.args[1])

    def test_failed_retirement_probe_is_repeated_before_deleting_or_reporting(self):
        self.pr['state'] = 'closed'
        self.store.verify.side_effect = [RuntimeError('edge'), RuntimeError('edge'), None]
        with self.assertRaises(RuntimeError):
            preview.retire(self.gh, self.store, '42')
        self.assertFalse(self.store.routes())
        with self.assertRaises(RuntimeError):
            preview.sweep(self.gh, self.store)
        self.store.remove.assert_not_called()
        self.gh.comment.assert_not_called()
        preview.sweep(self.gh, self.store)
        self.assertEqual(self.store.verify.call_count, 3)
        self.store.remove.assert_called_once_with('42', ANY)
        self.assertFalse(self.notes)

    def test_retirement_retries_comment_even_after_all_objects_are_gone(self):
        self.pr['state'] = 'closed'
        self.gh.comment.side_effect = [RuntimeError('GitHub unavailable'), None]
        with self.assertRaises(RuntimeError):
            preview.retire(self.gh, self.store, '42')
        self.assertFalse(self.store.routes())
        self.store.remove.assert_called_once_with('42', ANY)
        preview.sweep(self.gh, self.store)
        self.assertEqual(self.gh.comment.call_count, 2)
        self.gh.comment.assert_called_with('42', 'Preview retired.', create=False)
        self.assertFalse(self.notes)

    def test_sweep_repairs_publication_and_failure_notices_without_redeploying(self):
        for result in ['success', 'failure']:
            self.build['conclusion'] = result
            self.gh.comment.side_effect = [RuntimeError('GitHub unavailable'), None]
            with self.assertRaises(RuntimeError):
                self.deploy()
            expected = self.gh.comment.call_args
            self.store.switch.reset_mock()
            preview.sweep(self.gh, self.store)
            self.store.switch.assert_not_called()
            self.assertEqual(self.gh.comment.call_args_list[-2:], [expected, expected])
            self.assertFalse(self.notes)

    def test_publisher_retry_only_repairs_verified_comment_even_after_artifact_expiry(self):
        self.gh.comment.side_effect = [RuntimeError('GitHub unavailable'), None]
        with self.assertRaises(RuntimeError):
            self.deploy()
        active = self.store.routes()['42']
        expected = self.gh.comment.call_args
        self.gh.artifact.side_effect = RuntimeError('expired')
        with patch.dict(os.environ, GITHUB_RUN_ATTEMPT='2'):
            self.deploy()
        self.gh.artifact.assert_called_once()
        self.store.put.assert_called_once()
        self.store.switch.assert_called_once()
        self.store.verify.assert_called_with('42', None, expected_revision=active)
        self.assertEqual(self.gh.comment.call_args_list, [expected, expected])
        self.assertFalse(self.notes)

    def test_distinct_publisher_run_with_same_sha_still_builds(self):
        self.deploy()
        with patch.dict(os.environ, GITHUB_RUN_ID='100'):
            self.deploy()
        self.assertEqual(self.gh.artifact.call_count, 2)
        self.assertEqual(self.store.routes()['42'], self.sha + '-100-1')

    def test_deferred_rollback_reports_failure_for_first_or_replacement_build(self):
        for initial in [self.old, None]:
            with self.subTest(initial=initial):
                self.store.routes.return_value = {'42': initial} if initial else {}
                self.store.verify.side_effect = [RuntimeError('rollout'), RuntimeError('rollback'), None, None]
                self.gh.comment.reset_mock()
                self.gh.comment.side_effect = [RuntimeError('GitHub unavailable'), None]
                with self.assertRaisesRegex(RuntimeError, 'rollback'):
                    self.deploy()
                self.gh.comment.assert_not_called()
                self.assertEqual(self.store.routes().get('42'), initial)
                with self.assertRaises(RuntimeError):
                    preview.sweep(self.gh, self.store)
                self.assertIn('42', self.notes)
                preview.sweep(self.gh, self.store)
                self.assertEqual(self.gh.comment.call_count, 2)
                self.assertEqual(*self.gh.comment.call_args_list)
                text = self.gh.comment.call_args.args[1]
                self.assertIn('Preview deployment failed', text)
                self.assertIn(self.sha[:12], text)
                self.assertIn('/actions/runs/10)', text)
                self.assertIn(initial[:12] if initial else 'No preview is live.', text)
                self.assertFalse(self.notes)

    def test_reopened_pr_does_not_replay_retired_status(self):
        self.notes['42'] = 'retired'
        preview.sweep(self.gh, self.store)
        self.assertIn(self.old[:12], self.gh.comment.call_args.args[1])
        self.store.remove.assert_not_called()
        self.assertFalse(self.notes)

    def test_interrupted_retire_restores_only_the_verified_predecessor(self):
        self.store.verify.side_effect = [KeyboardInterrupt(), None]
        with self.assertRaises(KeyboardInterrupt):
            self.deploy()
        self.pr['state'] = 'closed'
        with patch.object(self.store, 'switch', side_effect=KeyboardInterrupt()), self.assertRaises(KeyboardInterrupt):
            preview.retire(self.gh, self.store, '42')
        self.pr['state'] = 'open'
        preview.sweep(self.gh, self.store)
        self.assertEqual(self.store.routes(), {'42': self.old})
        self.store.verify.assert_called_with('42', None, expected_revision=self.old)
        self.assertIn(self.old[:12], self.gh.comment.call_args.args[1])
        self.assertNotIn(self.sha[:12], self.gh.comment.call_args.args[1])

    def test_interrupted_first_rollout_is_not_a_retirement_fallback(self):
        self.store.routes.return_value = {}
        self.store.verify.side_effect = [KeyboardInterrupt(), None]
        with self.assertRaises(KeyboardInterrupt):
            self.deploy()
        self.pr['state'] = 'closed'
        with patch.object(self.store, 'switch', side_effect=KeyboardInterrupt()), self.assertRaises(KeyboardInterrupt):
            preview.retire(self.gh, self.store, '42')
        self.pr['state'] = 'open'
        preview.sweep(self.gh, self.store)
        self.assertFalse(self.store.routes())
        self.gh.comment.assert_called_with('42', 'No preview is live.', create=False)

    def test_reopen_before_deletion_restores_good_preview_even_if_new_build_fails(self):
        self.pr['state'] = 'closed'
        self.store.verify.side_effect = lambda *args, **kwargs: self.pr.update(state='open')
        preview.retire(self.gh, self.store, '42')
        self.assertEqual(self.store.routes(), {'42': self.old})
        self.store.verify.assert_called_with('42', None, expected_revision=self.old)
        self.assertIn(self.old[:12], self.gh.comment.call_args.args[1])
        self.store.remove.assert_not_called()
        self.assertFalse(self.notes)
        self.build['conclusion'] = 'failure'
        self.deploy()
        self.assertIn(self.old[:12], self.gh.comment.call_args.args[1])
        self.assertIn('Checks did not pass', self.gh.comment.call_args.args[1])

    def test_retirement_retry_keeps_verified_fallback_until_deletion_starts(self):
        self.pr['state'] = 'closed'
        self.store.verify.side_effect = [RuntimeError('edge'), KeyboardInterrupt(), None]
        with self.assertRaises(RuntimeError):
            preview.retire(self.gh, self.store, '42')
        with self.assertRaises(KeyboardInterrupt):
            preview.retire(self.gh, self.store, '42')
        self.assertFalse(self.store.routes())
        self.pr['state'] = 'open'
        preview.sweep(self.gh, self.store)
        self.assertEqual(self.store.routes(), {'42': self.old})
        self.store.verify.assert_called_with('42', None, expected_revision=self.old)
        self.store.remove.assert_not_called()

    def test_interruption_before_first_delete_preserves_fallback_for_failed_reopen(self):
        self.pr['state'] = 'closed'
        self.store.remove.side_effect = KeyboardInterrupt()
        with self.assertRaises(KeyboardInterrupt):
            preview.retire(self.gh, self.store, '42')
        self.assertFalse(self.store.routes())
        self.pr['state'] = 'open'
        self.build['conclusion'] = 'failure'
        self.deploy()
        self.assertEqual(self.store.routes(), {'42': self.old})
        self.store.verify.assert_called_with('42', None, expected_revision=self.old)
        self.assertIn(self.old[:12], self.gh.comment.call_args.args[1])

    def test_reopen_while_listing_objects_prevents_first_delete(self):
        self.pr['state'] = 'closed'

        def listed(pr, allowed):
            self.pr.update(state='open')
            self.assertFalse(allowed([{'Key': f'pr/42/{self.old}/index.html'}]))
            return False

        self.store.remove.side_effect = listed
        preview.retire(self.gh, self.store, '42')
        self.assertEqual(self.store.routes(), {'42': self.old})
        self.assertIn(self.old[:12], self.gh.comment.call_args.args[1])

    def test_delete_with_unknown_outcome_cannot_restore_at_risk_revision(self):
        self.pr['state'] = 'closed'

        def timeout(pr, allowed):
            self.assertTrue(allowed([{'Key': f'pr/42/{self.old}/base.css'}]))
            raise TimeoutError('delete may still be in flight')

        self.store.remove.side_effect = timeout
        with self.assertRaises(TimeoutError):
            preview.retire(self.gh, self.store, '42')
        self.pr['state'] = 'open'
        # An unchanged inventory is not evidence that a delete has settled.
        self.build['conclusion'] = 'failure'
        self.deploy()
        self.assertFalse(self.store.routes())
        self.assertNotIn('Open preview', self.gh.comment.call_args.args[1])
        self.assertFalse(self.notes)

    def test_reopen_before_sending_fenced_delete_keeps_intact_fallback(self):
        self.pr['state'] = 'closed'
        remember = self.store.remember.side_effect

        def reopen(pr, notice):
            remember(pr, notice)
            if notice == 'retired':
                self.pr.update(state='open')

        def stop(pr, allowed):
            self.assertFalse(allowed([{'Key': f'pr/42/{self.old}/index.html'}]))
            return False

        self.store.remember.side_effect = reopen
        self.store.remove.side_effect = stop
        preview.retire(self.gh, self.store, '42')
        self.assertEqual(self.store.routes(), {'42': self.old})
        self.store.verify.assert_called_with('42', None, expected_revision=self.old)

    def test_late_promotion_then_interrupted_retirement_and_reopen(self):
        proposed = self.sha + '-99-1'
        remember = self.store.remember.side_effect

        def late_promotion(pr, value):
            if self.notes.get(pr, '').startswith('switch:'):
                self.store.routes.return_value[pr] = proposed
            remember(pr, value)

        self.store.remember.side_effect = late_promotion
        for predecessor in (self.old, None):
            with self.subTest(predecessor=predecessor):
                self.store.routes.return_value = {'42': predecessor} if predecessor else {}
                self.notes['42'] = f'switch:{proposed}:{predecessor or ""}:10'
                self.pr['state'] = 'closed'
                with patch.object(self.store, 'switch', side_effect=KeyboardInterrupt()), self.assertRaises(KeyboardInterrupt):
                    preview.retire(self.gh, self.store, '42')
                self.assertEqual(self.store.routes(), {'42': proposed})
                self.pr['state'] = 'open'
                preview.sweep(self.gh, self.store)
                self.assertEqual(self.store.routes().get('42'), predecessor)
                self.assertNotIn(self.sha[:12], self.gh.comment.call_args.args[1])
                self.assertFalse(self.notes)

    def test_reopen_rechecks_pointer_after_a_timed_out_route_removal(self):
        self.pr['state'] = 'closed'
        with patch.object(self.store, 'switch', side_effect=TimeoutError()), self.assertRaises(TimeoutError):
            preview.retire(self.gh, self.store, '42')
        remember = self.store.remember.side_effect

        def late_remove(pr, value):
            if self.notes.get(pr, '').startswith('retire:'):
                self.store.routes.return_value.pop(pr, None)
            remember(pr, value)

        self.store.remember.side_effect = late_remove
        self.pr['state'] = 'open'
        preview.sweep(self.gh, self.store)
        self.assertEqual(self.store.routes(), {'42': self.old})
        self.store.verify.assert_called_with('42', None, expected_revision=self.old)

    def test_github_read_failure_before_delete_preserves_verified_fallback(self):
        self.pr['state'] = 'closed'
        self.gh.pull.side_effect = [self.pr, self.pr, self.pr, RuntimeError('outage')]

        def before_send(pr, allowed):
            allowed([{'Key': f'pr/42/{self.old}/index.html'}])
            self.fail('Delete should not be authorized')

        self.store.remove.side_effect = before_send
        with self.assertRaisesRegex(RuntimeError, 'outage'):
            preview.retire(self.gh, self.store, '42')
        self.gh.pull.side_effect = None
        self.pr['state'] = 'open'
        preview.sweep(self.gh, self.store)
        self.assertEqual(self.store.routes(), {'42': self.old})
        self.store.verify.assert_called_with('42', None, expected_revision=self.old)

    def test_reopen_during_deletion_never_restores_partially_removed_content(self):
        for interrupted in [False, True]:
            self.pr['state'] = 'closed'
            self.store.routes.return_value = {'42': self.old}
            self.gh.comment.reset_mock()

            self.store.inventory.return_value = 'd'*64

            def removing(pr, allowed):
                self.assertTrue(allowed([{'Key': f'pr/42/{self.old}/index.html'}]))
                self.store.inventory.return_value = 'e'*64
                self.pr.update(state='open')
                if interrupted:
                    raise RuntimeError('partial delete')

            self.store.remove.side_effect = removing
            if interrupted:
                with self.assertRaises(RuntimeError):
                    preview.retire(self.gh, self.store, '42')
                preview.sweep(self.gh, self.store)
            else:
                preview.retire(self.gh, self.store, '42')
            self.assertFalse(self.store.routes())
            self.gh.comment.assert_called_once_with('42', 'No preview is live.', create=False)
            self.assertFalse(self.notes)

    def test_retarget_away_removes_preview_and_back_to_main_publishes(self):
        self.pr['base']['ref'] = 'other'
        preview.retire(self.gh, self.store, '42')
        self.assertFalse(self.store.routes())
        self.pr['base']['ref'] = 'main'
        self.deploy()
        self.assertEqual(self.store.routes()['42'], self.sha + '-99-1')

    def test_new_status_supersedes_failed_comment_and_close_during_verify_retires(self):
        self.build['conclusion'] = 'failure'
        self.gh.comment.side_effect = [RuntimeError('GitHub unavailable'), None, None]
        with self.assertRaises(RuntimeError):
            self.deploy()
        self.build['conclusion'] = 'success'
        self.deploy()
        preview.sweep(self.gh, self.store)
        self.assertNotIn('did not pass', self.gh.comment.call_args.args[1])
        self.assertFalse(self.notes)
        self.store.verify.side_effect = lambda *_: self.pr.update(state='closed')
        with patch.dict(os.environ, GITHUB_RUN_ID='101'):
            self.deploy()
        self.assertFalse(self.store.routes())
        self.gh.comment.assert_called_with('42', 'Preview retired.', create=False)


if __name__ == '__main__':
    unittest.main()
