import { randomUUID } from 'node:crypto';
const base = 'http://127.0.0.1:8000';
try {
  const health = await fetch(`${base}/v1/health`, { signal: AbortSignal.timeout(5000) }).then(r => r.json());
  if (!health.configured) throw new Error('Configure server/.env and restart the planner first.');
  const textRef = randomUUID();
  const payload = { protocolVersion: '1.0', requestId: randomUUID(), taskId: randomUUID(), observationId: randomUUID(), goal: 'State what the scholarship covers. Cite the supplied page evidence.', completionRule: 'answer', expectedText: '', pageRef: randomUUID(), elements: [], text: [{ ref: textRef, text: 'The scholarship covers tuition fees.' }], secrets: [], tabs: [{ ref: randomUUID(), current: true }], scroll: { x: 0, y: 0, moreBelow: false }, history: [], findings: { masked: 0, localNer: true, localVision: false } };
  const response = await fetch(`${base}/v1/plan`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload), signal: AbortSignal.timeout(30000) });
  const answer = await response.json();
  if (!response.ok) throw new Error(`Planner access failed (${response.status}: ${answer.error?.code || 'unknown'}). Check endpoint, model, key, and provider access.`);
  if (answer.decision !== 'DONE_PROPOSED' || !answer.evidenceRefs.includes(textRef)) throw new Error('Provider responded, but the simple evidence-based planning check failed.');
  console.log('Live provider passed the synthetic planning smoke check. This does not replace the full browser workflow evaluation.');
} catch (error) { console.error(error.message); process.exitCode = 1; }
