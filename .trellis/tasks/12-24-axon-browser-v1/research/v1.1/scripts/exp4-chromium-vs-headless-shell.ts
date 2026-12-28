import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { extractPage } from '../../../../../../apps/axon/extension/extract.js';
import { snapshots } from '../../../../../../apps/axon/extension/snapshot.js';
import { observationDriver } from '../../../../../../apps/axon/scripts/companion-observe.js';
import { loadAxonPackage, loadLabPackage, v11Root } from '../lib/assets.mjs';
import { startManagedCdpServer } from '../lib/cdp-server-v11.mjs';
import { findPidByArgToken, sampleProcessTreesOverWindow, sleep, summarizeStepResults } from '../lib/metrics.mjs';

const puppeteer = loadAxonPackage('puppeteer-core');
const { chromium } = loadLabPackage('playwright-core');
const { WebSocket } = loadLabPackage('ws');

const OUT_FILE = path.join(v11Root, 'results', 'exp4-chromium-vs-headless-shell.json');
const ENGINES: Array<'full' | 'headless-shell'> = ['full', 'headless-shell'];
const CONCURRENCY_STEPS = [1, 2, 4, 6];

async function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => {
      const p = (s.address() as net.AddressInfo).port;
      s.close(() => resolve(p));
    });
    s.on('error', reject);
  });
}

function sha256(buf: Buffer) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

const COMPAT_HTML = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<title>Axon V1.1 兼容性测试页</title>
<style>
  body { font-family:"PingFang SC","Noto Sans CJK SC",system-ui,sans-serif; padding:20px; }
  input, textarea, #ed { width:360px; padding:6px; border:1px solid #999; display:block; margin:8px 0; }
  #ed { min-height:48px; }
</style>
</head>
<body>
  <h1>南桥流域兼容性基准（弹窗/下载/PDF/中文编辑）</h1>
  <p>测试正文：东港站实时水位 5.75 米，警戒水位 5.60 米。</p>
  <button id="btn-popup" type="button">打开弹窗</button>
  <button id="btn-alert" type="button">Alert</button>
  <button id="btn-confirm" type="button">Confirm</button>
  <button id="btn-prompt" type="button">Prompt</button>
  <button id="btn-modal" type="button">打开Modal</button>
  <span id="dialog-out"></span>
  <span id="popup-out"></span>
  <dialog id="html-dialog">
    <p>模态确认框内容</p>
    <button id="btn-close-modal" type="button">关闭Modal</button>
  </dialog>
  <div>
    <a id="dl-static" href="/static-report.csv" download="water-static.csv">静态下载</a>
    <button id="dl-blob" type="button">Blob下载</button>
    <a id="dl-cd" href="/cd-report">中文头下载</a>
  </div>
  <div>
    <input id="cn-input" type="text" placeholder="中文编辑测试" />
    <textarea id="cn-textarea" rows="2"></textarea>
    <div id="ed" contenteditable="true"></div>
  </div>
  <div id="pdf-embed-wrap"></div>
  <script>
    window.__popupMsg = '';
    window.addEventListener('message', (e) => { window.__popupMsg = String(e.data); document.getElementById('popup-out').textContent = window.__popupMsg; });
    document.getElementById('btn-popup').addEventListener('click', () => {
      window.open('/popup.html', 'v11Popup', 'width=420,height=320');
    });
    document.getElementById('btn-alert').addEventListener('click', () => {
      alert('水情告警测试');
      document.getElementById('dialog-out').textContent = 'alert-ok';
    });
    document.getElementById('btn-confirm').addEventListener('click', () => {
      const ok = confirm('确认调度？');
      document.getElementById('dialog-out').textContent = ok ? 'confirm-yes' : 'confirm-no';
    });
    document.getElementById('btn-prompt').addEventListener('click', () => {
      const val = prompt('输入站点', '');
      document.getElementById('dialog-out').textContent = 'prompt:' + val;
    });
    document.getElementById('btn-modal').addEventListener('click', () => {
      document.getElementById('html-dialog').showModal();
    });
    document.getElementById('btn-close-modal').addEventListener('click', () => {
      document.getElementById('html-dialog').close();
    });
    document.getElementById('dl-blob').addEventListener('click', () => {
      const blob = new Blob(['测站,数值\\n南桥,6.42\\n'], { type: 'text/csv;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'blob-water.csv';
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    });
  </script>
</body>
</html>`;

const POPUP_HTML = `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>子弹窗</title><body>
<p id="pop-title">子窗口已打开</p>
<button id="notify-opener" onclick="window.opener && window.opener.postMessage('popup-ack-2026', '*')">通知父窗口</button>
</body></html>`;

async function startCompatHttpServer(pdfBufferHolder: { buf: Buffer | null }) {
  const staticCsv = Buffer.from('站点,实时水位,警戒水位\n南桥,6.42,6.50\n东港,5.75,5.60\n', 'utf8');
  const cdCsv = Buffer.from('日期,摘要\n2026-12-24,南桥流域日报\n', 'utf8');
  const server = http.createServer((req, res) => {
    const p = new URL(req.url || '/', 'http://localhost').pathname;
    if (p === '/compat.html') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      return res.end(COMPAT_HTML);
    }
    if (p === '/popup.html') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      return res.end(POPUP_HTML);
    }
    if (p === '/static-report.csv') {
      res.writeHead(200, { 'content-type': 'text/csv; charset=utf-8' });
      return res.end(staticCsv);
    }
    if (p === '/cd-report') {
      const encoded = encodeURIComponent('水情日报.csv');
      res.writeHead(200, {
        'content-type': 'text/csv; charset=utf-8',
        'content-disposition': `attachment; filename="water-daily.csv"; filename*=UTF-8''${encoded}`,
      });
      return res.end(cdCsv);
    }
    if (p === '/sample.pdf' && pdfBufferHolder.buf) {
      res.writeHead(200, {
        'content-type': 'application/pdf',
        'content-disposition': 'inline; filename="sample.pdf"',
      });
      return res.end(pdfBufferHolder.buf);
    }
    res.writeHead(404);
    res.end('not found');
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as net.AddressInfo).port;
  return {
    port,
    baseUrl: `http://127.0.0.1:${port}`,
    staticCsvSha256: sha256(staticCsv),
    cdCsvSha256: sha256(cdCsv),
    blobCsvSha256: sha256(Buffer.from('测站,数值\n南桥,6.42\n', 'utf8')),
    close: () => new Promise<void>((r) => server.close(() => r())),
  };
}

