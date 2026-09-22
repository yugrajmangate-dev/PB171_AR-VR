import { browser } from 'wxt/browser';
import { env, pipeline, RawImage, Florence2ForConditionalGeneration, AutoProcessor } from '@huggingface/transformers';
import { FaceDetector, FilesetResolver } from '@mediapipe/tasks-vision';
import { createWorker } from 'tesseract.js';
import { maskText, SecretVault } from '../../agent/privacy';

const asset = (path: string) => browser.runtime.getURL(path as any);
env.allowRemoteModels = false; env.allowLocalModels = true; env.localModelPath = asset('/models/');
if (env.backends.onnx.wasm) { env.backends.onnx.wasm.wasmPaths = asset('/runtime/ort/'); env.backends.onnx.wasm.numThreads = 0; env.backends.onnx.wasm.proxy = false; }
let classifierPromise: Promise<any> | undefined; let ocrPromise: ReturnType<typeof createWorker> | undefined;
let facePromise: Promise<FaceDetector> | undefined; let florencePromise: Promise<{ model: any; processor: any; device: string }> | undefined;
const nerCache = new Map<string, string>();
function protectQuotedIntent(text: string): { text: string; restore: (value: string) => string } {
  // Only preserve quoted phrases in an explicit search/media intent. This
  // fixes common false positives such as the cartoon character "Tom" while
  // keeping ordinary quoted names subject to the normal privacy model.
  if (!/(?:search|find|look\s+up|query|exact\s+phrase|watch|play|video|song)/i.test(text)) return { text, restore: value => value };
  const replacements: string[] = [];
  const protect = (phrase: string) => {
    if (phrase.length < 2 || phrase.length > 120 || phrase.includes('[PRIVATE_')) return phrase;
    const token = `__SAARTHI_INTENT_${replacements.length}__`;
    replacements.push(phrase);
    return token;
  };
  let protectedText = text.replace(/(['"])([^'"\n]{2,120})\1/g, (full, _quote, phrase) => {
    const replacement = protect(String(phrase));
    return replacement === phrase ? full : replacement;
  });
  // Also recognize the common unquoted media form used in voice-like
  // instructions: "play the YouTube video of Tom and Jerry".
  if (!replacements.length) {
    const patterns = [
      /\b(?:search|find|look\s+up)\s+(?:(?:on\s+)?youtube\s+)?(?:for\s+|about\s+|the\s+)?(.+?)(?=\s+(?:and\s+(?:play|watch|open)|then)\b|[.!?]|$)/i,
      /\b(?:play|watch)\s+(?:a\s+|the\s+)?(?:youtube\s+)?(?:video|song)\s+(?:of\s+|about\s+|called\s+|titled\s+|for\s+)?(.+?)(?=\s+(?:and\s+(?:then|play|watch)|then|video)\b|[.!?]|$)/i,
      /\b(?:open|play|watch)\b.*?\b(?:name|named|called|titled|of|about|for)\s+(.+?)(?=\s+(?:and\s+(?:then|play|watch|open)|then)\b|[.!?]|$)/i,
    ];
    for (const pattern of patterns) {
      const match = pattern.exec(text);
      if (!match?.[1]) continue;
      const phrase = match[1].trim();
      const replacement = protect(phrase);
      if (replacement !== phrase) { protectedText = `${text.slice(0, match.index + match[0].indexOf(match[1]))}${replacement}${text.slice(match.index + match[0].indexOf(match[1]) + phrase.length)}`; break; }
    }
  }
  return {
    text: protectedText,
    restore: value => value.replace(/__SAARTHI_INTENT_(\d+)__/g, (_full, index) => replacements[Number(index)] || _full),
  };
}

async function ner(texts: string[], preserveQuotedIntent = false) {
  classifierPromise ||= (async () => {
    // WebGPU runs the compact local privacy model on the GPU when Chromium
    // exposes it. WASM remains a compatible, automatic fallback.
    if ((navigator as any).gpu?.requestAdapter && await (navigator as any).gpu.requestAdapter()) {
      try { return await pipeline('token-classification', 'Xenova/bert-base-NER', { dtype: 'q8', device: 'webgpu' }); } catch { /* fall back below */ }
    }
    return pipeline('token-classification', 'Xenova/bert-base-NER', { dtype: 'q8', device: 'wasm' });
  })().catch(e => { classifierPromise = undefined; throw e; });
  const classifier = await classifierPromise;
  const resolved = new Map<string, string>();
  // Large SPAs repeat navigation and button labels extensively. Scan each
  // unique string once, then preserve the original order for the caller.
  for (const text of new Set(texts)) {
    if (!text.trim()) { resolved.set(text, text); continue; }
    const cacheKey = `${preserveQuotedIntent ? 'intent:' : 'text:'}${text}`;
    if (nerCache.has(cacheKey)) { resolved.set(text, nerCache.get(cacheKey)!); continue; }
    const protectedIntent = preserveQuotedIntent ? protectQuotedIntent(text) : { text, restore: (value: string) => value };
    let result = protectedIntent.text;
    // At most 350 UTF-16 units per window, with overlap, prevents BERT's
    // 512-token limit from silently skipping the tail of an input.
    for (let start = 0; start < protectedIntent.text.length; start += 250) {
      const chunk = protectedIntent.text.slice(start, start + 350);
      const tokens = classifier.tokenizer(chunk, { truncation: false });
      if (tokens.input_ids.dims.at(-1) > 510) throw new Error('NER_WINDOW_TOO_LARGE');
      const found = await classifier(chunk, { aggregation_strategy: 'simple' });
      for (const item of found) {
        if (item.score < 0.55 || !['PER', 'LOC', 'ORG'].includes(item.entity_group)) continue;
        // An organisation or course name in public UI is not itself a person's
        // private data. Mask affiliation when the surrounding text ties it to
        // an individual; known profile values are already masked upstream.
        if (item.entity_group === 'ORG' && !/(?:\b(?:my employer|work for|work at)\b|\b(?:employer|company|organisation|organization)\s*:)/i.test(text)) continue;
        const word = String(item.word || '').replace(/^##/, '').trim();
        if (!word) throw new Error('NER_SPAN_UNRESOLVED');
        const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s*');
        const regex = new RegExp(escaped, 'gi');
        if (!regex.test(result)) { result = '[PRIVATE_TEXT]'; break; }
        result = result.replace(new RegExp(escaped, 'gi'), `[PRIVATE_${item.entity_group || 'ENTITY'}]`);
      }
      if (result === '[PRIVATE_TEXT]') break;
    }
    result = protectedIntent.restore(result);
    if (nerCache.size > 1500) nerCache.clear(); nerCache.set(cacheKey, result); resolved.set(text, result);
  }
  return texts.map(text => resolved.get(text) ?? text);
}
async function vision(dataUrl: string, enhanced: boolean) {
  const bytes = Uint8Array.from(atob(dataUrl.split(',')[1]!), c => c.charCodeAt(0));
  const image = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
  const start = performance.now();
  const ocrReady = ocrPromise ||= createWorker(['eng', 'hin'], 1, { workerPath: asset('/runtime/tesseract/worker.min.js'), corePath: asset('/runtime/tesseract/'), langPath: asset('/runtime/tessdata/'), workerBlobURL: false, logger: () => {} }).catch(e => { ocrPromise = undefined; throw e; });
  const facesReady = facePromise ||= FilesetResolver.forVisionTasks(asset('/runtime/mediapipe/')).then(async files => {
    const modelAssetPath = asset('/models/face.tflite');
    try {
      // Prefer the browser GPU for face detection. Some Chrome/driver
      // combinations cannot initialize MediaPipe's GPU delegate, so keep a
      // CPU fallback for correctness rather than failing the whole privacy
      // pass.
      return await FaceDetector.createFromOptions(files, { baseOptions: { modelAssetPath, delegate: 'GPU' }, runningMode: 'IMAGE' });
    } catch {
      return FaceDetector.createFromOptions(files, { baseOptions: { modelAssetPath, delegate: 'CPU' }, runningMode: 'IMAGE' });
    }
  }).catch(e => { facePromise = undefined; throw e; });
  // Retain and await both promises immediately. A failed cache entry may be
  // cleared while the other model is still initializing.
  const [worker, detector] = await Promise.all([ocrReady, facesReady]);
  const faces: Array<{ x: number; y: number; width: number; height: number; category: string }> = [];
  const detectFaces = (source: HTMLCanvasElement | ImageBitmap, x = 0, y = 0) => {
    for (const face of detector.detect(source).detections) {
      const b = face.boundingBox; if (!b) continue;
      const candidate = { x: x + b.originX, y: y + b.originY, width: b.width, height: b.height, category: 'FACE' };
      const duplicate = faces.some(old => {
        const intersection = Math.max(0, Math.min(old.x + old.width, candidate.x + candidate.width) - Math.max(old.x, candidate.x)) * Math.max(0, Math.min(old.y + old.height, candidate.y + candidate.height) - Math.max(old.y, candidate.y));
        return intersection / Math.min(old.width * old.height, candidate.width * candidate.height) > 0.5;
      });
      if (!duplicate) faces.push(candidate);
    }
  };
  detectFaces(image);
  // BlazeFace's small input can lose a face when a whole desktop is resized.
  // Overlapping crops retain detail and are mapped back to screenshot pixels.
  if (image.width > 512 || image.height > 512) {
    const positions = (length: number) => { const points = [0]; for (let n = 384; n + 512 < length; n += 384) points.push(n); if (length > 512) points.push(length - 512); return [...new Set(points)]; };
    const crop = document.createElement('canvas'); crop.width = Math.min(512, image.width); crop.height = Math.min(512, image.height);
    const drawing = crop.getContext('2d')!;
    for (const y of positions(image.height)) for (const x of positions(image.width)) {
      drawing.clearRect(0, 0, crop.width, crop.height); drawing.drawImage(image, x, y, crop.width, crop.height, 0, 0, crop.width, crop.height); detectFaces(crop, x, y);
    }
  }
  const { data } = await worker.recognize(dataUrl, {}, { blocks: true, text: true });
  const regions: Array<{ x: number; y: number; width: number; height: number; category: string }> = [];
  regions.push(...faces);
  const blocks = data.blocks || [];
  for (const block of blocks) for (const paragraph of block.paragraphs) for (const line of paragraph.lines) {
    const masked = maskText(line.text, new SecretVault(), 'local');
    const named = (await ner([masked.text]))[0];
    if (masked.count || named !== masked.text) { const b = line.bbox; regions.push({ x: b.x0, y: b.y0, width: b.x1 - b.x0, height: b.y1 - b.y0, category: 'TEXT' }); }
  }
  let caption = ''; let device = 'wasm';
  if (enhanced) {
    florencePromise ||= (async () => {
      const gpu = (navigator as any).gpu; const adapter = gpu ? await gpu.requestAdapter() : null;
      let selected: 'webgpu' | 'wasm' = adapter ? 'webgpu' : 'wasm';
      let model;
      try { model = await Florence2ForConditionalGeneration.from_pretrained('onnx-community/Florence-2-base-ft', { device: selected, dtype: 'q4' }); }
      catch (error) { if (selected === 'wasm') throw error; selected = 'wasm'; model = await Florence2ForConditionalGeneration.from_pretrained('onnx-community/Florence-2-base-ft', { device: selected, dtype: 'q4' }); }
      const processor = await AutoProcessor.from_pretrained('onnx-community/Florence-2-base-ft'); return { model, processor, device: selected };
    })().catch(e => { florencePromise = undefined; throw e; });
    const engine = await florencePromise; device = engine.device;
    const raw = await RawImage.fromBlob(new Blob([bytes], { type: 'image/png' })); const prompts = engine.processor.construct_prompts('<CAPTION>');
    const inputs = await engine.processor(raw, prompts); let ids;
    try { ids = await engine.model.generate({ ...inputs, max_new_tokens: 64 }); }
    catch (error) {
      if (engine.device === 'wasm') throw error;
      await engine.model.dispose();
      engine.model = await Florence2ForConditionalGeneration.from_pretrained('onnx-community/Florence-2-base-ft', { device: 'wasm', dtype: 'q4' }); engine.device = device = 'wasm';
      ids = await engine.model.generate({ ...inputs, max_new_tokens: 64 });
    }
    const decoded = engine.processor.batch_decode(ids, { skip_special_tokens: false })[0];
    const parsed = engine.processor.post_process_generation(decoded, '<CAPTION>', raw.size);
    caption = String(parsed['<CAPTION>'] || '');
  }
  const canvas = document.createElement('canvas'); canvas.width = image.width; canvas.height = image.height;
  const context = canvas.getContext('2d')!; context.drawImage(image, 0, 0); context.fillStyle = '#101820';
  for (const r of regions) context.fillRect(Math.max(0, r.x - 6), Math.max(0, r.y - 6), r.width + 12, r.height + 12);
  const preview = canvas.toDataURL('image/png'); image.close();
  return { text: data.text, caption, regions, preview, durationMs: Math.round(performance.now() - start), device, faces: faces.length };
}
let serial = Promise.resolve();
browser.runtime.onMessage.addListener((message: any, sender, sendResponse) => {
  if (sender.id !== browser.runtime.id || sender.tab || !message?.channel?.startsWith('saarthi:compute:')) return;
  const run = async () => {
    // Real runtime traffic keeps MV3 work visible while local inference runs.
    const alive = setInterval(() => { browser.runtime.sendMessage({ channel: 'saarthi:compute:alive' }).catch(() => {}); }, 10000);
    try {
      if (message.channel === 'saarthi:compute:ner') sendResponse({ ok: true, texts: await ner(message.texts, message.preserveQuotedIntent === true) });
      else if (message.channel === 'saarthi:compute:vision') sendResponse({ ok: true, ...await vision(message.image, message.enhanced) });
      else if (message.channel === 'saarthi:compute:status') sendResponse({ ok: true, gpu: Boolean(await (navigator as any).gpu?.requestAdapter()), nerReady: Boolean(classifierPromise), visionReady: Boolean(facePromise && ocrPromise) });
    } catch (error) { console.error('Local perception failed:', error); sendResponse({ ok: false, code: 'LOCAL_MODEL_UNAVAILABLE' }); }
    finally { clearInterval(alive); }
  };
  serial = serial.then(run, run); return true;
});
