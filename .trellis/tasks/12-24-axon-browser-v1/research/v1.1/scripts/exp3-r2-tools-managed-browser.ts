import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { BrowserRead } from '../../../../../../apps/axon/src/pi/browser-read.ts';
import { BrowserSnapshot } from '../../../../../../apps/axon/src/pi/browser-snapshot.ts';
import { browserActionTools, mixedBrowserBatch } from '../../../../../../apps/axon/src/pi/browser-actions.ts';
import { ApprovalEngine, SessionApprovalStore } from '../../../../../../apps/axon/src/pi/approval-engine.ts';
import type { ConfirmationInteraction } from '../../../../../../apps/axon/src/contracts/interactions.ts';
import { extractPage } from '../../../../../../apps/axon/extension/extract.js';
import { snapshots } from '../../../../../../apps/axon/extension/snapshot.js';
import { browserActions } from '../../../../../../apps/axon/extension/actions.js';
import { observationDriver } from '../../../../../../apps/axon/scripts/companion-observe.js';
import { inputDriver } from '../../../../../../apps/axon/scripts/companion-input.js';
import { axonRoot, loadAxonPackage, loadLabPackage, v11Root } from '../lib/assets.mjs';
import { startManagedCdpServer } from '../lib/cdp-server-v11.mjs';
import { sleep } from '../lib/metrics.mjs';

const puppeteer = loadAxonPackage('puppeteer-core');
const { WebSocket } = loadLabPackage('ws');
const OUT_FILE = path.join(v11Root, 'results', 'exp3-r2-tools-managed-browser.json');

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