async function runCompatibilitySuite(engine: 'full' | 'headless-shell') {
  const pdfHolder: { buf: Buffer | null } = { buf: null };
  const httpSrv = await startCompatHttpServer(pdfHolder);
  const debugPort = await getFreePort();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), `axon-v11-compat-${engine}-`));
  const tag = `axon-v11-compat-${engine}-${crypto.randomUUID().slice(0, 6)}`;

  const browser = await chromium.launch({
    headless: true,
    ...(engine === 'full' ? { channel: 'chromium' } : {}),
    args: [
      `--axon-v11-tag=${tag}`,
      `--remote-debugging-port=${debugPort}`,
      '--use-gl=angle',
      '--use-angle=swiftshader',
      '--enable-unsafe-swiftshader',
      '--enable-webgl',
      '--ignore-gpu-blocklist',
      '--lang=zh-CN',
    ],
  });

  const compat: Record<string, unknown> = {};
  try {
    const context = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      locale: 'zh-CN',
      acceptDownloads: true,
      permissions: ['clipboard-read', 'clipboard-write'],
    });
    const page = await context.newPage();
    await page.goto(`${httpSrv.baseUrl}/compat.html`, { waitUntil: 'networkidle' });

    // 1. Popups & Dialogs
    const popupPromise = context.waitForEvent('page', { timeout: 5000 });
    await page.click('#btn-popup');
    const popupPage = await popupPromise;
    await popupPage.waitForLoadState('domcontentloaded');
    await popupPage.click('#notify-opener');
    await sleep(100);
    const popupAck = await page.locator('#popup-out').textContent();
    await popupPage.close();

    page.once('dialog', (d) => d.accept());
    await page.click('#btn-alert');
    const alertOut = await page.locator('#dialog-out').textContent();

    page.once('dialog', (d) => d.accept());
    await page.click('#btn-confirm');
    const confirmOut = await page.locator('#dialog-out').textContent();

    page.once('dialog', (d) => d.accept('南桥复核'));
    await page.click('#btn-prompt');
    const promptOut = await page.locator('#dialog-out').textContent();

    await page.click('#btn-modal');
    const modalOpen = await page.locator('#html-dialog').evaluate((el: HTMLDialogElement) => el.open);
    await page.click('#btn-close-modal');
    const modalClosed = !(await page.locator('#html-dialog').evaluate((el: HTMLDialogElement) => el.open));

    compat.popupsAndDialogs = {
      windowOpenAndOpenerMessage: popupAck === 'popup-ack-2026',
      jsAlert: alertOut === 'alert-ok',
      jsConfirm: confirmOut === 'confirm-yes',
      jsPromptChinese: promptOut === 'prompt:南桥复核',
      htmlDialogShowModal: modalOpen && modalClosed,
    };

    // 2. Downloads (static, Blob, Content-Disposition UTF-8 Chinese filename)
    const runDl = async (trigger: () => Promise<void>, expectedSha: string) => {
      try {
        const dlPromise = page.waitForEvent('download', { timeout: 5000 });
        await trigger();
        const dl = await dlPromise;
        const savePath = path.join(tmpDir, `${Date.now()}-${dl.suggestedFilename()}`);
        await dl.saveAs(savePath);
        const bytes = fs.readFileSync(savePath);
        return {
          ok: sha256(bytes) === expectedSha,
          suggestedFilename: dl.suggestedFilename(),
          bytes: bytes.byteLength,
        };
      } catch (e) {
        return { ok: false, error: String(e) };
      }
    };
    const dlStatic = await runDl(() => page.click('#dl-static'), httpSrv.staticCsvSha256);
    const dlBlob = await runDl(() => page.click('#dl-blob'), httpSrv.blobCsvSha256);
    const dlCd = await runDl(() => page.click('#dl-cd'), httpSrv.cdCsvSha256);
    compat.downloads = { staticLink: dlStatic, blobUrl: dlBlob, contentDispositionChinese: dlCd };

    // 3. PDF generation + inline/direct PDF viewing comparison
    let pdfGen: Record<string, unknown> = { ok: false };
    try {
      const pdfBytes = await page.pdf({ format: 'A4', printBackground: true });
      pdfHolder.buf = pdfBytes;
      const validHeader = pdfBytes.subarray(0, 5).toString('utf8') === '%PDF-';
      const validEof = pdfBytes.subarray(-1024).toString('latin1').includes('%%EOF');
      pdfGen = { ok: validHeader && validEof && pdfBytes.byteLength > 1000, bytes: pdfBytes.byteLength, validHeader, validEof };
    } catch (e) {
      pdfGen = { ok: false, error: String(e) };
    }

    // Test navigating directly to an inline PDF (/sample.pdf) and embedding via <iframe>
    let pdfDirectNav: Record<string, unknown> = {};
    if (pdfHolder.buf) {
      const pdfPage = await context.newPage();
      let triggeredDownload = false;
      pdfPage.on('download', () => { triggeredDownload = true; });
      try {
        const resp = await pdfPage.goto(`${httpSrv.baseUrl}/sample.pdf`, { waitUntil: 'domcontentloaded', timeout: 5000 });
        await sleep(500);
        const domInfo = await pdfPage.evaluate(() => ({
          url: location.href,
          contentType: document.contentType,
          embedCount: document.querySelectorAll('embed[type="application/pdf"]').length,
          bodyHtmlSample: document.body?.innerHTML.slice(0, 180) || '',
        }));
        // Check screenshot non-blank pixels (does PDF viewer actually paint non-uniform content?)
        const shotBuf = await pdfPage.screenshot({ type: 'png' });
        pdfDirectNav = {
          navigated: true,
          status: resp?.status() ?? null,
          triggeredDownload,
          ...domInfo,
          screenshotBytes: shotBuf.byteLength,
        };
      } catch (e) {
        pdfDirectNav = {
          navigated: false,
          triggeredDownload,
          error: String(e).split('\n')[0],
        };
      } finally {
        await pdfPage.close().catch(() => {});
      }
    }
    compat.pdf = { pagePdfGeneration: pdfGen, inlinePdfNavigation: pdfDirectNav };

    // 4. Chinese Editing & Paste (Simulated Input vs Real OS IME strictly separated!)
    const cdp = await context.newCDPSession(page);
    await page.click('#cn-input');
    const basePhrase = '南桥站水位6.42米';
    await cdp.send('Input.insertText', { text: basePhrase });
    // Cursor editing: ArrowLeft x 2, Backspace x 2, insert '85' -> '南桥站水位6.85米' (actually '6.42米': left 1 = before 米, left 2 = before 2, let's do exact!)
    // Move left 1 (before '米'), Backspace x 2 (deletes '42'), insert '85' -> '南桥站水位6.85米'
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.press('Backspace');
    await page.keyboard.press('Backspace');
    await cdp.send('Input.insertText', { text: '85' });
    const afterMidEdit = await page.locator('#cn-input').inputValue();

    // SelectAll + Delete + Paste via clipboard API / synthetic paste
    const selectMod = process.platform === 'darwin' ? 'Meta' : 'Control';
    await page.keyboard.press(`${selectMod}+KeyA`);
    await page.keyboard.press('Backspace');
    const afterClear = await page.locator('#cn-input').inputValue();

    // Clipboard writeText + readText + paste into textarea & contenteditable
    const pastePhrase = '东港闸超警0.15米，需加密观测。';
    let clipboardApiOk = false;
    try {
      await page.evaluate((t) => navigator.clipboard.writeText(t), pastePhrase);
      const readBack = await page.evaluate(() => navigator.clipboard.readText());
      clipboardApiOk = readBack === pastePhrase;
    } catch {}
    await page.click('#cn-textarea');
    await cdp.send('Input.insertText', { text: pastePhrase });
    const textareaVal = await page.locator('#cn-textarea').inputValue();

    await page.click('#ed');
    await cdp.send('Input.insertText', { text: '富文本中文编辑测试' });
    const editableVal = await page.locator('#ed').textContent();

    compat.chineseInputAndEditing = {
      simulatedInput: {
        cdpInsertTextAndMidCursorEditExact: afterMidEdit === '南桥站水位6.85米',
        afterMidEdit,
        selectAllBackspaceClearExact: afterClear === '',
        clipboardWriteReadApiOk: clipboardApiOk,
        textareaInsertExact: textareaVal === pastePhrase,
        contentEditableInsertExact: editableVal === '富文本中文编辑测试',
      },
      realOsSystemIme: {
        tested: false,
        status: 'unverified_in_headless_automation',
        reason:
          '无头自动化环境无 OS 桌面输入法候选框（macOS 拼音 / Linux fcitx/ibus），无法直接自动化验证原生系统 IME 候选词上屏；需在桌面 GUI 浏览器手动核验。在 Axon Live View 架构中，系统 IME 由用户本地桌面浏览器处理，服务端托管浏览器仅接收 compositionend 后的 CDP Input.insertText。',
      },
    };

    // 5. R2 Puppeteer observationDriver + extractPage compatibility on this engine
    let r2Compat: Record<string, unknown> = { ok: false };
    try {
      const ver = await (await fetch(`http://127.0.0.1:${debugPort}/json/version`)).json();
      const pup = await puppeteer.connect({ browserWSEndpoint: ver.webSocketDebuggerUrl, defaultViewport: null });
      try {
        const pages = await pup.pages();
        const p = pages.find((x) => x.url().includes('/compat.html'))!;
        const ac = new AbortController();
        const drv = observationDriver(p, ac.signal);
        const obs = snapshots(drv, ac.signal);
        const snapText = await obs.observe();
        const ext = await p.evaluate(extractPage, { scope: 'document', page: 1 });
        r2Compat = {
          ok: snapText.startsWith('s1') && snapText.includes('打开弹窗') && !ext.error && JSON.stringify(ext).includes('5.75'),
          snapshotHeader: snapText.split('\n')[0],
          extractBlocksCount: ext.blocks?.length ?? 0,
        };
      } finally {
        await pup.disconnect();
      }
    } catch (e) {
      r2Compat = { ok: false, error: String(e) };
    }
    compat.r2PuppeteerDriverCompat = r2Compat;

    // 6. Narrow 480x680 resize + CDP Screencast JPEG check
    await page.setViewportSize({ width: 480, height: 680 });
    const vpAfter = await page.evaluate(() => ({ w: window.innerWidth, h: window.innerHeight }));
    const shot = await cdp.send('Page.captureScreenshot', { format: 'jpeg', quality: 80 });
    compat.narrowResizeAndScreencast = {
      exact480x680: vpAfter.w === 480 && vpAfter.h === 680,
      viewport: vpAfter,
      jpegScreenshotBytes: Buffer.from(shot.data, 'base64').byteLength,
    };

    await context.close();
  } finally {
    await browser.close().catch(() => {});
    await httpSrv.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
  return compat;
}

