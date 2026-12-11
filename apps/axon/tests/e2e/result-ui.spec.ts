import { randomUUID } from 'node:crypto';
import { createServer, request } from 'node:http';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { openDatabase } from '../../src/access/database';
import { SYNTHESIS_EXPERT_ID } from '../../src/capabilities/service';
import { AccessStore } from '../../src/access/store';
import { SessionService } from '../../src/session/session-service';
import { createApp } from '../../src/server/app';
import { fakeRuntime, testConfig } from '../pi/fake-runtime';
import { basemapFixture } from './basemap-fixtures';

const prompts = {
  original: '甲班 12 件、乙班 8 件，先画柱图，再给表格。',
  cancel: '用同一组数据画一张可停止的图。',
  retry: '甲班 12 件、乙班 8 件，检查并修正表格。',
  legacy: '读取历史中的代码示例。',
};
const provenance = { sourceKind: 'user_provided', source: '用户本轮提供' };
const chart = { id: 'chart', type: 'ChartView', props: {
  kind: 'bar', labels: ['甲班', '乙班'], series: [{ name: '工单数', values: [12, 8], unit: '件' }], provenance,
} };
const table = { id: 'table', type: 'ResultTable', props: {
  columns: [{ label: '班组' }, { label: '工单数', unit: '件' }], rows: [['甲班', 12], ['乙班', 8]], provenance,
} };
const stack = (id: string) => ({ id, type: 'Stack', children: ['chart', 'table'] });
function gate() {
  let open!: () => void;
  const promise = new Promise<void>(resolve => { open = resolve; });
  return { promise, open };
}