const BUSINESS_QUERY_HTML = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<title>南桥流域 · 业务查询与调度台（R2闭环测试）</title>
<style>
  body { margin:0; padding:24px; font-family:"PingFang SC","Noto Sans CJK SC",system-ui,sans-serif; background:#f2f6f5; color:#18302a; }
  section { background:#fff; border:1px solid #d1dfda; border-radius:10px; padding:16px; margin-bottom:16px; }
  table { width:100%; border-collapse:collapse; margin-top:12px; }
  th, td { border-bottom:1px solid #e3ece9; padding:8px; text-align:left; }
  button { padding:6px 12px; border-radius:6px; border:1px solid #155c4e; background:#155c4e; color:#fff; cursor:pointer; }
</style>
</head>
<body>
<main>
  <h1>水情工单查询与调度</h1>
  <section role="search" aria-label="站点筛选">
    <label for="station-filter">筛选片区</label>
    <select id="station-filter">
      <option value="all">全部片区</option>
      <option value="donggang">东港片区</option>
      <option value="nanqiao">南桥片区</option>
    </select>
    <button id="query-btn" type="button">查询</button>
    <button id="next-page-btn" type="button">下一页</button>
  </section>
  <section aria-label="查询结果">
    <p>当前筛选：<span id="active-filter">全部片区</span> · 页码：<span id="page-num">1</span></p>
    <table>
      <thead><tr><th>工单号</th><th>片区</th><th>水位(m)</th><th>状态</th></tr></thead>
      <tbody id="result-tbody">
        <tr><td>WX-001</td><td>南桥片区</td><td>6.42</td><td>正常</td></tr>
        <tr><td>WX-002</td><td>东港片区</td><td>5.75</td><td>超警</td></tr>
      </tbody>
    </table>
    <a id="export-csv" href="/r2-sample.csv" download="water-report.csv">导出水情报表</a>
  </section>
  <section aria-label="调度单填写">
    <form id="commit-form">
      <label for="order-note">调度说明</label>
      <input id="order-note" type="text" placeholder="填写调度说明" />
      <button id="save-order" type="submit">保存提交</button>
    </form>
    <p id="commit-status">未提交</p>
  </section>
  <section aria-label="安全认证">
    <label for="admin-pwd">管理员密码</label>
    <input id="admin-pwd" type="password" />
  </section>
</main>
<script>
  const rowsByFilter = {
    all: [['WX-001','南桥片区','6.42','正常'], ['WX-002','东港片区','5.75','超警']],
    donggang: [['WX-002','东港片区','5.75','超警'], ['WX-017','东港片区','5.82','待复核']],
    nanqiao: [['WX-001','南桥片区','6.42','正常']],
  };
  let pageNum = 1;
  function renderRows() {
    const f = document.getElementById('station-filter').value;
    const label = document.getElementById('station-filter').selectedOptions[0].textContent;
    document.getElementById('active-filter').textContent = label;
    document.getElementById('page-num').textContent = String(pageNum);
    const tbody = document.getElementById('result-tbody');
    tbody.innerHTML = '';
    const base = rowsByFilter[f] || rowsByFilter.all;
    for (const r of base) {
      const tr = document.createElement('tr');
      for (const cell of r) { const td = document.createElement('td'); td.textContent = pageNum > 1 ? cell + '-P' + pageNum : cell; tr.appendChild(td); }
      tbody.appendChild(tr);
    }
  }
  document.getElementById('query-btn').addEventListener('click', () => { pageNum = 1; renderRows(); });
  document.getElementById('next-page-btn').addEventListener('click', () => { pageNum += 1; renderRows(); });
  document.getElementById('commit-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const note = document.getElementById('order-note').value;
    document.getElementById('commit-status').textContent = '已提交:' + note;
  });
</script>
</body>
</html>`;

async function runR2TurnOnPage(
  pupPage: puppeteer.Page,
  origin: string,
  fn: (ctx: {
    read: (page?: number) => Promise<unknown>;
    snap: (scope?: string) => Promise<string>;
    act: (toolName: string, args: Record<string, unknown>, callId: string) => Promise<{
      evalOutcome: unknown;
      execResult?: unknown;
      reviewRequested: ConfirmationInteraction | null;
      auditRecords: unknown[];
    }>;
  }) => Promise<void>,
) {
  const ac = new AbortController();
  const signal = ac.signal;
  const readId = randomUUID();
  const reader = new BrowserRead(readId, signal);
  const snapshot = new BrowserSnapshot(signal);
  const driver = { ...observationDriver(pupPage, signal), ...inputDriver(pupPage, signal) };
  const observer = snapshots(driver, signal);
  const actions = browserActions(observer, driver, async () => { signal.throwIfAborted(); }, signal, undefined);
  const readTool = reader.tool(() => signal.throwIfAborted());
  const snapTool = snapshot.tool(() => signal.throwIfAborted());
  const actionTools = browserActionTools(snapshot, origin, () => signal.throwIfAborted(), (pending) => reader.invalidate(pending));

  let lastReview: ConfirmationInteraction | null = null;
  const engine = new ApprovalEngine({
    mode: 'auto',
    store: new SessionApprovalStore(),
    reviewer: {
      review: async (item) => {
        lastReview = item;
        return { ...item, status: 'approved', approvedScope: 'once' };
      },
    },
    authorize: () => signal.throwIfAborted(),
  });

  // In-process host pump: replaces Chrome Extension background heartbeat/HTTP polling!
  let pumping = true;
  const pump = (async () => {
    while (pumping && !signal.aborted && !snapshot.stopped) {
      try {
        const readState = reader.exchange({ browserReadId: readId });
        if (readState.state === 'read') {
          const result = await pupPage.evaluate(extractPage, {
            scope: 'document',
            page: 'page' in readState ? readState.page : 1,
          });
          reader.exchange({ browserReadId: readId, result });
        }
        const job = snapshot.take();
        if (job) {
          let text: string;
          if (!job.operation) {
            text = await observer.observe(job.scope);
          } else if (job.operation.phase === 'prepare') {
            text = JSON.stringify(await actions.prepare(job.operation.command));
          } else if (job.operation.phase === 'execute') {
            text = JSON.stringify(await actions.execute(job.operation.token as string, job.operation.upload));
          } else {
            throw new Error('unsupported_operation');
          }
          snapshot.complete(job.id, text);
        }
      } catch (err) {
        console.error('[Exp3 pump error]', err);
        snapshot.close('stopped');
        reader.invalidate(true);
        break;
      }
      await sleep(10);
    }
  })();

  try {
    await fn({
      read: async (pageNum = 1) => {
        const res = await readTool.execute(`read-${pageNum}-${Date.now()}`, pageNum === 1 ? {} : { page: pageNum }, signal, undefined, {} as never);
        return JSON.parse((res.content[0] as { text: string }).text);
      },
      snap: async (scope?: string) => {
        const res = await snapTool.execute(`snap-${Date.now()}`, scope ? { scope } : {}, signal, undefined, {} as never);
        return (res.content[0] as { text: string }).text;
      },
      act: async (toolName, args, callId) => {
        const tool = actionTools.find((t) => t.name === toolName);
        if (!tool) throw new Error(`Tool not found: ${toolName}`);
        lastReview = null;
        const auditRecords: unknown[] = [];
        const evalOutcome = await engine.evaluate(
          tool,
          { toolCallId: callId, args, rawArgs: args },
          {
            workspaceId: 'ws-v11',
            sessionId: 'sess-v11',
            seatId: 'seat-v11',
            requestId: 'req-v11',
            origin: { kind: 'main' },
            authorize: () => signal.throwIfAborted(),
            record: (data) => auditRecords.push(data),
          },
          signal,
        );
        let execResult: unknown = undefined;
        if (evalOutcome === undefined) {
          execResult = await tool.execute(callId, args, signal, undefined, {} as never);
        }
        return { evalOutcome, execResult, reviewRequested: lastReview, auditRecords };
      },
    });
  } finally {
    pumping = false;
    ac.abort();
    await pump.catch(() => {});
  }
}

async function main() {
  const debugPort = await getFreePort();
  const waterOpsPath = path.join(axonRoot, 'fixtures', 'water-ops', 'index.html');
  const waterOpsHtml = fs.readFileSync(waterOpsPath, 'utf8');

  const srv = await startManagedCdpServer({
    policy: 'optimized',
    engine: 'full',
    remoteDebuggingPort: debugPort,
    extraStaticHandler: async (_req, res, urlObj) => {
      if (urlObj.pathname === '/water-ops.html') {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
        res.end(waterOpsHtml);
        return true;
      }
      if (urlObj.pathname === '/business-query.html') {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
        res.end(BUSINESS_QUERY_HTML);
        return true;
      }
      if (urlObj.pathname === '/r2-sample.csv') {
        res.writeHead(200, { 'content-type': 'text/csv; charset=utf-8', 'cache-control': 'no-store' });
        res.end('站点,水位\n东港,5.75\n');
        return true;
      }
      return false;
    },
  });

  console.log('[Exp3] Starting managed server + Live View WS + Puppeteer...');
  await srv.applyMode('watching');
  const liveWs = new WebSocket(`ws://127.0.0.1:${srv.port}/ws/cdp`);
  let liveFramesDuringR2 = 0;
  liveWs.on('message', (buf: Buffer) => {
    if (Buffer.isBuffer(buf) && buf.length > 18) {
      liveFramesDuringR2 += 1;
      const fSeq = buf.readUInt32BE(0);
      liveWs.send(JSON.stringify({ type: 'frameAck', frameSeq: fSeq }));
    }
  });
  await new Promise((r) => liveWs.once('open', r));
  console.log('[Exp3] Live View WS open, connecting Puppeteer to', srv.browserWsEndpoint);

  const pupBrowser = await puppeteer.connect({ browserWSEndpoint: srv.browserWsEndpoint, defaultViewport: null });
  console.log('[Exp3] Puppeteer connected!');

  const report: Record<string, unknown> = {
    experiment: 'V1.1-Exp3-R2-Tools-On-Managed-Browser',
    startedAt: new Date().toISOString(),
    results: {},
    reuseBoundaryMatrix: [
      {
        module: 'apps/axon/src/pi/browser-read.ts (BrowserRead)',
        status: 'direct_reuse_zero_changes',
        detail: '纯内存 rendezvous + TypeBox schema 校验，零扩展依赖，宿主只需替换轮询源为本地直连回调。',
      },
      {
        module: 'apps/axon/src/pi/browser-snapshot.ts (BrowserSnapshot)',
        status: 'direct_reuse_zero_changes',
        detail: '纯内存请求槽位与过期/超长/取消保护，零扩展依赖。',
      },
      {
        module: 'apps/axon/src/pi/browser-actions.ts (browserActionTools, mixedBrowserBatch)',
        status: 'direct_reuse_zero_changes',
        detail: '审批门控、参数防篡改、批处理禁混用、失败暂停均完全复用。',
      },
      {
        module: 'apps/axon/src/pi/approval-engine.ts (ApprovalEngine)',
        status: 'direct_reuse_zero_changes',
        detail: '风险分层(routine/uncertain/commit)、单次提交确认、输入脱敏审计完全复用。',
      },
      {
        module: 'apps/axon/extension/extract.js (extractPage)',
        status: 'direct_reuse_zero_changes',
        detail: '纯浏览器 DOM 提取函数，无任何 chrome.* API，直接通过 page.evaluate(extractPage, ...) 执行。',
      },
      {
        module: 'apps/axon/extension/snapshot.js (snapshots)',
        status: 'direct_reuse_zero_changes',
        detail: '仅依赖 { capture(), check(key) } 抽象驱动接口，零 chrome.* API。',
      },
      {
        module: 'apps/axon/scripts/companion-observe.js + companion-input.js',
        status: 'direct_reuse_with_puppeteer_coupling',
        detail: '可直接接入托管浏览器，但强绑定 puppeteer-core API（frame.isolatedRealm()、adoptBackendNode、frame.accessibility.snapshot）；不能直接传 Playwright Page，需保留 puppeteer-core CDP 连接或重写适配层。',
      },
      {
        module: 'apps/axon/extension/actions.js (browserActions)',
        status: 'mostly_reusable_with_local_download_coupling',
        detail: '除 destination==="local" 分支调用 chrome.permissions.contains / chrome.downloads.* 外其余全部可复用；托管浏览器场景无本机扩展下载，仅需剥离/适配 local download 分支。',
      },
      {
        module: 'apps/axon/extension/control.js + navigation.js + background.js + scripts/companion-driver.js + src/session/browser-channel.ts',
        status: 'extension_specific_replace_with_managed_host_adapter',
        detail: '强耦合 chrome.debugger / chrome.tabs / chrome.windows / chrome.storage.session / 扩展 Origin 与 HTTP 心跳票据；R3 托管浏览器直接由宿主进程通过 CDP / Puppeteer 连接 + 内存态接管/隐私状态机取代。',
      },
    ],
  };

  try {
    // -------------------------------------------------------------------------
    // Loop A: Official R2 fixture (apps/axon/fixtures/water-ops/index.html)
    // -------------------------------------------------------------------------
    console.log('[Exp3] Loop A: navigating to water-ops.html...');
    await srv.page.goto(`${srv.baseUrl}/water-ops.html`, { waitUntil: 'networkidle' });
    const pupPages = await pupBrowser.pages();
    const pupPage = pupPages.find((p) => p.url().includes('/water-ops.html'))!;
    console.log('[Exp3] Loop A: found pupPage:', pupPage?.url());

    const loopA: Record<string, unknown> = {};
    await runR2TurnOnPage(pupPage, srv.baseUrl, async ({ read, snap, act }) => {
      console.log('[Exp3] Loop A: browser_read(1)...');
      const readBefore = (await read(1)) as { blocks: unknown[]; coverage: { rowsRead: number } };
      console.log('[Exp3] Loop A: browser_snapshot...');
      const rawBefore = JSON.stringify(readBefore);
      const snap1 = await snap();
      const updateMatch = snap1.match(/(e\d+)\s+切换至下一时次/);
      if (!updateMatch) throw new Error(`#update button ref missing in water-ops snapshot:\n${snap1}`);

      console.log('[Exp3] Loop A: browser_click #update...');
      const clickRes = await act('browser_click', { ref: updateMatch[1] }, 'water-click-update');
      console.log('[Exp3] Loop A: browser_read(1) after click...');
      const readAfter = (await read(1)) as { blocks: unknown[]; coverage: { rowsRead: number } };
      const rawAfter = JSON.stringify(readAfter);

      // Navigate to 巡查长报 tab via R2 click & verify paginated browser_read (page 1 -> nextPage: 2 -> page 2)
      const snap2 = await snap();
      const longTabMatch = snap2.match(/(e\d+)\s+巡查长报/);
      if (!longTabMatch) throw new Error(`巡查长报 tab ref missing:\n${snap2}`);
      await act('browser_click', { ref: longTabMatch[1] }, 'water-click-long');
      const longP1 = (await read(1)) as { coverage: { nextPage?: number; partial: boolean } };
      const longP2 = (await read(2)) as { blocks: unknown[]; coverage: { page?: number } };
      console.log('[Exp3] Loop A complete!');

      loopA.pass =
        readBefore.coverage.rowsRead === 3 &&
        rawBefore.includes('6.42') &&
        !rawBefore.includes('SECRET') &&
        clickRes.evalOutcome === undefined &&
        (clickRes.execResult as { details?: { dispatch?: string } })?.details?.dispatch === 'sent' &&
        rawAfter.includes('6.83') &&
        rawAfter.includes('15:00') &&
        longP1.coverage.nextPage === 2 &&
        JSON.stringify(longP2.blocks).includes('SQ-8526');
      loopA.readBeforeRows = readBefore.coverage.rowsRead;
      loopA.hiddenSecretFiltered = !rawBefore.includes('SECRET');
      loopA.updateButtonRiskPrompted = Boolean(clickRes.reviewRequested);
      loopA.updateReviewRule = clickRes.reviewRequested?.rule.ruleId ?? 'auto_allowed';
      loopA.levelUpdatedTo683 = rawAfter.includes('6.83');
      loopA.paginatedNextPage = longP1.coverage.nextPage;
      loopA.page2TailFound = JSON.stringify(longP2.blocks).includes('SQ-8526');
    });

    // -------------------------------------------------------------------------
    // Loop B: Business query (routine auto-allow) + form commit (mandatory ask + audit masking)
    // -------------------------------------------------------------------------
    console.log('[Exp3] Loop B: navigating to business-query.html...');
    await srv.page.goto(`${srv.baseUrl}/business-query.html`, { waitUntil: 'networkidle' });
    const loopB: Record<string, unknown> = {};
    await runR2TurnOnPage(pupPage, srv.baseUrl, async ({ read, snap, act }) => {
      console.log('[Exp3] Loop B: snap1...');
      const snap1 = await snap();
      const selectMatch = snap1.match(/(e\d+)\s+筛选片区/);
      const queryMatch = snap1.match(/(e\d+)\s+查询\s+button/);
      if (!selectMatch || !queryMatch) throw new Error(`Query controls missing:\n${snap1}`);

      console.log('[Exp3] Loop B: setFilter...');
      const setFilter = await act('browser_set', { ref: selectMatch[1], value: '东港片区' }, 'biz-set-filter');
      console.log('[Exp3] Loop B: setFilter done, evalOutcome=', setFilter.evalOutcome);
      const snap2 = await snap();
      const queryMatch2 = snap2.match(/(e\d+)\s+查询\s+button/);
      console.log('[Exp3] Loop B: clickQuery...');
      const clickQuery = await act('browser_click', { ref: queryMatch2![1] }, 'biz-click-query');
      console.log('[Exp3] Loop B: readFiltered...');
      const readFiltered = await read(1);
      const rawFiltered = JSON.stringify(readFiltered);

      console.log('[Exp3] Loop B: snap3 & setNote...');
      const snap3 = await snap();
      const noteMatch = snap3.match(/(e\d+)\s+调度说明/);
      const secretNote = '东港闸紧急调度说明7788';
      const setNote = await act('browser_set', { ref: noteMatch![1], value: secretNote }, 'biz-set-note');
      console.log('[Exp3] Loop B: setNote done, evalOutcome=', setNote.evalOutcome);

      console.log('[Exp3] Loop B: snap4 & clickCommit...');
      const snap4 = await snap();
      const submitMatch = snap4.match(/(e\d+)\s+保存提交/);
      const clickCommit = await act('browser_click', { ref: submitMatch![1] }, 'biz-click-commit');
      console.log('[Exp3] Loop B: readAfterCommit...');
      const readAfterCommit = await read(1);
      console.log('[Exp3] Loop B complete!');

      loopB.pass =
        snap1.includes('敏感字段已省略') &&
        setFilter.reviewRequested === null &&
        clickQuery.reviewRequested === null &&
        rawFiltered.includes('WX-017') &&
        !rawFiltered.includes('WX-001') &&
        setNote.reviewRequested !== null &&
        !JSON.stringify(setNote.auditRecords).includes(secretNote) &&
        !JSON.stringify(setNote.reviewRequested).includes(secretNote) &&
        clickCommit.reviewRequested?.rule.ruleId === 'browser.commit' &&
        clickCommit.reviewRequested?.allowSessionApproval === false &&
        JSON.stringify(readAfterCommit).includes(`已提交:${secretNote}`);

      loopB.passwordFieldOmitted = snap1.includes('敏感字段已省略');
      loopB.routineFilterAutoAllowed = setFilter.reviewRequested === null;
      loopB.routineQueryAutoAllowed = clickQuery.reviewRequested === null;
      loopB.filteredResultExact = rawFiltered.includes('WX-017') && !rawFiltered.includes('WX-001');
      loopB.textInputMaskedInAudit = !JSON.stringify(setNote.auditRecords).includes(secretNote);
      loopB.commitRuleId = clickCommit.reviewRequested?.rule.ruleId;
      loopB.commitAllowSessionApproval = clickCommit.reviewRequested?.allowSessionApproval;
      loopB.commitPersistedAndReadBack = JSON.stringify(readAfterCommit).includes(`已提交:${secretNote}`);
    });

    // Mixed batch check
    const mixedBatchBlocked =
      mixedBrowserBatch([{ type: 'toolCall', name: 'browser_read' }, { type: 'toolCall', name: 'browser_click' }]) === true &&
      mixedBrowserBatch([{ type: 'toolCall', name: 'browser_read' }, { type: 'toolCall', name: 'browser_read' }]) === false;

    report.results = {
      waterOpsLoop: loopA,
      businessQueryAndCommitLoop: loopB,
      mixedBatchGuardPass: mixedBatchBlocked,
      liveViewCoexistence: {
        pass: liveFramesDuringR2 > 0,
        liveFramesDeliveredDuringR2Loop: liveFramesDuringR2,
      },
    };
    report.allPassed = Boolean(loopA.pass && loopB.pass && mixedBatchBlocked && liveFramesDuringR2 > 0);
  } finally {
    try { liveWs.terminate(); } catch {}
    await Promise.race([pupBrowser.disconnect(), sleep(1500)]).catch(() => {});
    await srv.close();
  }

  report.finishedAt = new Date().toISOString();
  fs.writeFileSync(OUT_FILE, JSON.stringify(report, null, 2));
  console.log(`[Exp3] allPassed=${report.allPassed} (liveFrames=${liveFramesDuringR2}) -> ${OUT_FILE}`);
  process.exit(report.allPassed ? 0 : 1);
}

main().catch((err) => {
  console.error('[Exp3] FAILED:', err);
  process.exit(1);
});
