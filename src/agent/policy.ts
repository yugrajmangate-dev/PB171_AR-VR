import type { AgentAction, Observation, TaskRecord } from './protocol';
import { appDefinition } from './workflow';

export function confirmationEvidence(task: TaskRecord, observation: Observation) {
  const expected = task.expectedText.trim().toLocaleLowerCase();
  return observation.text.filter(t => expected.length >= 3 ? t.text.toLocaleLowerCase().includes(expected) : /\b(successfully submitted|application received|registration complete|confirmation number|order confirmed|booking confirmed|thank you for your application)\b/i.test(t.text));
}

export function requiresConsent(action: AgentAction, observation: Observation): boolean {
  const target = observation.elements.find(e => e.ref === action.target);
  // Pressing Enter in a public search box only submits a query. It is safe to
  // continue automatically; Enter on a form or consequential control still
  // requires the user's approval.
  const searchField = Boolean(target && ['textbox', 'combobox'].includes(target.role) && /\b(?:search|query|find)\b/i.test(`${target.label} ${target.kind}`));
  // A typed ChatGPT search/query was explicitly requested by the user. It is
  // equivalent to submitting a public search field, not an approval to act
  // socially on their behalf. Likes, shares, uploads, purchases and other
  // consequential controls still require the task-consent setting.
  const requestedChatgptQuery = Boolean(/chatgpt\.com/i.test(observation.url) && target?.role === 'button' && /^(?:send|send prompt|submit prompt)$/i.test(target.label.trim()));
  return Boolean((target?.consequential && !requestedChatgptQuery) || ['SUBMIT', 'UPLOAD'].includes(action.type) || (action.key === 'Enter' && !searchField));
}
export function validateAction(action: AgentAction, observation: Observation, task: TaskRecord) {
  if (action.observationId !== observation.id) throw new Error('STALE_OBSERVATION');
  const target = observation.elements.find(e => e.ref === action.target);
  if (['CLICK', 'TYPE', 'FILL_SECRET', 'SELECT', 'SUBMIT', 'UPLOAD', 'KEY'].includes(action.type) && !target) throw new Error('UNKNOWN_TARGET');
  if (target && !task.origins.includes(target.origin)) throw new Error('ORIGIN_NOT_AUTHORIZED');
  if (target && !target.enabled) throw new Error('TARGET_DISABLED');
  if (action.type === 'TYPE' && target?.sensitive) throw new Error('USE_SCOPED_SECRET');
  if (action.type === 'FILL_SECRET' && (!target?.secretKind || !action.secretRef)) throw new Error('SECRET_SCOPE_MISMATCH');
  if (action.type === 'SELECT' && !target?.options.some(o => o.ref === action.value)) throw new Error('UNKNOWN_OPTION');
  if (action.type === 'NAVIGATE' && !action.url && !observation.elements.some(e => e.linkRef === action.pageRef)) throw new Error('UNKNOWN_PAGE_REFERENCE');
  if (action.type === 'OPEN_TAB' && !observation.elements.some(e => e.linkRef === action.pageRef)) throw new Error('UNKNOWN_PAGE_REFERENCE');
  if (action.type === 'SWITCH_TAB' && !task.tabs[action.tabRef || '']) throw new Error('UNKNOWN_TAB_REFERENCE');
  if (action.type === 'OPEN_APP') {
    if (!action.app || !appDefinition(action.app)) throw new Error('UNKNOWN_APP');
    const origin = appDefinition(action.app)!.origin;
    if (!task.origins.includes(origin)) throw new Error('ORIGIN_NOT_AUTHORIZED');
  }
}
export function verifyCompletion(task: TaskRecord, observation: Observation, evidenceRefs: string[]): { ok: boolean; message: string; evidence: string[] } {
  const observed = observation.text.filter(t => evidenceRefs.includes(t.ref));
  const expected = task.expectedText.trim().toLocaleLowerCase();
  const hasExpected = expected.length >= 3 && observation.text.some(t => t.text.toLocaleLowerCase().includes(expected));
  const changed = task.journal.some(j => j.result === 'verified' || j.result === 'changed');
  if (observation.blockedFrames) return { ok: false, message: 'Some frames have not been inspected. Authorize their origin or complete them manually.', evidence: [] };
  if (task.completionRule === 'prepare') {
    const fields = observation.elements.filter(e => ['textbox', 'combobox', 'checkbox', 'radio'].includes(e.role));
    const formFields = fields.filter(e => e.required || e.secretKind || /\b(?:name|email|phone|address|course|application|form)\b/i.test(e.label));
    const incomplete = formFields.filter(e => e.required && (!e.valid || (e.checked !== null ? !e.checked : !e.filled)));
    const verifiedFills = task.journal.filter(j => j.result === 'verified');
    const ok = formFields.length ? changed && verifiedFills.length > 0 && !incomplete.length && !observation.scroll.moreBelow && (!expected || hasExpected) : changed && !observation.blockedFrames && (!expected || hasExpected);
    return { ok, message: ok ? (formFields.length ? 'Visible required fields are valid and recorded fills were verified. Ready for review.' : 'The requested page action completed and the result changed visibly.') : 'The form is not yet verified as ready. Check remaining fields and lower sections.', evidence: verifiedFills.map(j => j.action.target || '').filter(Boolean) };
  }
  if (task.completionRule === 'submit') {
    const submitted = task.journal.some(j => j.consequential && j.confirmationAbsentBefore === true && j.phase === 'observed' && ['changed', 'verified'].includes(j.result || ''));
    const receipt = confirmationEvidence(task, observation);
    const ok = submitted && receipt.length > 0;
    return { ok, message: ok ? 'Submission confirmation appeared after the action on the website.' : 'A new submission confirmation has not been verified. It will not be repeated blindly.', evidence: receipt.map(t => t.ref) };
  }
  if (task.completionRule === 'custom') return { ok: changed && hasExpected, message: hasExpected ? 'Your expected result was found after an action.' : 'Your expected result has not appeared.', evidence: observation.text.filter(t => t.text.toLowerCase().includes(expected)).map(t => t.ref) };
  if (task.completionRule === 'goal') return { ok: observed.length > 0, message: observed.length ? 'The proposed result cites current-page evidence.' : 'Goal completion needs evidence references from the current page.', evidence: observed.map(t => t.ref) };
  return { ok: observed.length > 0 && (!expected || hasExpected), message: observed.length ? 'Answer is linked to observed page evidence; review it below.' : 'The answer needs evidence from the page.', evidence: observed.map(t => t.ref) };
}
