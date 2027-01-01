"""Static data only. Never extract, import or execute PR content."""
import base64
from concurrent.futures import ThreadPoolExecutor
import hashlib
import http.client
import io
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import tempfile
import time
import zipfile
import zlib
from urllib.parse import urlsplit

LIMIT = 16 * 1024 * 1024
MANIFEST = 'preview-files.json'
# Only the names may vary with the PR. The public path policy belongs to main.
PUBLIC_PATH = re.compile(
    r'(?:[a-z]{2}(?:-[a-z]{2,4})?/)?[A-Za-z0-9_-]+\.html'
    r'|(?:assets/)?[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*\.(?:css|js|svg|png|ico)'
    r'|robots\.txt|sitemap\.xml|manifest\.webmanifest')
MIME = {'css': 'text/css', 'html': 'text/html', 'js': 'text/javascript',
        'ico': 'image/x-icon', 'svg': 'image/svg+xml', 'png': 'image/png',
        'txt': 'text/plain', 'xml': 'application/xml', 'webmanifest': 'application/manifest+json'}


def number(value):
    if not re.fullmatch(r'[1-9][0-9]{0,9}', value):
        raise ValueError('Invalid pull request number')
    return value


def revision(value):
    if not re.fullmatch(r'[a-f0-9]{40}-[1-9][0-9]*-[1-9][0-9]*', value):
        raise ValueError('Invalid preview revision')
    return value


def marker(rev):
    # Even a CSS-only change must produce distinguishable home page bytes.
    return f'\n<!-- preview:{revision(rev)} -->\n'.encode('ascii')


def url(pr):
    host = os.environ['PREVIEW_HOST']
    if not re.fullmatch(r'd[a-z0-9]+\.cloudfront\.net', host):
        raise ValueError('Invalid preview host')
    return f'https://{host}/pr-{number(pr)}/'


def mounted(pr, files):
    """Keep root-relative site links in this PR, without changing canonical URLs."""
    prefix = f'/pr-{number(pr)}/'.encode('ascii')
    root = re.compile(rb'''(\s(?:href|src)\s*=\s*["'])/(?!/)''', re.IGNORECASE)
    return {name: root.sub(lambda match: match[1] + prefix, data)
            if name.endswith('.html') else data for name, data in files.items()}


def read_entry(archive, stream, item):
    # Let ZipFile validate the local header and filename. Read the payload
    # from the same seekable buffer, without ZipExtFile's implicit truncation
    # to a possibly incorrect declared size or an unbounded decoder flush.
    with archive.open(item):
        data = stream.read(item.compress_size)
    if len(data) != item.compress_size:
        raise ValueError('Truncated ZIP entry')
    if item.compress_type == zipfile.ZIP_DEFLATED:
        decoder = zlib.decompressobj(-zlib.MAX_WBITS)
        data = decoder.decompress(data, item.file_size + 1)
        if not decoder.eof or decoder.unused_data or decoder.unconsumed_tail:
            raise ValueError('Invalid or oversized ZIP stream')
    if len(data) != item.file_size or zlib.crc32(data) != item.CRC:
        raise ValueError('ZIP size or checksum mismatch')
    return data


def bundle(raw):
    if len(raw) > LIMIT:
        raise ValueError('Invalid artifact size')
    stream = io.BytesIO(raw)
    with zipfile.ZipFile(stream) as archive:
        entries = archive.infolist()
        paths = set(archive.namelist())
        if (not 2 <= len(entries) <= 401 or len(entries) != len(paths)
                or not {'index.html', MANIFEST} <= paths
                or archive.getinfo(MANIFEST).file_size > 65536
                or sum(item.compress_size for item in entries) > len(raw)
                or sum(item.file_size for item in entries) > LIMIT):
            raise ValueError('Unexpected preview contents')
        files = {}
        for item in entries:
            name = item.filename
            if (name != item.orig_filename or len(name) > 160
                    or (name != MANIFEST and not PUBLIC_PATH.fullmatch(name))
                    or stat.S_IFMT(item.external_attr >> 16) not in (0, stat.S_IFREG)
                    or item.compress_type not in (zipfile.ZIP_DEFLATED, zipfile.ZIP_STORED)
                    or item.flag_bits & 1 or not 0 < item.file_size <= 5 * 1024 * 1024):
                raise ValueError('Unsafe preview entry')
            files[name] = read_entry(archive, stream, item)
        # The head manifest detects missing/extra files; it never grants access.
        names = json.loads(files.pop(MANIFEST))
        if (not isinstance(names, list) or len(names) != len(files)
                or not all(isinstance(name, str) for name in names) or set(names) != set(files)):
            raise ValueError('Preview manifest mismatch')
        return files


def aws(service, command, *args):
    result = subprocess.run(['aws', service, command, *args, '--output', 'json', '--no-cli-pager'],
                            capture_output=True, timeout=60)
    if result.returncode:
        raise RuntimeError(f'Preview {command} failed')
    return json.loads(result.stdout or b'{}')


