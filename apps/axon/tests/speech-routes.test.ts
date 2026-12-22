import { once } from 'node:events';
import { createServer, type IncomingHttpHeaders } from 'node:http';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { AccessStore } from '../src/access/store.js';
import { migrateAdministratorAccounts } from '../src/access/administrator-schema.js';
import { openDatabase } from '../src/access/database.js';
import type { AuthSession } from '../src/contracts/access.js';
import type { AppInfo, SpeechConnectionTestResult, SpeechSettingsView, SpeechTranscriptionResult } from '../src/contracts/index.js';
import { createApp } from '../src/server/app.js';
import { createSilentWavBuffer } from '../src/server/speech-client.js';
import { SessionService } from '../src/session/session-service.js';
import { fakeRuntime, testConfig } from './pi/fake-runtime.js';

const cleanups: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
});

async function listFiles(dir: string, prefix = ''): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  const result: string[] = [];
  for (const entry of entries) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) result.push(...await listFiles(join(dir, entry.name), rel));
    else result.push(rel);
  }
  return result;
}

interface CapturedAsrRequest {
  url: string;
  headers: IncomingHttpHeaders;
  bodyText: string;
  rawBytes: number;
}

async function startMockAsrServer(handler?: (req: CapturedAsrRequest, res: import('node:http').ServerResponse) => void) {
  const captured: CapturedAsrRequest[] = [];
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', chunk => chunks.push(Buffer.from(chunk)));
    req.on('end', () => {
      const body = Buffer.concat(chunks);
      const record: CapturedAsrRequest = {
        url: req.url || '',
        headers: req.headers,
        bodyText: body.toString('utf8'),
        rawBytes: body.byteLength,
      };
      captured.push(record);
      if (handler) {
        handler(record, res);
        return;
      }
      if (req.url === '/redirect') {
        res.writeHead(307, { location: '/v1/audio/transcriptions' }).end();
        return;
      }
      if (req.url === '/plain') {
        res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' }).end('纯文本转写结果');
        return;
      }
      if (req.url === '/missing') {
        res.writeHead(404, { 'content-type': 'application/json' }).end(JSON.stringify({ error: 'not found' }));
        return;
      }
      if (req.url === '/unauthorized') {
        res.writeHead(401, { 'content-type': 'application/json' }).end(JSON.stringify({ error: 'bad key' }));
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ text: '前方化工储罐泄漏，请迅速增援。' }));
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  cleanups.push(() => {
    server.closeAllConnections();
    return new Promise<void>(resolve => server.close(() => resolve()));
  });
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw new Error('Failed to bind mock ASR server');
  return { baseUrl: `http://127.0.0.1:${addr.port}/v1`, origin: `http://127.0.0.1:${addr.port}`, captured };
}

async function setupApp() {
  const dir = await mkdtemp(join(tmpdir(), 'axon-speech-routes-'));
  cleanups.push(() => rm(dir, { recursive: true, force: true }));
  const db = await openDatabase(dir);
  const store = new AccessStore(db);
  await store.saveAccount({
    username: 'operator',
    displayName: '指挥席',
    seatId: 'seat-a',
    seatName: '席位 A',
    password: 'test-password-123',
    createPublicTask: true,
    manageModelSettings: true, // Legacy grant must still be denied on admin speech routes.
  });
  migrateAdministratorAccounts(db);
  await store.saveAdministratorAccount({
    username: 'system-admin',
    displayName: '系统管理员',
    password: 'test-password-123',
  });
  db.close();

  const config = testConfig(dir, {
    seatId: 'seat-a',
    auth: { secret: 'test-only-signing-key-at-least-32-characters', sessionMs: 28_800_000 },
  });
  const fake = await fakeRuntime(config, () => ({ text: '已收到' }));
  const lab = await SessionService.create(config, fake.runtime);
  const app = await createApp(lab);
  cleanups.push(() => app.close());
  return { app, dir, lab };
}

async function login(app: FastifyInstance, username: string) {
  let boot = await app.inject('/api/auth/session');
  let cookie = boot.cookies.map(c => `${c.name}=${c.value}`).join('; ');
  boot = await app.inject({
    method: 'POST',
    url: '/api/auth/login',
    headers: { cookie, origin: 'http://localhost:4310', 'x-csrf-token': boot.json<AuthSession>().csrf! },
    payload: { username, password: 'test-password-123' },
  });
  expect(boot.statusCode, boot.body).toBe(200);
  cookie = boot.cookies.map(c => `${c.name}=${c.value}`).join('; ');
  const auth = boot.json<AuthSession>();
  const headers = {
    cookie,
    origin: 'http://localhost:4310',
    'x-csrf-token': auth.csrf!,
    'x-axon-view': auth.viewId!,
  };
  return {
    auth,
    headers,
    call: (url: string, payload?: object, method: 'POST' | 'PUT' | 'DELETE' = 'POST') =>
      app.inject({ url, method: payload === undefined ? 'GET' : method, headers, ...(payload === undefined ? {} : { payload }) }),
  };
}

