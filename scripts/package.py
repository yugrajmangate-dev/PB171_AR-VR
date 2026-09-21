"""Package only built extension files, with streaming native ZIP compression."""
from pathlib import Path
import hashlib
import json
import zipfile

root = Path(__file__).resolve().parents[1]
reports = []
for browser, directory in [('chrome', 'chrome-mv3'), ('firefox', 'firefox-mv2')]:
    built = (root / 'dist' / directory).resolve()
    manifest = json.loads((built / 'manifest.json').read_text(encoding='utf-8'))
    destination = root / 'dist' / f'saarthi-{manifest["version"]}-{browser}.zip'
    temporary = destination.with_suffix('.zip.partial')
    count = 0
    with zipfile.ZipFile(temporary, 'w', zipfile.ZIP_DEFLATED, compresslevel=1) as archive:
        for file in sorted(built.rglob('*')):
            if not file.is_file(): continue
            if not file.resolve().is_relative_to(built): raise ValueError('A packaged file points outside the build.')
            relative = file.relative_to(built)
            if any(part.startswith('.') for part in relative.parts): raise ValueError('Hidden files cannot be packaged.')
            archive.write(file, relative.as_posix())
            count += 1
    with zipfile.ZipFile(temporary) as archive:
        if archive.testzip() is not None: raise ValueError('Archive integrity check failed.')
    temporary.replace(destination)
    digest = hashlib.file_digest(destination.open('rb'), 'sha256').hexdigest()
    reports.append(dict(file=destination.name, bytes=destination.stat().st_size, files=count, sha256=digest, manifestVersion=manifest['manifest_version']))
    print(f'Packaged and verified {destination.name}: {count} files, {destination.stat().st_size // 1024 // 1024} MiB', flush=True)
(root / 'dist' / 'packages.json').write_text(json.dumps(reports, indent=2), encoding='utf-8')
