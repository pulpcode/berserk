// Throwaway baseline screenshot spec (UI/UX refresh research). Not part of the product test suite.
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, expect, type Page } from '@playwright/test';
import { openDatabase } from '/Users/lau/workspace/berserk/apps/axon/src/access/database';
import { AccessStore } from '/Users/lau/workspace/berserk/apps/axon/src/access/store';
import { BackgroundStore } from '/Users/lau/workspace/berserk/apps/axon/src/background/store';
import { parseBackgroundConfig } from '/Users/lau/workspace/berserk/apps/axon/src/background/config';
import { SessionService } from '/Users/lau/workspace/berserk/apps/axon/src/session/session-service';
import { createApp } from '/Users/lau/workspace/berserk/apps/axon/src/server/app';
import { createMockContextServer } from '/Users/lau/workspace/berserk/apps/axon/scripts/mock-context/server';
import { scenarioDefinition } from '/Users/lau/workspace/berserk/apps/axon/scripts/mock-context/scenarios/data';
import { fakeRuntime, testConfig } from '/Users/lau/workspace/berserk/apps/axon/tests/pi/fake-runtime';
import { basemapFixture, localVectorTiles } from '/Users/lau/workspace/berserk/apps/axon/tests/e2e/basemap-fixtures';
import type { WorkPrepareInput } from '/Users/lau/workspace/berserk/apps/axon/src/contracts/collaboration';

const OUT = process.env.BASELINE_OUT || join(import.meta.dirname, 'out');
const PASSWORD = 'baseline-password-123';
const TILE_PNG = 'iVBORw0KGgoAAAANSUhEUgAAAQAAAAEACAYAAABccqhmAAADIElEQVR4nO3UMQ0AIBDAwPevlZCgAGQw9IbbO3XW2Rdomt8BwD8GAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEPFcg416T4n38AAAAASUVORK5CYII=';

const REPLY = `## 临港三号仓库火情研判

根据当前态势资料，**西区通道可通行**，中轴桥封闭后需经东区绕行。

### 主要判断
1. 首批增援车辆 3 辆已抵达集结点，泡沫车 V24 位置待确认。
2. 西区供水点水压偏低，建议启用备用水源 W3。
3. 东区主干道拥堵节点 2 处，建议交通席同步疏导。

| 事项 | 负责席位 | 状态 | 依据 |
| --- | --- | --- | --- |
| 道路通行核实 | 交通席 | 处理中 | 交通态势 08:50 |
| 车辆调度修订 | 筹划席 | 待验收 | 调度方案 v2 |
| 临时供水点 | 保障席 | 已完成 | 水源台账 |

> 以上结论基于 09:10 场景时间的资料，仍需现场核实。`;

