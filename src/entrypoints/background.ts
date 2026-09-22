import { defineBackground } from 'wxt/utils/define-background';
import { browser } from 'wxt/browser';
import { Controller } from '../agent/controller';
import { captureImage, compute } from '../agent/browser';
import { settings, saveSettings } from '../agent/storage';

export default defineBackground(() => {
  const controller = new Controller(); const ready = controller.initialize();
  browser.runtime.onInstalled.addListener(() => {
    const api = browser as any; api.sidePanel?.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
    api.storage.session?.setAccessLevel?.({ accessLevel: 'TRUSTED_CONTEXTS' }).catch(() => {});
  });
  browser.runtime.onMessage.addListener((message: any, sender, sendResponse) => {
    // Content scripts can only inspect or pause the task that owns their tab.
    // They cannot start a task, approve an action, or read private task data.
    if (message?.channel === 'saarthi:content:state' || message?.channel === 'saarthi:content:pause') {
      (async () => {
        await ready;
        const ownsCurrentTab = Boolean(sender.id === browser.runtime.id && sender.tab?.id && controller.task?.tabId === sender.tab.id);
        if (message.channel === 'saarthi:content:pause' && ownsCurrentTab && controller.task?.status === 'running') await controller.stop('paused');
        return { active: ownsCurrentTab && controller.task?.status === 'running', message: controller.task?.message || '' };
      })().then(result => sendResponse({ ok: true, ...result })).catch(() => sendResponse({ ok: false }));
      return true;
    }
    if (!message?.channel?.startsWith('saarthi:ui:')) return;
    // Only packaged UI pages may start tasks, authorize actions or inspect
    // the local task. Content scripts and page messages cannot use this API.
    const root = browser.runtime.getURL('/');
    if (sender.id !== browser.runtime.id || !sender.url?.startsWith(root) || !/\/(popup|sidepanel)\.html(?:[?#]|$)/.test(sender.url)) { sendResponse({ ok: false, code: 'UNTRUSTED_SENDER' }); return; }
    (async () => {
      await ready;
      const operation = message.channel.slice('saarthi:ui:'.length);
      if (operation === 'state') return { task: controller.task, settings: await settings() };
      if (operation === 'start') return { task: await controller.start(message.input) };
      if (operation === 'stop') { await controller.stop(); return {}; }
      if (operation === 'pause') { await controller.stop('paused'); return {}; }
      if (operation === 'resume') { await controller.resume(message.profile, false, message.extend === true); return {}; }
      if (operation === 'approve') { await controller.resume(message.profile, true); return {}; }
      if (operation === 'settings') { await saveSettings(message.settings); return {}; }
      if (operation === 'health') {
        const config = await settings(); const response = await fetch(`${config.serverUrl}/v1/health`, { signal: AbortSignal.timeout(5000), credentials: 'omit', redirect: 'error' });
        if (!response.ok) throw new Error('Server unavailable.'); return { health: await response.json() };
      }
      if (operation === 'vision') return { vision: await compute('vision', { image: await captureImage(message.tabId), enhanced: (await settings()).enhancedVision }) };
      if (operation === 'models') return { models: await compute('status') };
      throw new Error('UNKNOWN_OPERATION');
    })().then(result => sendResponse({ ok: true, ...result })).catch(error => {
      const message = error instanceof Error ? error.message : 'Operation could not finish.';
      sendResponse({ ok: false, code: message });
    });
    return true;
  });
});