class Store:
    def __init__(self):
        bucket, kvs = os.environ['PREVIEW_BUCKET'], os.environ['PREVIEW_ROUTES']
        if not re.fullmatch(r'voxloom-site-pr-previews-[a-z0-9-]+-objects-[a-z0-9]+', bucket):
            raise ValueError('Not a preview bucket')
        match = re.fullmatch(r'arn:aws:cloudfront::([0-9]{12}):key-value-store/[a-f0-9-]{36}', kvs)
        if not match:
            raise ValueError('Invalid preview store')
        self.bucket = ('--bucket', bucket, '--expected-bucket-owner', match[1])
        self.kvs = ('--kvs-arn', kvs)

    def _entries(self, prefix):
        data = aws('cloudfront-keyvaluestore', 'list-keys', *self.kvs)
        return {number(item['Key'].removeprefix(prefix)): item['Value']
                for item in data.get('Items', []) if item['Key'].startswith(prefix)}

    def routes(self):
        return {pr: revision(value) for pr, value in self._entries('pr-').items()}

    def pending(self):
        # The edge only reads pr-N. A pending status survives object deletion.
        return self._entries('notice-')

    def remember(self, pr, value):
        # Status writes are serialized alongside route updates by the workflow.
        self._change('notice-', pr, self.pending().get(pr), value)

    def switch(self, pr, expected, new):
        self._change('pr-', pr, expected, revision(new) if new is not None else None)

    def _change(self, prefix, pr, expected, new):
        tag = aws('cloudfront-keyvaluestore', 'describe-key-value-store', *self.kvs)['ETag']
        if self._entries(prefix).get(pr) != expected:
            raise RuntimeError('Preview changed while publishing')
        if expected == new:
            return
        args = (*self.kvs, '--if-match', tag, '--key', prefix + number(pr))
        if new is None:
            aws('cloudfront-keyvaluestore', 'delete-key', *args)
        else:
            aws('cloudfront-keyvaluestore', 'put-key', *args, '--value', new)
        if self._entries(prefix).get(pr) != new:
            raise RuntimeError('Preview pointer did not match')

    def put(self, pr, rev, files):
        prefix = f'pr/{number(pr)}/{revision(rev)}/'

        def upload(name):
            data = files[name]
            mime = MIME[name.rsplit('.', 1)[-1]]
            checksum = base64.b64encode(hashlib.sha256(data).digest()).decode('ascii')
            with tempfile.NamedTemporaryFile() as temp:
                temp.write(data)
                temp.flush()
                result = aws('s3api', 'put-object', *self.bucket, '--key', prefix + name,
                             '--body', temp.name, '--content-type', mime, '--if-none-match', '*',
                             '--cache-control', 'no-store', '--checksum-sha256', checksum)
                if result.get('ChecksumSHA256') != checksum:
                    raise RuntimeError('Preview checksum mismatch')

        with ThreadPoolExecutor(max_workers=5) as pool:
            list(pool.map(upload, [n for n in files if n != 'index.html']))
        upload('index.html')

    def prefixes(self):
        data = aws('s3api', 'list-objects-v2', *self.bucket, '--prefix', 'pr/', '--delimiter', '/')
        return {number(row['Prefix'].split('/')[1]) for row in data.get('CommonPrefixes', [])}

    def inventory(self, pr, rev):
        # An immutable revision fits in one page. Compare the whole inventory,
        # not just index.html, before restoring after an interrupted deletion.
        prefix = f'pr/{number(pr)}/{revision(rev)}/'
        page = aws('s3api', 'list-objects-v2', *self.bucket, '--prefix', prefix,
                   '--no-paginate', '--max-keys', '500')
        rows = sorted((v['Key'], v['Size'], v['ETag']) for v in page.get('Contents', []))
        if page.get('IsTruncated') or not all(key.startswith(prefix) for key, _, _ in rows):
            raise RuntimeError('Invalid preview inventory')
        if not any(key == prefix + 'index.html' for key, _, _ in rows):
            return ''
        return hashlib.sha256(json.dumps(rows).encode()).hexdigest()

    def remove(self, pr, allowed):
        prefix = f'pr/{number(pr)}/'
        while True:
            page = aws('s3api', 'list-objects-v2', *self.bucket, '--prefix', prefix,
                       '--no-paginate', '--max-keys', '500')
            objects = [{'Key': item['Key']} for item in page.get('Contents', [])]
            if not objects:
                return True
            if any(not item['Key'].startswith(prefix) for item in objects):
                raise RuntimeError('Wrong preview prefix')
            with tempfile.TemporaryDirectory() as folder:
                path = Path(folder) / 'batch.json'
                path.write_text(json.dumps({'Objects': objects, 'Quiet': True}))
                if not allowed(objects):
                    return False
                result = aws('s3api', 'delete-objects', *self.bucket, '--delete', path.as_uri())
                if result.get('Errors'):
                    raise RuntimeError('Preview cleanup incomplete')

    @staticmethod
    def verify(pr, home, samples=None, *, expected_revision=None):
        # No redirects, authentication, cookies or JavaScript in the public probe.
        target = urlsplit(url(pr))

        def matches(path, content):
            client = http.client.HTTPSConnection(target.netloc, timeout=5)
            try:
                client.request('GET', target.path + path)
                response = client.getresponse()
                if ('noindex' in response.getheader('X-Robots-Tag', '').lower()
                        and 'no-store' in response.getheader('Cache-Control', '').lower()):
                    if expected_revision is not None:
                        # A repair job no longer has the original build artifact.
                        body = response.read(LIMIT + 1)
                        return (response.status == 200 and len(body) <= LIMIT
                                and body.endswith(marker(expected_revision)))
                    if content is None:
                        return response.status == 404
                    return response.status == 200 and response.read(len(content) + 1) == content
            except (OSError, http.client.HTTPException):
                pass
            finally:
                client.close()
            return False

        consecutive = 0
        for _ in range(20):
            matched = matches('', home) and all(matches(k, v) for k, v in (samples or {}).items())
            # Different edge workers can see the new route at different times.
            consecutive = consecutive + 1 if matched else 0
            if consecutive == 3:
                return
            time.sleep(3)
        raise RuntimeError('Preview edge did not converge')
