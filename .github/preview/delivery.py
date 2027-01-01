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
from urllib.parse import urlsplit

LIMIT = 16 * 1024 * 1024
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


def bundle(raw, names):
    if len(raw) > LIMIT or not 0 < len(names) <= 400 or 'index.html' not in names:
        raise ValueError('Invalid artifact size or manifest')
    with zipfile.ZipFile(io.BytesIO(raw)) as archive:
        entries = archive.infolist()
        if (len(entries) != len(set(names)) or set(archive.namelist()) != set(names)
                or sum(item.file_size for item in entries) > LIMIT):
            raise ValueError('Unexpected preview contents')
        files = {}
        for item in entries:
            name = item.filename
            if (not re.fullmatch(r'(?:[A-Za-z0-9_-]+/)?[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)+', name)
                    or name != item.orig_filename or name.rsplit('.', 1)[-1] not in MIME
                    or stat.S_IFMT(item.external_attr >> 16) not in (0, stat.S_IFREG)
                    or item.compress_type not in (zipfile.ZIP_DEFLATED, zipfile.ZIP_STORED)
                    or item.flag_bits & 1 or not 0 < item.file_size <= 5 * 1024 * 1024):
                raise ValueError('Unsafe preview entry')
            files[name] = archive.read(item)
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

    def routes(self):
        data = aws('cloudfront-keyvaluestore', 'list-keys', *self.kvs)
        return {number(item['Key'].removeprefix('pr-')): revision(item['Value'])
                for item in data['Items'] if item['Key'].startswith('pr-')}

    def switch(self, pr, expected, new):
        tag = aws('cloudfront-keyvaluestore', 'describe-key-value-store', *self.kvs)['ETag']
        if self.routes().get(pr) != expected:
            raise RuntimeError('Preview changed while publishing')
        args = (*self.kvs, '--if-match', tag, '--key', 'pr-' + number(pr))
        if new is None:
            aws('cloudfront-keyvaluestore', 'delete-key', *args)
        else:
            aws('cloudfront-keyvaluestore', 'put-key', *args, '--value', revision(new))
        if self.routes().get(pr) != new:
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

    def remove(self, pr):
        prefix = f'pr/{number(pr)}/'
        while True:
            page = aws('s3api', 'list-objects-v2', *self.bucket, '--prefix', prefix,
                       '--no-paginate', '--max-keys', '500')
            objects = [{'Key': item['Key']} for item in page.get('Contents', [])]
            if not objects:
                return
            if any(not item['Key'].startswith(prefix) for item in objects):
                raise RuntimeError('Wrong preview prefix')
            with tempfile.TemporaryDirectory() as folder:
                path = Path(folder) / 'batch.json'
                path.write_text(json.dumps({'Objects': objects, 'Quiet': True}))
                result = aws('s3api', 'delete-objects', *self.bucket, '--delete', path.as_uri())
                if result.get('Errors'):
                    raise RuntimeError('Preview cleanup incomplete')

    @staticmethod
    def verify(pr, home):
        # No redirects, authentication, cookies or JavaScript in the public probe.
        target = urlsplit(url(pr))
        consecutive = 0
        for _ in range(20):
            matched = False
            client = http.client.HTTPSConnection(target.netloc, timeout=5)
            try:
                client.request('GET', target.path)
                response = client.getresponse()
                if ('noindex' in response.getheader('X-Robots-Tag', '').lower()
                        and 'no-store' in response.getheader('Cache-Control', '').lower()):
                    if home is None:
                        matched = response.status == 404
                    elif response.status == 200:
                        matched = response.read(len(home) + 1) == home
            except (OSError, http.client.HTTPException):
                pass
            finally:
                client.close()
            # Different edge workers can see the new route at different times.
            consecutive = consecutive + 1 if matched else 0
            if consecutive == 3:
                return
            time.sleep(3)
        raise RuntimeError('Preview edge did not converge')
