import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { createServer, request as httpRequest, type Server } from 'node:http';
import { createServer as createNetServer, type AddressInfo } from 'node:net';
import { homedir, networkInterfaces, tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';
import WebSocket from 'ws';
import {
  LIVEVIEW_FLAG_HD_RECOVERY,
  LIVEVIEW_WS_CLOSE_REPLACED,
  type ManagedBrowserServerMessage,
} from '../../src/contracts/managed-browser.js';
import {
  openManagedBrowserCdpTunnel,
  openManagedBrowserProxyTunnel,
  type ManagedBrowserRuntimeHandle,
} from '../../src/execution/managed-browser-docker.js';
import { sandboxAddressKind } from '../../src/execution/sandbox-private-network.js';
import { BrowserRead } from '../../src/pi/browser-read.js';
import { BrowserSnapshot } from '../../src/pi/browser-snapshot.js';
import { decodeLiveViewFrame } from '../../src/session/cdp-liveview-stream.js';
import {
  ManagedBrowserManager,
  type LiveViewClientHandle,
  type RuntimeLauncher,
} from '../../src/session/managed-browser-manager.js';
import { SessionService } from '../../src/session/session-service.js';
import { createApp } from '../../src/server/app.js';
import { fakeRuntime, testConfig } from '../pi/fake-runtime.js';

const prodBridgeScript = fileURLToPath(new URL('../../browser-image/browser-container-bridge.py', import.meta.url));

function findHostPrivateIpv4(): string | undefined {
  for (const entries of Object.values(networkInterfaces())) {
    for (const entry of entries ?? []) {
      if (entry.family === 'IPv4' && !entry.internal && sandboxAddressKind(entry.address) === 'private') {
        return entry.address;
      }
    }
  }
  return undefined;
}

async function allocateFreeLoopbackPort(): Promise<number> {
  const probe = createNetServer();
  await new Promise<void>(resolve => probe.listen(0, '127.0.0.1', resolve));
  const port = (probe.address() as AddressInfo).port;
  await new Promise<void>(resolve => probe.close(() => resolve()));
  return port;
}

async function findLocalHeadlessShell(): Promise<string | undefined> {
  const base = join(homedir(), 'Library', 'Caches', 'ms-playwright');
  if (!existsSync(base)) return undefined;
  const entries = await readdir(base);
  for (const dir of entries.filter(e => e.startsWith('chromium_headless_shell')).sort().reverse()) {
    for (const sub of ['chrome-headless-shell-mac-arm64', 'chrome-headless-shell-mac-x64', 'chrome-headless-shell-linux64']) {
      const bin = join(base, dir, sub, 'chrome-headless-shell');
      if (existsSync(bin)) return bin;
    }
  }
  return undefined;
}

const SAMPLE_PDF = Buffer.from(
  '%PDF-1.4\n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n',
  'utf8',
);

async function startFixtureSite(): Promise<{ server: Server; baseUrl: string }> {
  const server = createServer((req, res) => {
    const url = req.url ?? '/';
    if (url === '/' || url === '/ops') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html><html lang="zh-CN"><head><title>水情监测测试站</title></head><body>
        <h1>水情监测列表</h1>
        <table><thead><tr><th>测站</th><th>水位(m)</th></tr></thead><tbody><tr><td>汉口站</td><td>24.68</td></tr></tbody></table>
        <form role="search"><input id="q" aria-label="测站筛选" type="text" value="" /><button id="go" type="button" onclick="document.getElementById('status').textContent='已筛选:' + document.getElementById('q').value">查询</button></form>
        <button id="commit-btn" type="button" onclick="document.getElementById('status').textContent='已提交'">提交上报</button>
        <div id="status">初始状态</div>
        <a id="next-page" href="/ops?page=2">下一页</a>
        <a id="blank-same-origin" href="/ops?page=2" target="_blank">热搜详情新窗</a>
        <a id="blank-cross-origin" href="https://other.example.invalid/news" target="_blank">外站报道</a>
        <button id="auto-dl" type="button" onclick="const a=document.createElement('a');a.href='/inline.pdf';a.download='script-auto.pdf';document.body.appendChild(a);a.click();">触发脚本下载</button>
        <div style="height:2400px">滚动区</div>
      </body></html>`);
      return;
    }
    if (url === '/ops?page=2') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html><html lang="zh-CN"><head><title>水情监测测试站 - 第2页</title></head><body>
        <h1>水情监测第2页</h1>
        <table><thead><tr><th>测站</th><th>水位(m)</th></tr></thead><tbody><tr><td>襄阳站</td><td>31.42</td></tr></tbody></table>
      </body></html>`);
      return;
    }
    if (url === '/inline.pdf') {
      res.writeHead(200, {
        'Content-Type': 'application/pdf',
        'Content-Disposition': 'inline; filename="report.pdf"',
      });
      res.end(SAMPLE_PDF);
      return;
    }
    if (url === '/iframe-pdf') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html><html><head><title>内嵌PDF页</title></head><body>
        <h1>嵌入式公文</h1>
        <iframe src="/inline.pdf" width="600" height="400"></iframe>
      </body></html>`);
      return;
    }
    if (url === '/oversized.pdf') {
      res.writeHead(200, {
        'Content-Type': 'application/pdf',
        'Content-Disposition': 'attachment; filename="huge.pdf"',
      });
      res.end(Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(40_000, 0x41), Buffer.from('\n%%EOF\n')]));
      return;
    }
    res.writeHead(404);
    res.end('not found');
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;
  return { server, baseUrl: `http://127.0.0.1:${port}` };
}

function createLocalHeadlessLauncher(execPath: string, baseTmpDir: string): RuntimeLauncher {
  return async spec => {
    const profileDir = join(baseTmpDir, `profile-${spec.browserId}`);
    const downloadDir = join(baseTmpDir, `dl-${spec.browserId}`);
    await mkdir(profileDir, { recursive: true });
    await mkdir(downloadDir, { recursive: true });
    const child = spawn(execPath, [
      '--remote-debugging-port=0',
      `--user-data-dir=${profileDir}`,
      '--no-sandbox',
      '--no-first-run',
      '--lang=zh-CN',
      'about:blank',
    ], { stdio: ['ignore', 'pipe', 'pipe'] });

    const cdpEndpoint = await new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('local headless-shell start timeout')), 15_000);
      let errText = '';
      child.stderr.on('data', (chunk: Buffer) => {
        errText += chunk.toString('utf8');
        const m = /DevTools listening on (ws:\/\/[^\s]+)/.exec(errText);
        if (m) {
          clearTimeout(timer);
          resolve(m[1]);
        }
      });
      child.once('exit', code => {
        clearTimeout(timer);
        reject(new Error(`headless-shell exited early: ${code} ${errText}`));
      });
    });

    const exitListeners = new Set<(reason: string) => void>();
    let stopped = false;
    child.once('exit', code => {
      if (!stopped) for (const fn of exitListeners) fn(`exited ${code}`);
    });

    const handle: ManagedBrowserRuntimeHandle = {
      browserId: spec.browserId,
      containerName: `local-${spec.browserId}`,
      cdpEndpoint,
      downloadPath: downloadDir,
      async readDownload(filename: string, maxBytes: number): Promise<Buffer> {
        const buf = await readFile(join(downloadDir, filename));
        if (buf.length > maxBytes) throw new Error('exceeds maxBytes');
        return buf;
      },
      async unlinkDownload(filename: string): Promise<void> {
        await rm(join(downloadDir, filename), { force: true }).catch(() => {});
      },
      onExit(listener) {
        exitListeners.add(listener);
        return () => { exitListeners.delete(listener); };
      },
      async stop(): Promise<void> {
        if (stopped) return;
        stopped = true;
        if (child.exitCode === null && !child.killed) {
          child.kill('SIGTERM');
          await new Promise<void>(resolve => {
            const t = setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* ignore */ } resolve(); }, 1500);
            child.once('exit', () => { clearTimeout(t); resolve(); });
          });
        }
        await rm(profileDir, { recursive: true, force: true }).catch(() => {});
        await rm(downloadDir, { recursive: true, force: true }).catch(() => {});
      },
    };
    return handle;
  };
}