async function world() {
  const dir = await mkdtemp(join(tmpdir(), 'axon-baseline-'));
  const source = createMockContextServer({ token: 'map-query-token', controlToken: 'map-control-token', scenariosEnabled: true, databasePath: join(dir, 'source.sqlite'), instanceId: 'ui', day: '2026-10-11' });
  const base = await source.listen();
  const control = async (path: string, body: Record<string, unknown>) => {
    const response = await fetch(`${base}/control/${path}`, { method: 'POST', headers: { Authorization: 'Bearer map-control-token', 'Content-Type': 'application/json' }, body: JSON.stringify({ ...body, actor: { userId: 'baseline-driver', seatId: 'test-director' } }) });
    expect(response.ok).toBe(true); return response.json() as Promise<{ instance: { instanceId: string; revision: number } }>;
  };
  const created = await control('instances', { definitionId: scenarioDefinition.id, version: scenarioDefinition.version, mode: 'main_story', clientActionId: randomUUID() });
  await control(`instances/${created.instance.instanceId}/activate`, { expectedRevision: created.instance.revision, expectedActiveRevision: 0, clientActionId: randomUUID() });

  const db = await openDatabase(dir); const access = new AccessStore(db);
  const seats: Array<[string, string]> = [['overall', '总体席'], ['planning', '筹划席'], ['intel', '情报席'], ['logistics', '保障席'], ['traffic', '交通席'], ['comms', '通信席']];
  for (const [id, name] of seats) await access.saveAccount({ username: id, displayName: `${name}值班员`, seatId: id, seatName: name, password: PASSWORD, createPublicTask: id === 'overall', manageModelSettings: id === 'overall', viewWorkOverview: id === 'overall' });
  const actor = access.identityForSeat('overall')!;
  const mk = (title: string, goal: string, context?: Record<string, unknown>) => access.create(actor, { title, goal, visibility: 'public', clientActionId: randomUUID(), ...(context ? { context } : {}) } as never);
  const t1 = mk('临港三号仓库火情处置', '组织增援力量，持续核对道路、车辆与水源状态，形成处置方案。', { businessRefs: [{ systemId: 'situation', objectType: 'road', objectId: 'ui-road-west-01' }], focus: { areaIds: ['ui-zone-east'] } });
  const t2 = mk('中轴桥封闭交通疏导', '评估中轴桥封闭影响，制定绕行与引导方案。');
  const t3 = mk('西区供水保障', '保障西区临时供水点稳定运行。');
  const t4 = mk('东区物资调度', '协调东区物资中转与前方指挥所保障。');
  db.close();

  const config = testConfig(dir, { seatId: 'overall', auth: { secret: 'baseline-browser-signing-secret-long-enough-xx', sessionMs: 28800000 } });
  const fake = await fakeRuntime(config, context => {
    if (context.systemPrompt?.startsWith('预测用户')) return { text: 'NONE' };
    if (context.systemPrompt?.startsWith('识别当前对话近期处理的工作')) return { text: JSON.stringify({ items: [] }) };
    return { text: REPLY };
  });
  const lab = await SessionService.create(config, fake.runtime);
  const background = parseBackgroundConfig({ enabled: true, sources: [{ sourceId: 'incoming', name: '态势通报系统', credentialRef: 'BASELINE_TOKEN', allowedProfileIds: ['preprocess'], allowedRecipientSeatIds: ['overall'] }], profiles: [{ id: 'preprocess', name: '来报初析', goal: '核实事实', tools: ['source_read'] }] });
  const app = await createApp(lab, false, { config: background, env: { BASELINE_TOKEN: 'baseline-source-token' } }, { config: { systems: [{ id: 'situation', name: '模拟态势', adapter: 'mock-situation-http', baseUrl: `${base}/situation`, tokenEnv: 'QUERY', scenarioClock: true, areas: [{ id: 'ui-zone-west', name: '西区' }, { id: 'ui-zone-east', name: '东区' }] }], scopes: [{ id: 'demo', name: '演练范围', systemIds: ['situation'], seatIds: ['overall', 'planning', 'intel', 'logistics', 'traffic', 'comms'] }] } as never, env: { QUERY: 'map-query-token' } });
  const store = new BackgroundStore(lab.access!.db);
  store.grant('seat', 'overall', 'incoming', 'manage');
  store.createRule(actor.userId, randomUUID(), { name: '态势来报分析', sourceId: 'incoming', profileId: 'preprocess', recipientSeatIds: ['overall'], enabled: true });

  // --- Work items with mixed states ---
  const svc = lab.collaboration!;
  const ws = async (taskId: string, title: string, seat: string) => lab.workspaces.ensureWorkspace(taskId, seat, title);
  const act = async (seatId: string, input: WorkPrepareInput) => { const a = await svc.prepare({ seatId }, input, { source: 'page', clientActionId: randomUUID() }); return svc.commitPage({ seatId }, a.operationId); };
  type T = { id: string; title: string };
  async function work(task: T, from: string, to: string, title: string, goal: string, state: 'assigned' | 'working' | 'submitted' | 'returned' | 'completed') {
    const wa = await ws(task.id, task.title, from); const wb = await ws(task.id, task.title, to);
    let r = await act(from, { kind: 'assign', taskSpaceId: task.id, payload: { workspaceId: wa.id, assigneeSeatId: to, title, goal, inputPaths: [] } });
    if (state === 'assigned') return r;
    const id = r.workItemId;
    r = await act(to, { kind: 'claim', workItemId: id, expectedRevision: r.revision, payload: {} });
    if (state === 'working') return r;
    const file = `${title.slice(0, 8)}.md`;
    await writeFile(join(lab.workspaces.filesDirectory(wb.id, to), file), `# ${title}\n\n已按要求完成，详见正文。`);
    r = await act(to, { kind: 'submit', workItemId: id, expectedRevision: r.revision, payload: { workspaceId: wb.id, path: file } });
    if (state === 'submitted') return r;
    return act(from, { kind: 'review', workItemId: id, expectedRevision: r.revision, payload: { submissionId: r.submissionId!, decision: state === 'completed' ? 'accept' : 'return', ...(state === 'returned' ? { reason: '请补充绕行路段的通行时间估计。' } : {}) } });
  }
  await work(t1, 'planning', 'overall', '核实临港仓库周边道路通行情况', '整理仓库周边 3 公里道路现状，标注受阻路段。', 'assigned');
  await work(t2, 'intel', 'overall', '汇总中轴桥封闭影响范围', '汇总封闭影响的路段、社区与重点单位。', 'assigned');
  await work(t1, 'overall', 'planning', '修订支援车辆调度方案', '根据最新车辆状态修订调度方案。', 'submitted');
  await work(t3, 'overall', 'logistics', '编制西区临时供水点清单', '列出临时供水点位置、容量与负责人。', 'submitted');
  await work(t2, 'traffic', 'overall', '制定东区绕行引导方案', '制定绕行路线与现场引导点位。', 'working');
  await work(t1, 'comms', 'overall', '补充应急通信保障说明', '说明前方通信中继与备用频段安排。', 'returned');
  await work(t1, 'overall', 'intel', '核查气象条件对火场影响', '核查午后风向风力对火场蔓延的影响。', 'assigned');
  await work(t2, 'overall', 'traffic', '统计主干道拥堵节点', '统计东区主干道拥堵节点及持续时间。', 'working');
  await work(t4, 'overall', 'comms', '部署临时通信中继', '在东区物资中转场部署临时中继。', 'working');
  await work(t4, 'overall', 'logistics', '核对物资储备台账', '核对东区仓储物资与台账差异。', 'returned');
  await work(t1, 'overall', 'planning', '确认首批增援力量编成', '确认首批增援车辆与人员编成。', 'completed');
  await work(t1, 'intel', 'overall', '上报仓库危化品存量', '上报仓库危化品种类与存量。', 'completed');
  await work(t4, 'overall', 'logistics', '落实东区物资中转场地', '落实中转场地与装卸力量。', 'completed');
  await work(t4, 'planning', 'traffic', '规划物资运输路线', '规划物资运输主备路线。', 'working');
  await work(t3, 'logistics', 'comms', '保障前方指挥所供电', '保障前方指挥所持续供电。', 'assigned');

  // --- Incoming information deliveries ---
  for (const [title, text] of [['中轴桥封闭通告', '中轴桥自 08:30 起封闭，请核实绕行条件。'], ['临港仓库火情续报', '火场东侧出现复燃，需增派泡沫车。'], ['西区水压异常', '西区 2 号供水点水压下降 30%。'], ['东区物资到达确认', '第二批物资已到达东区中转场。'], ['气象预警：午后大风', '预计 13:00 后西北风 6 级。']]) {
    const result = await app.inject({ method: 'POST', url: '/api/integrations/incoming/events', headers: { authorization: 'Bearer baseline-source-token' }, payload: { sourceMessageId: randomUUID(), title, text } });
    expect(result.statusCode, result.body).toBe(202);
  }
  await expect.poll(() => store.listDeliveries().filter(d => d.status === 'delivered').length, { timeout: 30000 }).toBe(5);

  // --- Sessions ---
  const w1 = await ws(t1.id, t1.title, 'overall'); const w2 = await ws(t2.id, t2.title, 'overall'); const w4 = await ws(t4.id, t4.title, 'overall');
  const s1 = await lab.createSession(w1.id, 'overall', undefined, undefined, undefined, { userId: actor.userId } as never);
  const s2 = await lab.createSession(w2.id, 'overall', undefined, undefined, undefined, { userId: actor.userId } as never);
  const s3 = await lab.createSession(w4.id, 'overall', undefined, undefined, undefined, { userId: actor.userId } as never);

  async function attach(page: Page) {
    await page.route('https://tile.openstreetmap.org/**', route => route.abort());
    await page.route('**/test-tiles/**', route => route.fulfill({ contentType: 'image/png', body: Buffer.from(TILE_PNG, 'base64') }));
    await localVectorTiles(page);
    await page.route('**/api/**', async route => {
      const req = route.request(); const url = new URL(req.url());
      if (url.pathname === '/api/context/map-config') return route.fulfill({ json: { ...basemapFixture(url.origin), defaultView: 'road' } });
      const response = await app.inject({ method: req.method() as 'GET', url: url.pathname + url.search, headers: { ...req.headers(), host: '127.0.0.1', origin: 'http://localhost:4310' }, ...(req.postDataBuffer() ? { payload: req.postDataBuffer()! } : {}) });
      await route.fulfill({ status: response.statusCode, headers: Object.fromEntries(Object.entries(response.headers).filter(([, v]) => v !== undefined).map(([k, v]) => [k, String(v)])), body: response.rawPayload });
    });
  }
  return { lab, app, t1, t2, t4, s1, s2, s3, attach, close: async () => { await app.close(); await source.close(); await rm(dir, { recursive: true, force: true }); } };
}

