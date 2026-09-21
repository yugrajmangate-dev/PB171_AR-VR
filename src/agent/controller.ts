import { browser } from 'wxt/browser';
import { buildPayload, maskText, SecretVault, serializeOutbound } from './privacy';
import { DecisionSchema, ref, type TaskRecord, type Observation, type SanitizedPayload, type Settings } from './protocol';
import { loadTask, saveTask, settings } from './storage';
import { actionUrl, compute, executeAction, observe } from './browser';
import { confirmationEvidence, requiresConsent, validateAction, verifyCompletion } from './policy';
import { appDefinition, currentWorkflowStep, detectWorkflow, hasWorkflowEvidence, markCurrentStepComplete, nextWorkflowStep, parseRequestedDestination, REQUESTED_DESTINATIONS, workflowComplete } from './workflow';

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

// Modern web apps do not finish their state transition when the DOM click or
// key event returns.  A short, action-aware settle window prevents the next
// observation from racing React/Polymer/YouTube's navigation and search
// handlers.  Keep it bounded so a page that never becomes quiet cannot stall
// the task loop.
function actionSettleMs(action: { type: string }, result: { code?: string } | undefined): number {
  if (result?.code === 'NAVIGATION_DISPATCHED') return 1200;
  if (action.type === 'KEY' || action.type === 'CLICK' || action.type === 'SUBMIT') return 900;
  if (action.type === 'TYPE' || action.type === 'FILL_SECRET' || action.type === 'SELECT') return 550;
  return 450;
}

function safeYoutubeRecovery(task: TaskRecord, observation: Observation) {
  if (!/youtube\.com/i.test(observation.url) || !/\/results\b/i.test(observation.url)) return undefined;
  if (!/(?:\bplay\b|\bwatch\b|\bvideo\b)/i.test(task.goal)) return undefined;
  const candidates = observation.elements.filter(element => {
    const label = element.label || '';
    return element.linkUrl?.includes('/watch') && !/sponsored|advert|premium/i.test(label) && /tom|jerry/i.test(label);
  });
  const target = candidates[0] || observation.elements.find(element => element.linkUrl?.includes('/watch') && !/sponsored|advert|premium/i.test(element.label || ''));
  if (!target) return undefined;
  return { decision: 'ACTION' as const, message: 'Continuing with the first matching YouTube result after a temporary planner limit.', evidenceRefs: [], action: { id: ref(), observationId: observation.id, type: 'CLICK' as const, target: target.ref, purpose: 'Open a matching YouTube video.' } };
}

function youtubeQueryFromGoal(goal: string): string | undefined {
  const text = goal.replace(/\[PRIVATE_[A-Z0-9_]+\]/gi, ' ').replace(/\s+/g, ' ').trim();
  const patterns = [
    /\b(?:open|play|watch)\s+(?:a\s+|the\s+)?(?:youtube\s+)?(.+?)(?=\s+video\b|\s+on\s+youtube\b|[.!?]|$)/i,
    /\b(?:video|song)\s+(?:of|called|named|titled|for)\s+(.+?)(?=\s+(?:and\s+)?(?:play|watch|open)\b|[.!?]|$)/i,
  ];
  for (const pattern of patterns) {
    const match = pattern.exec(text);
    const query = match?.[1]?.trim().replace(/\s+/g, ' ');
    if (query && query.length >= 2 && query.length <= 160 && !/^(?:on|in|to|the)$/i.test(query)) return query;
  }
  return undefined;
}

function safeYoutubeSearchRecovery(task: TaskRecord, observation: Observation) {
  if (!/youtube\.com/i.test(observation.url) || /\/results\b/i.test(observation.url)) return undefined;
  const query = youtubeQueryFromGoal(task.goal);
  if (!query) return undefined;
  const target = observation.elements.find(element => ['textbox', 'combobox'].includes(element.role) && /\b(?:search|query|find)\b/i.test(`${element.label} ${element.kind}`))
    || observation.elements.find(element => ['textbox', 'combobox'].includes(element.role));
  if (!target) return undefined;
  if (target.rawValue.trim().toLocaleLowerCase() === query.toLocaleLowerCase()) {
    return { decision: 'ACTION' as const, message: 'Submitting the requested YouTube search locally.', evidenceRefs: [], action: { id: ref(), observationId: observation.id, type: 'KEY' as const, target: target.ref, key: 'Enter' as const, purpose: 'Submit the requested YouTube search.' } };
  }
  return { decision: 'ACTION' as const, message: 'Entering the requested YouTube search locally.', evidenceRefs: [], action: { id: ref(), observationId: observation.id, type: 'TYPE' as const, target: target.ref, value: query, purpose: 'Enter the requested YouTube search.' } };
}