test('shows closed leaves within one tool call, finalizes in place, withdraws failures and only restores committed results', async ({ page, baseURL }) => {
  test.setTimeout(60_000);
  const dir = await mkdtemp(join(tmpdir(), 'berserk-result-ui-'));
  const db = await openDatabase(dir);
  const access = new AccessStore(db);
  const userId = await access.saveAccount({
    username: 'alpha', displayName: '资源验证', seatId: 'alpha', seatName: '资源席',
    password: 'test-password-123', createPublicTask: true, manageModelSettings: true,
  });
  const actor = access.identity(userId)!;
  const task = access.create(actor, { title: '资源展示验证', goal: '查看固定结果', visibility: 'public', clientActionId: randomUUID() });
  db.close();

  const config = testConfig(dir, {
    seatId: 'alpha',
    auth: { secret: 'result-ui-browser-secret-at-least-thirty-two-characters', sessionMs: 28_800_000 },
  });
  const firstDigit = gate();
  const restOfNumber = gate();
  const finishCard = gate();
  const finishReply = gate();
  const finishCancelled = gate();
  const finishInvalid = gate();
  const retryReady = gate();
  const sendRetry = gate();
  const runtime = await fakeRuntime(config, context => {
    const user = context.messages.findLast(message => message.role === 'user');
    const prompt = user?.role === 'user' && (typeof user.content === 'string' ? user.content : user.content.find(part => part.type === 'text')?.text);
    if (prompt === prompts.legacy) return { text: '留存的代码示例。\n\n```berserk-ui-v1\n{"example":true}\n```' };
    const last = context.messages.at(-1);
    if (last?.role === 'toolResult') {
      if (last.isError && prompt === prompts.retry) {
        expect(last.content.find(part => part.type === 'text')?.text).toMatch(/rows/);
        retryReady.open();
        return { tools: [{ name: 'ui_render', arguments: {}, argumentChunks: (async function* () {
          await sendRetry.promise;
          yield JSON.stringify({ root: 'retry', components: [stack('retry'), chart, table] });
        })() }] };
      }
      expect(last.isError).toBe(false);
      return { textChunks: (async function* () {
        if (prompt === prompts.original) await finishReply.promise;
        yield '已完成此轮展示。';
      })() };
    }
    const root = prompt === prompts.original ? 'orders' : prompt === prompts.retry ? 'invalid' : 'cancelled';
    return { tools: [{ name: 'ui_render', arguments: {}, argumentChunks: (async function* () {
      // Pause inside a number and again after the closed chart, before any table bytes.
      const first = '{"root":' + JSON.stringify(root) + ',"components":[' + JSON.stringify(stack(root)) + ',' + JSON.stringify(chart);
      const split = first.indexOf('"values":[12') + '"values":[1'.length;
      yield first.slice(0, split);
      if (prompt === prompts.original) { firstDigit.open(); await restOfNumber.promise; }
      yield first.slice(split) + ',';
      await (prompt === prompts.original ? finishCard : prompt === prompts.retry ? finishInvalid : finishCancelled).promise;
      const finalTable = prompt === prompts.retry ? { ...table, props: { ...table.props, rows: [['甲班']] } } : table;
      yield JSON.stringify(finalTable) + ']}';
    })() }] };
  });
  let lab = await SessionService.create(config, runtime.runtime);
  let app = await createApp(lab);
  let api = new URL(await app.listen({ host: '127.0.0.1', port: 0 }));
  const web = new URL(baseURL!);
  let disconnectReply: (() => void) | undefined;
  let sentMessages = 0;
  // Keep requests same-origin for the browser and pipe real Fastify SSE without buffering.
  const proxy = createServer((incoming, outgoing) => {
    const isApi = incoming.url?.startsWith('/api/');
    const target = isApi ? api : web;
    const headers = { ...incoming.headers, host: target.host };
    if (isApi && incoming.headers.origin) headers.origin = `http://127.0.0.1:${config.port}`;
    const forward = request(new URL(incoming.url!, target), { method: incoming.method, headers }, upstream => {
      outgoing.writeHead(upstream.statusCode!, upstream.headers);
      upstream.pipe(outgoing);
      if (incoming.method === 'POST' && incoming.url?.endsWith('/messages')) {
        sentMessages++;
        disconnectReply = () => outgoing.destroy();
      }
    });
    forward.on('error', () => { outgoing.destroy(); });
    outgoing.on('close', () => { forward.destroy(); });
    incoming.pipe(forward);
  });
  await new Promise<void>(resolve => proxy.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`;
  try {
    const workspace = await lab.workspaces.ensureWorkspace(task.id, 'alpha', task.title);
    const expert = await lab.capabilities.current(SYNTHESIS_EXPERT_ID);
    expect(expert.allowedTools).not.toContain('ui_render');
    expect(expert.allowedTools).not.toContain('bash');
    const session = await lab.createSession(workspace.id, 'alpha', undefined, undefined, undefined, {
      expertRef: { expertId: expert.expertId, revisionId: expert.revisionId }, expectedDigest: expert.digest,
    });
    const second = await lab.createSession(workspace.id, 'alpha');
    const raster = await readFile(new URL('../fixtures/basemap-raster.png', import.meta.url));
    await page.route('**/api/context/map-config', route => route.fulfill({ json: basemapFixture(origin) }));
    await page.route('**/test-tiles/**', route => route.fulfill({ contentType: 'image/png', body: raster }));
    await page.goto(origin);
    await page.getByLabel('席位', { exact: true }).selectOption('alpha');
    await page.getByLabel('密码', { exact: true }).fill('test-password-123');
    await page.getByRole('button', { name: '登录', exact: true }).click();
    await expect(page.getByRole('button', { name: '进入项目：资源展示验证' })).toBeVisible();
    const openSession = async (id: string) => {
      const loaded = page.waitForResponse(response => new URL(response.url()).pathname === `/api/sessions/${id}`
        && response.request().method() === 'GET' && response.ok());
      await page.goto(`${origin}/?session=${id}`);
      await loaded;
      await expect(page.getByRole('button', { name: '选择模型', exact: true })).toBeEnabled();
    };
    await openSession(session.id);
    const send = async (text: string) => {
      const input = page.getByRole('textbox', { name: '发送消息', exact: true });
      const submit = page.getByRole('button', { name: '发送消息', exact: true });
      await input.fill(text);
      await expect(input).toHaveValue(text);
      await expect(submit).toBeEnabled();
      await submit.click();
    };
    const datasetChartDownloaded = () => page.evaluate(() =>
      performance.getEntriesByType('resource').some(entry => entry.name.includes('/ResultDatasetChart')));
    expect(await datasetChartDownloaded()).toBe(false);
    await send(prompts.original);

    const block = page.locator('[data-result-ui-block="orders"]');
    const chartSvg = block.locator('[data-result-ui-dataset-chart="bar"] svg');
    const mainTable = block.locator('[data-result-ui-dataset-table]');
    await firstDigit.promise;
    await expect.poll(datasetChartDownloaded).toBe(true);
    await expect(chartSvg).toHaveCount(0);
    restOfNumber.open();
    await expect(chartSvg).toBeVisible();
    await expect(block).toHaveAttribute('data-ui-state', 'preview');
    await expect(block.getByText('用户提供', { exact: true })).toBeVisible();
    // Prove SVG contains two equal-width, same-baseline columns with the expected height ratio.
    await expect.poll(() => chartSvg.locator('path').evaluateAll(elements => {
      const boxes = elements.map(element => (element as SVGGraphicsElement).getBBox()).filter(box => box.width > 0 && box.height > 0);
      return boxes.some(a => boxes.some(b => a.x !== b.x && Math.abs(a.width - b.width) < 0.1
        && Math.abs(a.y + a.height - b.y - b.height) < 1 && Math.abs(a.height / b.height - 12 / 8) < 0.02));
    })).toBe(true);
    const values = block.locator('details').first();
    await values.locator('summary').press('Enter');
    await expect(values.getByRole('row').filter({ hasText: '甲班' })).toContainText('12');
    await expect(values.getByRole('row').filter({ hasText: '乙班' })).toContainText('8');
    await expect(mainTable).toHaveCount(0);
    await block.evaluate(element => { element.setAttribute('data-before-final', 'yes'); });
    expect(lab.get(session.id, 'alpha').active).toBeTruthy();
    expect(lab.get(session.id, 'alpha').messages.some(message => message.uiRender)).toBe(false);
    expect(runtime.calls).toHaveLength(1);
    const tools = runtime.calls[0].context.tools?.map(tool => tool.name);
    expect(tools).toContain('ui_render');
    expect(tools).not.toContain('bash');

    finishCard.open();
    await expect(block).toHaveAttribute('data-ui-state', 'complete');
    await expect(mainTable.getByRole('row').filter({ hasText: '甲班' })).toContainText('12');
    await expect(mainTable.getByRole('row').filter({ hasText: '乙班' })).toContainText('8');
    await expect(block).toHaveAttribute('data-before-final', 'yes');
    await expect(values).toHaveAttribute('open', '');
    expect(lab.get(session.id, 'alpha').active).toBeTruthy();
    finishReply.open();
    await expect.poll(() => lab.get(session.id, 'alpha').lastResult?.status).toBe('succeeded');
    await expect(page.getByText('已完成此轮展示。', { exact: true })).toBeVisible();
    await expect(block).toHaveAttribute('data-before-final', 'yes');
    expect(lab.get(session.id, 'alpha').messages.filter(message => message.uiRender)).toHaveLength(1);

    await test.step('recovery withdraws the uncommitted chart while the server still owns the request', async () => {
      const before = sentMessages;
      await send(prompts.cancel);
      const cancelled = page.locator('[data-result-ui-block="cancelled"]');
      await expect(cancelled.locator('[data-result-ui-chart] svg')).toBeVisible();
      const requestId = lab.get(session.id, 'alpha').active?.requestId;
      expect(requestId).toBeTruthy();
      const recovery = page.waitForResponse(response => new URL(response.url()).pathname === `/api/sessions/${session.id}` && response.ok());
      disconnectReply!();
      const snapshot = await (await recovery).json();
      expect(snapshot.active?.requestId).toBe(requestId);
      await expect(cancelled).toHaveCount(0);
      await expect(page.getByText('连接已断开，正在查询会话状态；消息不会重复发送。')).toHaveCount(0);
      await page.getByRole('button', { name: '停止回复', exact: true }).click();
      await expect.poll(() => lab.get(session.id, 'alpha').lastResult?.status).toBe('cancelled');
      expect(runtime.calls.some(call => call.aborted)).toBe(true);
      finishCancelled.open();
      expect(sentMessages).toBe(before + 1);
      await expect(cancelled).toHaveCount(0);
    });

    await test.step('discard a later-invalid call and display its corrected retry once', async () => {
      await send(prompts.retry);
      const invalid = page.locator('[data-result-ui-block="invalid"]');
      await expect(invalid.locator('[data-result-ui-chart] svg')).toBeVisible();
      finishInvalid.open();
      await retryReady.promise;
      await expect(invalid).toHaveCount(0);
      sendRetry.open();
      await expect(page.locator('[data-result-ui-block="retry"] [data-result-ui-dataset-table]')).toBeVisible();
      await expect.poll(() => lab.get(session.id, 'alpha').lastResult?.status).toBe('succeeded');
      const attempts = lab.get(session.id, 'alpha').messages.filter(message => message.toolName === 'ui_render' && message.requestId === lab.get(session.id, 'alpha').lastResult?.requestId);
      expect(attempts.map(message => [Boolean(message.isError), Boolean(message.uiRender)])).toEqual([[true, false], [false, true]]);
    });

    await openSession(second.id);
    await send(prompts.legacy);
    await expect(page.locator('pre code.language-berserk-ui-v1')).toContainText('{"example":true}');
    await expect(page.locator('[data-result-ui-block]')).toHaveCount(0);
    await app.close();
    const restartedRuntime = await fakeRuntime(config, () => ({ text: '普通文字回复。' }));
    lab = await SessionService.create(config, restartedRuntime.runtime);
    app = await createApp(lab);
    api = new URL(await app.listen({ host: '127.0.0.1', port: 0 }));
    await openSession(session.id);
    await expect(chartSvg).toBeVisible();
    await expect(page.locator('[data-result-ui-block][data-ui-state="complete"]')).toHaveCount(2);
    await expect(page.locator('[data-result-ui-block="cancelled"],[data-result-ui-block="invalid"]')).toHaveCount(0);
    await expect(mainTable.getByRole('row').filter({ hasText: '甲班' })).toContainText('12');
  } finally {
    for (const held of [firstDigit, restOfNumber, finishCard, finishReply, finishCancelled, finishInvalid, retryReady, sendRetry]) held.open();
    proxy.closeAllConnections();
    await new Promise<void>(resolve => proxy.close(() => resolve()));
    await app.close();
    await rm(dir, { recursive: true, force: true });
  }
});
