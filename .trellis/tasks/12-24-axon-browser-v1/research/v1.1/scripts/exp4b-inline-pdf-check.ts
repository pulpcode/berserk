import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { loadLabPackage, v11Root } from '../lib/assets.mjs';
import { sleep } from '../lib/metrics.mjs';

const { chromium } = loadLabPackage('playwright-core');
const QRCode = loadLabPackage('qrcode');
const jsQR = loadLabPackage('jsqr');

const OUT_FILE = path.join(v11Root, 'results', 'exp4b-inline-pdf-check.json');
const EVIDENCE_DIR = path.join(v11Root, 'results', 'pdf-evidence');
const QR_PAYLOAD = 'AXON-V11-PDF-VISIBLE-OK-2026';

function sha256(buf: Buffer) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

async function generateDiagnosticPdf(): Promise<Buffer> {
  const qrDataUrl = await QRCode.toDataURL(QR_PAYLOAD, {
    width: 260,
    margin: 2,
    errorCorrectionLevel: 'M',
    color: { dark: '#000000', light: '#ffffff' },
  });
  const html = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<style>
  @page { size: A4; margin: 16mm; }
  body { margin: 0; font-family: "PingFang SC", "Noto Sans CJK SC", system-ui, sans-serif; background: #ffffff; color: #000000; }
  .red-band { width: 100%; height: 90px; background: #dc2626; color: #fff; font-size: 28px; font-weight: 700; display: flex; align-items: center; justify-content: center; }
  .blue-band { width: 100%; height: 90px; background: #1d4ed8; color: #fff; font-size: 24px; font-weight: 700; display: flex; align-items: center; justify-content: center; margin-top: 16px; }
  .qr-wrap { margin-top: 24px; display: flex; gap: 24px; align-items: center; }
  img { width: 240px; height: 240px; border: 2px solid #000; }
</style>
</head>
<body>
  <div class="red-band">AXON-PDF-RENDER-VERIFY · 红带标靶</div>
  <div class="blue-band">南桥流域实时水位 6.42m · 蓝带标靶</div>
  <div class="qr-wrap">
    <img src="${qrDataUrl}" />
    <div>
      <h2>内联 PDF 可见渲染核验</h2>
      <p>二维码载荷：${QR_PAYLOAD}</p>
      <p>若浏览器内置 PDF Viewer 真正渲染此文档，截图中必可检出高对比红蓝像素带及可解码二维码。</p>
    </div>
  </div>
</body>
</html>`;

  const browser = await chromium.launch({ headless: true, channel: 'chromium' });
  try {
    const page = await browser.newPage({ viewport: { width: 1000, height: 800 } });
    await page.setContent(html, { waitUntil: 'load' });
    const pdf = await page.pdf({ format: 'A4', printBackground: true });
    return Buffer.from(pdf);
  } finally {
    await browser.close();
  }
}

async function analyzePngScreenshot(helperPage: any, pngBuf: Buffer) {
  const dataUrl = `data:image/png;base64,${pngBuf.toString('base64')}`;
  const raw = await helperPage.evaluate(async (url: string) => {
    const img = new Image();
    await new Promise((resolve, reject) => {
      img.onload = resolve;
      img.onerror = reject;
      img.src = url;
    });
    const canvas = document.createElement('canvas');
    canvas.width = img.width;
    canvas.height = img.height;
    const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
    ctx.drawImage(img, 0, 0);
    const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const d = imgData.data;
    const totalPixels = canvas.width * canvas.height;
    let redPixels = 0;
    let bluePixels = 0;
    let whitePixels = 0;
    let darkGrayPixels = 0;
    let blackPixels = 0;
    const colorBuckets = new Set<number>();
    for (let i = 0; i < d.length; i += 4) {
      const r = d[i], g = d[i + 1], b = d[i + 2];
      if (r > 180 && g < 80 && b < 80) redPixels += 1;
      if (b > 160 && r < 80 && g < 110) bluePixels += 1;
      if (r > 240 && g > 240 && b > 240) whitePixels += 1;
      if (r >= 40 && r <= 105 && Math.abs(r - g) < 10 && Math.abs(g - b) < 10) darkGrayPixels += 1;
      if (r < 30 && g < 30 && b < 30) blackPixels += 1;
      colorBuckets.add(((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4));
    }
    return {
      width: canvas.width,
      height: canvas.height,
      totalPixels,
      redPixels,
      bluePixels,
      whitePixels,
      darkGrayPixels,
      blackPixels,
      quantizedColorCount: colorBuckets.size,
      rgba: Array.from(d),
    };
  }, dataUrl);

  const clamped = new Uint8ClampedArray(raw.rgba);
  const decoded = jsQR(clamped, raw.width, raw.height);
  return {
    width: raw.width,
    height: raw.height,
    totalPixels: raw.totalPixels,
    redPixels: raw.redPixels,
    bluePixels: raw.bluePixels,
    whitePixels: raw.whitePixels,
    darkGrayPixels: raw.darkGrayPixels,
    blackPixels: raw.blackPixels,
    quantizedColorCount: raw.quantizedColorCount,
    qrDecodedOk: Boolean(decoded),
    qrDecodedData: decoded?.data ?? null,
    qrExactMatch: decoded?.data === QR_PAYLOAD,
    visiblePdfContentConfirmed:
      raw.redPixels > 5000 && raw.bluePixels > 5000 && decoded?.data === QR_PAYLOAD,
  };
}

async function testEngine(
  engine: 'full' | 'headless-shell',
  baseUrl: string,
  expectedPdfSha256: string,
  expectedPdfBytes: number,
  helperPage: any,
) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), `axon-v11-pdf-${engine}-`));
  const tag = `axon-v11-tag-pdf-${engine}-${crypto.randomUUID().slice(0, 6)}`;
  const browser = await chromium.launch({
    headless: true,
    ...(engine === 'full' ? { channel: 'chromium' } : {}),
    args: [`--axon-v11-tag=${tag}`, '--lang=zh-CN'],
  });

  try {
    const context = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      locale: 'zh-CN',
      acceptDownloads: true,
    });

    // -------------------------------------------------------------------------
    // Case A: Direct navigation to /sample.pdf (Content-Disposition: inline)
    // Pre-arm download listener BEFORE goto!
    // -------------------------------------------------------------------------
    const directPage = await context.newPage();
    const directDownloadPromise = directPage.waitForEvent('download', { timeout: 5000 }).catch(() => null);
    let directGotoOk = false;
    let directStatus: number | null = null;
    let directGotoError: string | null = null;
    try {
      const resp = await directPage.goto(`${baseUrl}/sample.pdf`, { waitUntil: 'load', timeout: 8000 });
      directGotoOk = true;
      directStatus = resp?.status() ?? null;
    } catch (e) {
      directGotoError = String(e).split('\n')[0];
    }

    // Wait for download event (if any) without closing page prematurely!
    const directDownload = directGotoOk
      ? await Promise.race([directDownloadPromise, sleep(1500).then(() => null)])
      : await directDownloadPromise;

    let directDownloadVerification: Record<string, unknown> = { downloadCaptured: false };
    if (directDownload) {
      const savePath = path.join(tmpDir, directDownload.suggestedFilename() || 'direct.pdf');
      await directDownload.saveAs(savePath);
      const savedBuf = fs.readFileSync(savePath);
      directDownloadVerification = {
        downloadCaptured: true,
        suggestedFilename: directDownload.suggestedFilename(),
        savedBytes: savedBuf.byteLength,
        expectedBytes: expectedPdfBytes,
        validPdfHeader: savedBuf.subarray(0, 5).toString('utf8') === '%PDF-',
        validPdfEof: savedBuf.subarray(-1024).toString('latin1').includes('%%EOF'),
        sha256Match: sha256(savedBuf) === expectedPdfSha256,
      };
    }

    let directVisual: Record<string, unknown> = { attempted: false };
    if (directGotoOk) {
      await sleep(1500);
      const cdp = await context.newCDPSession(directPage);
      const targets = await cdp.send('Target.getTargets').catch(() => ({ targetInfos: [] }));
      const frames = directPage.frames().map((f: any) => ({ name: f.name(), url: f.url() }));
      const domInspect = await directPage.evaluate(() => ({
        url: location.href,
        contentType: document.contentType,
        embedTags: Array.from(document.querySelectorAll('embed,object,iframe')).map((el) => ({
          tag: el.tagName,
          type: el.getAttribute('type'),
          src: el.getAttribute('src'),
          w: Math.round(el.getBoundingClientRect().width),
          h: Math.round(el.getBoundingClientRect().height),
        })),
      }));
      const shotBuf = await directPage.screenshot({ type: 'png' });
      const shotPath = path.join(EVIDENCE_DIR, `${engine}-direct-pdf.png`);
      fs.writeFileSync(shotPath, shotBuf);
      const cdpShot = await cdp.send('Page.captureScreenshot', { format: 'png' });
      const cdpBuf = Buffer.from(cdpShot.data, 'base64');
      const cdpShotPath = path.join(EVIDENCE_DIR, `${engine}-direct-pdf-cdp.png`);
      fs.writeFileSync(cdpShotPath, cdpBuf);

      const pwAnalysis = await analyzePngScreenshot(helperPage, shotBuf);
      const cdpAnalysis = await analyzePngScreenshot(helperPage, cdpBuf);
      directVisual = {
        attempted: true,
        domInspect,
        frames,
        pdfExtensionTargets: (targets.targetInfos || [])
          .filter((t: any) => String(t.url || '').includes('pdf') || String(t.type || '').includes('page'))
          .map((t: any) => ({ type: t.type, url: t.url, title: t.title })),
        playwrightScreenshot: {
          path: path.relative(v11Root, shotPath),
          bytes: shotBuf.byteLength,
          ...pwAnalysis,
        },
        cdpScreenshot: {
          path: path.relative(v11Root, cdpShotPath),
          bytes: cdpBuf.byteLength,
          ...cdpAnalysis,
        },
      };
    }
    await directPage.close();

    // -------------------------------------------------------------------------
    // Case B: Embedded <iframe src="/sample.pdf">
    // Pre-arm download listener BEFORE goto!
    // -------------------------------------------------------------------------
    const iframePage = await context.newPage();
    const iframeDownloadPromise = iframePage.waitForEvent('download', { timeout: 4000 }).catch(() => null);
    await iframePage.goto(`${baseUrl}/embed-pdf.html`, { waitUntil: 'load', timeout: 8000 });
    await sleep(1500);
    const iframeDownload = await Promise.race([iframeDownloadPromise, sleep(1000).then(() => null)]);

    let iframeDownloadVerification: Record<string, unknown> = { downloadCaptured: false };
    if (iframeDownload) {
      const savePath = path.join(tmpDir, `iframe-${iframeDownload.suggestedFilename() || 'embed.pdf'}`);
      await iframeDownload.saveAs(savePath);
      const savedBuf = fs.readFileSync(savePath);
      iframeDownloadVerification = {
        downloadCaptured: true,
        suggestedFilename: iframeDownload.suggestedFilename(),
        savedBytes: savedBuf.byteLength,
        sha256Match: sha256(savedBuf) === expectedPdfSha256,
      };
    }

    const iframeShotBuf = await iframePage.screenshot({ type: 'png' });
    const iframeShotPath = path.join(EVIDENCE_DIR, `${engine}-iframe-pdf.png`);
    fs.writeFileSync(iframeShotPath, iframeShotBuf);
    const iframeAnalysis = await analyzePngScreenshot(helperPage, iframeShotBuf);
    const iframeFrames = iframePage.frames().map((f: any) => ({ name: f.name(), url: f.url() }));
    await iframePage.close();

    await context.close();
    return {
      directNavigation: {
        gotoOk: directGotoOk,
        httpStatus: directStatus,
        gotoError: directGotoError,
        download: directDownloadVerification,
        visual: directVisual,
      },
      iframeEmbed: {
        download: iframeDownloadVerification,
        frames: iframeFrames,
        screenshot: {
          path: path.relative(v11Root, iframeShotPath),
          bytes: iframeShotBuf.byteLength,
          ...iframeAnalysis,
        },
      },
    };
  } finally {
    await browser.close().catch(() => {});
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function main() {
  fs.mkdirSync(EVIDENCE_DIR, { recursive: true });
  const pdfBuf = await generateDiagnosticPdf();
  const pdfSha = sha256(pdfBuf);
  console.log(`[Exp4b] Generated diagnostic PDF: ${pdfBuf.byteLength} B, sha256=${pdfSha.slice(0, 16)}...`);

  const server = http.createServer((req, res) => {
    const p = new URL(req.url || '/', 'http://localhost').pathname;
    if (p === '/sample.pdf') {
      res.writeHead(200, {
        'content-type': 'application/pdf',
        'content-disposition': 'inline; filename="axon-inline-test.pdf"',
        'cache-control': 'no-store',
      });
      return res.end(pdfBuf);
    }
    if (p === '/embed-pdf.html') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
      return res.end(`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><body style="margin:0;background:#eef2f0;">
        <div style="padding:8px 16px;font-family:sans-serif;font-size:14px;">嵌入式 PDF 测试容器</div>
        <iframe id="pdf-frame" src="/sample.pdf" style="width:1240px;height:740px;border:1px solid #999;display:block;margin:0 auto;"></iframe>
      </body></html>`);
    }
    res.writeHead(404);
    res.end('not found');
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as net.AddressInfo).port;
  const baseUrl = `http://127.0.0.1:${port}`;

  const helperBrowser = await chromium.launch({ headless: true, channel: 'chromium' });
  const helperPage = await helperBrowser.newPage();

  const report: Record<string, unknown> = {
    experiment: 'V1.1-Exp4b-Inline-PDF-Download-And-Render-Check',
    startedAt: new Date().toISOString(),
    diagnosticPdf: {
      bytes: pdfBuf.byteLength,
      sha256: pdfSha,
      qrPayload: QR_PAYLOAD,
      validHeader: pdfBuf.subarray(0, 5).toString('utf8') === '%PDF-',
      validEof: pdfBuf.subarray(-1024).toString('latin1').includes('%%EOF'),
    },
    engines: {},
  };

  try {
    for (const engine of ['full', 'headless-shell'] as const) {
      console.log(`[Exp4b] Testing inline PDF on engine=${engine}...`);
      (report.engines as Record<string, unknown>)[engine] = await testEngine(
        engine,
        baseUrl,
        pdfSha,
        pdfBuf.byteLength,
        helperPage,
      );
    }
  } finally {
    await helperBrowser.close().catch(() => {});
    server.closeAllConnections?.();
    await new Promise<void>((r) => server.close(() => r()));
  }

  report.finishedAt = new Date().toISOString();
  fs.writeFileSync(OUT_FILE, JSON.stringify(report, null, 2));
  console.log(`[Exp4b] Saved -> ${OUT_FILE}`);
  process.exit(0);
}

main().catch((err) => {
  console.error('[Exp4b] FAILED:', err);
  process.exit(1);
});