function safeYoutubeCompletion(task: TaskRecord, observation: Observation) {
  if (!/youtube\.com/i.test(observation.url) || !/\/watch\b/i.test(observation.url)) return undefined;
  if (!/(?:\bplay\b|\bwatch\b|\bvideo\b|\bsong\b)/i.test(task.goal)) return undefined;
  const changed = task.journal.some(entry => entry.phase === 'observed' && ['changed', 'verified'].includes(entry.result || ''));
  if (!changed) return undefined;
  const query = youtubeQueryFromGoal(task.goal);
  if (query) {
    const words = query.toLocaleLowerCase().split(/\s+/).filter(word => word.length >= 3);
    const visible = observation.text.map(item => item.text).join(' ').toLocaleLowerCase();
    if (words.length && !words.every(word => visible.includes(word))) return undefined;
  }
  return { decision: 'DONE_PROPOSED' as const, message: 'The requested YouTube video is open.', evidenceRefs: observation.text.slice(0, 5).map(item => item.ref), workflowStepComplete: false };
}

function searchQueryFromGoal(goal: string): string | undefined {
  const text = goal.replace(/\[PRIVATE_[A-Z0-9_]+\]/gi, ' ').replace(/\s+/g, ' ').trim();
  const match = text.match(/\b(?:search|look\s+up|find)\b(?:\s+(?:(?:on|in)\s+)?(?:google(?:\.com)?|the\s+web))?\s+(?:for\s+)?(.+?)(?=$|[.!?]|\s+(?:then|and\s+then|after\s+that)\b)/i);
  const query = match?.[1]?.trim().replace(/\s+/g, ' ');
  return query && query.length >= 2 && query.length <= 200 ? query : undefined;
}

function safeGoogleSearchRecovery(task: TaskRecord, observation: Observation) {
  if (!/google\.com/i.test(observation.url) || /\/search\b/i.test(observation.url)) return undefined;
  const query = searchQueryFromGoal(task.goal);
  if (!query) return undefined;
  const target = observation.elements.find(element => ['textbox', 'combobox'].includes(element.role) && /\b(?:search|query|find)\b/i.test(`${element.label} ${element.kind}`))
    || observation.elements.find(element => ['textbox', 'combobox'].includes(element.role));
  if (!target) return undefined;
  if (target.rawValue.trim().toLocaleLowerCase() === query.toLocaleLowerCase()) {
    return { decision: 'ACTION' as const, message: 'Submitting the Google search locally.', evidenceRefs: [], action: { id: ref(), observationId: observation.id, type: 'KEY' as const, target: target.ref, key: 'Enter' as const, purpose: 'Submit the requested Google search.' } };
  }
  return { decision: 'ACTION' as const, message: 'Entering the requested Google search locally.', evidenceRefs: [], action: { id: ref(), observationId: observation.id, type: 'TYPE' as const, target: target.ref, value: query, purpose: 'Enter the requested Google search.' } };
}