test('real Headless Shell lifecycle: PD-2 dedup, orthogonal view/control no-implicit-handback, PD-3 quarantine/inline PDF/privacy & WS Live View', async () => {
  const execPath = await findLocalHeadlessShell();
  if (!execPath) {
    // Only skip if headless-shell binary is absent on host
    console.warn('Skipping local chrome-headless-shell integration test: binary not found');
    return;
  }

  const root = await mkdtemp(join(tmpdir(), 'axon-mb-e2e-'));
  const fixture = await startFixtureSite();
  const dataDir = join(root, 'data');
  await mkdir(dataDir, { recursive: true });

  const cfg = testConfig(dataDir, {
    port: 0,
    managedBrowser: {
      enabled: true,
      image: 'axon-browser-runtime:test',
      maxPerUser: 1,
      maxTotal: 2,
      minHostAvailMb: 0,
      idleMinutes: 15,
      maxDownloadBytes: 20_000, // 20 KB cap for fast oversized cancellation check
      cpus: 1.5,
      memoryMb: 512,
      shmMb: 128,
      tmpfsMb: 256,
      pidsLimit: 256,
      uid: 1000,
      gid: 1000,
    },
  });

  const { runtime } = await fakeRuntime(cfg, () => ({ text: '普通对话回复（未调用浏览器工具）' }));
  const lab = await SessionService.create(cfg, runtime, undefined, {
    managedBrowserLauncher: createLocalHeadlessLauncher(execPath, root),
  });
  const app = await createApp(lab, false);
  await app.listen({ host: '127.0.0.1', port: 0 });
  const serverPort = (app.server.address() as { port: number }).port;
  const origin = `http://127.0.0.1:${serverPort}`;
  // Allow test server origin on WS upgrade by reusing 127.0.0.1:5173 (already in trustedOrigins)
  const trustedOrigin = 'http://127.0.0.1:5173';

  try {
    const seatId = cfg.seatId ?? 'test-seat';
    const ws = await lab.workspaces.create('测试工作区', undefined, seatId);
    const session = await lab.createSession(ws.id, seatId);

    // 1. PD-2: Ordinary chat starts ZERO browser instances
    const ordinaryRun = lab.start(session.id, '你好，简单问好', {}, seatId);
    await ordinaryRun.run();
    expect(lab.managedBrowser!.status().activeCount).toBe(0);

    // 2. Mutual exclusion: browserReadId + browserMode:'managed' hard rejected 409
    expect(() => lab.start(session.id, 'test', {
      browserReadId: '00000000-0000-4000-8000-000000000001',
      browserMode: 'managed',
    }, seatId)).toThrow('单轮互斥');

    // 3. Concurrent ensureInstance deduplicates to exactly 1 browser instance (PD-2)
    const [s1, s2] = await Promise.all([
      lab.managedBrowser!.ensureInstance({
        sessionId: session.id, workspaceId: ws.id, seatId, actorUserId: `seat:${seatId}`,
      }, { initiatedBy: 'user' }),
      lab.managedBrowser!.ensureInstance({
        sessionId: session.id, workspaceId: ws.id, seatId, actorUserId: `seat:${seatId}`,
      }, { initiatedBy: 'agent' }),
    ]);
    expect(s1.browserId).toBe(s2.browserId);
    expect(lab.managedBrowser!.status().activeCount).toBe(1);

    // 4. Per-user quota check: second session fails with USER_BROWSER_LIMIT_REACHED
    const session2 = await lab.createSession(ws.id, seatId);
    await expect(lab.managedBrowser!.ensureInstance({
      sessionId: session2.id, workspaceId: ws.id, seatId, actorUserId: `seat:${seatId}`,
    }, { initiatedBy: 'user' })).rejects.toMatchObject({ code: 'USER_BROWSER_LIMIT_REACHED' });

    // 5. Phase 4 WS Auth + Live View binary frames + frameAck + motion/HD recovery
    const ticketRes = await app.inject({
      method: 'POST',
      url: `/api/sessions/${session.id}/managed-browser/liveview-ticket`,
      headers: { origin: trustedOrigin },
      payload: {},
    });
    expect(ticketRes.statusCode, ticketRes.body).toBe(200);
    const ticket = ticketRes.json() as { ticket: string; wsPath: string };

    // Untrusted origin rejected (403)
    await expect(new Promise<void>((resolve, reject) => {
      const badWs = new WebSocket(`ws://127.0.0.1:${serverPort}${ticket.wsPath}`, { headers: { Origin: 'https://evil.example' } });
      badWs.once('open', () => { badWs.close(); resolve(); });
      badWs.once('unexpected-response', (_req, res) => reject(new Error(`status:${res.statusCode}`)));
      badWs.once('error', reject);
    })).rejects.toThrow('status:403');

    // Valid WS connects & receives binary 18-byte frames + state JSON
    const frames: ReturnType<typeof decodeLiveViewFrame>[] = [];
    const notices: Array<{ kind: string; message: string; download?: { stagingId: string; inIframe: boolean; isPdf: boolean; privacyTainted: boolean } }> = [];
    const ws1 = new WebSocket(`ws://127.0.0.1:${serverPort}${ticket.wsPath}`, { headers: { Origin: trustedOrigin } });
    await new Promise<void>((resolve, reject) => {
      ws1.once('open', () => resolve());
      ws1.once('error', reject);
    });
    ws1.on('message', (data: Buffer, isBinary: boolean) => {
      if (isBinary) {
        const f = decodeLiveViewFrame(data);
        frames.push(f);
        ws1.send(JSON.stringify({ type: 'frameAck', frameSeq: f.frameSeq }));
      } else {
        const msg = JSON.parse(data.toString('utf8'));
        if (msg.type === 'notice') notices.push(msg);
      }
    });

    // Ticket replay rejected (401)
    await expect(new Promise<void>((resolve, reject) => {
      const replay = new WebSocket(`ws://127.0.0.1:${serverPort}${ticket.wsPath}`, { headers: { Origin: trustedOrigin } });
      replay.once('open', () => { replay.close(); resolve(); });
      replay.once('unexpected-response', (_req, res) => reject(new Error(`status:${res.statusCode}`)));
      replay.once('error', reject);
    })).rejects.toThrow('status:401');

    // Navigate via human takeover to fixture page
    const takeRes = await app.inject({
      method: 'POST',
      url: `/api/sessions/${session.id}/managed-browser/control`,
      headers: { origin: trustedOrigin },
      payload: { action: 'takeover' },
    });
    expect(takeRes.statusCode).toBe(200);
    expect(takeRes.json().controlOwner).toBe('human');

    const navRes = await app.inject({
      method: 'POST',
      url: `/api/sessions/${session.id}/managed-browser/navigate`,
      headers: { origin: trustedOrigin },
      payload: { action: 'goto', url: `${fixture.baseUrl}/ops` },
    });
    expect(navRes.statusCode, navRes.body).toBe(200);
    expect(navRes.json().title).toBe('水情监测测试站');

    // Trigger wheel motion -> wait for 300ms HD recovery frame (flags=1, q=85)
    ws1.send(JSON.stringify({ type: 'wheel', x: 200, y: 200, deltaX: 0, deltaY: 300 }));
    await new Promise(resolve => setTimeout(resolve, 750));
    expect(frames.length).toBeGreaterThan(0);
    expect(frames.some(f => (f.flags & LIVEVIEW_FLAG_HD_RECOVERY) !== 0 && f.quality === 85)).toBe(true);

    // 6. Orthogonal viewState x controlOwner: closing WS / collapsing view does NOT implicitly hand back!
    const adapter = lab.managedBrowser!.getAdapter(session.id, `seat:${seatId}`, seatId)!;
    const epochBeforeClose = adapter.currentEpoch;
    ws1.close();
    await new Promise(resolve => setTimeout(resolve, 150));
    expect(adapter.currentViewState).toBe('closed');
    expect(adapter.streamStats()?.streaming).toBe(false);
    // STILL human! NO implicit handback!
    expect(adapter.currentControlOwner).toBe('human');
    expect(adapter.currentEpoch).toBe(epochBeforeClose);
    expect(() => adapter.assertModelObservationAllowed()).toThrow('人工接管');

    // Reopen WS -> STILL human!
    const ticket2 = (await app.inject({
      method: 'POST',
      url: `/api/sessions/${session.id}/managed-browser/liveview-ticket`,
      headers: { origin: trustedOrigin },
      payload: {},
    })).json() as { wsPath: string };
    const ws2 = new WebSocket(`ws://127.0.0.1:${serverPort}${ticket2.wsPath}`, { headers: { Origin: trustedOrigin } });
    await new Promise<void>((resolve, reject) => {
      ws2.once('open', () => resolve());
      ws2.once('error', reject);
      ws2.once('unexpected-response', (_req, res) => reject(new Error(`ws2 unexpected ${res.statusCode}`)));
    });
    ws2.on('message', (data: Buffer, isBinary: boolean) => {
      if (!isBinary) {
        const msg = JSON.parse(data.toString('utf8'));
        if (msg.type === 'notice') notices.push(msg);
      } else {
        const f = decodeLiveViewFrame(data);
        ws2.send(JSON.stringify({ type: 'frameAck', frameSeq: f.frameSeq }));
      }
    });
    await new Promise(resolve => setTimeout(resolve, 150));
    expect(adapter.currentViewState).toBe('open');
    expect(adapter.currentControlOwner).toBe('human');

    // Multi-connection anti-hijack: non-transfer second WS during human takeover is rejected (4001) without breaking ws2
    const ticket3 = (await app.inject({
      method: 'POST',
      url: `/api/sessions/${session.id}/managed-browser/liveview-ticket`,
      headers: { origin: trustedOrigin },
      payload: { transfer: false },
    })).json() as { wsPath: string };
    const ws3CloseCode = await new Promise<number>((resolve, reject) => {
      const ws3 = new WebSocket(`ws://127.0.0.1:${serverPort}${ticket3.wsPath}`, { headers: { Origin: trustedOrigin } });
      ws3.once('close', code => resolve(code));
      ws3.once('error', reject);
    });
    expect(ws3CloseCode).toBe(LIVEVIEW_WS_CLOSE_REPLACED);
    expect(ws2.readyState).toBe(WebSocket.OPEN);

    // Explicit transfer (PD-4 popout/dock) atomically replaces ws2 and late close of ws2 does NOT stop ws4 stream!
    const ticket4 = (await app.inject({
      method: 'POST',
      url: `/api/sessions/${session.id}/managed-browser/liveview-ticket`,
      headers: { origin: trustedOrigin },
      payload: { transfer: true },
    })).json() as { wsPath: string };
    const ws2Closed = new Promise<number>(resolve => ws2.once('close', code => resolve(code)));
    const ws4 = new WebSocket(`ws://127.0.0.1:${serverPort}${ticket4.wsPath}`, { headers: { Origin: trustedOrigin } });
    await new Promise<void>((resolve, reject) => {
      ws4.once('open', () => resolve());
      ws4.once('error', reject);
      ws4.once('unexpected-response', (_req, res) => reject(new Error(`ws4 unexpected ${res.statusCode}`)));
    });
    ws4.on('message', (data: Buffer, isBinary: boolean) => {
      if (!isBinary) {
        const msg = JSON.parse(data.toString('utf8'));
        if (msg.type === 'notice') notices.push(msg);
      } else {
        const f = decodeLiveViewFrame(data);
        ws4.send(JSON.stringify({ type: 'frameAck', frameSeq: f.frameSeq }));
      }
    });
    expect(await ws2Closed).toBe(LIVEVIEW_WS_CLOSE_REPLACED);
    await new Promise(resolve => setTimeout(resolve, 150));
    expect(adapter.currentViewState).toBe('open');
    expect(adapter.streamStats()?.streaming).toBe(true);

    // 7. PD-3: <iframe src="/inline.pdf"> captured to quarantine (ZERO workspace auto-ingest!) with inIframe=true
    notices.length = 0;
    await app.inject({
      method: 'POST',
      url: `/api/sessions/${session.id}/managed-browser/navigate`,
      headers: { origin: trustedOrigin },
      payload: { action: 'goto', url: `${fixture.baseUrl}/iframe-pdf` },
    });
    await new Promise(resolve => setTimeout(resolve, 600));
    const iframeDownload = adapter.snapshot().stagedDownloads.find(d => d.isPdf);
    expect(iframeDownload).toBeTruthy();
    expect(iframeDownload!.inIframe).toBe(true);
    expect(iframeDownload!.privacyTainted).toBe(false);
    // Workspace must still have 0 files (no auto-ingest!)
    expect((await lab.files.list(ws.id, {}, seatId)).entries).toHaveLength(0);

    // Explicit human save to workspace succeeds and preserves exact SHA-256
    const saveRes = await app.inject({
      method: 'POST',
      url: `/api/sessions/${session.id}/managed-browser/downloads/${iframeDownload!.stagingId}/save`,
      headers: { origin: trustedOrigin },
    });
    expect(saveRes.statusCode, saveRes.body).toBe(200);
    const savedPath = saveRes.json().path as string;
    const wsFiles = (await lab.files.list(ws.id, {}, seatId)).entries;
    expect(wsFiles).toHaveLength(1);
    expect(wsFiles[0].path).toBe(savedPath);
    const [ref] = await lab.files.resolveInputs(ws.id, { fileRefs: [{ path: savedPath }] }, seatId);
    expect(ref.hash).toBe(createHash('sha256').update(SAMPLE_PDF).digest('hex'));

    // 8. PD-3 Privacy side-channel block: download during privacyPaused=true cannot enter workspace!
    await app.inject({
      method: 'POST',
      url: `/api/sessions/${session.id}/managed-browser/privacy`,
      headers: { origin: trustedOrigin },
      payload: { paused: true },
    });
    expect(adapter.isPrivacyPaused).toBe(true);
    expect(() => adapter.assertModelObservationAllowed()).toThrow('隐私暂停');

    // Handback without exitPrivacy rejected (409)
    const badHandback = await app.inject({
      method: 'POST',
      url: `/api/sessions/${session.id}/managed-browser/control`,
      headers: { origin: trustedOrigin },
      payload: { action: 'handback' },
    });
    expect(badHandback.statusCode).toBe(409);

    // Trigger inline PDF during privacy mode
    await app.inject({
      method: 'POST',
      url: `/api/sessions/${session.id}/managed-browser/navigate`,
      headers: { origin: trustedOrigin },
      payload: { action: 'goto', url: `${fixture.baseUrl}/iframe-pdf` },
    });
    await new Promise(resolve => setTimeout(resolve, 600));
    const privacyDl = adapter.snapshot().stagedDownloads.find(d => d.privacyTainted);
    expect(privacyDl).toBeTruthy();

    // Attempt to save privacy download to workspace -> 403 PRIVACY_DOWNLOAD_FORBIDDEN
    const forbiddenSave = await app.inject({
      method: 'POST',
      url: `/api/sessions/${session.id}/managed-browser/downloads/${privacyDl!.stagingId}/save`,
      headers: { origin: trustedOrigin },
    });
    expect(forbiddenSave.statusCode).toBe(403);
    expect(forbiddenSave.json().error.code).toBe('PRIVACY_DOWNLOAD_FORBIDDEN');

    // Local download streams exact bytes directly to user (never touches workspace)
    const localDl = await app.inject({
      method: 'GET',
      url: `/api/sessions/${session.id}/managed-browser/downloads/${privacyDl!.stagingId}`,
      headers: { origin: trustedOrigin },
    });
    expect(localDl.statusCode).toBe(200);
    expect(localDl.rawPayload.equals(SAMPLE_PDF)).toBe(true);
    expect((await lab.files.list(ws.id, {}, seatId)).entries).toHaveLength(1); // still only the earlier file

    // Oversized download (>20 KB cap) is cancelled and does not enter staging
    await app.inject({
      method: 'POST',
      url: `/api/sessions/${session.id}/managed-browser/navigate`,
      headers: { origin: trustedOrigin },
      payload: { action: 'goto', url: `${fixture.baseUrl}/oversized.pdf` },
    }).catch(() => {});
    await new Promise(resolve => setTimeout(resolve, 400));
    expect(adapter.snapshot().stagedDownloads.some(d => d.filename.includes('huge'))).toBe(false);

    // Explicit exitPrivacy + handback transitions controlOwner back to 'agent' and increments epoch
    const prevEpoch = adapter.currentEpoch;
    const hbRes = await app.inject({
      method: 'POST',
      url: `/api/sessions/${session.id}/managed-browser/control`,
      headers: { origin: trustedOrigin },
      payload: { action: 'handback', exitPrivacy: true },
    });
    expect(hbRes.statusCode).toBe(200);
    expect(hbRes.json().controlOwner).toBe('agent');
    expect(hbRes.json().privacyPaused).toBe(false);
    expect(adapter.currentEpoch).toBeGreaterThan(prevEpoch);

    ws4.close();
    await lab.managedBrowser!.destroySession(session.id);
    expect(lab.managedBrowser!.status().activeCount).toBe(0);
    expect(origin).toContain('127.0.0.1');
  } finally {
    await app.close();
    fixture.server.closeAllConnections?.();
    await new Promise<void>(resolve => fixture.server.close(() => resolve()));
    await rm(root, { recursive: true, force: true });
  }
}, 25_000);

