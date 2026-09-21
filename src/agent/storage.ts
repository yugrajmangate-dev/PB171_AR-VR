import { openDB } from 'idb';
import { browser } from 'wxt/browser';
import { DEFAULT_SETTINGS, type Settings, type TaskRecord } from './protocol';

const database = () => openDB('saarthi', 1, { upgrade(db) { db.createObjectStore('state'); } });
export async function saveTask(task: TaskRecord) { await (await database()).put('state', structuredClone(task), 'task'); }
export async function loadTask(): Promise<TaskRecord | undefined> { return (await database()).get('state', 'task'); }
export async function settings(): Promise<Settings> { const values = await browser.storage.local.get('settings'); return { ...DEFAULT_SETTINGS, ...(values.settings as Partial<Settings> || {}) }; }
export async function saveSettings(value: Settings) {
  const url = new URL(value.serverUrl);
  if (url.username || url.password || (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)))) throw new Error('Use HTTPS, or HTTP on your own computer.');
  if (url.search || url.hash) throw new Error('Server URL must not contain query parameters.');
  await browser.storage.local.set({ settings: { ...value, serverUrl: url.href.replace(/\/$/, ''), maxSteps: Math.max(1, Math.min(500, value.maxSteps)), maxMinutes: Math.max(1, Math.min(120, value.maxMinutes)) } });
}

export async function encryptProfile(profile: Record<string, string>, password: string) {
  if (password.length < 12) throw new Error('Use a passphrase with at least 12 characters.');
  const salt = crypto.getRandomValues(new Uint8Array(16)); const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await profileKey(password, salt);
  const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(JSON.stringify(profile)));
  await browser.storage.local.set({ encryptedProfile: { version: 1, salt: [...salt], iv: [...iv], ciphertext: [...new Uint8Array(ciphertext)] } });
}
async function profileKey(password: string, salt: Uint8Array) {
  const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', salt: salt as BufferSource, iterations: 310000, hash: 'SHA-256' }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}
export async function decryptProfile(password: string): Promise<Record<string, string>> {
  const { encryptedProfile } = await browser.storage.local.get('encryptedProfile');
  const saved = encryptedProfile as { version: number; salt: number[]; iv: number[]; ciphertext: number[] } | undefined;
  if (!saved || saved.version !== 1) throw new Error('No saved profile.');
  try { const key = await profileKey(password, new Uint8Array(saved.salt)); const bytes = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: new Uint8Array(saved.iv) }, key, new Uint8Array(saved.ciphertext)); return JSON.parse(new TextDecoder().decode(bytes)); }
  catch { throw new Error('Could not unlock the profile. Check the passphrase.'); }
}