test('baseline screenshots', async ({ page }) => {
  await mkdir(OUT, { recursive: true });
  const env = await world();
  const skipped: string[] = [];
  const shot = async (name: string) => { await page.waitForTimeout(700); await page.screenshot({ path: join(OUT, `${name}.png`) }); console.log('SAVED', name); };
  const step = async (label: string, fn: () => Promise<void>) => { try { await fn(); } catch (error) { skipped.push(`${label}: ${(error as Error).message.split('\n')[0]}`); console.log('FAILED', label, (error as Error).message); } };
  try {
    await env.attach(page);
    await page.goto('/'); await page.getByLabel('席位', { exact: true }).selectOption('overall'); await page.getByLabel('密码', { exact: true }).fill(PASSWORD); await page.getByRole('button', { name: '登录', exact: true }).click();
    await expect(page.getByRole('button', { name: '设置', exact: true })).toBeVisible();

    // Seed conversations through the UI so they have real rendered turns.
    for (const [session, text] of [[env.s2, '中轴桥封闭后东区绕行路线有哪些？'], [env.s3, '东区物资中转场目前的保障缺口？'], [env.s1, '请研判临港三号仓库火情的当前态势并列出待办。']] as const) {
      await page.goto(`/?session=${session.id}`);
      const box = page.getByRole('textbox', { name: '发送消息', exact: true });
      await page.waitForLoadState('networkidle').catch(() => {}); await page.waitForTimeout(1000);
      await box.fill(text); await expect(box).toHaveValue(text);
      await expect(page.getByRole('button', { name: '发送消息', exact: true })).toBeEnabled();
      await page.getByRole('button', { name: '发送消息', exact: true }).click();
      await expect(page.getByLabel('Axon 的回复').last()).toContainText('现场核实', { timeout: 30000 });
    }

    await step('work inbox', async () => {
      await page.goto('/work'); await expect(page.locator('.workbench-list')).toBeVisible();
      await page.waitForTimeout(800); await shot('01-work-inbox-actionable-no-selection');
      await page.getByRole('button', { name: /^全部 \d/ }).click(); await page.waitForTimeout(500);
      await shot('02-work-inbox-all-no-selection');
      await page.locator('.workbench-list').getByRole('button', { name: /修订支援车辆调度方案/ }).click();
      await page.mouse.move(1430, 950); await page.waitForTimeout(800); await shot('03-work-inbox-item-selected-work');
      await page.getByRole('combobox', { name: '事项类型', exact: true }).selectOption('information').catch(() => {});
      await page.locator('.workbench-list').getByRole('button').first().click();
      await page.waitForTimeout(800); await shot('04-work-inbox-item-selected-information');
      await page.getByRole('combobox', { name: '事项类型', exact: true }).selectOption('').catch(() => {});
    });
    await step('work overview', async () => {
      await page.getByRole('button', { name: '工作总览', exact: true }).click();
      await expect(page.locator('.work-overview')).toBeVisible(); await page.waitForTimeout(800);
      await shot('05-work-overview-default');
      const seatWork = page.getByRole('button', { name: '席位工作', exact: true });
      if (await seatWork.count()) await seatWork.click();
      await expect(page.locator('.work-overview tbody tr').first()).toBeVisible();
      const info = page.getByRole('button', { name: '信息流转', exact: true });
      if (await info.count()) { await info.click(); await page.waitForTimeout(1200); await shot('06-work-overview-information-flow-tab'); await seatWork.click(); await page.waitForTimeout(800); }
      await page.getByRole('button', { name: '泳道图', exact: true }).click();
      await expect(page.locator('.work-swimlane-work').first()).toBeVisible();
      await shot('07-work-overview-seat-work-swimlane');
      await page.locator('.work-swimlane-work').first().click(); await page.waitForTimeout(600);
      await shot('08-work-overview-swimlane-item-detail');
    });
    const openContents = async () => { const b = page.getByRole('button', { name: '图层与对象', exact: true }); if (await b.getAttribute('aria-expanded') !== 'true') await b.click(); await expect(page.getByRole('complementary', { name: '图层与对象', exact: true })).toBeVisible(); };
    const expandSource = async () => { const b = page.getByRole('button', { name: '展开来源态势', exact: true }); if (await b.isVisible()) await b.click(); };
    const showAll = async () => {
      try {
        await openContents(); await expandSource();
        const filters = page.locator('.source-query-controls').first(); if (await filters.getAttribute('open') === null) await filters.locator('summary').click();
        const all = page.getByRole('button', { name: '查看全部获准态势', exact: true });
        if (await all.count()) { await all.first().click(); await page.waitForTimeout(2000); }
        await page.getByRole('button', { name: '关闭图层与对象', exact: true }).first().click({ timeout: 3000 }).catch(() => {});
        await page.waitForTimeout(1500);
      } catch (error) { skipped.push(`showAll: ${(error as Error).message.split('\n')[0]}`); }
    };
    await step('map default', async () => {
      await page.goto('/'); await page.getByRole('button', { name: '态势地图', exact: true }).click();
      await expect(page.locator('.maplibregl-canvas')).toBeVisible(); await page.waitForTimeout(3000);
      await shot('09-situation-map-default');
    });
    await step('map layer tree', async () => {
      await openContents(); await expandSource();
      const tree = page.getByRole('region', { name: '来源态势', exact: true });
      await expect(tree.locator('.source-tree-objects > li > button')).toHaveCount(53, { timeout: 20000 });
      for (const name of ['车辆', '站点与地点']) { const b = tree.getByRole('button', { name: `展开${name}`, exact: true }); if (await b.count()) await b.click(); }
      await page.waitForTimeout(1500); await shot('10-situation-map-layer-tree-open');
      const filters = page.locator('.source-query-controls'); if (await filters.getAttribute('open') === null) await filters.locator('summary').click();
      await shot('11-situation-map-layer-tree-filters');
      await filters.locator('summary').click();
    });
    await step('map object selected', async () => {
      const tree = page.getByRole('region', { name: '来源态势', exact: true });
      await tree.getByRole('button', { name: /V24 泡沫车/ }).click();
      await expect(page.locator('.situation-detail').getByRole('heading', { name: 'V24 泡沫车', exact: true })).toBeVisible();
      await page.waitForTimeout(1500); await shot('12-situation-map-object-selected');
      await page.locator('.situation-detail .situation-object-info > summary').click().catch(() => {});
      await page.waitForTimeout(500); await shot('13-situation-map-object-detail-expanded');
      await page.setViewportSize({ width: 1100, height: 960 }); await page.waitForTimeout(1500);
      await shot('14-situation-map-object-selected-1100w');
      await page.getByRole('button', { name: '关闭对象详情', exact: true }).click().catch(() => {});
      await page.waitForTimeout(800); await shot('15-situation-map-default-1100w');
      await page.setViewportSize({ width: 1440, height: 960 });
    });
    await step('map plotting tools', async () => {
      await page.goto(`/situation?taskId=${env.t2.id}&sessionId=${env.s2.id}`);
      await expect(page.locator('.maplibregl-canvas')).toBeVisible(); await page.waitForTimeout(2500);
      await showAll();
      await shot('16-situation-map-session-context');
      const tools = page.getByRole('button', { name: '标绘工具', exact: true });
      if (await tools.getAttribute('aria-expanded') !== 'true') await tools.click();
      await page.waitForTimeout(800); await shot('17-situation-map-plotting-tools-open');
      const name = page.getByLabel('标绘图层名称');
      if (await name.count()) { await name.fill('集合点'); await page.getByRole('button', { name: '创建标绘图层', exact: true }).click(); await page.waitForTimeout(1000); }
      const catalog = page.getByRole('button', { name: '标号库', exact: true });
      if (await catalog.count()) { if (await catalog.getAttribute('aria-expanded') !== 'true') await catalog.click(); await page.waitForTimeout(800); await shot('18-situation-map-plotting-symbol-library'); }
    });
    await step('chat + map side panel', async () => {
      await page.goto(`/?session=${env.s1.id}`); await expect(page.getByLabel('Axon 的回复').last()).toBeVisible();
      await page.waitForTimeout(800); await shot('19-chat-conversation');
      await page.goto(`/?session=${env.s2.id}`); await expect(page.getByLabel('Axon 的回复').last()).toBeVisible();
      const open = page.getByRole('button', { name: '打开态势地图', exact: true });
      if (await open.count()) { await open.first().click(); await expect(page.getByRole('complementary', { name: '地图工作区' })).toBeVisible(); await page.waitForTimeout(2000); await showAll(); await shot('20-chat-with-map-workspace-panel'); }
      else skipped.push('chat-with-map panel: no 打开态势地图 button on plain conversation');
    });
    await step('new conversation', async () => {
      await page.goto(`/?session=${env.s1.id}`);
      const btn = page.getByRole('button', { name: /^新(建)?对话$/ }).first();
      if (await btn.count()) await btn.click(); else await page.goto('/?new=1');
      await page.waitForTimeout(1200); await shot('21-new-conversation-empty');
    });
    await step('sidebar compact', async () => {
      await page.goto(`/?session=${env.s1.id}`); await expect(page.getByLabel('Axon 的回复').last()).toBeVisible();
      await page.getByRole('button', { name: '折叠侧边栏', exact: true }).click(); await page.waitForTimeout(600);
      await shot('22-chat-conversation-sidebar-compact');
      await page.getByRole('button', { name: '工作待办', exact: true }).click().catch(async () => { await page.locator('.sidebar a, .sidebar button').nth(2).click(); });
      await page.waitForTimeout(1000);
      const collapse = page.getByRole('button', { name: '折叠侧边栏', exact: true });
      if (await collapse.count()) await collapse.click();
      await page.waitForTimeout(600); await shot('23-work-inbox-sidebar-compact');
      const expand = page.getByRole('button', { name: '展开侧边栏', exact: true });
      if (await expand.count()) await expand.click({ timeout: 5000 }).catch(() => {});
    });
    await step('task home', async () => {
      await page.goto(`/tasks/${env.t1.id}/information?tab=description`); await page.waitForTimeout(1500);
      await shot('24-task-home');
    });
    await step('settings', async () => {
      await page.goto('/work'); await page.getByRole('button', { name: '设置', exact: true }).click(); await page.waitForTimeout(1000);
      await shot('25-settings-dialog');
      const pref = page.getByRole('button', { name: '个人偏好', exact: true });
      if (await pref.count()) { await pref.click(); await page.waitForTimeout(800); await shot('25b-settings-preferences'); }
      await page.keyboard.press('Escape');
    });
    await step('capability center', async () => {
      await page.goto('/capabilities'); await page.waitForTimeout(1500);
      await shot('26-capability-center');
    });
  } finally {
    console.log('SKIPPED', JSON.stringify(skipped));
    await page.goto('about:blank').catch(() => {}); await page.unrouteAll({ behavior: 'wait' }).catch(() => {});
    await env.close();
  }
});
