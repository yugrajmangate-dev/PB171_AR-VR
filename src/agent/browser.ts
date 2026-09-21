import { browser } from 'wxt/browser';
import { ref, type AgentAction, type Observation, type TaskRecord, type Settings } from './protocol';
import type { SecretVault } from './privacy';
import { appDefinition, type WorkflowApp } from './workflow';

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
let computeCreation: Promise<void> | undefined;
export async function ensureCompute() {
  if (computeCreation) return computeCreation;
  computeCreation = (async () => {
    const api = browser as any;
    if (api.offscreen) {
      if (await api.offscreen.hasDocument()) return;
      await api.offscreen.createDocument({ url: 'compute.html', reasons: ['WORKERS', 'BLOBS'], justification: 'Process page text and images locally before planner requests.' });
    } else {
      const url = browser.runtime.getURL('/compute.html');
      const tabs = await browser.tabs.query({});
      if (!tabs.some(t => t.url === url)) await browser.tabs.create({ url, active: false });
    }
    await sleep(400);
  })().finally(() => { computeCreation = undefined; });
  return computeCreation;
}
export async function compute<T = any>(kind: string, input: object = {}): Promise<T> {
  await ensureCompute();
  // Quantized Florence on a CPU/WASM fallback is slower than OCR and NER.
  // It is opt-in, so allow one bounded, longer local run.
  const timeoutMs = kind === 'vision' && (input as { enhanced?: boolean }).enhanced ? 180000 : 90000;
  for (let attempt = 0; attempt < 5; attempt++) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try { const response: any = await Promise.race([browser.runtime.sendMessage({ channel: `saarthi:compute:${kind}`, ...input }), new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('LOCAL_COMPUTE_TIMEOUT')), timeoutMs); })]); if (response) { if (!response.ok) throw new Error(response.code || 'LOCAL_MODEL_UNAVAILABLE'); return response; } }
    catch (e) { if (e instanceof Error && ['LOCAL_MODEL_UNAVAILABLE', 'LOCAL_COMPUTE_TIMEOUT'].includes(e.message)) throw e; }
    finally { clearTimeout(timer); }
    await sleep(300);
  }
  throw new Error('LOCAL_COMPUTE_UNAVAILABLE');
}
export async function sendToFrame(tabId: number, frameId: number, message: object) {
  return browser.tabs.sendMessage(tabId, message, { frameId });
}
async function reattachTopFrame(tabId: number): Promise<boolean> {
  // Tabs that were already open when the extension was installed/reloaded do
  // not receive the manifest content script until their next navigation. A
  // single explicit reattach lets the task recover without asking the user to
  // discard a page and reload it manually. Restricted browser pages still fail
  // safely and remain a user-visible pause.
  const api = browser as any;
  if (!api.scripting?.executeScript) return false;
  try {
    await api.scripting.executeScript({ target: { tabId, frameIds: [0] }, files: ['content-scripts/content.js'] });
    await sleep(200);
    return true;
  } catch { return false; }
}
export async function captureImage(tabId: number) {
  const target = await browser.tabs.get(tabId);
  const active = (await browser.tabs.query({ active: true, windowId: target.windowId }))[0];
  if (!target.active) { await browser.tabs.update(tabId, { active: true }); await sleep(180); }
  try {
    const current = (await browser.tabs.query({ active: true, windowId: target.windowId }))[0];
    if (current?.id !== tabId) throw new Error('TARGET_TAB_CHANGED');
    return await browser.tabs.captureVisibleTab(target.windowId, { format: 'png' });
  } finally { if (active?.id && active.id !== tabId) await browser.tabs.update(active.id, { active: true }).catch(() => {}); }
}
export async function observe(task: TaskRecord, config: Settings): Promise<Observation> {
  const id = ref(); const tab = await browser.tabs.get(task.tabId);
  if (!tab.url || !/^https?:/.test(tab.url)) throw new Error('WEB_PAGE_REQUIRED');
  const origin = new URL(tab.url).origin;
  if (!task.origins.includes(origin)) { task.pendingOrigin = origin; throw new Error('ORIGIN_NOT_AUTHORIZED'); }
  let frames = await browser.webNavigation.getAllFrames({ tabId: task.tabId }) || [];
  if (!frames.length) frames = [{ frameId: 0, url: tab.url } as any];
  const observation: Observation = { id, tabId: task.tabId, url: tab.url, pageRef: ref(), elements: [], text: [], scroll: { x: 0, y: 0, moreBelow: false }, blockedFrames: 0, fingerprint: '', capturedAt: Date.now(), localVision: false, visualRegions: [] };
  let visualNeeded = false;
  for (const frame of frames) {
    if (!/^https?:/.test(frame.url)) continue;
    const frameOrigin = new URL(frame.url).origin;
    if (!task.origins.includes(frameOrigin)) { observation.blockedFrames++; continue; }
    let result: any;
    for (let attempt = 0; attempt < 4; attempt++) {
      try { result = await sendToFrame(task.tabId, frame.frameId, { channel: 'saarthi:observe', observationId: id }); if (result) break; } catch {}
      await sleep(250 * (attempt + 1));
    }
    if (!result?.ok) {
      if (frame.frameId === 0) {
        // Recover once when the page was open before the extension loaded. Do
        // not loop indefinitely or reload the user's page behind their back.
        if (await reattachTopFrame(task.tabId)) {
          try { result = await sendToFrame(task.tabId, frame.frameId, { channel: 'saarthi:observe', observationId: id }); } catch {}
        }
        if (!result?.ok) throw new Error(result?.code || 'PAGE_UNAVAILABLE');
      } else { observation.blockedFrames++; continue; }
    }
    observation.elements.push(...result.elements.map((e: any) => ({ ...e, frameId: frame.frameId, origin: frameOrigin })));
    observation.text.push(...result.text); visualNeeded ||= result.visualNeeded;
    if (frame.frameId === 0) observation.scroll = result.scroll;
  }
  // Compare the same DOM signals before and after an action, regardless of
  // whether OCR is enabled for one of the observations.
  const material = JSON.stringify({ url: observation.url, elements: observation.elements.map(e => [e.ref, e.label, e.rawValue, e.checked, e.valid]), text: observation.text.map(t => t.text), scroll: observation.scroll });
  observation.fingerprint = [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(material)))].map(b => b.toString(16).padStart(2, '0')).join('');
  if (config.visualMode === 'always' || config.visualMode === 'auto' && visualNeeded && observation.elements.length < 3) {
    const result = await compute('vision', { image: await captureImage(task.tabId), enhanced: config.enhancedVision });
    observation.localVision = true; observation.visualRegions = result.regions;
    if (result.text) observation.text.push({ ref: ref(), text: result.text });
    if (result.caption) observation.text.push({ ref: ref(), text: result.caption });
  }
  return observation;
}
export function actionUrl(action: AgentAction, observation: Observation): string | undefined {
  if (action.type === 'NAVIGATE' && action.url) return action.url;
  if (action.type === 'CLICK') return observation.elements.find(e => e.ref === action.target)?.linkUrl;
  return observation.elements.find(e => e.linkRef === action.pageRef)?.linkUrl;
}
export async function executeAction(action: AgentAction, observation: Observation, task: TaskRecord, vault: SecretVault, approved: boolean) {
  if (action.type === 'OPEN_APP') {
    const app = action.app as WorkflowApp | undefined;
    const definition = app && appDefinition(app);
    if (!definition || app === 'generic') throw new Error('UNKNOWN_APP');
    const existing = await browser.tabs.query({});
    const matching = existing.find(tab => tab.id && tab.url && (() => { try { return new URL(tab.url!).origin === definition.origin; } catch { return false; } })());
    let tabId: number;
    let tabRef: string;
    if (matching?.id) {
      tabId = matching.id;
      tabRef = Object.entries(task.tabs).find(([, id]) => id === tabId)?.[0] || ref();
      if (!task.tabs[tabRef]) task.tabs[tabRef] = tabId;
      await browser.tabs.update(tabId, { active: true });
    } else {
      const tab = await browser.tabs.create({ url: definition.url, active: true });
      if (!tab.id) throw new Error('TAB_CREATE_FAILED');
      tabId = tab.id; tabRef = ref(); task.tabs[tabRef] = tabId;
    }
    task.tabId = tabId; task.tabRef = tabRef;
    if (!task.origins.includes(definition.origin)) task.origins.push(definition.origin);
    if (task.workflow) task.workflow.appTabs[app] = tabRef;
    await sleep(900);
    return { ok: true, verified: false, code: 'APP_OPENED' };
  }
  const url = actionUrl(action, observation);
  if (url && !task.origins.includes(new URL(url).origin)) throw new Error('ORIGIN_NOT_AUTHORIZED');
  if (['NAVIGATE', 'OPEN_TAB'].includes(action.type)) {
    if (!url) throw new Error('UNKNOWN_PAGE_REFERENCE');
    if (action.type === 'NAVIGATE') await browser.tabs.update(task.tabId, { url });
    else { const tab = await browser.tabs.create({ url, active: true }); task.tabId = tab.id!; task.tabRef = ref(); task.tabs[task.tabRef] = task.tabId; }
    await sleep(750); return { ok: true, verified: false, code: 'NAVIGATION_DISPATCHED' };
  }
  if (action.type === 'SWITCH_TAB') { task.tabId = task.tabs[action.tabRef!]!; task.tabRef = action.tabRef!; await browser.tabs.update(task.tabId, { active: true }); return { ok: true, verified: true, code: 'TAB_VERIFIED' }; }
  if (action.type === 'BACK' || action.type === 'FORWARD') { await (action.type === 'BACK' ? browser.tabs.goBack(task.tabId) : browser.tabs.goForward(task.tabId)); await sleep(600); return { ok: true, verified: false, code: 'NAVIGATION_DISPATCHED' }; }
  const target = observation.elements.find(e => e.ref === action.target);
  const localValue = action.type === 'FILL_SECRET' ? vault.resolve(action.secretRef!, target!.origin, target!.secretKind!, target!.ref) : undefined;
  try { const result = await sendToFrame(task.tabId, target?.frameId || 0, { channel: 'saarthi:act', action, localValue, approved }); return result || { ok: false, verified: false, code: 'ACTION_OUTCOME_UNKNOWN' }; }
  catch { return { ok: false, verified: false, code: 'ACTION_OUTCOME_UNKNOWN' }; }
}
