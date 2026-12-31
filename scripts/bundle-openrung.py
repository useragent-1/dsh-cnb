"""Repack the upstream CLI only. Pass the directory containing release assets
plus the tag archive named src.tar.gz. Keep this step out of install scripts."""
from pathlib import Path
import gzip
import hashlib
import json
import re
import shutil
import sys
import tarfile
import zipfile

root = Path(__file__).resolve().parents[1]
assets = Path(sys.argv[1])
out = root / 'vendor/openrung'
out.mkdir(exist_ok=True)
code = (root / 'lib/openrung.js').read_text()
version = re.search(r"export const version = '([^']+)'", code)[1]
hashes = dict(re.findall(r"'([a-z]+-(?:amd64|arm64))': '([0-9a-f]{64})'", code))
assert len(hashes) == 5
manifest = {}
for target, expected in hashes.items():
    stem = 'openrung-client-' + target
    win = target.startswith('windows-')
    path = assets / (stem + ('.zip' if win else '.tar.gz'))
    if hashlib.sha256(path.read_bytes()).hexdigest() != expected:
        raise ValueError(path)
    with zipfile.ZipFile(path) if win else tarfile.open(path) as archive:
        def read(name):
            key = stem + '/' + name
            return archive.read(key) if win else archive.extractfile(key).read()
        binary = read('openrung-client.exe' if win else 'openrung-client')
        for name in ['LICENSE', 'THIRD_PARTY_NOTICES.md']:
            data = read(name)
            dest = out / name
            if dest.exists() and dest.read_bytes() != data:
                raise ValueError('Review changes to ' + name)
            dest.write_bytes(data)
    manifest[target] = hashlib.sha256(binary).hexdigest()
    (out / (target + '.gz')).write_bytes(gzip.compress(binary, compresslevel=6, mtime=0))
source = assets / 'src.tar.gz'
if hashlib.sha256(source.read_bytes()).hexdigest() != '0a5206ab1a1814662ea9fd43211807336a133317264adb8865d234da42dfa00a':
    raise ValueError('Verify corresponding source for this version')
shutil.copyfile(source, out / ('openrung-client-v' + version + '-source.tar.gz'))
(out / 'manifest.json').write_text(json.dumps({'version': version, 'sha256': manifest}, indent=2) + '\n')
