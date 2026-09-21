import { beforeEach, expect, it, vi } from 'vitest';
import { webcrypto } from 'node:crypto';
const saved = vi.hoisted(() => ({} as Record<string, any>));
vi.mock('wxt/browser', () => ({ browser: { storage: { local: { get: async (key: string) => ({ [key]: saved[key] }), set: async (value: object) => { Object.assign(saved, value); } } } } }));
import { encryptProfile, decryptProfile, saveSettings } from '../../src/agent/storage';
import { DEFAULT_SETTINGS } from '../../src/agent/protocol';
beforeEach(() => { vi.stubGlobal('crypto', webcrypto); for (const key of Object.keys(saved)) delete saved[key]; });
it('persists only encrypted profile data with a fresh salt and nonce', async () => {
  const profile = { name: 'Synthetic Person', email: 'private.synthetic@example.com' };
  await encryptProfile(profile, 'a long test passphrase');
  const first = structuredClone(saved.encryptedProfile);
  expect(JSON.stringify(saved)).not.toContain(profile.email);
  expect(await decryptProfile('a long test passphrase')).toEqual(profile);
  await encryptProfile(profile, 'a long test passphrase');
  expect(saved.encryptedProfile.salt).not.toEqual(first.salt);
  expect(saved.encryptedProfile.iv).not.toEqual(first.iv);
});
it('rejects wrong passphrases, tampered ciphertext and weak save passwords', async () => {
  await expect(encryptProfile({ name: 'Synthetic Person' }, 'short')).rejects.toThrow();
  await encryptProfile({ name: 'Synthetic Person' }, 'a long test passphrase');
  await expect(decryptProfile('a wrong test passphrase')).rejects.toThrow('Could not unlock');
  saved.encryptedProfile.ciphertext[0] ^= 1;
  await expect(decryptProfile('a long test passphrase')).rejects.toThrow('Could not unlock');
});
it('rejects remote cleartext endpoints and secrets embedded in server URLs', async () => {
  for (const serverUrl of ['http://planner.example', 'https://user:secret@planner.example', 'https://planner.example?key=private']) await expect(saveSettings({ ...DEFAULT_SETTINGS, serverUrl })).rejects.toThrow();
  expect(saved.settings).toBeUndefined();
});
