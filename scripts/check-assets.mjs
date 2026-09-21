import { readFile } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
const root = path.resolve('public');
try {
  const manifest = JSON.parse(await readFile(path.join(root, 'runtime/manifest.json'), 'utf8'));
  if (!manifest.models.some(model => model.id === 'onnx-community/Florence-2-base-ft')) throw new Error('The Florence model is missing.');
  for (const asset of manifest.assets) {
    const file = path.resolve(root, asset.file);
    if (!file.startsWith(root + path.sep)) throw new Error('Invalid asset path.');
    const hash = createHash('sha256'); let size = 0;
    for await (const chunk of createReadStream(file)) { hash.update(chunk); size += chunk.length; }
    if (size !== asset.bytes || hash.digest('hex') !== asset.sha256) throw new Error(`Asset changed or incomplete: ${asset.file}`);
  }
  console.log(`Asset integrity checked: ${manifest.assets.length} packaged files.`);
} catch (error) { console.error(`${error.message}\nRun npm run assets before building. If a file is damaged, remove that file and prepare assets again.`); process.exitCode = 1; }
