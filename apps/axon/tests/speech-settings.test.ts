import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { SpeechSettingsStore } from '../src/server/speech-settings.js';

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

async function tempDir() {
  const dir = await mkdtemp(join(tmpdir(), 'axon-speech-settings-'));
  roots.push(dir);
  return dir;
}

describe('SpeechSettingsStore', () => {
  it('starts unconfigured, saves 0600 settings, survives reopen and clears cleanly', async () => {
    const dir = await tempDir();
    const store = await SpeechSettingsStore.open(dir);
    expect(store.view()).toMatchObject({ configured: false, available: false, hasApiKey: false });
    expect(store.capability()).toEqual({ enabled: false, maxDurationSec: 120 });

    const saved = await store.save({
      expectedVersion: store.view().version,
      protocol: 'openai-audio',
      enabled: true,
      baseUrl: 'http://127.0.0.1:8000/v1/',
      model: 'Qwen3-ASR-1.7B-8bit',
      authMode: 'none',
      httpConfirmed: true,
      language: 'zh',
      prompt: '消防救援支队 危化品储罐',
    });
    expect(saved).toMatchObject({
      configured: true,
      available: true,
      enabled: true,
      baseUrl: 'http://127.0.0.1:8000/v1',
      model: 'Qwen3-ASR-1.7B-8bit',
      authMode: 'none',
      httpConfirmed: true,
      hasApiKey: false,
      language: 'zh',
      prompt: '消防救援支队 危化品储罐',
    });
    expect(store.capability()).toEqual({ enabled: true, maxDurationSec: 120 });

    const fileStat = await stat(join(dir, 'speech-settings.json'));
    expect(fileStat.mode & 0o777).toBe(0o600);

    const reopened = await SpeechSettingsStore.open(dir);
    expect(reopened.view()).toEqual(saved);

    const cleared = await reopened.clear(saved.version);
    expect(cleared).toMatchObject({ configured: false, available: false, hasApiKey: false });
    expect(cleared.version).not.toBe(saved.version);
    await expect(stat(join(dir, 'speech-settings.json'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('enforces HTTP confirmation, key retention, destination-change key reset and CAS conflicts', async () => {
    const dir = await tempDir();
    const store = await SpeechSettingsStore.open(dir);
    const initialVersion = store.view().version;

    await expect(store.save({
      expectedVersion: initialVersion,
      protocol: 'openai-audio',
      enabled: true,
      baseUrl: 'http://127.0.0.1:8000/v1',
      model: 'Qwen3-ASR-1.7B-8bit',
      authMode: 'none',
    })).rejects.toThrow('HTTP');

    await expect(store.save({
      expectedVersion: initialVersion,
      protocol: 'openai-audio',
      enabled: true,
      baseUrl: 'https://asr.example.com/v1',
      model: 'whisper-1',
      authMode: 'none',
      apiKey: 'should-not-accept',
    })).rejects.toThrow('免认证');

    const withKey = await store.save({
      expectedVersion: initialVersion,
      protocol: 'openai-audio',
      enabled: true,
      baseUrl: 'https://asr.example.com/v1',
      model: 'whisper-1',
      authMode: 'apiKey',
      apiKey: 'secret-speech-key',
    });
    expect(withKey.hasApiKey).toBe(true);
    expect(withKey.available).toBe(true);
    expect(JSON.stringify(withKey)).not.toContain('secret-speech-key');

    // Editing non-destination fields preserves saved API key.
    const toggled = await store.save({
      expectedVersion: withKey.version,
      protocol: 'openai-audio',
      enabled: false,
      baseUrl: 'https://asr.example.com/v1',
      model: 'whisper-1',
      authMode: 'apiKey',
    });
    expect(toggled.hasApiKey).toBe(true);
    expect(toggled.available).toBe(false);
    expect(store.testConfig().apiKey).toBe('secret-speech-key');

    // Stale expectedVersion triggers 409 conflict.
    await expect(store.save({
      expectedVersion: withKey.version,
      protocol: 'openai-audio',
      enabled: true,
      baseUrl: 'https://asr.example.com/v1',
      model: 'whisper-1',
      authMode: 'apiKey',
    })).rejects.toMatchObject({ code: 'SPEECH_SETTINGS_CONFLICT', statusCode: 409 });

    // Changing destination without supplying a new key fails with SPEECH_API_KEY_REQUIRED.
    await expect(store.save({
      expectedVersion: toggled.version,
      protocol: 'openai-audio',
      enabled: true,
      baseUrl: 'https://other-asr.example.com/v1',
      model: 'whisper-1',
      authMode: 'apiKey',
    })).rejects.toMatchObject({ code: 'SPEECH_API_KEY_REQUIRED', statusCode: 400 });

    // Switching to none clears stored credentials.
    const anon = await store.save({
      expectedVersion: toggled.version,
      protocol: 'openai-audio',
      enabled: true,
      baseUrl: 'https://asr.example.com/v1',
      model: 'whisper-1',
      authMode: 'none',
    });
    expect(anon.hasApiKey).toBe(false);
    expect(store.activeConfig().apiKey).toBe('');
  });

  it('degrades gracefully on corrupt speech-settings.json and allows administrator recovery', async () => {
    const dir = await tempDir();
    await writeFile(join(dir, 'speech-settings.json'), '{not-valid-json', { mode: 0o600 });

    const store = await SpeechSettingsStore.open(dir);
    expect(store.isAvailable()).toBe(false);
    expect(store.view().configured).toBe(false);
    expect(store.view().error).toContain('损坏');

    const recovered = await store.save({
      expectedVersion: store.view().version,
      protocol: 'openai-audio',
      enabled: true,
      baseUrl: 'http://127.0.0.1:8000/v1',
      model: 'Qwen3-ASR-1.7B-8bit',
      authMode: 'none',
      httpConfirmed: true,
    });
    expect(recovered.configured).toBe(true);
    expect(recovered.available).toBe(true);
    expect(recovered.error).toBeUndefined();
  });
});
