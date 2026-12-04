/** Run from harness-lab: node scripts/measure-chat-input.mjs [checkout's harness-lab]. */
import { resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { build } from 'vite';
import { chromium } from 'playwright';
import { mockApi } from '../tests/e2e/chat-fixture.ts';

const root = resolve(process.argv[2] || '.');
const keys = Number(process.env.CHAT_KEYS || 100);
const rounds = Number(process.env.CHAT_ROUNDS || 3);
const histories = (process.env.CHAT_HISTORIES || '20,200').split(',').map(Number);
const ordinary = ['idle', 'idle-b', 'stream', 'bash-folded', 'bash-open', 'bash-silent', 'background'];
const longReplies = ['paragraphs', 'fence', 'table', 'dataset'];
const scenarios = (process.env.CHAT_SCENARIOS || [...ordinary, ...longReplies].join(',')).split(',');
if (![keys, rounds, ...histories].every(n => Number.isSafeInteger(n) && n > 0)
    || scenarios.some(s => !ordinary.includes(s) && !longReplies.includes(s))) {
  throw Error('Expected positive integer sample sizes and known chat scenarios');
}
const keyInterval = 50;
const profile = process.env.CHAT_PROFILE === '1';

// Diagnostics wrap the exact work in the test bundle. An edited source anchor must fail loudly.
function replaceAnchor(source, anchor, replacement) {
  if (!source.includes(anchor)) throw Error('Profile anchor changed: ' + anchor);
  return source.replace(anchor, replacement);
}
function timedStatement(source, anchor, name) {
  return replaceAnchor(source, anchor, `{ const mark = performance.now(); ${anchor}
    performance.measure('${name}', { start: mark, end: performance.now() }); }`);
}
const diagnosticPlugin = {
  name: 'measure-chat-render-costs', enforce: 'pre',
  transform(source, id) {
    const path = id.replaceAll('\\', '/');
    if (path.endsWith('/react-markdown/lib/index.js')) {
      const start = 'export function Markdown(options) {';
      const finish = 'return post(processor.runSync(processor.parse(file), file), options)';
      return replaceAnchor(replaceAnchor(source, start, start + ' const mark = performance.now();'), finish,
        "const tree = processor.runSync(processor.parse(file), file); if (options.children?.includes('测量正文')) performance.measure('markdown-active', {start: mark, end: performance.now()}); return post(tree, options)");
    }
    if (path.endsWith('/src/web/useChat.ts')) {
      const version = timedStatement(source, 'persist(DRAFT_VERSION_KEY, draftVersions.current);', 'draft-version');
      return timedStatement(version, 'persist(DRAFT_KEY, draftsRef.current);', 'draft-text');
    }
    if (path.endsWith('/src/web/main.tsx')) {
      const visible = 'if (!element || !element.getClientRects().length || loadingSession || chat.loading) return;';
      const frame = 'const frame = requestAnimationFrame(() => {';
      return replaceAnchor(replaceAnchor(source, visible, 'const alignStart = performance.now(); ' + visible),
        frame, "performance.measure('scroll-align', { start: alignStart, end: performance.now() }); " + frame);
    }
  },
};
const result = await build({ root, envDir: false, configFile: false, publicDir: false, logLevel: 'error',
  esbuild: { jsx: 'automatic' }, build: { write: false, reportCompressedSize: false },
  plugins: profile ? [diagnosticPlugin] : [],
});
const assets = new Map([].concat(result).flatMap(bundle => bundle.output).map(file => ['/' + file.fileName, file]));
const browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL || 'chrome' });

function history(session, count) {
  session.turns = [];
  for (let i = 0; i < count; i++) {
    const id = `r-${session.id}-${i}`;
    const table = i % 4 === 0 ? '\n\n| 名称 | 数量 |\n| --- | --- |\n| 文件 | 2 |' : '';
    session.messages.push({ id: 'q-' + id, requestId: id, role: 'user', text: '问题 ' + i },
      { id: 'a-' + id, requestId: id, role: 'assistant', text: '历史回复 ' + i + table });
    session.turns.push({ requestId: id, status: 'succeeded', finalMessageId: 'a-' + id });
  }
}