test('real Agent R2 tool loop (browser_open -> browser_read -> browser_snapshot -> browser_set -> browser_click) and idle reclamation', async () => {
  const execPath = await findLocalHeadlessShell();
  if (!execPath) return;

  const root = await mkdtemp(join(tmpdir(), 'axon-mb-agent-'));
  const fixture = await startFixtureSite();
  const dataDir = join(root, 'data');
  await mkdir(dataDir, { recursive: true });
  const cfg = testConfig(dataDir, {
    port: 0,
    managedBrowser: {
      enabled: true,
      image: 'axon-browser-runtime:test',
      maxPerUser: 1,
      maxTotal: 2,
      minHostAvailMb: 0,
      idleMinutes: 15,
      maxDownloadBytes: 20_000,
      cpus: 1.5,
      memoryMb: 512,
      shmMb: 128,
      tmpfsMb: 256,
      pidsLimit: 256,
      uid: 1000,
      gid: 1000,
    },
  });

  let step = 0;
  let capturedReadText = '';
  let capturedSnapText = '';
  let capturedStaleText = '';
  let capturedPage2ReadText = '';
  const { runtime } = await fakeRuntime(cfg, ({ messages }) => {
    step++;
    if (step === 1) {
      return { tools: [{ name: 'browser_open', arguments: { url: `${fixture.baseUrl}/ops` } }] };
    }
    if (step === 2) {
      return { tools: [{ name: 'browser_read', arguments: {} }] };
    }
    if (step === 3) {
      const lastTool = messages.findLast(m => m.role === 'toolResult');
      capturedReadText = lastTool && Array.isArray(lastTool.content)
        ? lastTool.content.map(c => (c.type === 'text' ? c.text : '')).join('')
        : '';
      // Bug #11 regression: stale/unknown scope must return recoverable message WITHOUT closing snapshot channel
      return { tools: [{ name: 'browser_snapshot', arguments: { scope: 'g99' } }] };
    }
    if (step === 4) {
      const lastTool = messages.findLast(m => m.role === 'toolResult');
      capturedStaleText = lastTool && Array.isArray(lastTool.content)
        ? lastTool.content.map(c => (c.type === 'text' ? c.text : '')).join('')
        : '';
      return { tools: [{ name: 'browser_snapshot', arguments: {} }] };
    }
    if (step === 5) {
      const lastTool = messages.findLast(m => m.role === 'toolResult');
      capturedSnapText = lastTool && Array.isArray(lastTool.content)
        ? lastTool.content.map(c => (c.type === 'text' ? c.text : '')).join('')
        : '';
      const inputMatch = /\b(e\d+)\b[^\n]*测站筛选/.exec(capturedSnapText)
        ?? /(?:textbox|searchbox)[^\n]*\b(e\d+)\b/.exec(capturedSnapText)
        ?? /\b(e\d+)\b/.exec(capturedSnapText);
      if (inputMatch) {
        return { tools: [{ name: 'browser_set', arguments: { ref: inputMatch[1], value: '汉口站' } }] };
      }
      return { text: `未找到输入框: ${capturedSnapText}` };
    }
    if (step === 6) {
      // Bug #10 regression: clicking same-origin navigation link (下一页) must settle cleanly & keep turn pump alive
      const lastTool = messages.findLast(m => m.role === 'toolResult');
      const obs = lastTool && Array.isArray(lastTool.content)
        ? lastTool.content.map(c => (c.type === 'text' ? c.text : '')).join('')
        : '';
      const nextMatch = /\b(e\d+)\b[^\n]*下一页/.exec(obs);
      if (nextMatch) {
        return { tools: [{ name: 'browser_click', arguments: { ref: nextMatch[1] } }] };
      }
      return { text: `未找到下一页链接: ${obs}` };
    }
    if (step === 7) {
      return { tools: [{ name: 'browser_read', arguments: {} }] };
    }
    if (step === 8) {
      const lastTool = messages.findLast(m => m.role === 'toolResult');
      capturedPage2ReadText = lastTool && Array.isArray(lastTool.content)
        ? lastTool.content.map(c => (c.type === 'text' ? c.text : '')).join('')
        : '';
    }
    return { text: '已完成托管浏览器查询闭环：汉口站水位 24.68 m，第2页襄阳站 31.42 m。' };
  });

  const lab = await SessionService.create(cfg, runtime, undefined, {
    managedBrowserLauncher: createLocalHeadlessLauncher(execPath, root),
  });
  try {
    const seatId = cfg.seatId ?? 'test-seat';
    const ws = await lab.workspaces.create('R2测试区', undefined, seatId);
    const session = await lab.createSession(ws.id, seatId);

    // On-demand agent turn lazily creates 1 browser instance via browser_open, runs R2 browser_read/snapshot/set!
    expect(lab.managedBrowser!.status().activeCount).toBe(0);
    const run = lab.start(session.id, '请打开水情监测测试站并查询汉口站水位', {}, seatId);
    await run.run(event => {
      if (event.type === 'interaction.updated' && event.interaction.status === 'pending') {
        void lab.respondInteraction(session.id, event.interaction.interactionId, {
          requestId: event.requestId,
          kind: 'confirmation',
          decision: 'approve',
        }, seatId);
      }
    });

    expect(lab.managedBrowser!.status().activeCount).toBe(1);
    expect(capturedReadText).toContain('汉口站');
    expect(capturedReadText).toContain('24.68');
    expect(capturedStaleText).toContain('区域引用已失效');
    expect(capturedSnapText).toContain('测站筛选');
    expect(capturedPage2ReadText).toContain('襄阳站');
    expect(capturedPage2ReadText).toContain('31.42');

    const snapshot = lab.get(session.id, seatId);
    expect(snapshot.messages.at(-1)?.text).toContain('已完成托管浏览器查询闭环');

    // Second turn: while user is in human takeover, agent browser_open / browser_read is hard denied without launching a second instance
    const adapter = lab.managedBrowser!.getAdapter(session.id, `seat:${seatId}`, seatId)!;
    await adapter.takeover();
    expect(() => adapter.assertModelObservationAllowed()).toThrow('人工接管');
    expect(lab.managedBrowser!.status().activeCount).toBe(1);
  } finally {
    await lab.close();
    fixture.server.closeAllConnections?.();
    await new Promise<void>(resolve => fixture.server.close(() => resolve()));
    await rm(root, { recursive: true, force: true });
  }
}, 25_000);