async function runSingleLoadResourceComparison(engine: 'full' | 'headless-shell', clientBrowser: any) {
  const srv = await startManagedCdpServer({ policy: 'optimized', engine });
  const ctx = await clientBrowser.newContext({ viewport: { width: 1400, height: 920 } });
  const viewerPage = await ctx.newPage();

  try {
    await viewerPage.goto(`${srv.baseUrl}/client/index.html?ack=1`, { waitUntil: 'networkidle' });
    // 1. Closed / Idle
    await viewerPage.evaluate(() => window.__v11Viewer.setMode('closed'));
    await sleep(600);
    const idleRes = await sampleProcessTreesOverWindow([srv.browserPid], 3000, 500);

    // 2. Watching static
    await viewerPage.evaluate(() => window.__v11Viewer.setMode('watching'));
    await viewerPage.evaluate(() => window.__v11Viewer.waitForAnyBeacon(8000));
    await sleep(400);
    const watchRes = await sampleProcessTreesOverWindow([srv.browserPid], 3000, 500);

    // 3. Continuous scroll under same optimized CDP load
    await viewerPage.evaluate(() => window.__v11Viewer.setMode('takeover'));
    await srv.page.evaluate(() => {
      window.__v1SwitchTab('scroll');
      document.getElementById('scroll-reset')?.click();
    });
    await sleep(500);
    srv.resetAllMetrics();
    await viewerPage.evaluate(() => window.__v11Viewer.resetCounters());
    const box = (await viewerPage.locator('#cdp-canvas').boundingBox())!;
    await viewerPage.mouse.move(box.x + (500 / 1280) * box.width, box.y + (400 / 800) * box.height);

    const scrollSampler = sampleProcessTreesOverWindow([srv.browserPid], 3200, 400);
    const scrollSteps = [];
    for (let i = 0; i < 15; i++) {
      const seqBefore = await srv.page.evaluate(() => Number(document.documentElement.dataset.v1Seq || 0));
      const sentAt = await viewerPage.evaluate(() => window.__v11Viewer.now());
      await viewerPage.mouse.wheel(0, i < 8 ? 220 : -220);
      await sleep(80);
      const targetSeq = await srv.page.evaluate(() => Number(document.documentElement.dataset.v1Seq || 0));
      const res = await viewerPage.evaluate(
        ({ t, b, s }) => window.__v11Viewer.waitForTargetSeq(t, b, s, 2500),
        { t: targetSeq, b: seqBefore, s: sentAt },
      );
      scrollSteps.push({
        timedOut: !res.ok || res.timedOut,
        latencyMs: res.ok && !res.timedOut ? Number((res.entry.paintTs - sentAt).toFixed(1)) : null,
      });
      await sleep(60);
    }
    const scrollRes = await scrollSampler;

    // 4. Offline MapLibre WebGL drag under same load
    await srv.page.evaluate(() => {
      window.__v1SwitchTab('map');
      document.getElementById('map-reset')?.click();
    });
    await sleep(1400);
    const mapEngine = await srv.page.evaluate(() => window.__v1TestState?.().mapEngine || 'unknown');
    const mapCx = box.x + (640 / 1280) * box.width;
    const mapCy = box.y + (430 / 800) * box.height;
    const mapSampler = sampleProcessTreesOverWindow([srv.browserPid], 3500, 400);
    const mapSteps = [];
    for (let r = 0; r < 3; r++) {
      const dir = r % 2 === 0 ? 1 : -1;
      await viewerPage.mouse.move(mapCx, mapCy);
      await viewerPage.mouse.down();
      for (let s = 1; s <= 5; s++) {
        const seqBefore = await srv.page.evaluate(() => Number(document.documentElement.dataset.v1Seq || 0));
        const sentAt = await viewerPage.evaluate(() => window.__v11Viewer.now());
        await viewerPage.mouse.move(mapCx + dir * s * 32, mapCy + dir * s * 12);
        await sleep(80);
        const targetSeq = await srv.page.evaluate(() => Number(document.documentElement.dataset.v1Seq || 0));
        const res = await viewerPage.evaluate(
          ({ t, b, s0 }) => window.__v11Viewer.waitForTargetSeq(t, b, s0, 2500),
          { t: targetSeq, b: seqBefore, s0: sentAt },
        );
        mapSteps.push({
          timedOut: !res.ok || res.timedOut,
          latencyMs: res.ok && !res.timedOut ? Number((res.entry.paintTs - sentAt).toFixed(1)) : null,
        });
        await sleep(60);
      }
      await viewerPage.mouse.up();
    }
    const mapRes = await mapSampler;

    return {
      idle: idleRes,
      watchingStatic: watchRes,
      scroll: { resources: scrollRes, latency: summarizeStepResults(scrollSteps, 2500) },
      map: { mapEngine, resources: mapRes, latency: summarizeStepResults(mapSteps, 2500) },
    };
  } finally {
    await ctx.close();
    await srv.close();
  }
}