function datasetResult(requestId, toolCallId) {
  return { sessionId: 'A', requestId, toolCallId, resultRef: `dataset:${requestId}:${toolCallId}`, dataset: {
    format: 'result-dataset.v1', columns: [{ id: 'count', label: '数量', type: 'number' }],
    rows: Array.from({ length: 40 }, (_, i) => ({ id: `item-${i}`, values: { count: i + 1 } })),
    provenance: { source: '合成数据', scope: '全部', method: '计数' },
  } };
}

function reply(scenario, n) {
  const size = 50 + n;
  const title = '测量正文\n\n';
  switch (scenario) {
    case 'paragraphs': return title + '段落含 **说明** 与一条记录。\n\n'.repeat(size);
    case 'fence': return title + '```text\n' + 'sample line with some output\n'.repeat(size);
    case 'table': return title + '| 名称 | 数量 |\n| --- | --- |\n' + '| 文件 | 2 |\n'.repeat(size);
    case 'dataset': return title + '结果说明。'.repeat(size);
    default: return title + '字'.repeat(n + 1);
  }
}

function percentile(values, fraction) {
  return [...values].sort((a, b) => a - b)[Math.ceil(values.length * fraction) - 1];
}

/** Pair Chrome's keydown EventTiming with the actual compositor presentation timestamp. */
function frameStats(events) {
  const presented = new Map(events.filter(e => e.name === 'AnimationFrame::Presentation')
    .map(e => [Math.round(e.ts), { source: e.name, ts: e.ts }]));
  const active = new Map();
  const vsync = [];
  for (const event of events.filter(e => e.name === 'EventLatency').sort((a, b) => a.ts - b.ts)) {
    const id = `${event.pid}/${event.id2?.local}`;
    if (event.ph === 'b') active.set(id, event.args.event_latency);
    if (event.ph !== 'e') continue;
    const input = active.get(id);
    if (input?.event_type === 'KEY_PRESSED' && input.display_trace_id !== undefined) {
      presented.set(Math.round(event.ts), { source: 'KEY_PRESSED EventLatency end', ts: event.ts });
      vsync.push(input.vsync_interval_ms);
    }
    active.delete(id);
  }
  const marker = events.find(e => e.name === 'chat-keys-start');
  if (!marker) throw Error('Chrome trace omitted the start marker');
  const start = marker.ts;
  const down = events.filter(e => e.ts >= start && e.name === 'EventTiming' && e.ph === 'b' && e.args.data?.type === 'keydown');
  const matches = [];
  for (const key of down) {
    const expected = Math.round(key.ts + key.args.data.duration * 1000);
    const frame = presented.get(expected) || presented.get(expected - 1) || presented.get(expected + 1);
    if (frame) matches.push({ key, frame });
  }
  const ms = matches.map(({ key }) => key.args.data.duration);
  if (ms.length !== keys || down.length !== keys) throw Error(`Missing presented key events: ${ms.length}/${down.length}/${keys}`);
  const mainThreadMs = name => events.filter(e => e.name === name && e.ph === 'X').reduce((sum, e) => sum + e.dur / 1000, 0);
  const quarter = Math.max(1, Math.floor(ms.length / 4));
  const first = matches[0];
  const sample = { keydownUs: first.key.ts, presentationUs: first.frame.ts,
    presentationSource: first.frame.source, durationMs: first.key.args.data.duration };
  // Chrome records renderer commit finish only for inputs that produced a commit.
  const sorted = matches.toSorted((a, b) => a.key.args.data.duration - b.key.args.data.duration);
  const keyAtP95 = sorted[Math.ceil(ms.length * 0.95) - 1].key;
  const atP95 = keyAtP95.args.data;
  const nextKey = down.find(e => e.ts > keyAtP95.ts);
  const edit = events.find(e => e.name === 'EventTiming' && e.ph === 'b' && e.args.data?.type === 'input'
    && e.args.data.nodeId === atP95.nodeId && e.ts >= keyAtP95.ts && (!nextKey || e.ts < nextKey.ts));
  const commitMs = atP95.commitFinishTime === undefined ? undefined : atP95.commitFinishTime - atP95.timeStamp;
  const partsAtP95 = { inputToEditEndMs: edit && edit.args.data.processingEnd - atP95.timeStamp,
    inputToCommitMs: commitMs, commitToPresentMs: commitMs === undefined ? undefined : atP95.duration - commitMs };
  return { count: ms.length, keydowns: down.length, sample, partsAtP95, earlyP95: percentile(ms.slice(0, quarter), 0.95),
    lateP95: percentile(ms.slice(-quarter), 0.95), p95: percentile(ms, 0.95), over50: ms.filter(x => x > 50).length,
    vsyncMs: percentile(vsync, 0.5), layoutMs: mainThreadMs('Layout'), paintMs: mainThreadMs('Paint') };
}