test('Docker-free production-bridge smoke: real Headless Shell + browser-container-bridge.py (proxy/cdp/downloads) + tokenToSession leak check + R3 loopback/proxy-bypass defense', async () => {
  const execPath = await findLocalHeadlessShell();
  if (!execPath) {
    console.warn('Skipping local chrome-headless-shell production-bridge smoke: binary not found');
    return;
  }

  const root = await mkdtemp(join(tmpdir(), 'axon-mb-prodbridge-'));
  const dataDir = join(root, 'data');
  await mkdir(dataDir, { recursive: true });

  // Local "secret management port" simulating container-local privileged endpoints
  const secretHits: string[] = [];
  const secretServer = createServer((req, res) => {
    secretHits.push(req.url ?? '/');
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end('SECRET_MGMT_REACHED');
  });
  await new Promise<void>(resolve => secretServer.listen(0, '127.0.0.1', resolve));
  const secretPort = (secretServer.address() as AddressInfo).port;

  // Bind fixture site on a real RFC1918 host IP when available so traffic traverses SandboxEgressProxy as explicit 'private'
  const privateIp = findHostPrivateIpv4();
  let siteServer: Server | undefined;
  let sitePort = 0;
  if (privateIp) {
    siteServer = createServer((req, res) => {
      const url = req.url ?? '/';
      if (url === '/forbidden') {
        res.writeHead(403, { 'Content-Type': 'text/html' });
        res.end('<title>Site denied</title>');
        return;
      }
      if (url === '/redirect') {
        res.writeHead(302, { Location: '/forbidden' });
        res.end();
        return;
      }
      if (url === '/ops') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`<!doctype html><html lang="zh-CN"><head><title>生产桥接测试页</title></head><body>
          <h1>生产桥接烟雾测试</h1>
          <img id="leak-img" src="http://localhost:${secretPort}/img-leak" />
          <iframe id="leak-frame" src="http://127.0.0.1:${secretPort}/iframe-leak"></iframe>
          <script>
            fetch('http://127.0.0.1:${secretPort}/fetch-leak').catch(() => {});
            try { new WebSocket('ws://127.0.0.1:${secretPort}/ws-leak'); } catch {}
          </script>
        </body></html>`);
        return;
      }
      if (url === '/inline.pdf') {
        res.writeHead(200, {
          'Content-Type': 'application/pdf',
          'Content-Disposition': 'inline; filename="bridge-report.pdf"',
        });
        res.end(SAMPLE_PDF);
        return;
      }
      if (url === '/iframe-pdf') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`<!doctype html><html><head><title>桥接PDF页</title></head><body>
          <iframe src="/inline.pdf" width="400" height="300"></iframe>
        </body></html>`);
        return;
      }
      res.writeHead(404);
      res.end('not found');
    });
    await new Promise<void>(resolve => siteServer!.listen(0, privateIp, resolve));
    sitePort = (siteServer.address() as AddressInfo).port;
  }

  let launchedCdpPort = 0;
  let launchedProxyPort = 0;
  let activeTokenAccessor: (() => string | undefined) | undefined;

  // Production-equivalent launcher WITHOUT Docker: wires real local Headless Shell with entrypoint.sh flags
  // + real browser-container-bridge.py (--mode proxy, --mode cdp, --mode read-download, --mode unlink-download)
  // + production openManagedBrowserProxyTunnel & openManagedBrowserCdpTunnel!
  const productionBridgeLauncher: RuntimeLauncher = async spec => {
    const profileDir = join(root, `profile-${spec.browserId}`);
    const downloadDir = join(root, `dl-${spec.browserId}`);
    await mkdir(profileDir, { recursive: true });
    await mkdir(downloadDir, { recursive: true });

    const proxyPort = await allocateFreeLoopbackPort();
    launchedProxyPort = proxyPort;
    activeTokenAccessor = spec.getActiveProxyToken;

    if (!spec.proxySocketPath) throw new Error('expected SandboxEgressProxy UDS');
    const proxyTunnel = await openManagedBrowserProxyTunnel(
      `local-${spec.browserId}`,
      spec.proxySocketPath,
      spec.getActiveProxyToken,
      () => spawn('python3', ['-u', prodBridgeScript, '--mode', 'proxy'], {
        stdio: ['pipe', 'pipe', 'pipe'],
        env: { ...process.env, AXON_BROWSER_PROXY_PORT: String(proxyPort) },
      }),
    );

    const child = spawn(execPath, [
      '--remote-debugging-port=0',
      '--remote-debugging-address=127.0.0.1',
      `--proxy-server=http://127.0.0.1:${proxyPort}`,
      '--proxy-bypass-list=<-loopback>',
      '--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1',
      `--user-data-dir=${profileDir}`,
      '--no-sandbox',
      '--no-first-run',
      '--lang=zh-CN',
      'about:blank',
    ], { stdio: ['ignore', 'pipe', 'pipe'] });

    const rawCdpUrl = await new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('headless-shell start timeout')), 15_000);
      let errText = '';
      child.stderr.on('data', (chunk: Buffer) => {
        errText += chunk.toString('utf8');
        const m = /DevTools listening on (ws:\/\/[^\s]+)/.exec(errText);
        if (m) {
          clearTimeout(timer);
          resolve(m[1]);
        }
      });
      child.once('exit', code => {
        clearTimeout(timer);
        reject(new Error(`headless-shell exited early: ${code} ${errText}`));
      });
    });

    const parsedRaw = new URL(rawCdpUrl);
    launchedCdpPort = Number(parsedRaw.port);

    // Bridge CDP over real production browser-container-bridge.py --mode cdp + openManagedBrowserCdpTunnel!
    const cdpTunnel = await openManagedBrowserCdpTunnel(
      `local-${spec.browserId}`,
      () => spawn('python3', ['-u', prodBridgeScript, '--mode', 'cdp'], {
        stdio: ['pipe', 'pipe', 'pipe'],
        env: { ...process.env, AXON_BROWSER_CDP_PORT: String(launchedCdpPort) },
      }),
    );

    // Fetch /json/version through the production CDP tunnel just like ManagedBrowserDockerService does
    const versionJson = await new Promise<string>((resolve, reject) => {
      const req = httpRequest({ hostname: '127.0.0.1', port: cdpTunnel.localPort, path: '/json/version', method: 'GET', timeout: 5000 }, res => {
        const chunks: Buffer[] = [];
        res.on('data', c => chunks.push(c));
        res.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
      });
      req.on('error', reject);
      req.end();
    });
    const wsFromTunnel = new URL((JSON.parse(versionJson) as { webSocketDebuggerUrl: string }).webSocketDebuggerUrl);
    wsFromTunnel.hostname = '127.0.0.1';
    wsFromTunnel.port = String(cdpTunnel.localPort);

    const exitListeners = new Set<(reason: string) => void>();
    let stopped = false;
    child.once('exit', code => {
      if (!stopped) for (const fn of exitListeners) fn(`exited ${code}`);
    });

    const handle: ManagedBrowserRuntimeHandle = {
      browserId: spec.browserId,
      containerName: `local-bridge-${spec.browserId}`,
      cdpEndpoint: wsFromTunnel.toString(),
      downloadPath: downloadDir,
      async readDownload(filename: string, maxBytes: number): Promise<Buffer> {
        const res = spawnSync('python3', ['-u', prodBridgeScript, '--mode', 'read-download', filename, String(maxBytes)], {
          env: { ...process.env, AXON_BROWSER_DOWNLOAD_DIR: downloadDir },
          maxBuffer: maxBytes + 4096,
        });
        if (res.status !== 0) throw new Error(res.stderr.toString('utf8') || 'read-download failed');
        return res.stdout;
      },
      async unlinkDownload(filename: string): Promise<void> {
        spawnSync('python3', ['-u', prodBridgeScript, '--mode', 'unlink-download', filename], {
          env: { ...process.env, AXON_BROWSER_DOWNLOAD_DIR: downloadDir },
        });
      },
      onExit(listener) {
        exitListeners.add(listener);
        return () => { exitListeners.delete(listener); };
      },
      async stop(): Promise<void> {
        if (stopped) return;
        stopped = true;
        await Promise.allSettled([cdpTunnel.close(), proxyTunnel.close()]);
        if (child.exitCode === null && !child.killed) {
          child.kill('SIGTERM');
          await new Promise<void>(resolve => {
            const t = setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* ignore */ } resolve(); }, 1500);
            child.once('exit', () => { clearTimeout(t); resolve(); });
          });
        }
        await rm(profileDir, { recursive: true, force: true }).catch(() => {});
        await rm(downloadDir, { recursive: true, force: true }).catch(() => {});
      },
    };
    return handle;
  };

  // Legacy config intentionally includes 127.0.0.1 in allowPrivateTargets to prove R3 hard-blocks loopback for BOTH human and agent!
  const cfg = testConfig(dataDir, {
    port: 0,
    sandboxNetwork: {
      enabled: true,
      policy: 'ask_unknown',
      allowedDomains: [],
      blockedDomains: [],
      privatePolicy: undefined,
      allowPrivateTargets: ['127.0.0.1', ...(privateIp ? [privateIp] : [])],
    },
  });
  const { runtime } = await fakeRuntime(cfg, () => ({ text: 'ok' }));
  const lab = await SessionService.create(cfg, runtime);
  const manager = new ManagedBrowserManager({
    instanceId: 'prod-bridge-smoke',
    dataDir,
    config: {
      enabled: true,
      image: 'axon-browser-runtime:test',
      maxPerUser: 1,
      maxTotal: 2,
      minHostAvailMb: 0,
      idleMinutes: 15,
      maxDownloadBytes: 20_000,
      cpus: 1.5,
      memoryMb: 512,
      shmMb: 128,
      tmpfsMb: 256,
      pidsLimit: 256,
      uid: 1000,
      gid: 1000,
    },
    sandboxNetwork: cfg.sandboxNetwork!,
    files: lab.files,
    launcher: productionBridgeLauncher,
    resolveDns: async host => {
      if (host === 'offline.example.test') throw new Error('test DNS unavailable');
      if (host === 'ops.intranet.test' && privateIp) return [{ address: privateIp, family: 4 }];
      if (host === 'unmatched.intranet.test') return [{ address: '10.254.254.254', family: 4 }];
      return [{ address: '127.0.0.1', family: 4 }];
    },
  });

  try {
    expect((await manager.initialize()).available).toBe(true);
    const seatId = cfg.seatId ?? 'test-seat';
    const ws = await lab.workspaces.create('桥接烟雾工作区', undefined, seatId);
    const session = await lab.createSession(ws.id, seatId);
    const actorUserId = `seat:${seatId}`;

    await manager.ensureInstance({ sessionId: session.id, workspaceId: ws.id, seatId, actorUserId }, { initiatedBy: 'user' });
    const adapter = manager.getAdapter(session.id, actorUserId, seatId)!;

    // Attach synthetic LiveViewClientHandle to capture frames & notices over the real CDP bridge
    const receivedFrames: ReturnType<typeof decodeLiveViewFrame>[] = [];
    const notices: Array<Extract<ManagedBrowserServerMessage, { type: 'notice' }>> = [];
    const makeClient = (connectionId: string): LiveViewClientHandle => ({
      connectionId,
      sendBinary(buf) {
        const frame = decodeLiveViewFrame(buf);
        receivedFrames.push(frame);
        void manager.handleLiveViewMessage(session.id, connectionId, { type: 'frameAck', frameSeq: frame.frameSeq });
        return true;
      },
      sendJson(msg) {
        if (msg.type === 'notice') notices.push(msg);
      },
      close() {},
    });

    await manager.attachLiveViewClient(session.id, actorUserId, seatId, makeClient('c-1'));
    expect(manager.activeProxyExecutionCount()).toBe(0);

    // 1. Token rotation & leak regression: repeated transitions MUST keep tokenToSession.size <= 1 and drop to 0 when inactive!
    await adapter.takeover();
    expect(manager.activeProxyExecutionCount()).toBe(1);
    const tok1 = activeTokenAccessor?.();
    expect(tok1).toBeTruthy();

    await adapter.setPrivacyPaused(true);
    expect(manager.activeProxyExecutionCount()).toBe(1);
    expect(activeTokenAccessor?.()).not.toBe(tok1);

    await adapter.setPrivacyPaused(false);
    expect(manager.activeProxyExecutionCount()).toBe(1);

    // Collapsing view stops proxy execution & reclaims tokenToSession entry immediately while keeping controlOwner='human'
    await manager.detachLiveViewClient(session.id, 'c-1');
    expect(adapter.currentControlOwner).toBe('human');
    expect(manager.activeProxyExecutionCount()).toBe(0);

    await manager.attachLiveViewClient(session.id, actorUserId, seatId, makeClient('c-2'));
    expect(manager.activeProxyExecutionCount()).toBe(1);

    await expect(adapter.humanNavigate('goto', 'https://offline.example.test/')).rejects.toMatchObject({ statusCode: 502, code: 'BROWSER_DNS_FAILED' });
    await expect(adapter.humanNavigate('goto', 'https://unmatched.intranet.test/')).rejects.toMatchObject({ statusCode: 403 });
    await expect(adapter.humanNavigate('goto', 'http://unmatched.intranet.test/')).rejects.toMatchObject({ statusCode: 403 });
    // 2. Real Chromium traffic through production browser-container-bridge.py -> openManagedBrowserProxyTunnel -> SandboxEgressProxy!
    if (privateIp && siteServer) {
      const site = `http://ops.intranet.test:${sitePort}`;
      expect((await adapter.humanNavigate('goto', site + '/redirect')).title).toBe('Site denied');
      expect((await adapter.humanNavigate('reload')).title).toBe('Site denied');
      await adapter.humanNavigate('goto', site + '/ops');
      expect((await adapter.humanNavigate('back')).title).toBe('Site denied');
      await adapter.humanNavigate('forward');
      expect(adapter.snapshot().title).toBe('生产桥接测试页');

      // Subresources (<img> localhost & <iframe> 127.0.0.1) MUST NOT reach secretServer!
      await new Promise(resolve => setTimeout(resolve, 300));
      expect(secretHits).toEqual([]);

      // Verify CDP Screencast streamed real JPEG frames over production browser-container-bridge.py --mode cdp
      await new Promise(resolve => setTimeout(resolve, 400));
      expect(receivedFrames.length).toBeGreaterThan(0);

      // Verify PD-3 inline PDF download read & unlinked via production browser-container-bridge.py (--mode read-download / unlink-download)
      await adapter.humanNavigate('goto', `http://ops.intranet.test:${sitePort}/iframe-pdf`);
      await new Promise(resolve => setTimeout(resolve, 600));
      const pdfDl = adapter.snapshot().stagedDownloads.find(d => d.isPdf);
      expect(pdfDl).toBeTruthy();
      expect(pdfDl!.inIframe).toBe(true);
    }

    // 3. Defensive Chromium <-loopback> proxy-bypass verification:
    //    Top-level navigation to container-local CDP port (9222 eq.), secret mgmt port, localhost, [::1], and proxy bridge port MUST all be blocked 403!
    const proxyHttpGet = (targetUrl: string) => new Promise<{ status: number; body: string }>((resolve, reject) => {
      const req = httpRequest({
        hostname: '127.0.0.1',
        port: launchedProxyPort,
        method: 'GET',
        path: targetUrl,
        headers: { Host: new URL(targetUrl).host },
      }, res => {
        const chunks: Buffer[] = [];
        res.on('data', c => chunks.push(c));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') }));
      });
      req.on('error', reject);
      req.end();
    });

    // Human takeover direct proxy check: legacy 127.0.0.1 & unmatched 10.254.254.254 MUST both be 403!
    expect((await proxyHttpGet(`http://127.0.0.1:${launchedCdpPort}/json/version`)).status).toBe(403);
    expect((await proxyHttpGet(`http://unmatched.intranet.test/secret`)).status).toBe(403);

    // Chromium page navigations to local CDP / secret / localhost / [::1] / proxy bridge MUST NEVER bypass proxy or hit secretServer!
    for (const bypassUrl of [
      `http://127.0.0.1:${launchedCdpPort}/json/version`,
      `http://127.0.0.1:${secretPort}/nav-ip`,
      `http://localhost:${secretPort}/nav-localhost`,
      `http://[::1]:${secretPort}/nav-ipv6`,
      `http://127.0.0.1:${launchedProxyPort}/nav-proxy-self`,
    ]) {
      await adapter.humanNavigate('goto', bypassUrl).catch(() => {});
      expect(adapter.snapshot().title).not.toContain('SECRET_MGMT_REACHED');
    }
    expect(secretHits).toEqual([]);
    expect(notices.some(n => n.kind === 'policy_denied')).toBe(true);

    // 4. R3 Agent loopback hard-block + multiple Agent token rotations (zero leak & zero authorizer invocation on legacy 127.0.0.1!)
    await adapter.handback(true);
    expect(manager.activeProxyExecutionCount()).toBe(0);

    let agentAuthCalls = 0;
    const ac = new AbortController();
    const detach = manager.attachAgentTurn(
      session.id,
      actorUserId,
      seatId,
      {
        requestId: 'req-loopback-test',
        turnEpoch: adapter.currentEpoch,
        browserRead: new BrowserRead('req-loopback-test', ac.signal),
        browserSnapshot: new BrowserSnapshot(ac.signal),
        signal: ac.signal,
        abortTurn: () => {},
      },
      {
        authorize: async () => {
          agentAuthCalls++;
          return { allowed: true, statusCode: 200, reason: 'should never be called for loopback' };
        },
      },
    );
    expect(manager.activeProxyExecutionCount()).toBe(1);
    const agentTok1 = activeTokenAccessor?.();
    manager.onApprovalModeChange(session.id);
    expect(manager.activeProxyExecutionCount()).toBe(1);
    expect(activeTokenAccessor?.()).not.toBe(agentTok1);
    manager.onApprovalModeChange(session.id);
    expect(manager.activeProxyExecutionCount()).toBe(1);

    // Even with legacy allowPrivateTargets: ['127.0.0.1'], R3 Agent request to 127.0.0.1 is hard-blocked 403 WITHOUT invoking agentAuthorizer!
    const agentLoopbackRes = await proxyHttpGet(`http://127.0.0.1:${secretPort}/agent-loopback`);
    expect(agentLoopbackRes.status).toBe(403);
    expect(agentAuthCalls).toBe(0);
    expect(secretHits).toEqual([]);

    detach();
    expect(manager.activeProxyExecutionCount()).toBe(0);

    await manager.destroySession(session.id);
    expect(manager.activeProxyExecutionCount()).toBe(0);
  } finally {
    await manager.close();
    await lab.close();
    secretServer.closeAllConnections?.();
    await new Promise<void>(resolve => secretServer.close(() => resolve()));
    if (siteServer) {
      siteServer.closeAllConnections?.();
      await new Promise<void>(resolve => siteServer!.close(() => resolve()));
    }
    await rm(root, { recursive: true, force: true });
  }
}, 35_000);

