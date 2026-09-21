import { chromium } from 'playwright';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createDemoServer } from './demo-server.mjs';
const server = createDemoServer(); await new Promise(r => server.listen(8767, '127.0.0.1', r));
const context = await chromium.launchPersistentContext(await mkdtemp(path.join(tmpdir(), 'saarthi-vision-')), { channel: 'chromium', headless: true, ignoreDefaultArgs: ['--disable-extensions'], args: ['--enable-unsafe-extension-debugging'], viewport: { width: 1200, height: 850 } });
const cdp = await context.browser().newBrowserCDPSession();
const { id } = await cdp.send('Extensions.loadUnpacked', { path: path.resolve('dist/chrome-mv3') });
const site = await context.newPage(); await site.goto('http://127.0.0.1:8767/visual');
const ui = await context.newPage(); await ui.goto(`chrome-extension://${id}/popup.html`);
await ui.waitForSelector('#website');
await ui.waitForFunction(() => Number(document.querySelector('#website').value) > 0);
const tabId = Number(await ui.locator('#website').inputValue());
if (process.argv.includes('--enhanced')) {
  await ui.evaluate(async () => { const state = await chrome.runtime.sendMessage({ channel: 'saarthi:ui:state' }); await chrome.runtime.sendMessage({ channel: 'saarthi:ui:settings', settings: { ...state.settings, enhancedVision: true } }); });
}
console.log('Inspecting local screenshot');
const operation = ui.evaluate(tabId => chrome.runtime.sendMessage({ channel: 'saarthi:ui:vision', tabId }), tabId);
const result = await Promise.race([operation, new Promise(r => setTimeout(() => r({ timeout: true }), 95000))]);
console.log('result', result && { ok: result.ok, code: result.code, timeout: result.timeout, regions: result.vision?.regions?.length, durationMs: result.vision?.durationMs, caption: result.vision?.caption, device: result.vision?.device });
const debug = await context.newPage(); await debug.goto('chrome://extensions/');
console.log('errors', JSON.stringify(await debug.evaluate(() => new Promise(resolve => chrome.developerPrivate.getExtensionsInfo({ includeDisabled: true, includeTerminated: true }, items => resolve(items.map(e => ({ runtimeErrors: e.runtimeErrors, manifestErrors: e.manifestErrors }))))))));
console.log('targets', (await cdp.send('Target.getTargets')).targetInfos.map(t => ({ type: t.type, url: t.url })));
await context.close(); server.close();
