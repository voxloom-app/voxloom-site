import io
import os
import stat
import unittest
import zipfile
from unittest.mock import Mock, patch

import preview
from delivery import Store, bundle, revision, mounted, url
from github_api import GitHub, MARKER, BOT


def archive(entries):
    data = io.BytesIO()
    with zipfile.ZipFile(data, 'w') as z:
        for path, content in entries:
            z.writestr(path, content)
    return data.getvalue()


class ArtifactTests(unittest.TestCase):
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
        self.assertEqual(bundle(archive(good), names), dict(good))
        link = zipfile.ZipInfo('index.html')
        link.external_attr = (stat.S_IFLNK | 0o777) << 16
        for bad in [good[:1], good + [('../x', b'bad')], good + [('.env', b'bad')],
                    [(link, b'target'), good[1]], [good[0], ('fr/index.html', b'')]]:
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                bundle(archive(bad), names)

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


class LifecycleTests(unittest.TestCase):
    def setUp(self):
        host = patch.dict(os.environ, PREVIEW_HOST='dexample.cloudfront.net')
        host.start()
        self.addCleanup(host.stop)
        self.sha = 'a' * 40
        self.pr = {'number': 42, 'state': 'open', 'user': {'type': 'User'},
                   'head': {'repo': {'full_name': preview.REPO}, 'ref': 'feature', 'sha': self.sha},
                   'base': {'repo': {'full_name': preview.REPO}, 'ref': 'main'}}
        self.build = {'id': 10, 'run_attempt': 2, 'head_branch': 'feature', 'head_sha': self.sha,
                    'status': 'completed', 'conclusion': 'success', 'event': 'pull_request',
                    'head_repository': {'full_name': preview.REPO}, 'path': '.github/workflows/ci.yml'}
        self.old = 'b' * 40 + '-9-1'
        self.store = Mock()
        self.store.routes.return_value = {'42': self.old}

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
        self.store.remove.assert_called_once_with('42')
        self.pr['state'] = 'open'
        self.store.routes.return_value = {}
        preview.retire(self.gh, self.store, '42')
        self.store.remove.assert_called_once_with('42')
        self.deploy()
        self.store.switch.assert_called_with('42', None, self.sha+'-10-2')
        self.assertIn('https://dexample.cloudfront.net/pr-42/', self.gh.comment.call_args.args[1])

    def test_failed_edge_check_rolls_back(self):
        self.store.verify.side_effect = RuntimeError('unhealthy')
        with self.assertRaises(RuntimeError):
            self.deploy()
        self.store.switch.assert_called_with('42', self.sha+'-10-2', self.old)
        self.store.remove.assert_not_called()
        self.assertIn(self.old[:8], self.gh.comment.call_args.args[1])

    def test_sweep_rechecks_orphan_prefixes_and_keeps_open(self):
        self.store.prefixes.return_value = {'42', '43'}
        self.gh.pull.side_effect = lambda pr: dict(self.pr, state='open' if pr == '42' else 'closed')
        preview.sweep(self.gh, self.store)
        self.store.remove.assert_called_once_with('43')
        self.store.switch.assert_not_called()

    def test_push_changes_content_at_same_link(self):
        self.deploy()
        self.store.switch.assert_called_once_with('42', self.old, self.sha + '-10-2')
        self.assertIn(self.sha[:12], self.gh.comment.call_args.args[1])
        self.assertIn(url('42'), self.gh.comment.call_args.args[1])


if __name__ == '__main__':
    unittest.main()