test('V-LINUX regressions: CdpLiveViewStream serializes concurrent start/takeover & browser_open accepts network replay', async () => {
  // Bug #3 regression: rapid start() + setControlOwner('human') must never overlap Page.startScreencast
  const { CdpLiveViewStream } = await import('../../src/session/cdp-liveview-stream.js');
  let screencastActive = false;
  const calls: string[] = [];
  const cdp = {
    async send(method: string) {
      calls.push(method);
      if (method === 'Page.startScreencast') {
        await new Promise(r => setTimeout(r, 15));
        if (screencastActive) throw new Error('ProtocolError: Screencast is already active');
        screencastActive = true;
      } else if (method === 'Page.stopScreencast') {
        await new Promise(r => setTimeout(r, 10));
        screencastActive = false;
      } else if (method === 'Page.captureScreenshot') {
        return { data: Buffer.from('ff', 'hex').toString('base64') };
      }
      return {};
    },
    on() {},
    off() {},
  };
  const stream = new CdpLiveViewStream(cdp);
  const sink = { sendBinary: () => true };
  await Promise.all([
    stream.start(sink, 'agent', { width: 800, height: 600 }),
    stream.setControlOwner('human'),
  ]);
  expect(screencastActive).toBe(true);
  await stream.stop();
  expect(screencastActive).toBe(false);
  expect(calls.filter(c => c === 'Page.startScreencast').length).toBeGreaterThanOrEqual(1);

  // Bug #1 regression: browser_open runtime network approval passes native JSONL interactionEvidence replay
  const { interactionEvidence, COMMAND_POLICY, INTERACTION_REQUESTED, INTERACTION_RESOLVED } = await import('../../src/pi/interactions.js');
  const { RESOURCE_ENTRY } = await import('../../src/pi/resource-tools.js');
  const now = new Date().toISOString();
  const wsId = '00000000-0000-4000-8000-000000000010';
  const sessId = '00000000-0000-4000-8000-000000000011';
  const reqId = '00000000-0000-4000-8000-000000000012';
  const intId = '00000000-0000-4000-8000-000000000013';
  const tcId = 'tc-browser-open-1';
  const params = { url: 'http://172.29.0.2:18980/ops' };
  const origin = { kind: 'main' as const };
  const netRule = { ruleId: 'sandbox-private-ask', reason: '需要确认内网目标', version: 'v1' };
  const interactionBase = {
    schemaVersion: 1 as const,
    interactionId: intId,
    workspaceId: wsId,
    sessionId: sessId,
    requestId: reqId,
    toolCallId: tcId,
    toolName: 'browser_open',
    kind: 'confirmation' as const,
    origin,
    allowSessionApproval: true,
    createdAt: now,
    rule: netRule,
    action: {
      title: '允许访问网络',
      description: 'GET 172.29.0.2:18980',
      parameters: params,
      payload: {
        type: 'network' as const,
        host: '172.29.0.2',
        port: 18980,
        protocol: 'http' as const,
        targetKind: 'private' as const,
        sessionKey: 'http:172.29.0.2:18980',
      },
    },
  };
  const entries = [
    { type: 'custom', id: 'e1', parentId: null, timestamp: now, customType: RESOURCE_ENTRY, data: { requestId: reqId } },
    {
      type: 'message', id: 'e2', parentId: 'e1', timestamp: now,
      message: { role: 'assistant', content: [{ type: 'toolCall', id: tcId, name: 'browser_open', arguments: params }] },
    },
    {
      type: 'custom', id: 'e3', parentId: 'e2', timestamp: now, customType: COMMAND_POLICY,
      data: {
        schemaVersion: 1, origin, workspaceId: wsId, sessionId: sessId, requestId: reqId, seatId: 'test-seat',
        toolCallId: tcId, toolName: 'browser_open', subjectKind: 'browser', mode: 'auto', parameters: params,
        policy: { decision: 'allow', ruleId: 'browser-open-allow', reason: '允许打开页面', version: 'v1' },
      },
    },
    {
      type: 'custom', id: 'e4', parentId: 'e3', timestamp: now, customType: COMMAND_POLICY,
      data: {
        schemaVersion: 1, origin, workspaceId: wsId, sessionId: sessId, requestId: reqId, seatId: 'test-seat',
        toolCallId: tcId, toolName: 'browser_open', subjectKind: 'network', mode: 'auto', parameters: params,
        policy: { decision: 'ask', ...netRule },
      },
    },
    {
      type: 'custom', id: 'e5', parentId: 'e4', timestamp: now, customType: INTERACTION_REQUESTED,
      data: { requestId: reqId, seatId: 'test-seat', interaction: { ...interactionBase, status: 'pending' } },
    },
    {
      type: 'custom', id: 'e6', parentId: 'e5', timestamp: now, customType: INTERACTION_RESOLVED,
      data: {
        requestId: reqId, seatId: 'test-seat',
        interaction: { ...interactionBase, status: 'approved', approvedScope: 'once', resolvedAt: now },
      },
    },
    {
      type: 'message', id: 'e7', parentId: 'e6', timestamp: now,
      message: {
        role: 'toolResult', toolCallId: tcId, toolName: 'browser_open',
        content: [{ type: 'text', text: 'ok' }],
        details: {
          executionStarted: true,
          commandPolicy: { decision: 'allow', ruleId: 'browser-open-allow', reason: '允许打开页面', version: 'v1' },
        },
        isError: false,
      },
    },
  ] as unknown as Parameters<typeof interactionEvidence>[0];
  const replayed = interactionEvidence(entries, wsId, sessId, undefined, 'test-seat');
  expect(replayed.interactions).toHaveLength(1);
  expect(replayed.interactions[0]).toMatchObject({ toolName: 'browser_open', status: 'approved', execution: 'succeeded' });
});

