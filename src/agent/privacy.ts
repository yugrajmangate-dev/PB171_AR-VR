import { ref, PayloadSchema, type Observation, type SanitizedPayload, type TaskRecord } from './protocol';

export interface Secret { ref: string; kind: string; value: string; origin: string; field?: string; fillable: boolean }
export class SecretVault {
  secrets: Secret[] = [];
  constructor(values: Secret[] = []) { this.secrets = values; }
  add(value: string, kind: string, origin: string, fillable = false, field?: string) {
    const existing = this.secrets.find(s => s.value === value && s.kind === kind && s.origin === origin && s.field === field);
    if (existing) { existing.fillable ||= fillable; return existing; }
    const item = { ref: ref(), kind, value, origin, field, fillable }; this.secrets.push(item); return item;
  }
  resolve(secretRef: string, origin: string, kind: string, field: string) {
    const secret = this.secrets.find(s => s.ref === secretRef);
    if (!secret || !secret.fillable || secret.origin !== origin || (secret.field && secret.field !== field) || secret.kind !== kind) throw new Error('SECRET_SCOPE_MISMATCH');
    return secret.value;
  }
}

// Candidates are masked even if their checksum is invalid. Validation is useful
// for classification, but must not expose a mistyped private identifier.
const patterns: Array<[string, RegExp]> = [
  ['email', /[\w.!#$%&'*+/=?^`{|}~-]+@[a-z\d.-]+\.[a-z]{2,}/gi],
  ['credential', /\b(?:sk-[a-z\d_-]{16,}|gsk_[a-z\d_-]{16,}|AKIA[A-Z\d]{16})\b/gi],
  ['credential', /\b(?:password|passwd|api[_ -]?key|access[_ -]?token|secret|otp)\s*[:=]\s*[^\s,;]+/gi],
  ['pan', /\b[A-Z]{5}\d{4}[A-Z]\b/gi],
  ['ifsc', /\b[A-Z]{4}0[A-Z\d]{6}\b/gi],
  ['identifier', /(?<!\w)(?:\+?\d[\s().-]?){7,19}(?!\w)/g],
  ['upi', /\b[\w.-]+@[a-z\d]+\b/gi],
  ['name', /\b(?:my name is|name\s*:)\s+[\p{L}][\p{L} .'-]{1,70}/giu],
  ['address', /\b(?:my address is|address\s*:)\s+[^\n;]{3,200}/gi],
];
export function maskText(raw: string, vault: SecretVault, origin: string): { text: string; count: number } {
  let text = raw.normalize('NFKC').replace(/[\u200B-\u200D\uFEFF]/g, ''); let count = 0;
  for (const secret of [...vault.secrets].sort((a, b) => b.value.length - a.value.length)) {
    if (!secret.value) continue;
    const normalized = secret.value.normalize('NFKC').replace(/[\u200B-\u200D\uFEFF]/g, '');
    if (!normalized) continue;
    const pieces = text.split(normalized); count += pieces.length - 1;
    text = pieces.join(`[PRIVATE_${secret.kind.toUpperCase()}]`);
  }
  for (const [kind, pattern] of patterns) {
    text = text.replace(pattern, value => { vault.add(value, kind, origin); count++; return `[PRIVATE_${kind.toUpperCase()}]`; });
  }
  return { text, count };
}
export function secretKind(label: string, type = ''): string {
  const s = `${label} ${type}`.toLowerCase();
  if (/password|otp|one-time|secret|token|cvv|cvc/.test(s)) return 'credential';
  if (/email|e-mail/.test(s)) return 'email';
  if (/phone|mobile|tel\b/.test(s)) return 'phone';
  if (/aadhaar|aadhar/.test(s)) return 'aadhaar';
  if (/\bpan\b/.test(s)) return 'pan';
  if (/address|street|postcode|zip/.test(s)) return 'address';
  if (/name/.test(s) && !/username|file/.test(s)) return 'name';
  return '';
}

export async function buildPayload(task: TaskRecord, observation: Observation, vault: SecretVault,
  ner: (texts: string[], preserveQuotedIntent?: boolean) => Promise<string[]>, localNer: boolean): Promise<SanitizedPayload> {
  const origin = new URL(observation.url).origin;
  for (const element of observation.elements) {
    if (element.rawValue && element.kind !== 'checkbox' && element.kind !== 'radio' && element.kind !== 'select') vault.add(element.rawValue, element.secretKind || 'field', element.origin);
  }
  // Enforce the scan boundary over everything the page exposed, but run the
  // expensive local NER model only over the bounded subset that can actually
  // leave the browser. YouTube, Gmail, and other SPAs can expose hundreds of
  // thousands of tiny text nodes; sending every one through BERT made the
  // extension appear frozen while adding no planner context.
  const allInputs = [task.goal, task.expectedText, ...observation.elements.flatMap(e => [e.label, ...e.options.map(o => o.label)]), ...observation.text.map(t => t.text)];
  if (allInputs.some(t => t.length > 100000) || allInputs.reduce((n, t) => n + t.length, 0) > 400000) throw new Error('PRIVACY_SCAN_LIMIT');
  // This first pass is pattern masking plus local vault discovery for the
  // complete scan. Nothing from this pass is exported directly.
  allInputs.forEach(t => { maskText(t, vault, origin); });
  // The local NER model runs in the browser's WASM sandbox. A smaller,
  // representative planner window keeps large single-page apps (notably
  // ChatGPT and Drive) responsive before their first action.
  const exportedElements = observation.elements.slice(0, 50);
  const exportedText = observation.text.filter(item => item.text.length >= 3).slice(0, 24);
  const inputs = [task.goal, task.expectedText, ...exportedElements.flatMap(e => [e.label, ...e.options.map(o => o.label)]), ...exportedText.map(t => t.text)];
  const preMasked = inputs.map(t => maskText(t, vault, origin));
  let masked: string[];
  if (localNer) {
    // The goal and completion text may contain an explicitly quoted public
    // search phrase (for example, "Tom and Jerry"). Keep that phrase intact
    // while still running NER over page text and field labels normally.
    const intent = await ner(preMasked.slice(0, 2).map(t => t.text), true);
    const context = await ner(preMasked.slice(2).map(t => t.text));
    masked = [...intent, ...context];
  } else masked = preMasked.map(t => t.text);
  if (masked.length !== inputs.length) throw new Error('PRIVACY_SCAN_INCOMPLETE');
  let cursor = 0; const next = () => { const text = masked[cursor++]; if (text === undefined) throw new Error('PRIVACY_SCAN_INCOMPLETE'); return text; };
  const goal = next(); const expectedText = next();
  const elements = exportedElements.map(e => ({
    ref: e.ref, frameRef: e.frameRef, role: e.role, label: next().slice(0, 300), kind: e.kind,
    bounds: e.bounds, enabled: e.enabled, filled: e.filled, required: e.required, valid: e.valid, checked: e.checked,
    sensitive: e.sensitive, ...(e.secretKind ? { secretKind: e.secretKind } : {}), consequential: e.consequential,
    options: e.options.map(o => ({ ref: o.ref, label: next().slice(0, 300), selected: o.selected })), ...(e.linkRef ? { linkRef: e.linkRef } : {}),
  }));
  const text = exportedText.map(t => ({ ref: t.ref, text: next().slice(0, 2000) }));
  const payload = PayloadSchema.parse({ protocolVersion: '1.0', requestId: ref(), taskId: task.id, observationId: observation.id,
    goal, completionRule: task.completionRule, expectedText, pageRef: observation.pageRef, elements, text,
    secrets: vault.secrets.filter(s => s.fillable && s.origin === origin).map(s => ({ ref: s.ref, kind: s.kind })).slice(0, 100),
    tabs: Object.entries(task.tabs).map(([ref, tabId]) => ({ ref, current: tabId === task.tabId })),
    ...(task.workflow ? { workflow: { current: task.workflow.current, steps: task.workflow.steps.map(step => ({ id: step.id, app: step.app, label: step.label, complete: step.complete })) } } : {}),
    scroll: observation.scroll,
    history: task.journal.slice(-30).map(j => ({ type: j.action.type, ...(j.action.target ? { target: j.action.target } : {}), status: j.result || 'uncertain', code: j.code || 'AWAITING_OBSERVATION' })),
    findings: { masked: preMasked.reduce((n, t) => n + t.count, 0) + masked.filter((t, i) => t !== preMasked[i]!.text).length, localNer, localVision: observation.localVision },
  });
  return payload;
}

// Only this serializer may produce a planner request body. Exact schemas
// reject extra fields, numeric identifiers and accidentally attached raw data.
export function serializeOutbound(payload: unknown, vault: SecretVault): string {
  const safe = PayloadSchema.parse(payload);
  const body = JSON.stringify(safe);
  if (new TextEncoder().encode(body).byteLength > 256 * 1024) throw new Error('PAYLOAD_TOO_LARGE');
  const values: string[] = [];
  const walk = (value: unknown, depth = 0) => {
    if (depth > 12) throw new Error('PRIVACY_SCAN_LIMIT');
    if (typeof value === 'string') values.push(value);
    else if (Array.isArray(value)) value.forEach(v => walk(v, depth + 1));
    else if (value && typeof value === 'object') Object.entries(value).forEach(([k, v]) => { values.push(k); walk(v, depth + 1); });
  }; walk(safe);
  for (const text of values) {
    // UUIDs are random references, not text scraped from a page.
    if (/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(text)) continue;
    for (const secret of vault.secrets) if (secret.value.length >= 3 && text.includes(secret.value)) throw new Error('PRIVATE_VALUE_IN_PAYLOAD');
    for (const [, pattern] of patterns) { pattern.lastIndex = 0; if (pattern.test(text)) throw new Error('PII_IN_PAYLOAD'); }
    if (/data:image|<html|<script|https?:\/\/[^\s]+[?#]/i.test(text)) throw new Error('UNSAFE_CONTEXT');
  }
  return body;
}
