import { defineContentScript } from 'wxt/utils/define-content-script';
import { browser } from 'wxt/browser';
import { extract, getElementById } from '../lib/dom';
import { execute } from '../lib/actions';
import { secretKind } from '../agent/privacy';
import { ref, type LocalElement, type AgentAction } from '../agent/protocol';

export default defineContentScript({
  matches: ['http://*/*', 'https://*/*'], allFrames: true, runAt: 'document_idle',
  main() {
    const frameRef = ref(); const nodeRefs = new WeakMap<Element, string>();
    let activeObservation = ''; let latest: LocalElement[] = [];
    const handled = new Set<string>();
    const idFor = (node: Element) => { if (!nodeRefs.has(node)) nodeRefs.set(node, ref()); return nodeRefs.get(node)!; };
    function rawLabel(node: Element, fallback: string) {
      const input = node as HTMLInputElement;
      return node.getAttribute('aria-label') || (input.labels ? Array.from(input.labels).map(l => l.textContent || '').join(' ') : '') || node.getAttribute('placeholder') || (['BUTTON', 'A', 'SUMMARY'].includes(node.tagName) ? node.textContent : '') || fallback;
    }
    function capture(observationId: string) {
      activeObservation = observationId;
      latest = extract().map(e => {
        const node = getElementById(e.id)!; const input = node as HTMLInputElement;
        const label = rawLabel(node, e.label).trim(); const kind = node instanceof HTMLInputElement ? node.type : e.tag;
        const role = ['button', 'link', 'textbox', 'combobox', 'checkbox', 'radio', 'tab', 'generic'].includes(e.role) ? e.role : 'generic';
        const isValue = node instanceof HTMLInputElement || node instanceof HTMLTextAreaElement || node instanceof HTMLSelectElement;
        const value = isValue ? node.value : node instanceof HTMLElement && node.isContentEditable ? node.textContent || '' : '';
        const options = node instanceof HTMLSelectElement ? Array.from(node.options).map(o => ({ ref: idFor(o), label: o.label, selected: o.selected })) : [];
        const optionValues = node instanceof HTMLSelectElement ? Object.fromEntries(Array.from(node.options).map(o => [idFor(o), o.value])) : {};
        const sensitiveKind = secretKind(label, kind);
        const isSubmit = (node instanceof HTMLButtonElement && node.type === 'submit' && Boolean(node.form)) || (node instanceof HTMLInputElement && node.type === 'submit');
        const link = node instanceof HTMLAnchorElement && /^https?:$/.test(node.protocol) ? node.href : undefined;
        return {
          ref: idFor(node), frameRef, frameId: 0, origin: location.origin, localId: e.id,
          role, label, kind, bounds: [e.x, e.y, e.width, e.height], enabled: e.interactive,
          filled: Boolean(value), required: Boolean(input.required), valid: !input.validity || input.validity.valid,
          checked: ['checkbox', 'radio'].includes(kind) ? input.checked : node.getAttribute('aria-checked') === 'true' ? true : null,
          sensitive: Boolean(sensitiveKind), ...(sensitiveKind ? { secretKind: sensitiveKind } : {}),
          consequential: isSubmit || (['button', 'link'].includes(e.role) && /\b(submit|send|pay|purchase|buy|book|delete|remove|publish|confirm|apply now|place order|sign up|register|save)\b/i.test(label)),
          options, optionValues, rawValue: value,
          ...(link ? { linkUrl: link, linkRef: idFor(node) } : {}),
        } satisfies LocalElement;
      });
      const fragments: Array<{ ref: string; text: string }> = [];
      const visit = (root: Document | ShadowRoot) => {
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, { acceptNode(node) {
          const parent = node.parentElement;
          if (!parent || parent.closest('script,style,noscript,template,[aria-hidden="true"],#__agent-cursor')) return NodeFilter.FILTER_REJECT;
          const style = getComputedStyle(parent);
          return style.display === 'none' || style.visibility === 'hidden' || parent.getClientRects().length === 0 || !node.textContent?.trim() ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT;
        } });
        let node: Node | null;
        while ((node = walker.nextNode())) fragments.push({ ref: idFor(node.parentElement!), text: node.textContent!.trim() });
        for (const host of root.querySelectorAll('*')) if (host.shadowRoot && host.id !== '__agent-cursor') visit(host.shadowRoot);
      }; visit(document);
      if (latest.length > 1000 || fragments.reduce((n, t) => n + t.text.length, 0) > 350000) throw new Error('PAGE_SCAN_LIMIT');
      // Group siblings without losing fragments from a privacy scan.
      const grouped = new Map<string, string>(); for (const t of fragments) grouped.set(t.ref, `${grouped.get(t.ref) || ''} ${t.text}`.trim());
      const text = [...grouped].map(([ref, text]) => ({ ref, text }));
      return { elements: latest, text, url: location.href, frameRef, scroll: { x: scrollX, y: scrollY, moreBelow: scrollY + innerHeight < document.documentElement.scrollHeight - 4 },
        visualNeeded: Boolean(document.querySelector('canvas, img:not([aria-hidden="true"]), [role="img"]')) };
    }
    async function act(action: AgentAction, localValue?: string, approved = false) {
      if (action.observationId !== activeObservation) return { ok: false, code: 'STALE_OBSERVATION' };
      if (handled.has(action.id)) return { ok: false, code: 'DUPLICATE_ACTION' };
      const target = latest.find(e => e.ref === action.target);
      const node = target ? getElementById(target.localId) : undefined;
      if (action.target && (!node?.isConnected || !target?.enabled)) return { ok: false, code: 'STALE_TARGET' };
      const searchField = Boolean(target && ['textbox', 'combobox'].includes(target.role) && /\b(?:search|query|find)\b/i.test(`${target.label} ${target.kind}`));
      if ((target?.consequential || action.type === 'SUBMIT' || (action.key === 'Enter' && !searchField)) && !approved) return { ok: false, code: 'CONSENT_REQUIRED' };
      if (target && node && rawLabel(node, target.label).trim() !== target.label) return { ok: false, code: 'TARGET_CHANGED' };
      if (action.type === 'UPLOAD') return { ok: false, code: 'CHOOSE_FILE_IN_BROWSER' };
      handled.add(action.id); if (handled.size > 200) handled.delete(handled.values().next().value!);
      if (action.type === 'KEY' && action.key === 'Enter' && node instanceof HTMLInputElement && node.form) {
        node.form.requestSubmit(); return { ok: true, verified: false, code: 'SUBMISSION_DISPATCHED' };
      }
      if (action.type === 'SUBMIT') {
        if (node instanceof HTMLButtonElement || node instanceof HTMLInputElement) node.click();
        else if (node instanceof HTMLFormElement) node.requestSubmit();
        else return { ok: false, code: 'NOT_A_SUBMIT_CONTROL' };
        return { ok: true, verified: false, code: 'SUBMISSION_DISPATCHED' };
      }
      const value = action.type === 'FILL_SECRET' ? localValue : action.type === 'SELECT' && target ? target.optionValues[action.value || ''] : action.value;
      if (action.type === 'FILL_SECRET' && value === undefined) return { ok: false, code: 'SECRET_UNAVAILABLE' };
      if (action.type === 'SELECT' && value === undefined) return { ok: false, code: 'UNKNOWN_OPTION' };
      const translated = { type: action.type === 'FILL_SECRET' ? 'TYPE' : action.type, targetId: target?.localId, value,
        scrollDirection: action.direction, scrollAmount: action.amount, key: action.key, waitMs: action.waitMs };
      if (!['TYPE', 'SELECT', 'CLICK', 'SCROLL', 'KEY', 'WAIT'].includes(translated.type)) return { ok: false, code: 'UNSUPPORTED_CONTENT_ACTION' };
      const beforeChecked = node instanceof HTMLInputElement ? node.checked : null;
      const result = await execute(translated as Parameters<typeof execute>[0]);
      if (!result.ok) return { ok: false, code: result.stale ? 'STALE_TARGET' : 'ACTION_FAILED' };
      const verified = ['TYPE', 'SELECT'].includes(translated.type) && node && 'value' in node ? node.value === value : node instanceof HTMLInputElement && ['checkbox', 'radio'].includes(node.type) ? node.checked !== beforeChecked : false;
      return { ok: true, verified, code: verified ? 'VALUE_VERIFIED' : 'AWAITING_OBSERVATION' };
    }
    browser.runtime.onMessage.addListener((message: any, sender, sendResponse) => {
      if (sender.id !== browser.runtime.id || !message?.channel?.startsWith('saarthi:')) return;
      if (message.channel === 'saarthi:observe') { try { sendResponse({ ok: true, ...capture(message.observationId) }); } catch { sendResponse({ ok: false, code: 'PAGE_SCAN_LIMIT' }); } return; }
      if (message.channel === 'saarthi:act') { act(message.action, message.localValue, message.approved).then(sendResponse).catch(() => sendResponse({ ok: false, code: 'ACTION_FAILED' })); return true; }
    });
  },
});