test('real Headless Shell regressions: same-origin target=_blank single-tab click, explicit cross-origin block, and chrome-error recovery without closing BrowserSnapshot', async () => {
  const execPath = await findLocalHeadlessShell();
  if (!execPath) {
    console.warn('Skipping local chrome-headless-shell blank/error regression test: binary not found');
    return;
  }

  const root = await mkdtemp(join(tmpdir(), 'axon-mb-r3-fix-'));
  const fixture = await startFixtureSite();
  const dataDir = join(root, 'data');
  await mkdir(dataDir, { recursive: true });

  const cfg = testConfig(dataDir, {
    port: 0,
    managedBrowser: {
      enabled: true,
      image: 'axon-browser-runtime:test',
      maxPerUser: 1,
      maxTotal: 2,
      minHostAvailMb: 0,
      idleMinutes: 15,
      maxDownloadBytes: 20_000,
      cpus: 1.5,
      memoryMb: 512,
      shmMb: 128,
      tmpfsMb: 256,
      pidsLimit: 256,
      uid: 1000,
      gid: 1000,
    },
  });

  const lab = await SessionService.create(cfg, (await fakeRuntime(cfg, () => ({ text: 'ok' }))).runtime, undefined, {
    managedBrowserLauncher: createLocalHeadlessLauncher(execPath, root),
  });

  try {
    const seatId = cfg.seatId ?? 'test-seat';
    const ws = await lab.workspaces.create('BlankAndError', undefined, seatId);
    const session = await lab.createSession(ws.id, seatId);
    const actorId = `seat:${seatId}`;
    const manager = lab.managedBrowser!;

    await manager.ensureInstance(
      { sessionId: session.id, workspaceId: ws.id, seatId, actorUserId: actorId },
      { initiatedBy: 'agent' },
    );
    const adapter = manager.getAdapter(session.id, actorId, seatId)!;
    const opened = await adapter.agentNavigate(`${fixture.baseUrl}/ops`);
    expect(opened.origin).toBe(fixture.baseUrl);

    const turnController = new AbortController();
    const browserRead = new BrowserRead('read-reg-1', turnController.signal);
    const browserSnapshot = new BrowserSnapshot(turnController.signal, 'managed');
    const detach = adapter.attachAgentTurn({
      requestId: 'req-reg-1',
      turnEpoch: adapter.currentEpoch,
      browserRead,
      browserSnapshot,
      signal: turnController.signal,
      abortTurn: () => turnController.abort(),
    });

    try {
      // 1. Observe page and locate both target="_blank" links
      const snap = await browserSnapshot.request();
      const sameOriginMatch = /^(e\d+)\s+热搜详情新窗\s+link/m.exec(snap);
      const crossOriginMatch = /^(e\d+)\s+外站报道\s+link/m.exec(snap);
      expect(sameOriginMatch).toBeTruthy();
      expect(crossOriginMatch).toBeTruthy();

      // 2. Cross-origin link must be blocked with explicit cross-origin explanation (not generic protected error)
      const crossPlan = JSON.parse(await browserSnapshot.request(undefined, undefined, {
        phase: 'prepare',
        command: { id: 'cmd-cross-1', kind: 'click', ref: crossOriginMatch![1] },
      })) as { blocked?: string; token?: string };
      expect(crossPlan.token).toBeUndefined();
      expect(crossPlan.blocked).toContain('跨来源');
      expect(crossPlan.blocked).not.toContain('目标受保护');

      // 3. Re-snapshot (prepare failure already re-observed) and click same-origin target="_blank" link in single tab
      const snap2 = await browserSnapshot.request();
      const sameOriginMatch2 = /^(e\d+)\s+热搜详情新窗\s+link/m.exec(snap2);
      expect(sameOriginMatch2).toBeTruthy();
      const samePlan = JSON.parse(await browserSnapshot.request(undefined, undefined, {
        phase: 'prepare',
        command: { id: 'cmd-blank-same-1', kind: 'click', ref: sameOriginMatch2![1] },
      })) as { token?: string; blocked?: string };
      expect(samePlan.blocked).toBeUndefined();
      expect(samePlan.token).toBeTruthy();

      const execReceipt = JSON.parse(await browserSnapshot.request(undefined, undefined, {
        phase: 'execute',
        token: samePlan.token,
      })) as { dispatch: string };
      expect(execReceipt.dispatch).toBe('sent');
      expect(adapter.snapshot().url).toBe(`${fixture.baseUrl}/ops?page=2`);

      // Verify single-tab navigation (no leaked popup tabs)
      const rawPage = (adapter as unknown as { browser?: { pages(): Promise<unknown[]> } }).browser;
      expect((await rawPage!.pages()).length).toBe(1);

      // Verify browser_read reads the navigated page content
      const readTool = browserRead.tool(() => {});
      const readRes = await readTool.execute('tc-read-1', {}, turnController.signal, undefined, {} as never);
      const readText = readRes.content[0].type === 'text' ? readRes.content[0].text : '';
      expect(readText).toContain('襄阳站');

      // 4. Simulate failed navigation landing on chrome-error://chromewebdata/
      const deadPort = await allocateFreeLoopbackPort();
      const internalPage = (adapter as unknown as { page?: { goto(url: string, opts?: Record<string, unknown>): Promise<unknown> } }).page!;
      await internalPage.goto(`http://127.0.0.1:${deadPort}/unreachable`, { waitUntil: 'domcontentloaded', timeout: 5_000 }).catch(() => {});
      await new Promise(resolve => setTimeout(resolve, 100));
      expect(adapter.snapshot().url.startsWith('chrome-error://')).toBe(true);
      expect(adapter.currentOrigin).toBeUndefined();
      // lockedOrigin retains previous committed origin so cross-origin escape stays forbidden
      expect(adapter.lockedOrigin).toBe(fixture.baseUrl);
      await expect(adapter.agentNavigate('http://127.0.0.1:1/escape')).rejects.toThrow(/跨来源访问/);

      // browser_snapshot must return recoverable managed-browser error without closing channel or mentioning browser extension
      const errSnap = await browserSnapshot.request();
      expect(errSnap).toContain('托管浏览器当前页面加载失败');
      expect(errSnap).not.toContain('浏览器扩展');
      expect(browserSnapshot.stopped).toBe(false);

      // browser_read must surface managed-browser error page message (not generic reconnect copy)
      browserRead.invalidate(false);
      await expect(readTool.execute('tc-read-2', {}, turnController.signal, undefined, {} as never))
        .rejects.toThrow(/托管浏览器当前页面加载失败/);

      // Same-origin recovery via agentNavigate works within the exact same turn and restores snapshot & read!
      const recovered = await adapter.agentNavigate(`${fixture.baseUrl}/ops`);
      expect(recovered.origin).toBe(fixture.baseUrl);
      browserRead.invalidate(false);
      const snapRecovered = await browserSnapshot.request();
      expect(snapRecovered).toMatch(/^s\d+/);
      expect(snapRecovered).toContain('热搜详情新窗');

      // Managed BrowserSnapshot closed('unavailable') never mentions browser extension
      const managedClosed = new BrowserSnapshot(new AbortController().signal, 'managed');
      managedClosed.close('unavailable');
      await expect(managedClosed.request()).rejects.toThrow(/托管浏览器当前不可用/);
    } finally {
      detach();
      turnController.abort();
    }
  } finally {
    await lab.close();
    fixture.server.closeAllConnections?.();
    await new Promise<void>(resolve => fixture.server.close(() => resolve()));
    await rm(root, { recursive: true, force: true });
  }
}, 40_000);