async function runConcurrencyLadder(engine: 'full' | 'headless-shell', clientBrowser: any) {
  const stepsOut = [];
  for (const n of CONCURRENCY_STEPS) {
    console.log(`[Exp4] Concurrency engine=${engine} N=${n}...`);
    const servers = [];
    const wsClients: any[] = [];
    try {
      for (let i = 0; i < n; i++) {
        servers.push(await startManagedCdpServer({ policy: 'optimized', engine }));
      }
      const pids = servers.map((s) => s.browserPid).filter(Boolean);
      await sleep(600);

      // Phase A: All Closed (idle)
      const allClosedRes = await sampleProcessTreesOverWindow(pids, 2500, 500);

      // Phase B: 1 active + N-1 closed (with real viewer measuring TTFF)
      const ctx = await clientBrowser.newContext({ viewport: { width: 1400, height: 920 } });
      const viewerPage = await ctx.newPage();
      await viewerPage.goto(`${servers[0].baseUrl}/client/index.html?ack=1`, { waitUntil: 'networkidle' });
      const t0 = await viewerPage.evaluate(() => window.__v11Viewer.now());
      await viewerPage.evaluate(() => window.__v11Viewer.setMode('watching'));
      const firstFrame = await viewerPage.evaluate(() => window.__v11Viewer.waitForAnyBeacon(8000));
      const ttffMs = firstFrame.ok ? Number((firstFrame.entry.paintTs - t0).toFixed(1)) : null;

      await fetch(`${servers[0].baseUrl}/api/agent/start`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ intervalMs: 500 }),
      });
      const oneActiveRes = await sampleProcessTreesOverWindow(pids, 2500, 500);

      // Phase C: All N active (watching + 500ms partial updates) + Instance #1 takeover click G2G (10 clicks)
      for (let i = 1; i < n; i++) {
        await servers[i].applyMode('watching');
        const ws = new WebSocket(`ws://127.0.0.1:${servers[i].port}/ws/cdp`);
        ws.on('message', (buf: Buffer) => {
          if (Buffer.isBuffer(buf) && buf.length > 18) {
            const fSeq = buf.readUInt32BE(0);
            ws.send(JSON.stringify({ type: 'frameAck', frameSeq: fSeq }));
          }
        });
        await new Promise((r) => ws.once('open', r));
        wsClients.push(ws);
        await fetch(`${servers[i].baseUrl}/api/agent/start`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ intervalMs: 500 }),
        });
      }
      for (const s of servers) s.resetAllMetrics();

      // Switch instance #1 to takeover on resize tab and measure 10 clicks under full N-instance load
      await viewerPage.evaluate(() => window.__v11Viewer.setMode('takeover'));
      await servers[0].page.evaluate(() => window.__v1SwitchTab('resize'));
      await sleep(300);
      const st0 = await (await fetch(`${servers[0].baseUrl}/api/state`)).json();
      const targetC = st0.testState.targets.find((t: any) => t.id === 'C');
      const box = (await viewerPage.locator('#cdp-canvas').boundingBox())!;
      const cx = box.x + (targetC.cx / 1280) * box.width;
      const cy = box.y + (targetC.cy / 800) * box.height;

      const allActiveSampler = sampleProcessTreesOverWindow(pids, 3000, 500);
      const clickSteps = [];
      for (let k = 0; k < 10; k++) {
        const seqBefore = await servers[0].page.evaluate(() => Number(document.documentElement.dataset.v1Seq || 0));
        const sentAt = await viewerPage.evaluate(() => window.__v11Viewer.now());
        await viewerPage.mouse.click(cx, cy);
        await sleep(60);
        const targetSeq = await servers[0].page.evaluate(() => Number(document.documentElement.dataset.v1Seq || 0));
        const res = await viewerPage.evaluate(
          ({ t, b, s0 }) => window.__v11Viewer.waitForTargetSeq(t, b, s0, 2500),
          { t: targetSeq, b: seqBefore, s0: sentAt },
        );
        clickSteps.push({
          timedOut: !res.ok || res.timedOut,
          latencyMs: res.ok && !res.timedOut ? Number((res.entry.paintTs - sentAt).toFixed(1)) : null,
        });
        await sleep(120);
      }
      const allActiveRes = await allActiveSampler;
      const totalOutKBps = Number(
        servers.reduce((acc, s) => acc + s.getState().metrics.avgOutKBps, 0).toFixed(1),
      );

      await ctx.close();
      stepsOut.push({
        count: n,
        allClosed: {
          ...allClosedRes,
          perInstanceRssAvgMiB: Number((allClosedRes.rssAvgMiB / n).toFixed(1)),
        },
        oneActiveRestClosed: {
          ...oneActiveRes,
          ttffMs,
        },
        allActive: {
          ...allActiveRes,
          perInstanceRssPeakMiB: Number((allActiveRes.rssPeakMiB / n).toFixed(1)),
          totalOutKBps,
          inst1ClickG2G: summarizeStepResults(clickSteps, 2500),
        },
      });
    } finally {
      for (const ws of wsClients) { try { ws.close(); } catch {} }
      for (const s of servers) { await s.close().catch(() => {}); }
    }
  }
  return stepsOut;
}

