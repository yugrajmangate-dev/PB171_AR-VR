import { useEffect, useState } from 'react';
import { browser } from 'wxt/browser';
import { DEFAULT_SETTINGS, type Settings, type TaskRecord } from '../agent/protocol';
import { encryptProfile, decryptProfile } from '../agent/storage';
import './app.css';
import './voice.css';
import { VoiceCommandButton } from './VoiceCommandButton';

async function send(operation: string, args: object = {}) {
  const result = await browser.runtime.sendMessage({ channel: `saarthi:ui:${operation}`, ...args });
  if (!result?.ok) throw new Error(result?.code || 'The extension did not respond. Please reload it.'); return result;
}
const statusNames: Record<string, string> = { running: 'Working', paused: 'Paused', needs_user: 'Your help is needed', needs_approval: 'Ready for approval', completed: 'Result verified', failed: 'Could not finish', stopped: 'Stopped' };
export default function App() {
  const [page, setPage] = useState('task'); const [task, setTask] = useState<TaskRecord>();
  const [config, setConfig] = useState<Settings>(DEFAULT_SETTINGS); const [tabs, setTabs] = useState<Array<{ id: number; title: string; origin: string }>>([]);
  const [tabId, setTabId] = useState(0); const [goal, setGoal] = useState(''); const [rule, setRule] = useState<TaskRecord['completionRule']>('goal');
  const [expected, setExpected] = useState(''); const [consent, setConsent] = useState<'confirm' | 'task'>('confirm');
  const [profile, setProfile] = useState<Record<string, string>>({}); const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false); const [notice, setNotice] = useState(''); const [error, setError] = useState('');
  const [health, setHealth] = useState<any>(); const [vision, setVision] = useState<any>(); const [models, setModels] = useState<any>();
  async function refreshTabs() {
    const all = (await browser.tabs.query({})).filter(t => t.id && t.url && /^https?:/.test(t.url));
    setTabs(all.map(t => ({ id: t.id!, title: t.title || 'Website', origin: new URL(t.url!).origin })));
    // A side panel is extension UI, so `currentWindow` can be misleading here.
    // The last focused browser window gives us the user's actual active web page.
    const focused = await browser.tabs.query({ active: true, lastFocusedWindow: true });
    const currentWebsite = focused.find(t => t.id && t.url && /^https?:/.test(t.url));
    setTabId(currentWebsite?.id || all.find(t => t.active)?.id || all[0]?.id || 0);
  }
  useEffect(() => {
    send('state').then(r => { setTask(r.task); setConfig(r.settings); }).catch(e => setError(e.message));
    refreshTabs().catch(e => setError(e instanceof Error ? e.message : 'Could not read the active website.'));
    const listener = (message: any) => { if (message.channel === 'saarthi:progress') setTask(message.task); };
    // Keep the target in sync when the user changes browser tabs or windows.
    const syncCurrentWebsite = () => { refreshTabs().catch(() => {}); };
    browser.runtime.onMessage.addListener(listener);
    browser.tabs.onActivated.addListener(syncCurrentWebsite);
    browser.windows.onFocusChanged.addListener(syncCurrentWebsite);
    const timer = setInterval(() => { send('state').then(r => setTask(r.task)).catch(() => {}); }, 1500);
    return () => { clearInterval(timer); browser.runtime.onMessage.removeListener(listener); browser.tabs.onActivated.removeListener(syncCurrentWebsite); browser.windows.onFocusChanged.removeListener(syncCurrentWebsite); };
  }, []);
  const perform = async (operation: () => Promise<any>, success = '') => {
    setBusy(true); setError(''); setNotice('');
    try { await operation(); if (success) setNotice(success); const state = await send('state'); setTask(state.task); }
    catch (e) { setError(e instanceof Error ? e.message : 'That operation could not finish.'); }
    finally { setBusy(false); }
  };
  const active = task?.status === 'running'; const awaiting = task?.status === 'needs_approval';
  const resumable = task && ['paused', 'needs_user', 'failed'].includes(task.status);
  const missingCustomCompletionText = rule === 'custom' && expected.trim().length < 3;
  const percent = task ? Math.round(task.checklist.filter(c => c.complete).length / task.checklist.length * 100) : 0;
  const selected = tabs.find(t => t.id === tabId);
  function exportReport() {
    if (!task) return;
    const report = { exportedAt: new Date().toISOString(), taskId: task.id, status: task.status, step: task.step, metrics: task.metrics, events: task.events, completedEvidence: task.completedEvidence, payload: task.lastPayload, note: 'Measured run data. Screenshots, profile values and raw page content are excluded.' };
    const url = URL.createObjectURL(new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' }));
    const a = document.createElement('a'); a.href = url; a.download = `saarthi-run-${task.id}.json`; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  return <div className="app-shell">
    <header className="topbar"><a className="brand" href="#" onClick={e => { e.preventDefault(); setPage('task'); }}><span className="brand-mark">S</span><span>SAARTHI<small>YOUR PRIVATE BROWSER ASSISTANT</small></span></a><button className="icon-button" aria-label="Open in a full tab" title="Open in a full tab" onClick={() => browser.tabs.create({ url: browser.runtime.getURL('/popup.html') })}>↗</button></header>
    <nav aria-label="Main navigation">{([['task', 'Workspace'], ['privacy', 'Privacy activity'], ['settings', 'Connection']] as const).map(([id, label]) => <button key={id} className={page === id ? 'active' : ''} onClick={() => setPage(id)}>{label}</button>)}</nav>
    <main>
      {error && <div role="alert" className="notice error">{error}</div>}{notice && <div role="status" className="notice success">{notice}</div>}
      {page === 'task' && <>
        <section className="intro"><span className="eyebrow">LESS BUSYWORK. MORE CONTROL.</span><h1>Your task.<br /><em>Handled with care.</em></h1><p>Tell Saarthi what you need. Private details stay on your device during AI planning, and every step is checked.</p></section>
        <div className="workspace-grid"><div className="column">
          <section className="card task-card"><div className="card-heading"><h2>What can I help with?</h2><span className="tag">BROWSER TASK</span></div>
            <label htmlFor="website">Website</label><div className="inline"><select id="website" value={tabId} onChange={e => setTabId(Number(e.target.value))} disabled={active}>{!tabs.length && <option value={0}>Open a website first</option>}{tabs.map(t => <option key={t.id} value={t.id}>{t.title}</option>)}</select><button className="icon-button" aria-label="Refresh website list" onClick={refreshTabs}>↻</button></div>
            <p className="micro">Automatically follows your active browser tab. Choose another website only to override it.</p>
            {selected && <p className="origin">{selected.origin}</p>}
            <div className="label-action-row"><label htmlFor="goal">Your instruction</label><VoiceCommandButton disabled={active} onTranscript={text => setGoal(current => `${current.trim()} ${text}`.trim().slice(0, 4000))} /></div><textarea id="goal" rows={4} value={goal} onChange={e => setGoal(e.target.value)} maxLength={4000} placeholder="Complete the scholarship application using my details, select Computer Science, and stop before submitting." disabled={active} /><p className="micro voice-privacy-note">Voice is transcribed by Chrome; only the transcript enters Saarthi’s local redaction pipeline.</p>
            <div className="field-row"><div><label htmlFor="completion">Finish when</label><select id="completion" value={rule} onChange={e => setRule(e.target.value as any)} disabled={active}><option value="goal">The goal has current-page evidence</option><option value="prepare">The form is ready for review</option><option value="submit">Submission is confirmed</option><option value="answer">An answer has page evidence</option><option value="custom">My expected result appears</option></select></div></div>
            <label htmlFor="expected">Confirmation text <span className="muted">{rule === 'custom' ? '(required)' : '(optional)'}</span></label><input id="expected" value={expected} onChange={e => setExpected(e.target.value)} placeholder="For example: Application received" maxLength={300} disabled={active} aria-invalid={missingCustomCompletionText} />
            {missingCustomCompletionText && <p className="micro error-text">Enter at least 3 characters that should appear when the task is complete.</p>}
            <div className="permission"><label className="check"><input type="checkbox" checked={consent === 'task'} onChange={e => setConsent(e.target.checked ? 'task' : 'confirm')} disabled={active} /><span>Authorize consequential actions within this task</span></label><p>{consent === 'task' ? 'Saarthi may continue across the services you explicitly name, while still pausing for login, OTP, CAPTCHA, or an uncertain result.' : 'Saarthi will ask before submitting, sending, purchasing, or deleting.'}</p></div>
            <button aria-label="Start task" className="primary full" disabled={busy || active || !goal.trim() || !tabId || missingCustomCompletionText} onClick={() => perform(async () => { const r = await send('start', { input: { goal, tabId, profile, consent, completionRule: rule, expectedText: expected } }); setTask(r.task); })}>{busy ? 'Preparing…' : 'Start task'}<span aria-hidden="true">→</span></button>
            <p className="micro">Progress continues when you close this panel.</p>
          </section>
          <details className="card profile"><summary><span>My private details</span><span className="tag">ON THIS DEVICE</span></summary><p className="muted">Used only on the selected website. Values are kept in memory unless you explicitly save an encrypted profile.</p>
            {['name', 'email', 'phone', 'address', 'aadhaar', 'pan'].map(kind => <div key={kind}><label htmlFor={`profile-${kind}`}>{kind === 'aadhaar' ? 'Aadhaar' : kind === 'pan' ? 'PAN' : kind[0]!.toUpperCase() + kind.slice(1)}</label><input id={`profile-${kind}`} type={kind === 'email' ? 'email' : 'text'} autoComplete="off" value={profile[kind] || ''} onChange={e => setProfile({ ...profile, [kind]: e.target.value })} /></div>)}
            <label htmlFor="passphrase">Profile passphrase</label><input id="passphrase" type="password" value={password} onChange={e => setPassword(e.target.value)} autoComplete="off" placeholder="At least 12 characters to save" />
            <div className="button-row"><button disabled={busy} onClick={() => perform(async () => { await encryptProfile(profile, password); setPassword(''); }, 'Encrypted profile saved on this device.')}>Save encrypted</button><button disabled={busy} onClick={() => perform(async () => { setProfile(await decryptProfile(password)); setPassword(''); }, 'Profile unlocked in memory.')}>Unlock</button><button onClick={() => { setProfile({}); setPassword(''); }}>Clear fields</button></div>
          </details>
        </div><div className="column">
          <section className="card progress-card"><div className="card-heading"><h2>Task progress</h2><span data-testid="task-status" className={`status ${task?.status || 'idle'}`}><i />{task ? statusNames[task.status] || task.status : 'Ready when you are'}</span></div>
            {task ? <><p className="task-goal">{task.goal.split('\n')[0]}</p>{task.workflow?.enabled && <p className="micro workflow-route">Route: {task.workflow.steps.map((step, i) => <span key={step.id} className={i < task.workflow!.current || step.complete ? 'complete' : ''}>{step.app}{i < task.workflow!.steps.length - 1 ? ' → ' : ''}</span>)}</p>}<div className="progress-track"><div style={{ width: `${percent}%` }} /></div><ol className="checklist">{task.checklist.map((c, i) => <li key={c.label} className={c.complete ? 'done' : ''}><span>{c.complete ? '✓' : i + 1}</span>{c.label}</li>)}</ol><p data-testid="task-message" className="task-message">{task.message}</p>
              {awaiting && <div className="approval"><strong>{task.pendingOrigin ? `Allow ${task.pendingOrigin}` : `${task.pending?.type || 'Action'} on ${task.origins[0]}`}</strong><p>{task.pending?.purpose}</p><button className="primary" disabled={busy} onClick={() => perform(() => send('approve', { profile }))}>{task.pendingOrigin ? 'Approve website' : 'Approve once'}</button></div>}
              <div className="button-row">{active && <button disabled={busy} onClick={() => perform(() => send('pause'))}>Pause</button>}{resumable && <button className="primary" disabled={busy} onClick={() => perform(() => send('resume', { profile }))}>Resume</button>}{task.status === 'paused' && (task.step >= task.maxSteps || Date.now() >= task.deadline) && <button disabled={busy} onClick={() => perform(() => send('resume', { profile, extend: true }))}>Extend and resume</button>}{!['completed', 'stopped'].includes(task.status) && <button className="danger" onClick={() => perform(() => send('stop'))}>Stop task</button>}</div>
              {task.answer && <div className="answer"><strong>Result</strong><p>{task.answer}</p></div>}
              <div className="stats"><div><strong>{task.step}</strong><span>steps considered</span></div><div><strong>{task.metrics.requests}</strong><span>AI requests</span></div><div><strong>{task.metrics.masked}</strong><span>redactions</span></div></div>
            </> : <div className="empty-state"><div className="orbit"><span>✓</span></div><h3>From instruction to verified result.</h3><p>Follow each step here. If something needs your input, Saarthi saves progress and explains what’s missing.</p><div className="mini-flow"><span>Observe</span><b>→</b><span>Protect</span><b>→</b><span>Act</span><b>→</b><span>Check</span></div></div>}
          </section>
          <section className="privacy-note"><span className="shield">◇</span><div><strong>Outbound privacy check</strong><p>{task?.lastPayload && task.lastPayload.findings.masked > 0 ? `${task.lastPayload.findings.masked} known private values or PII patterns were masked before planning.` : 'outbound check passed: 0 known private values or PII patterns matched'}</p></div></section>
          <section className="card"><div className="card-heading"><h2>Try a complete workflow</h2><span className="tag">LOCAL DEMO</span></div><p className="muted">A scholarship form with multiple steps, validation, and a real confirmation page. Synthetic data only.</p><button onClick={() => browser.tabs.create({ url: 'http://127.0.0.1:8765/scholarship' })}>Open demo website ↗</button><p className="micro">Start the included demo server first.</p></section>
        </div></div>
      </>}
      {page === 'privacy' && <><section className="intro compact"><span className="eyebrow">A CLEAR VIEW OF EVERY STEP</span><h1>Privacy activity.</h1><p>Inspect the protected planner request and the measured events from this run.</p></section><div className="workspace-grid"><section className="card"><div className="card-heading"><h2>What the planner receives</h2><button disabled={!task} onClick={exportReport}>Export report</button></div>{task?.lastPayload ? <pre data-testid="payload-preview">{JSON.stringify(task.lastPayload, null, 2)}</pre> : <p className="muted">No planner request has been prepared yet.</p>}</section><div className="column"><section className="card"><h2>Local visual inspection</h2><p className="muted">Run text and face detection on the selected tab. The image remains on this device. Detection can miss sensitive regions; this preview is never sent to the planner.</p><button disabled={busy || !tabId} onClick={() => perform(async () => { const r = await send('vision', { tabId }); setVision(r.vision); })}>{busy ? 'Processing locally…' : 'Inspect current page'}</button>{vision && <><p>{vision.regions.length} regions masked · {vision.durationMs} ms · {vision.device}</p>{vision.caption && <p className="muted">Local description: {vision.caption}</p>}<img className="redacted-preview" src={vision.preview} alt="Local screenshot with detected sensitive regions covered" /></>}</section><section className="card"><h2>Run events</h2><div className="events">{task?.events.slice().reverse().map((event, i) => <div key={i}><time>{new Date(event.time).toLocaleTimeString()}</time><span>{event.detail}</span></div>) || <p className="muted">Events appear when a task starts.</p>}</div></section></div></div></>}
      {page === 'settings' && <><section className="intro compact"><span className="eyebrow">YOUR SETUP</span><h1>Connected. Locally protected.</h1><p>The browser does the privacy work. Your chosen AI service handles planning through the local server.</p></section><div className="workspace-grid"><section className="card"><h2>Planner connection</h2><label htmlFor="server-url">Planner server URL</label><input id="server-url" value={config.serverUrl} onChange={e => setConfig({ ...config, serverUrl: e.target.value })} /><p className="muted">Hosted model credentials belong in the server’s private environment file. They are never stored in the extension.</p><div className="field-row"><div><label htmlFor="max-steps">Maximum steps</label><input id="max-steps" type="number" min="1" max="500" value={config.maxSteps} onChange={e => setConfig({ ...config, maxSteps: Number(e.target.value) })} /></div><div><label htmlFor="max-minutes">Maximum minutes</label><input id="max-minutes" type="number" min="1" max="120" value={config.maxMinutes} onChange={e => setConfig({ ...config, maxMinutes: Number(e.target.value) })} /></div></div><div className="button-row"><button className="primary" disabled={busy} onClick={() => perform(() => send('settings', { settings: config }), 'Settings saved.')}>Save settings</button><button disabled={busy} onClick={() => perform(async () => { const r = await send('health'); setHealth(r.health); })}>Check connection</button></div>{health && <div className={`notice ${health.configured ? 'success' : ''}`}>{health.configured ? `Server configured: ${health.model}. A task will verify model access.` : 'Server is running. Configure its model, endpoint, and key to enable AI planning.'}</div>}</section><section className="card"><h2>On-device perception</h2><p className="muted">Names and other entities are checked with a local model. Text recognition and face detection run when requested.</p><label htmlFor="visual-mode">Visual processing during tasks</label><select id="visual-mode" value={config.visualMode} onChange={e => setConfig({ ...config, visualMode: e.target.value as any })}><option value="auto">Automatically for pages with few controls</option><option value="always">Every observation</option><option value="off">DOM only</option></select><label className="check spaced"><input type="checkbox" checked={config.enhancedVision} onChange={e => setConfig({ ...config, enhancedVision: e.target.checked })} />Enable additional visual descriptions</label><p className="micro">Requires the optional Florence model assets. Uses available GPU support, with CPU fallback.</p><button disabled={busy} onClick={() => perform(async () => { setModels((await send('models')).models); })}>Check local runtime</button>{models && <p className="notice success">Local runtime connected. GPU: {models.gpu ? 'available' : 'CPU fallback'}. Privacy model: {models.nerReady ? 'loaded' : 'loads on first task'}.</p>}<details className="diagnostics"><summary>Developer diagnostics</summary><label className="check"><input type="checkbox" checked={config.localNer} onChange={e => setConfig({ ...config, localNer: e.target.checked })} />Use local entity detection</label>{!config.localNer && <p className="notice error">Reduced protection: pattern checks can miss names and addresses. Use only synthetic test data.</p>}</details></section></div></>}
    </main><footer><span>Saarthi · SIH26171</span><span>Observe. Protect. Act. Verify.</span></footer>
  </div>;
}