describe('speech settings and transcription routes', () => {
  it('enforces administrator-only config, sanitizes /api/info, proxies WAV without disk writes, and hot-disables', async () => {
    const asr = await startMockAsrServer();
    const { app, dir } = await setupApp();

    // Anonymous requests rejected.
    expect((await app.inject('/api/settings/speech')).statusCode).toBe(401);
    expect((await app.inject({ method: 'POST', url: '/api/speech/transcribe', payload: createSilentWavBuffer(500), headers: { 'content-type': 'audio/wav' } })).statusCode).toBe(401);

    const operator = await login(app, 'operator');
    const admin = await login(app, 'system-admin');

    // Business seat (even with legacy manageModelSettings) cannot access admin speech routes.
    expect((await operator.call('/api/settings/speech')).statusCode).toBe(403);
    expect((await operator.call('/api/settings/speech/test', {})).statusCode).toBe(403);

    // Initially unconfigured: /api/info reports speech.enabled = false and transcription returns 503.
    const initialInfo = (await operator.call('/api/info')).json<AppInfo>();
    expect(initialInfo.speech).toEqual({ enabled: false, maxDurationSec: 120 });

    const blockedTranscribe = await app.inject({
      method: 'POST',
      url: '/api/speech/transcribe',
      headers: { ...operator.headers, 'content-type': 'audio/wav' },
      payload: createSilentWavBuffer(500),
    });
    expect(blockedTranscribe.statusCode).toBe(503);
    expect(blockedTranscribe.json().error.code).toBe('SPEECH_NOT_CONFIGURED');

    // Administrator configures anonymous local OpenAI-compatible ASR (e.g. oMLX Qwen3-ASR).
    const initialAdminView = (await admin.call('/api/settings/speech')).json<SpeechSettingsView>();
    expect(initialAdminView.configured).toBe(false);

    const saveRes = await admin.call('/api/settings/speech', {
      expectedVersion: initialAdminView.version,
      protocol: 'openai-audio',
      enabled: true,
      baseUrl: asr.baseUrl,
      model: 'Qwen3-ASR-1.7B-8bit',
      authMode: 'none',
      httpConfirmed: true,
      language: 'zh',
      prompt: '消防救援 储罐泄漏',
    }, 'PUT');
    expect(saveRes.statusCode, saveRes.body).toBe(200);
    const saved = saveRes.json<SpeechSettingsView>();
    expect(saved.available).toBe(true);

    // /api/info now enables speech without leaking endpoint, model or prompt.
    const enabledInfoRes = await operator.call('/api/info');
    expect(enabledInfoRes.json<AppInfo>().speech).toEqual({ enabled: true, maxDurationSec: 120 });
    for (const secret of [asr.baseUrl, 'Qwen3-ASR-1.7B-8bit', '储罐泄漏']) {
      expect(enabledInfoRes.body).not.toContain(secret);
    }

    // Administrator tests connection via 0.5s silent WAV probe.
    const testRes = await admin.call('/api/settings/speech/test', {});
    expect(testRes.statusCode, testRes.body).toBe(200);
    const testBody = testRes.json<SpeechConnectionTestResult>();
    expect(testBody).toMatchObject({ ok: true, httpStatus: 200, resolvedPath: '/v1/audio/transcriptions' });
    expect(asr.captured).toHaveLength(1);
    expect(asr.captured[0]!.headers.authorization).toBeUndefined();
    expect(asr.captured[0]!.bodyText).toContain('name="model"');
    expect(asr.captured[0]!.bodyText).toContain('Qwen3-ASR-1.7B-8bit');
    expect(asr.captured[0]!.bodyText).toContain('RIFF');

    // Business seat transcribes WAV audio; verify multipart fields and zero audio files on disk.
    const filesBefore = await listFiles(dir);
    const transcribeRes = await app.inject({
      method: 'POST',
      url: '/api/speech/transcribe',
      headers: { ...operator.headers, 'content-type': 'audio/wav' },
      payload: createSilentWavBuffer(600),
    });
    expect(transcribeRes.statusCode, transcribeRes.body).toBe(200);
    expect(transcribeRes.json<SpeechTranscriptionResult>()).toMatchObject({ text: '前方化工储罐泄漏，请迅速增援。' });
    expect(asr.captured[1]!.bodyText).toContain('name="language"');
    expect(asr.captured[1]!.bodyText).toContain('zh');
    expect(asr.captured[1]!.bodyText).toContain('消防救援 储罐泄漏');

    const filesAfter = await listFiles(dir);
    expect(filesAfter).toEqual(filesBefore);
    expect(filesAfter.some(file => file.endsWith('.wav'))).toBe(false);

    // Administrator in private authoring chat can also transcribe.
    const adminTranscribe = await app.inject({
      method: 'POST',
      url: '/api/speech/transcribe',
      headers: { ...admin.headers, 'content-type': 'audio/wav' },
      payload: createSilentWavBuffer(500),
    });
    expect(adminTranscribe.statusCode).toBe(200);

    // Invalid content-type, invalid WAV header, and missing CSRF are rejected.
    expect((await app.inject({
      method: 'POST',
      url: '/api/speech/transcribe',
      headers: { ...operator.headers, 'content-type': 'application/json' },
      payload: JSON.stringify({ audio: 'bad' }),
    })).statusCode).toBe(415);

    expect((await app.inject({
      method: 'POST',
      url: '/api/speech/transcribe',
      headers: { ...operator.headers, 'content-type': 'audio/wav' },
      payload: Buffer.from('not-a-valid-wav-file-at-all-even-if-longer-than-44-bytes-000000'),
    })).statusCode).toBe(400);

    expect((await app.inject({
      method: 'POST',
      url: '/api/speech/transcribe',
      headers: { cookie: operator.headers.cookie, origin: operator.headers.origin, 'content-type': 'audio/wav' },
      payload: createSilentWavBuffer(500),
    })).statusCode).toBe(403);

    // Administrator switches to API Key + custom plain-text path; verify Bearer header and text/plain support.
    const keyRes = await admin.call('/api/settings/speech', {
      expectedVersion: saved.version,
      protocol: 'openai-audio',
      enabled: true,
      baseUrl: asr.origin,
      transcriptionPath: '/plain',
      model: 'Qwen3-ASR-1.7B-8bit',
      authMode: 'apiKey',
      apiKey: 'secret-token-xyz',
      httpConfirmed: true,
    }, 'PUT');
    expect(keyRes.statusCode, keyRes.body).toBe(200);
    const keySaved = keyRes.json<SpeechSettingsView>();
    const plainRes = await app.inject({
      method: 'POST',
      url: '/api/speech/transcribe',
      headers: { ...operator.headers, 'content-type': 'audio/wav' },
      payload: createSilentWavBuffer(500),
    });
    expect(plainRes.statusCode).toBe(200);
    expect(plainRes.json<SpeechTranscriptionResult>().text).toBe('纯文本转写结果');
    expect(asr.captured.at(-1)?.headers.authorization).toBe('Bearer secret-token-xyz');

    // Administrator disables speech -> /api/info hides mic & transcribe immediately returns 503.
    const disableRes = await admin.call('/api/settings/speech', {
      expectedVersion: keySaved.version,
      protocol: 'openai-audio',
      enabled: false,
      baseUrl: asr.origin,
      transcriptionPath: '/plain',
      model: 'Qwen3-ASR-1.7B-8bit',
      authMode: 'apiKey',
      httpConfirmed: true,
    }, 'PUT');
    expect(disableRes.statusCode).toBe(200);
    expect((await operator.call('/api/info')).json<AppInfo>().speech?.enabled).toBe(false);
    expect((await app.inject({
      method: 'POST',
      url: '/api/speech/transcribe',
      headers: { ...operator.headers, 'content-type': 'audio/wav' },
      payload: createSilentWavBuffer(500),
    })).statusCode).toBe(503);
  });

  it('classifies redirect, 401 and 404 failures on connection test without leaking API keys', async () => {
    const asr = await startMockAsrServer();
    const { app } = await setupApp();
    const admin = await login(app, 'system-admin');

    let version = (await admin.call('/api/settings/speech')).json<SpeechSettingsView>().version;
    for (const [path, category] of [['/redirect', 'policy'], ['/unauthorized', 'auth'], ['/missing', 'not_found']] as const) {
      const saved = (await admin.call('/api/settings/speech', {
        expectedVersion: version,
        protocol: 'openai-audio',
        enabled: true,
        baseUrl: asr.origin,
        transcriptionPath: path,
        model: 'Qwen3-ASR-1.7B-8bit',
        authMode: 'apiKey',
        apiKey: 'do-not-leak-secret-key',
        httpConfirmed: true,
      }, 'PUT')).json<SpeechSettingsView>();
      version = saved.version;
      const result = (await admin.call('/api/settings/speech/test', {})).json<SpeechConnectionTestResult>();
      expect(result.ok).toBe(false);
      expect(result.category).toBe(category);
      expect(JSON.stringify(result)).not.toContain('do-not-leak-secret-key');
    }
  });
});