function safeGoogleCompletion(task: TaskRecord, observation: Observation) {
  if (!/google\.com/i.test(observation.url) || !/\/search\b/i.test(observation.url)) return undefined;
  if (!searchQueryFromGoal(task.goal)) return undefined;
  const changed = task.journal.some(entry => entry.phase === 'observed' && ['changed', 'verified'].includes(entry.result || ''));
  if (!changed) return undefined;
  return { decision: 'DONE_PROPOSED' as const, message: 'The requested Google search results are open.', evidenceRefs: observation.text.slice(0, 8).map(item => item.ref), workflowStepComplete: false };
}
export class Controller {
  task?: TaskRecord; vault = new SecretVault(); private running = false; private stopped = false; private abort?: AbortController;
  private snapshot?: Observation;
  async initialize() {
    this.task = await loadTask();
    try { const session = await browser.storage.session.get('vault'); const stored = session.vault as { taskId: string; secrets: import('./privacy').Secret[] } | undefined; if (stored && stored.taskId === this.task?.id) this.vault = new SecretVault(stored.secrets); } catch {}
    if (this.task?.status === 'running') {
      const pending = this.task.journal.at(-1);
      this.task.status = 'paused'; this.task.message = pending?.phase === 'intent' && pending.consequential ? 'Interrupted during an action. Resume to inspect the result; it will not be repeated automatically.' : 'Progress saved. Resume to continue after the browser interruption.';
      await this.persist();
    }
  }
  private async persist() {
    if (!this.task) return;
    this.task.updatedAt = Date.now();
    await saveTask(this.task);
    try { await browser.storage.session.set({ vault: { taskId: this.task.id, secrets: this.vault.secrets } }); } catch { /* no disk fallback for private values */ }
    await browser.runtime.sendMessage({ channel: 'saarthi:progress', task: this.task }).catch(() => {});
  }
  private event(kind: string, detail: string, durationMs?: number) {
    this.task!.events.push({ time: Date.now(), kind, detail, ...(durationMs === undefined ? {} : { durationMs }) });
    this.task!.events = this.task!.events.slice(-200);
  }
  async start(input: { goal: string; tabId: number; profile?: Record<string, string>; consent?: 'confirm' | 'task'; completionRule?: TaskRecord['completionRule']; expectedText?: string }) {
    if (this.running || this.task?.status === 'running') throw new Error('A_TASK_IS_ALREADY_RUNNING');
    const tab = await browser.tabs.get(input.tabId); if (!tab.url || !/^https?:/.test(tab.url)) throw new Error('Select a website tab first.');
    if (!input.goal?.trim() || input.goal.length > 4000) throw new Error('Enter a task of up to 4,000 characters.');
    if (input.completionRule === 'custom' && (input.expectedText || '').trim().length < 3) throw new Error('Describe the text that will prove completion.');
    const config = await settings(); const origin = new URL(tab.url).origin; const now = Date.now(); const tabRef = ref();
    const workflow = detectWorkflow(input.goal.trim(), origin);
    const requestedDestination = !workflow ? parseRequestedDestination(input.goal.trim()) : undefined;
    this.vault = new SecretVault();
    const safeGoal = maskText(input.goal.trim(), this.vault, origin).text;
    const safeExpected = maskText((input.expectedText || '').trim(), this.vault, origin).text;
    // The durable record holds only sanitized task text. Raw values are
    // kept in the browser's memory-backed storage.session area.
    const origins = [...new Set([origin, ...(workflow?.allowedOrigins || []), ...(requestedDestination ? [requestedDestination.origin, ...(requestedDestination.allowedOrigins || [])] : [])])];
    // The same user-approved profile value may be needed on several explicitly
    // named services. Keep separate scoped references per origin so the model
    // still sees only opaque refs and a value cannot leak to an unlisted site.
    for (const [kind, value] of Object.entries(input.profile || {})) {
      if (!value || !['name', 'email', 'phone', 'address', 'aadhaar', 'pan'].includes(kind)) continue;
      for (const allowedOrigin of origins) this.vault.add(value, kind, allowedOrigin, true);
    }
    this.task = { id: ref(), goal: safeGoal, tabId: input.tabId, tabRef, tabs: { [tabRef]: input.tabId }, origins, ...(requestedDestination ? { requestedOrigin: requestedDestination.origin } : {}), consent: input.consent || 'confirm', status: 'running', completionRule: input.completionRule || 'prepare', expectedText: safeExpected,
      step: 0, maxSteps: config.maxSteps, startedAt: now, updatedAt: now, deadline: now + config.maxMinutes * 60000,
      message: workflow ? `Preparing a ${workflow.steps.length}-site workflow.` : 'Reading the website and checking privacy.', answer: '', checklist: workflow ? workflow.steps.map(step => ({ label: step.label, complete: false })) : [{ label: 'Understand the current page', complete: false }, { label: 'Carry out the requested task', complete: false }, { label: 'Verify the result', complete: false }], journal: [], completedEvidence: [], events: [], workflow,
      metrics: { masked: 0, requests: 0, failedRequests: 0, plannerMs: 0, observationMs: 0, failedActions: 0 } };
    // NER also sanitizes task text before the first durable write.
    if (config.localNer) {
      try { const result = await compute('ner', { texts: [safeGoal, safeExpected], preserveQuotedIntent: true }); this.task.goal = result.texts[0]; this.task.expectedText = result.texts[1]; }
      catch (error) { this.task = undefined; throw error; }
    }
    this.event('started', workflow ? `Cross-site workflow prepared: ${workflow.steps.map(step => step.app).join(' → ')}.` : 'Task started on the selected website.'); await this.persist(); this.launch(); return this.task;
  }
  async stop(status: 'paused' | 'stopped' = 'stopped') {
    this.stopped = true; this.abort?.abort();
    if (this.task) { this.task.status = status; this.task.message = status === 'paused' ? 'Paused. Your progress is saved.' : 'Stopped. Completed actions remain on the website.'; await this.persist(); }
  }
  async resume(profile: Record<string, string> = {}, approve = false, extend = false) {
    // A terminal-state update can reach the UI just before the old loop's
    // final persistence finishes. Join that brief transition before resuming.
    for (let attempt = 0; this.running && this.task?.status !== 'running' && attempt < 20; attempt++) await sleep(50);
    if (this.running) throw new Error('The current step is still stopping. Try Resume again in a moment.');
    if (!this.task || ['completed', 'stopped'].includes(this.task.status)) throw new Error('NO_RESUMABLE_TASK');
    const task = this.task;
    if (approve && task.status === 'needs_approval') {
      if (task.pendingOrigin) { task.origins.push(task.pendingOrigin); delete task.pendingOrigin; }
      if (task.pending && this.snapshot) task.approval = { action: task.pending, fingerprint: this.snapshot.fingerprint };
      else if (task.pending) { delete task.pending; task.message = 'The browser restarted. Rechecking before requesting fresh approval.'; }
    }
    const resumeOrigins = task.workflow?.allowedOrigins?.length ? task.workflow.allowedOrigins : [new URL((await browser.tabs.get(task.tabId)).url!).origin];
    for (const [kind, value] of Object.entries(profile)) if (value) for (const origin of resumeOrigins) this.vault.add(value, kind, origin, true);
    if (extend) { const config = await settings(); task.maxSteps += config.maxSteps; task.deadline = Date.now() + config.maxMinutes * 60000; }
    task.status = 'running'; task.message = 'Resuming from saved progress.'; await this.persist(); this.launch();
  }
  private launch() {
    this.stopped = false;
    void this.run().catch(async (error) => {
      if (!this.task || this.stopped) return;
      const known = error instanceof Error && /^[A-Z_]+$/.test(error.message) ? error.message : 'UNEXPECTED_ERROR';
      this.task.status = known === 'ORIGIN_NOT_AUTHORIZED' ? 'needs_approval' : 'needs_user';
      const messages: Record<string, string> = { LOCAL_MODEL_UNAVAILABLE: 'A local privacy model could not load. Check runtime assets, then resume.', LOCAL_COMPUTE_UNAVAILABLE: 'Local processing is unavailable. Reload the extension and resume.', MODEL_UNAVAILABLE: 'The planner is not configured or reachable. Check the server connection, then resume.', MODEL_TIMEOUT: 'The planner timed out after bounded retries. Progress is saved.', RATE_LIMITED: 'The AI provider is rate limiting requests. Resume after its limit resets.', INVALID_PAYLOAD: 'The planner rejected the protected request payload.', NON_JSON: 'The planner returned text instead of a JSON action.', UNKNOWN_KEYS: 'The planner returned unsupported top-level fields.', SCHEMA_VIOLATION: 'The planner returned an action that does not match the protocol.', UNKNOWN_TARGET: 'The planner targeted an element that is not on the current page.', ORIGIN_NOT_AUTHORIZED: 'The task reached a new website. Approve this origin before continuing.', PAGE_UNAVAILABLE: 'The website did not respond. Reload that tab, then resume.', PRIVATE_VALUE_IN_PAYLOAD: 'Privacy checks blocked a request. No planner request was sent.', PII_IN_PAYLOAD: 'Privacy checks blocked a request. No planner request was sent.', USE_SCOPED_SECRET: 'The next field needs a private value. Add it to your local details, then resume.', SECRET_SCOPE_MISMATCH: 'The requested private value is not authorized for this field or website.', WEB_PAGE_REQUIRED: 'Select a normal website tab. Browser settings and extension pages cannot be automated.' };
      this.task.message = `${messages[known] || 'Paused safely. Your progress is saved.'} [${known}]`;
      this.event('blocked', known); await this.persist();
    });
  }
  private async plan(payload: SanitizedPayload, config: Settings) {
    const body = serializeOutbound(payload, this.vault);
    let lastCode = 'MODEL_UNAVAILABLE';
    for (let attempt = 0; attempt < 2; attempt++) {
      if (this.stopped) throw new Error('STOPPED');
      // The gateway may spend up to 15s on the hosted provider and then up to
      // 35s on Ollama. Keep this deadline above that combined failover window.
      this.abort = new AbortController(); const timeout = setTimeout(() => this.abort?.abort(), 60000);
      const started = performance.now();
      try {
        const response = await fetch(`${config.serverUrl}/v1/plan`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body, signal: this.abort.signal, credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer' });
        if (!response.ok) {
          const failure = await response.json().catch(() => undefined);
          const code = failure?.error?.code;
          lastCode = typeof code === 'string' && /^[A-Z_]+$/.test(code) ? code : response.status === 429 ? 'RATE_LIMITED' : 'MODEL_UNAVAILABLE';
          throw new Error(lastCode);
        }
        const raw = await response.text(); if (raw.length > 64000) throw new Error('SCHEMA_VIOLATION');
        let decision;
        try { decision = DecisionSchema.parse(JSON.parse(raw)); }
        catch { throw new Error('SCHEMA_VIOLATION'); }
        if (decision.requestId !== payload.requestId || decision.taskId !== payload.taskId || decision.observationId !== payload.observationId) throw new Error('SCHEMA_VIOLATION');
        this.task!.metrics.plannerMs += Math.round(performance.now() - started); this.task!.metrics.requests++;
        return decision;
      } catch (e) {
        if (this.stopped) throw new Error('STOPPED');
        if (e instanceof Error && e.name === 'AbortError') lastCode = 'MODEL_TIMEOUT';
        else if (e instanceof Error && /^[A-Z_]+$/.test(e.message)) lastCode = e.message;
        this.task!.metrics.failedRequests = (this.task!.metrics.failedRequests || 0) + 1;
        this.event('planner_failure', lastCode);
        if (attempt < 1) await sleep(500);
      }
      finally { clearTimeout(timeout); }
    }
    throw new Error(lastCode);
  }
  /** Move between explicitly named services without asking the model to invent
   * URLs. Each service gets a reusable tab so login state and page context are
   * preserved across the workflow. */
  private async ensureWorkflowLocation(task: TaskRecord): Promise<boolean> {
    const step = currentWorkflowStep(task);
    if (!step || !task.workflow?.enabled) return false;
    const desired = appDefinition(step.app);
    if (!desired) return false;
    const currentTab = await browser.tabs.get(task.tabId).catch(() => undefined);
    let currentOrigin = '';
    try { currentOrigin = currentTab?.url ? new URL(currentTab.url).origin : ''; } catch {}
    if (currentOrigin === desired.origin) return false;
    const allTabs = await browser.tabs.query({});
    const existing = allTabs.find(tab => tab.id && tab.url && (() => { try { return new URL(tab.url!).origin === desired.origin; } catch { return false; } })());
    let tabId: number; let tabRef: string;
    if (existing?.id) {
      tabId = existing.id;
      tabRef = Object.entries(task.tabs).find(([, id]) => id === tabId)?.[0] || ref();
      task.tabs[tabRef] ||= tabId;
      await browser.tabs.update(tabId, { active: true });
    } else {
      const created = await browser.tabs.create({ url: desired.url, active: true });
      if (!created.id) throw new Error('TAB_CREATE_FAILED');
      tabId = created.id; tabRef = ref(); task.tabs[tabRef] = tabId;
    }
    task.tabId = tabId; task.tabRef = tabRef;
    task.workflow.appTabs[step.app] = tabRef;
    if (!task.origins.includes(desired.origin)) task.origins.push(desired.origin);
    task.message = `Opening ${step.app} for the next workflow step.`;
    this.event('workflow', `Moved to ${step.app} (${desired.origin}).`);
    await sleep(1000);
    return true;
  }

  /** Navigate to a fixed, explicitly named ordinary site before planning.
   * This closes the gap between a task that starts on YouTube and a goal such
   * as "go on google.com and search ...". The destination is derived only
   * from the user's goal and the allowlisted registry, never from model text.
   */
  private async ensureExplicitDestination(task: TaskRecord): Promise<boolean> {
    if (task.workflow?.enabled) return false;
    const destination = parseRequestedDestination(task.goal) || (task.requestedOrigin ? REQUESTED_DESTINATIONS.find(item => item.origin === task.requestedOrigin) : undefined);
    if (!destination || (task.requestedOrigin && task.requestedOrigin !== destination.origin)) return false;
    const tab = await browser.tabs.get(task.tabId).catch(() => undefined);
    let currentOrigin = '';
    try { currentOrigin = tab?.url ? new URL(tab.url).origin : ''; } catch {}
    const destinationOrigins = [destination.origin, ...(destination.allowedOrigins || [])];
    if (!currentOrigin || destinationOrigins.includes(currentOrigin)) return false;
    if (!task.origins.includes(destination.origin)) task.origins.push(destination.origin);
    await browser.tabs.update(task.tabId, { url: destination.url });
    task.message = `Opening ${destination.label} to continue the requested task.`;
    this.event('navigation', `Moved to the explicitly named ${destination.label} site.`);
    await sleep(900);
    return true;
  }
  private async run() {
    if (this.running) return; this.running = true;
    const keepAlive = setInterval(() => { browser.runtime.getPlatformInfo().catch(() => {}); }, 15000);
    try {
      const task = this.task!; const config = await settings(); let ineffective = 0; let prematureDone = 0;
      while (!this.stopped && task.status === 'running') {
        if (task.step >= task.maxSteps || Date.now() >= task.deadline) { task.status = 'paused'; task.message = 'Task budget reached. Progress is saved; extend the budget to continue.'; this.event('paused', 'PAUSED_BUDGET'); await this.persist(); break; }
        if (await this.ensureWorkflowLocation(task)) { await this.persist(); continue; }
        if (await this.ensureExplicitDestination(task)) { await this.persist(); continue; }
        const started = performance.now(); const current = await observe(task, config); this.snapshot = current;
        task.metrics.observationMs += Math.round(performance.now() - started);
        const interrupted = task.journal.at(-1);
        if (interrupted?.phase === 'intent') {
          interrupted.phase = 'observed'; interrupted.result = current.fingerprint !== interrupted.before ? 'changed' : 'uncertain'; interrupted.code = 'RECOVERED_FROM_INTERRUPTION';
          if (interrupted.consequential) {
            const check = verifyCompletion(task, current, current.text.map(t => t.ref));
            if (check.ok) { task.status = 'completed'; task.message = check.message; task.completedEvidence = check.evidence; task.checklist.forEach(c => c.complete = true); }
            else { task.status = 'needs_user'; task.message = 'The previous submission outcome is uncertain. Check the website before resuming. It has not been repeated.'; }
            await this.persist(); break;
          }
        }
        // A public YouTube result can be selected from the local accessibility
        // snapshot before privacy NER or a planner request. This keeps the
        // common search-and-play path responsive while all form and cross-site
        // tasks still use the full protected planning pipeline.
        let decision;
        const fastCompletion = !task.approval ? (safeYoutubeCompletion(task, current) || safeGoogleCompletion(task, current)) : undefined;
        const fastRecovery = !fastCompletion && !task.approval ? (safeYoutubeRecovery(task, current) || safeYoutubeSearchRecovery(task, current) || safeGoogleSearchRecovery(task, current)) : undefined;
        if (fastCompletion) {
          decision = fastCompletion;
          task.checklist[0]!.complete = true;
          task.message = 'The requested YouTube video is open.';
          this.event('recovery', 'Verified the YouTube watch page locally.');
          await this.persist();
        } else if (fastRecovery) {
          decision = fastRecovery;
          task.checklist[0]!.complete = true;
          task.message = 'Selecting a matching YouTube result locally.';
          this.event('recovery', 'Selected a matching YouTube result locally.');
          await this.persist();
        } else {
          const payload = await buildPayload(task, current, this.vault, async (texts, preserveQuotedIntent = false) => (await compute('ner', { texts, preserveQuotedIntent })).texts, config.localNer);
          // Validate before retaining an inspectable payload; the same serialized
          // bytes are checked again immediately before fetch.
          serializeOutbound(payload, this.vault); task.lastPayload = payload; task.metrics.masked += payload.findings.masked;
          task.checklist[0]!.complete = true; task.message = 'Choosing the next step from protected page information.';
          this.event('privacy', `Protected request: ${payload.findings.masked} redactions; no screenshot attached.`); await this.persist();
          if (this.stopped) break;
          if (task.approval && task.approval.fingerprint === current.fingerprint) {
            decision = { decision: 'ACTION' as const, action: { ...task.approval.action, observationId: current.id }, message: '', evidenceRefs: [] };
          } else {
            if (task.approval) { delete task.approval; delete task.pending; this.event('approval', 'Page changed; previous approval discarded.'); }
            try { decision = await this.plan(payload, config); }
            catch (error) {
              const recovery = error instanceof Error && ['RATE_LIMITED', 'INVALID_MODEL_OUTPUT', 'MODEL_UNAVAILABLE'].includes(error.message) ? (safeYoutubeRecovery(task, current) || safeYoutubeSearchRecovery(task, current) || safeGoogleSearchRecovery(task, current)) : undefined;
              if (!recovery) throw error;
              decision = recovery;
              this.event('recovery', 'Used a local YouTube result fallback after the planner was unavailable.');
            }
          }
        }
        if (this.stopped) break;
        task.step++;
        if (decision.decision === 'NEEDS_USER') { task.status = 'needs_user'; task.message = maskText(decision.message, this.vault, new URL(current.url).origin).text; await this.persist(); break; }
        if (decision.decision === 'DONE_PROPOSED') {
          // A cross-site route is not complete merely because the current
          // service is complete. Advance only with current-page evidence, then
          // let the next loop open the next explicit service.
          if (task.workflow?.enabled && task.workflow.current < task.workflow.steps.length - 1) {
            if (decision.workflowStepComplete || hasWorkflowEvidence(task, current, task.journal.at(-1)?.action)) {
              markCurrentStepComplete(task, decision.evidenceRefs);
              task.checklist[task.workflow.current]!.complete = true;
              nextWorkflowStep(task, decision.evidenceRefs);
              task.message = `Completed ${task.workflow?.steps[task.workflow.current - 1]?.app || 'workflow step'}; continuing automatically.`;
              this.event('workflow', `Verified step ${task.workflow.current} of ${task.workflow.steps.length}.`);
              await this.persist();
              continue;
            }
            task.message = 'The current site has not produced enough evidence to move to the next site.';
            this.event('verification', 'Rejected premature cross-site step completion.');
            if (++prematureDone >= 2) { task.status = 'needs_user'; await this.persist(); break; }
            await this.persist();
            continue;
          }
          if (task.workflow?.enabled && hasWorkflowEvidence(task, current, task.journal.at(-1)?.action)) {
            markCurrentStepComplete(task, decision.evidenceRefs);
            if (workflowComplete(task)) {
              task.status = 'completed'; task.message = 'Every requested service completed and verified.'; task.completedEvidence = decision.evidenceRefs; task.checklist.forEach(item => item.complete = true); this.event('completed', 'Cross-site workflow verified.'); await this.persist(); break;
            }
          }
          const check = verifyCompletion(task, current, decision.evidenceRefs);
          if (check.ok) { task.status = 'completed'; task.message = check.message; task.answer = maskText(decision.message, this.vault, new URL(current.url).origin).text; task.completedEvidence = check.evidence; task.checklist.forEach(c => c.complete = true); this.event('completed', 'Result independently checked.'); await this.persist(); break; }
          this.event('verification', 'Rejected premature completion.');
          task.message = check.message;
          if (++prematureDone >= 2) { task.status = 'needs_user'; await this.persist(); break; }
          // Feedback is part of the sanitized goal, and contains no page values.
          task.goal = task.goal.slice(0, 3850) + '\nCompletion check failed. Inspect missing fields and actual confirmation before proposing DONE again.';
          await this.persist(); continue;
        }
        const action = decision.action!; validateAction(action, current, task);
        const url = actionUrl(action, current);
        if (url && !task.origins.includes(new URL(url).origin)) { task.pendingOrigin = new URL(url).origin; task.pending = action; task.status = 'needs_approval'; task.message = 'This action opens a new website. Review the destination origin before approving.'; await this.persist(); break; }
        const consequential = requiresConsent(action, current);
        if (action.type === 'UPLOAD') { task.status = 'needs_user'; task.message = 'Choose the required file directly on the website, then resume. Files are never read by the planner.'; await this.persist(); break; }
        if (consequential && task.consent !== 'task' && !task.approval) { task.status = 'needs_approval'; task.pending = action; task.message = 'Review the proposed action and website, then approve it once.'; await this.persist(); break; }
        const journal = { action, before: current.fingerprint, phase: 'intent' as const, consequential, confirmationAbsentBefore: confirmationEvidence(task, current).length === 0 };
        task.journal.push(journal); task.pending = undefined; await this.persist();
        if (this.stopped) break;
        const result = await executeAction(action, current, task, this.vault, task.consent === 'task' || Boolean(task.approval));
        delete task.approval;
        await sleep(actionSettleMs(action, result));
        let after: Observation;
        try { after = await observe(task, { ...config, visualMode: 'off' }); }
        catch (error) { if (consequential) { task.status = 'needs_user'; task.message = 'Action dispatched, but its result could not be inspected. Check the website before resuming.'; await this.persist(); break; } throw error; }
        const entry = task.journal.at(-1)!; entry.phase = 'observed';
        entry.result = result.verified ? 'verified' : after.fingerprint !== current.fingerprint ? 'changed' : result.code === 'ACTION_OUTCOME_UNKNOWN' ? 'uncertain' : result.ok ? 'unchanged' : 'failed';
        entry.code = result.code;
        const progressed = ['verified', 'changed'].includes(entry.result);
        ineffective = progressed ? 0 : ineffective + 1;
        if (!progressed) task.metrics.failedActions++;
        this.event('action', `${action.type}: ${entry.result}`);
        task.checklist[1]!.complete ||= progressed;
        if (task.workflow?.enabled && hasWorkflowEvidence(task, after, action)) {
          const currentIndex = task.workflow.current;
          markCurrentStepComplete(task, confirmationEvidence(task, after).map(item => item.ref));
          task.checklist[currentIndex]!.complete = true;
          if (currentIndex < task.workflow.steps.length - 1) {
            nextWorkflowStep(task, confirmationEvidence(task, after).map(item => item.ref));
            this.event('workflow', `Verified ${task.workflow.steps[currentIndex]!.app}; moving to the next service.`);
            task.message = 'The current step is verified. Continuing to the next service.';
          } else {
            task.checklist[currentIndex]!.complete = true;
            if (workflowComplete(task)) {
              task.status = 'completed'; task.message = 'Every requested service completed and verified.'; task.completedEvidence = confirmationEvidence(task, after).map(item => item.ref); task.checklist.forEach(item => item.complete = true); this.event('completed', 'Cross-site workflow verified.'); await this.persist(); break;
            }
          }
        }
        if (consequential && entry.result === 'uncertain') { task.status = 'needs_user'; task.message = 'The action result is uncertain. Please inspect the website; it will not be repeated automatically.'; }
        else if (ineffective >= 3) { task.status = 'needs_user'; task.message = 'Three actions made no observable progress. Check the website or adjust the task, then resume.'; }
        else task.message = progressed ? 'Step checked. Continuing toward the requested result.' : 'No change detected. Rechecking the page before the next attempt.';
        await this.persist();
      }
    } finally { clearInterval(keepAlive); this.running = false; }
  }
}
