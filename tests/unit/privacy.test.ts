import { describe, it, expect } from 'vitest';
import { SecretVault, maskText, buildPayload, serializeOutbound } from '../../src/agent/privacy';
import { ref, type TaskRecord, type Observation } from '../../src/agent/protocol';

function fixture() {
  const task = { id: ref(), goal: 'Prepare this form', expectedText: '', completionRule: 'prepare', tabId: 1, tabRef: ref(), tabs: {}, origins: ['https://portal.example'], journal: [], checklist: [], events: [] } as unknown as TaskRecord;
  const observation: Observation = { id: ref(), tabId: 1, url: 'https://portal.example/private?email=hidden@example.com', pageRef: ref(), elements: [], text: [], scroll: { x: 0, y: 0, moreBelow: false }, blockedFrames: 0, fingerprint: 'local-only', capturedAt: 0, localVision: false, visualRegions: [] };
  const vault = new SecretVault(); return { task, observation, vault };
}
describe('privacy boundary', () => {
  it('masks unvalidated identifiers and secrets at the tail of long text', () => {
    const vault = new SecretVault(); const text = `${'public '.repeat(2000)} contact: hidden@example.com PAN ABCDE1234F phone 9876543210`;
    const result = maskText(text, vault, 'https://portal.example');
    expect(result.text).not.toMatch(/hidden@example.com|ABCDE1234F|9876543210/); expect(result.count).toBeGreaterThan(2);
  });
  it('normalizes zero-width and full-width obfuscation before masking', () => {
    const result = maskText('hi​dden@ex​ample.com ９８７６５４３２１０', new SecretVault(), 'https://portal.example');
    expect(result.text).not.toContain('@'); expect(result.text).not.toContain('９');
  });
  it('never exports URL, raw values, extra fields or sensitive numeric identifiers', async () => {
    const { task, observation, vault } = fixture(); const payload = await buildPayload(task, observation, vault, async t => t, false);
    const body = serializeOutbound(payload, vault); expect(body).not.toContain('hidden@example.com'); expect(body).not.toContain('portal.example');
    for (const extra of [{ rawScreenshot: 'data:image/png;base64,abc' }, { numericId: 9876543210 }, { 'private@example.com': 'x' }, { unexpected: { deeply: 'x' } }]) expect(() => serializeOutbound({ ...payload, ...extra }, vault)).toThrow();
  });
  it('checks the exact allowed payload text, including late strings', async () => {
    const { task, observation, vault } = fixture(); const payload = await buildPayload(task, observation, vault, async t => t, false);
    payload.goal = `${'x'.repeat(3900)} late@example.com`; expect(() => serializeOutbound(payload, vault)).toThrow('PII_IN_PAYLOAD');
  });
  it('refuses incomplete local model scans', async () => {
    const { task, observation, vault } = fixture(); await expect(buildPayload(task, observation, vault, async () => [], true)).rejects.toThrow('PRIVACY_SCAN_INCOMPLETE');
  });
  it('scan limit fails closed rather than forwarding unchecked material', async () => {
    const { task, observation, vault } = fixture(); observation.text.push({ ref: ref(), text: 'x'.repeat(100001) });
    await expect(buildPayload(task, observation, vault, async t => t, false)).rejects.toThrow('PRIVACY_SCAN_LIMIT');
  });
  it('scopes secret resolution to the origin and field type', () => {
    const vault = new SecretVault(); const secret = vault.add('local@example.com', 'email', 'https://portal.example', true);
    expect(vault.resolve(secret.ref, 'https://portal.example', 'email', 'field')).toBe('local@example.com');
    expect(() => vault.resolve(secret.ref, 'https://attacker.invalid', 'email', 'field')).toThrow();
    expect(() => vault.resolve(secret.ref, 'https://portal.example', 'name', 'field')).toThrow();
    const observed = vault.add('someone@example.com', 'email', 'https://portal.example');
    expect(() => vault.resolve(observed.ref, 'https://portal.example', 'email', 'field')).toThrow();
  });
});
