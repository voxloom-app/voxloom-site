"""Offline checks for the production HTTP and storage boundaries."""
import base64
import hashlib
import json
import os
from pathlib import Path
import unittest
from unittest.mock import Mock, patch

import publish as p


class LiveChecks(unittest.TestCase):
    @patch.object(p.http.client, 'HTTPSConnection')
    def test_exact_bytes_also_need_browser_mime_and_indexing_policy(self, client):
        names = ['index.html', 'base.css', 'home.css', 'language-preference.js', 'get-mac.html']
        files = {k: k.encode() for k in names}
        conn = client.return_value
        headers = {k: {'Content-Type': p.metadata(k)[0]} for k in files}
        headers['get-mac.html']['X-Robots-Tag'] = 'noindex, nofollow, noarchive'

        def fetch():
            method, path = conn.request.call_args.args
            self.assertEqual(method, 'GET')
            key = path[1:] or 'index.html'
            response = Mock(status=200)
            response.read.return_value = files[key]
            response.getheader.side_effect = headers[key].get
            return response

        conn.getresponse.side_effect = fetch
        self.assertTrue(p.probe(files))
        for key, header, value in [
                ('language-preference.js', 'Content-Type', 'text/plain'),
                ('base.css', 'Content-Type', ''),
                ('home.css', 'X-Robots-Tag', 'noindex'),
                ('get-mac.html', 'X-Robots-Tag', ''),
                ('get-mac.html', 'X-Robots-Tag', 'not-noindex')]:
            with self.subTest(key=key, value=value), patch.dict(headers[key], {header: value}):
                self.assertFalse(p.probe(files))
        self.assertEqual(conn.close.call_count, conn.request.call_count)

    @patch.object(p.time, 'sleep')
    @patch.object(p, 'probe', side_effect=[True, True, TimeoutError, True, True, True])
    def test_verification_needs_consecutive_samples(self, probe, sleep):
        p.verify({})
        self.assertEqual(probe.call_count, 6)


REV = 'a' * 40 + '-9-1'
PREFIX = 'web/' + 'b' * 40 + '/releases/'
CONFIG = {'PRODUCTION_BUCKET': 'example-site', 'PRODUCTION_PREFIX': PREFIX,
          'PRODUCTION_ROUTES': 'arn:aws:cloudfront::' + '1' * 12 + ':key-value-store/' + 'a' * 36}


@patch.dict(os.environ, CONFIG)
class Storage(unittest.TestCase):
    @patch.object(p, 'aws')
    def test_conditional_staging_and_readback_before_index(self, aws):
        files = {'index.html': b'page', 'home.css': b'css'}
        staged = []

        def command(service, action, *args):
            def arg(name):
                return args[args.index(name) + 1]

            self.assertEqual(service, 's3api')
            key = arg('--key')
            name = key.rsplit('/', 1)[-1]
            self.assertEqual(key, PREFIX + REV + '/' + name)
            self.assertEqual(arg('--expected-bucket-owner'), '1' * 12)
            checksum = base64.b64encode(hashlib.sha256(files[name]).digest()).decode()
            mime, cache = p.metadata(name)
            if action == 'put-object':
                self.assertEqual(arg('--if-none-match'), '*')
                self.assertEqual(Path(arg('--body')).read_bytes(), files[name])
                self.assertEqual(arg('--checksum-sha256'), checksum)
                self.assertEqual(arg('--content-type'), mime)
                self.assertEqual(arg('--cache-control'), cache)
                return {'ChecksumSHA256': checksum}
            self.assertEqual(action, 'head-object')
            self.assertEqual(arg('--checksum-mode'), 'ENABLED')
            staged.append(name)
            return dict(ChecksumSHA256=checksum, ContentType=mime, CacheControl=cache,
                        ContentLength=len(files[name]))

        aws.side_effect = command
        p.Store().stage(REV, files)
        self.assertEqual(staged, ['home.css', 'index.html'])
        aws.reset_mock()
        aws.side_effect = [dict(ChecksumSHA256='wrong'), dict(ChecksumSHA256='wrong')]
        with self.assertRaises(RuntimeError):
            p.Store().stage(REV, files)
        self.assertEqual(aws.call_count, 2)

    @patch.object(p, 'aws')
    def test_route_read_rejects_mixed_versions(self, aws):
        aws.side_effect = [{'ETag': 'old'}, {'Value': '{"live":"origin"}'}, {'ETag': 'other'}]
        with self.assertRaises(RuntimeError):
            p.Store().read()

    @patch.object(p, 'aws')
    def test_route_write_is_conditional(self, aws):
        aws.return_value = {'ETag': 'new'}
        state = {'live': REV, 'previous': 'origin'}
        self.assertEqual(p.Store().change('old', state), 'new')
        args = aws.call_args.args
        self.assertEqual(args[:2], ('cloudfront-keyvaluestore', 'put-key'))
        self.assertEqual(args[args.index('--key') + 1], 'release')
        self.assertEqual(args[args.index('--if-match') + 1], 'old')
        self.assertEqual(json.loads(args[args.index('--value') + 1]), state)