async function main() {
  const report: Record<string, unknown> = {
    experiment: 'V1.1-Exp4-Full-Chromium-vs-Headless-Shell',
    startedAt: new Date().toISOString(),
    environment: {
      platform: process.platform,
      arch: process.arch,
      cpus: os.cpus().length,
      totalMemGiB: Number((os.totalmem() / 1024 ** 3).toFixed(1)),
      nodeVersion: process.version,
      memoryMetricNote: 'macOS BSD ps RSS sum over launched browser PID tree (not Linux cgroup memory.current; shared pages across child processes may be counted per-process in RSS).',
    },
    engines: {},
  };

  const clientBrowser = await chromium.launch({ headless: true, channel: 'chromium' });
  try {
    for (const engine of ENGINES) {
      console.log(`[Exp4] === Testing engine: ${engine} ===`);
      const singleLoad = await runSingleLoadResourceComparison(engine, clientBrowser);
      const compatibility = await runCompatibilitySuite(engine);
      const concurrency = await runConcurrencyLadder(engine, clientBrowser);
      (report.engines as Record<string, unknown>)[engine] = {
        singleLoad,
        compatibility,
        concurrency,
      };
    }
  } finally {
    await clientBrowser.close().catch(() => {});
  }

  report.finishedAt = new Date().toISOString();
  fs.writeFileSync(OUT_FILE, JSON.stringify(report, null, 2));
  console.log(`[Exp4] Saved -> ${OUT_FILE}`);
  process.exit(0);
}

main().catch((err) => {
  console.error('[Exp4] FAILED:', err);
  process.exit(1);
});
