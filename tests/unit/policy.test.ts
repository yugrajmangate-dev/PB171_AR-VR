import { it, expect } from 'vitest';
import { ActionSchema, DecisionSchema, ref, type LocalElement, type TaskRecord, type Observation } from '../../src/agent/protocol';
import { confirmationEvidence, validateAction, verifyCompletion, requiresConsent } from '../../src/agent/policy';
function fixture() {
  const task = { id: ref(), expectedText: '', completionRule: 'prepare', origins: ['https://portal.example'], journal: [] } as unknown as TaskRecord;
  const observation = { id: ref(), elements: [], text: [], blockedFrames: 0, scroll: { moreBelow: false } } as unknown as Observation;
  return { task, observation };
}
it('rejects arbitrary script fields, ungrounded targets and stale observations', () => {
  const { task, observation } = fixture();
  const action = { id: ref(), observationId: observation.id, type: 'CLICK' as const, target: ref(), purpose: 'Continue' };
  expect(() => ActionSchema.parse({ ...action, script: 'alert(1)' })).toThrow();
  expect(() => validateAction(action, observation, task)).toThrow('UNKNOWN_TARGET');
  expect(() => validateAction({ ...action, observationId: ref() }, observation, task)).toThrow('STALE_OBSERVATION');
});
it('requires approval even when the planner disguises submission as CLICK', () => {
  const { observation } = fixture(); const target = ref(); observation.elements.push({ ref: target, consequential: true } as LocalElement);
  expect(requiresConsent({ id: ref(), observationId: observation.id, type: 'CLICK', target, purpose: 'Just continue' }, observation)).toBe(true);
});
it('does not accept DONE on an unfilled page', () => { const { task, observation } = fixture(); expect(verifyCompletion(task, observation, []).ok).toBe(false); });
it('does not accept a receipt without an observed submission', () => {
  const { task, observation } = fixture(); task.completionRule = 'submit'; observation.text = [{ ref: ref(), text: 'Application received' }];
  expect(verifyCompletion(task, observation, observation.text.map(t => t.ref)).ok).toBe(false);
});
it('requires both submission history and an observed confirmation', () => {
  const { task, observation } = fixture(); task.completionRule = 'submit'; task.journal.push({ action: { id: ref(), observationId: observation.id, type: 'SUBMIT', purpose: 'Submit' }, before: 'old', phase: 'observed', consequential: true, confirmationAbsentBefore: true, result: 'changed' });
  expect(verifyCompletion(task, observation, []).ok).toBe(false);
  observation.text = [{ ref: ref(), text: 'Application received' }]; expect(verifyCompletion(task, observation, []).ok).toBe(true);
});
it('does not count confirmation text that was already present before the action', () => {
  const { task, observation } = fixture(); task.completionRule = 'submit';
  observation.text = [{ ref: ref(), text: 'Application received' }];
  task.journal.push({ action: { id: ref(), observationId: observation.id, type: 'SUBMIT', purpose: 'Submit' }, before: 'old', phase: 'observed', consequential: true, confirmationAbsentBefore: confirmationEvidence(task, observation).length === 0, result: 'changed' });
  expect(verifyCompletion(task, observation, []).ok).toBe(false);
});
it('answer completion must cite observed content', () => {
  const { task, observation } = fixture(); task.completionRule = 'answer'; observation.text = [{ ref: ref(), text: 'Tuition fees are covered.' }];
  expect(verifyCompletion(task, observation, [ref()]).ok).toBe(false);
  expect(verifyCompletion(task, observation, observation.text.map(t => t.ref)).ok).toBe(true);
});

it('goal completion requires evidence references from the current observation', () => {
  const { task, observation } = fixture(); task.completionRule = 'goal'; observation.text = [{ ref: ref(), text: 'Chandrayaan-3 mission overview' }];
  expect(verifyCompletion(task, observation, []).ok).toBe(false);
  expect(verifyCompletion(task, observation, observation.text.map(t => t.ref)).ok).toBe(true);
});
it('rejects contradictory decision envelopes', () => {
  const base = { protocolVersion: '1.0', requestId: ref(), taskId: ref(), observationId: ref(), decision: 'ACTION', message: '', evidenceRefs: [] };
  expect(() => DecisionSchema.parse(base)).toThrow();
  expect(() => DecisionSchema.parse({ ...base, decision: 'DONE_PROPOSED', action: { id: ref(), observationId: base.observationId, type: 'WAIT', purpose: 'Wait' } })).toThrow();
});
