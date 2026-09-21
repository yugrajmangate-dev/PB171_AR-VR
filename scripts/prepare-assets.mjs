import { mkdir, copyFile, readdir, readFile, writeFile, stat, rename } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
const root = process.cwd();
const manifest = [];
async function record(file, source) { const bytes = await readFile(file); manifest.push({ file: path.relative(path.join(root, 'public'), file).replaceAll('\\', '/'), source, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') }); }
async function copy(source, destination) {
  const dest = path.join(root, 'public', destination); await mkdir(path.dirname(dest), { recursive: true }); await copyFile(path.join(root, source), dest); await record(dest, source);
}
async function download(url, destination) {
  const dest = path.join(root, 'public', destination); await mkdir(path.dirname(dest), { recursive: true });
  try { if ((await stat(dest)).size > 0) { await record(dest, url); return; } } catch {}
  console.log(`Fetching ${destination}`);
  const response = await fetch(url); if (!response.ok) throw new Error(`Asset request failed (${response.status}): ${destination}`);
  const data = new Uint8Array(await response.arrayBuffer()); await writeFile(`${dest}.partial`, data); await rename(`${dest}.partial`, dest); await record(dest, url);
}
for (const file of await readdir('node_modules/onnxruntime-web/dist')) if (/^ort-wasm.*\.(mjs|wasm)$/.test(file)) await copy(`node_modules/onnxruntime-web/dist/${file}`, `runtime/ort/${file}`);
await copy('node_modules/tesseract.js/dist/worker.min.js', 'runtime/tesseract/worker.min.js');
for (const file of await readdir('node_modules/tesseract.js-core')) if (/\.wasm(?:\.js)?$/.test(file)) await copy(`node_modules/tesseract.js-core/${file}`, `runtime/tesseract/${file}`);
for (const file of await readdir('node_modules/@mediapipe/tasks-vision/wasm')) if (/\.(js|wasm)$/.test(file)) await copy(`node_modules/@mediapipe/tasks-vision/wasm/${file}`, `runtime/mediapipe/${file}`);
await download('https://storage.googleapis.com/mediapipe-models/face_detector/blaze_face_short_range/float16/1/blaze_face_short_range.tflite', 'models/face.tflite');
for (const lang of ['eng', 'hin']) await download(`https://tessdata.projectnaptha.com/4.0.0_fast/${lang}.traineddata.gz`, `runtime/tessdata/${lang}.traineddata.gz`);
const models = [{ id: 'Xenova/bert-base-NER', revision: '8e892123e8b7c2c0c2bd1dcb598b7d244c4e53aa', files: ['config.json', 'tokenizer.json', 'tokenizer_config.json', 'vocab.txt', 'special_tokens_map.json', 'onnx/model_quantized.onnx'] }];
if (process.argv.includes('--vision')) models.push({ id: 'onnx-community/Florence-2-base-ft', revision: 'e88a44eaf3791a35eae0c5a47b3dbcd36e67eb6f', files: ['config.json', 'tokenizer.json', 'tokenizer_config.json', 'preprocessor_config.json', 'generation_config.json', 'onnx/decoder_model_merged_q4.onnx', 'onnx/embed_tokens_q4.onnx', 'onnx/encoder_model_q4.onnx', 'onnx/vision_encoder_q4.onnx'] });
for (const model of models) for (const file of model.files) await download(`https://huggingface.co/${model.id}/resolve/${model.revision}/${file}`, `models/${model.id}/${file}`);
await writeFile('public/runtime/manifest.json', JSON.stringify({ generatedAt: new Date().toISOString(), models, assets: manifest }, null, 2));
console.log(`Prepared and hashed ${manifest.length} runtime assets (${Math.round(manifest.reduce((n, f) => n + f.bytes, 0) / 1024 / 1024)} MiB).`);
