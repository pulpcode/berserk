import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { openDatabase } from '../src/access/database.js';
import { AccessStore } from '../src/access/store.js';
import { loadConfig, loadServerConfig } from '../src/server/config.js';
import { createApp } from '../src/server/app.js';
import { SessionService } from '../src/session/session-service.js';
import { fakeRuntime } from './pi/fake-runtime.js';

describe('explicit direct HTTP/HTTPS and reverse proxy access', () => {
  const login = { LAB_SESSION_SECRET: 'test-secret-with-at-least-32-characters' };

  it('defaults to loopback and supports both HTTP and HTTPS public origins in login mode', () => {
    expect(loadConfig(login).listenHost).toBe('127.0.0.1');
    expect(() => loadConfig({ ...login, LAB_LISTEN_HOST: '0.0.0.0' })).toThrow('LAB_PUBLIC_ORIGIN');
    expect(() => loadConfig({ LAB_AUTH_MODE: 'test', LAB_PUBLIC_ORIGIN: 'http://192.0.2.10:4315' })).toThrow('正式登录');
    expect(() => loadConfig({ LAB_AUTH_MODE: 'test', LAB_PUBLIC_ORIGIN: 'https://axon.example.com' })).toThrow('正式登录');
    expect(loadConfig({ ...login, LAB_LISTEN_HOST: '0.0.0.0', LAB_PUBLIC_ORIGIN: 'http://192.0.2.10:4315' }))
      .toMatchObject({ listenHost: '0.0.0.0', publicOrigin: 'http://192.0.2.10:4315', trustProxy: false });
    expect(loadConfig({ ...login, LAB_LISTEN_HOST: '0.0.0.0', LAB_PUBLIC_ORIGIN: 'https://axon.example.com', LAB_TRUST_PROXY: 'true' }))
      .toMatchObject({ listenHost: '0.0.0.0', publicOrigin: 'https://axon.example.com', trustProxy: true });
  });

  it('rejects malformed origins, credentials, paths and unsupported listeners', () => {
    for (const value of ['', '*', 'null', 'http://0.0.0.0:4315', 'ftp://example.com', 'http://user:pass@example.com', 'http://example.com/', 'http://example.com/path', 'http://example.com?q=x', 'http://example.com#fragment']) {
      expect(() => loadConfig({ ...login, LAB_PUBLIC_ORIGIN: value })).toThrow('LAB_PUBLIC_ORIGIN');
    }
    expect(() => loadConfig({ ...login, LAB_LISTEN_HOST: 'invalid' })).toThrow('LAB_LISTEN_HOST');
    expect(() => loadConfig({ ...login, LAB_TRUST_PROXY: 'yes' })).toThrow('LAB_TRUST_PROXY');
  });

  it('treats blank optional .env entries as unset in loadServerConfig', () => {
    const cfg = loadServerConfig({
      ...login,
      LAB_PUBLIC_ORIGIN: '',
      LAB_TRUST_PROXY: '',
      LAB_HOST_DATA_DIR: '',
      LAB_EXECUTION_UID: '',
      LLM_CONTEXT_WINDOW: '',
      LLM_THINKING_MODE: '',
      LLM_REQUEST_TIMEOUT_MS: '',
      AGENT_RUN_TIMEOUT_MS: '   ',
    });
    expect(cfg.publicOrigin).toBeUndefined();
    expect(cfg.trustProxy).toBe(false);
    expect(cfg.execution?.hostMountMapping).toBeUndefined();
  });

  it('enables Secure session cookies under HTTPS publicOrigin', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'axon-https-cookie-'));
    try {
      const config = loadServerConfig({
        ...login,
        LAB_DATA_DIR: dir,
        LAB_LISTEN_HOST: '0.0.0.0',
        LAB_PUBLIC_ORIGIN: 'https://axon.example.com',
        LAB_TRUST_PROXY: 'true',
        LAB_EXECUTION_ENABLED: 'false',
      });
      const db = await openDatabase(dir);
      try {
        await new AccessStore(db).saveAccount({
          username: 'op1',
          displayName: '席位一',
          seatId: 'seat-a',
          seatName: '席位一',
          password: 'StrongPassword123!',
          createPublicTask: true,
          manageModelSettings: false,
          viewWorkOverview: false,
        });
      } finally {
        db.close();
      }
      const { runtime } = await fakeRuntime(config, () => ({ text: 'ok' }));
      const lab = await SessionService.create(config, runtime);
      const app = await createApp(lab, false);
      try {
        const res = await app.inject({
          url: '/api/auth/session',
          headers: { host: 'axon.example.com', 'x-forwarded-proto': 'https', 'x-forwarded-for': '203.0.113.10' },
        });
        expect(res.statusCode).toBe(200);
        const setCookie = String(res.headers['set-cookie'] ?? '');
        expect(setCookie).toContain('axon.session=');
        expect(setCookie).toContain('Secure');
      } finally {
        await app.close();
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