async function run(scenario, count, round) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 960 }, serviceWorkers: 'block' });
  const mock = await mockApi(page);
  let cdp;
  try {
    // Diagnostic mode keeps commit hooks and Markdown timing out of the latency benchmark.
    if (profile) await page.addInitScript(() => {
      let framePending = false;
      window.__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
        supportsFiber: true,
        inject: () => 1,
        onCommitFiberRoot() {
          const windowOfBursts = window.chatCommitSample;
          if (!windowOfBursts) return;
          if (!framePending) {
            windowOfBursts.frames.push(0);
            framePending = true;
            requestAnimationFrame(() => { framePending = false; });
          }
          windowOfBursts.commits++;
          windowOfBursts.frames[windowOfBursts.frames.length - 1]++;
        },
        onCommitFiberUnmount() {},
      };
    });
    for (const id of ['A', 'B']) history(mock.sessions.get(id), count);
    await page.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.origin !== mock.origin) return route.abort();
      if (url.pathname.startsWith('/api/')) return route.fallback();
      const file = assets.get(url.pathname === '/' ? '/index.html' : url.pathname);
      if (!file) return route.fulfill({ status: 404, body: '' });
      const contentType = file.type === 'chunk' ? 'text/javascript' : file.fileName.endsWith('.css') ? 'text/css' : 'text/html';
      return route.fulfill({ contentType, body: file.type === 'chunk' ? file.code : file.source });
    });
    await page.goto(mock.origin);
    const input = page.getByRole('textbox', { name: '发送消息' });
    await page.waitForFunction(n => document.querySelectorAll('.message.assistant').length === n, count);
    const session = mock.sessions.get('A');
    const idle = scenario === 'idle' || scenario === 'idle-b';
    if (!idle) {
      await input.fill('慢速回复'); await input.press('Enter');
      await page.getByText('A 的回复', { exact: true }).waitFor();
    }
    const req = session.active?.requestId;
    const toolId = 'progress';
    const receipt = datasetResult(req, toolId);
    const send = data => mock.event('A', { sessionId: 'A', requestId: req, ...data });
    if (scenario.startsWith('bash') || scenario === 'dataset') {
      send({ type: 'tool.started', toolCallId: toolId, toolName: 'bash' });
      if (scenario === 'bash-open') await page.locator('details.tool-result > summary').last().click();
      if (scenario === 'dataset') {
        send({ type: 'tool.completed', toolCallId: toolId, toolName: 'bash', text: 'ok', isError: false, resultDataset: receipt });
        const uiRender = { schemaVersion: 1, root: 'table', components: [{ id: 'table', type: 'ResultTable', data: { resultRef: receipt.resultRef } }] };
        send({ type: 'ui.preview', toolCallId: 'display', uiRender });
        send({ type: 'tool.started', toolCallId: 'display', toolName: 'ui_render' });
        send({ type: 'tool.completed', toolCallId: 'display', toolName: 'ui_render', text: '已展示', isError: false, uiRender });
      }
    }
    const stream = (n, includeThinking = false) => {
      const text = reply(scenario, n);
      send({ type: 'text.delta', delta: '字' });
      const content = [{ id: 'block', type: 'text', text }];
      if (includeThinking) content.unshift({ id: 'thinking', type: 'thinking', text: '思考'.repeat(n) });
      send({ type: 'assistant.updated', message: { id: 'live', presentationId: 'live', role: 'assistant', requestId: req, text, content } });
    };
    if (!idle && !scenario.startsWith('bash')) {
      stream(0);
      await page.getByText('测量正文', { exact: true }).waitFor();
      if (scenario === 'dataset') await page.locator('[data-result-ui-dataset-table]').waitFor();
    }
    if (scenario === 'background' || scenario === 'idle-b') {
      await page.getByRole('button', { name: '会话 B', exact: true }).click();
      await page.waitForFunction(n => document.querySelectorAll('.message.assistant').length === n, count);
    }
    await input.fill(''); await input.press('x'); await input.fill(''); await input.focus(); await sleep(130);
    if (profile) await page.evaluate(() => performance.clearMeasures());
    cdp = await browser.newBrowserCDPSession();
    const events = [];
    cdp.on('Tracing.dataCollected', chunk => {
      for (const e of chunk.value) if (['EventTiming','AnimationFrame::Presentation','EventLatency','Layout','Paint','chat-keys-start'].includes(e.name)) events.push(e);
    });
    await cdp.send('Tracing.start', { categories: 'input,latencyInfo,devtools.timeline,benchmark,cc,blink.user_timing' });
    await page.evaluate(() => performance.mark('chat-keys-start'));
    for (let i = 0; i < keys; i++) {
      const before = performance.now();
      if (['bash-open', 'bash-folded'].includes(scenario) && i % 2 === 0) send({ type: 'tool.updated', toolCallId: toolId, toolName: 'bash', text: '预览行\n'.repeat(i + 1) });
      if (!scenario.startsWith('bash') && !idle) stream(i + 1);
      await page.keyboard.press('a');
      await sleep(Math.max(0, keyInterval - (performance.now() - before)));
    }
    await sleep(400);
    const done = new Promise(resolve => cdp.once('Tracing.tracingComplete', resolve));
    await cdp.send('Tracing.end'); await done;
    if ((await input.inputValue()) !== 'a'.repeat(keys)) throw Error('Lost typed text');
    const costs = profile ? await page.evaluate(() => Object.fromEntries(
      ['markdown-active', 'draft-version', 'draft-text', 'scroll-align'].map(name => {
        const times = performance.getEntriesByName(name).map(e => e.duration).sort((a, b) => a - b);
        return [name, { count: times.length, totalMs: times.reduce((a, b) => a + b, 0), p95Ms: times[Math.ceil(times.length * 0.95) - 1] }];
      }))) : undefined;
    let burst;
    if (profile && scenario === 'stream') {
      // Observe text-only traffic without keystrokes, separately from the traced run.
      await page.evaluate(() => { window.chatCommitSample = { commits: 0, frames: [] }; });
      for (let batch = 0; batch < 10; batch++) {
        for (let fragment = 1; fragment <= 4; fragment++) stream(keys + batch * 4 + fragment, true);
        await sleep(75);
      }
      burst = await page.evaluate(() => {
        const { commits, frames } = window.chatCommitSample;
        window.chatCommitSample = null;
        if (!commits) throw Error('The React commit hook did not observe the stream');
        return { events: 80, commits, maxCommitsPerFrame: Math.max(...frames) };
      });
    }
    console.log(JSON.stringify({ history: count, scenario, round, costs, burst, ...frameStats(events) }));
  } finally { await cdp?.detach(); await page.close(); await mock.close(); }
}

try {
  console.log(JSON.stringify({ chrome: browser.version(), viewport: [1440,960], keyInterval, keys, rounds, profile }));
  for (const count of histories) for (const scenario of scenarios) {
    if (count !== histories[0] && longReplies.includes(scenario)) continue;
    for (let round = 1; round <= rounds; round++) await run(scenario, count, round);
  }
} finally { await browser.close(); }
