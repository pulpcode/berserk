import { expect, test as base, type Page } from '@playwright/test';
import { mapFixtures } from '../../scripts/mock-context/map-fixtures';
import { setupMapSeats, setupSpatial } from './spatial-fixture';

const test = base.extend<{ workspace: Awaited<ReturnType<typeof setupSpatial>> }>({
  workspace: async ({ page }, use) => {
    const env = await setupSpatial(page, [120.31, 36.04]);
    try {
      await use(env);
      expect(env.errors).toEqual([]);
    } finally {
      await env.close();
    }
  },
});
test.setTimeout(60000);
test.use({ actionTimeout: 10000 });

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const dock = (page: Page) => page.getByRole('button', { name: /^收回态势地图/ });
const map = (page: Page) => page.locator('.maplibregl-canvas');

async function openMap(page: Page) {
  await button(page, '打开态势地图').click();
  await expect(map(page)).toBeVisible();
  await expect(page.locator('.annotation-heading')).toContainText('草稿 r1');
}

async function detach(page: Page) {
  const opened = page.waitForEvent('popup');
  await button(page, '独立窗口打开').click();
  const popup = await opened;
  await expect(dock(page)).toBeEnabled();
  await expect(map(page)).toHaveCount(0);
  await expect(map(popup)).toBeVisible();
  await expect(button(popup, '收回地图')).toBeEnabled();
  await expect(button(popup, '收回地图')).toHaveText('收回地图');
  await expect(popup.getByRole('textbox', { name: '发送消息' })).toHaveCount(0);
  return popup;
}

async function camera(page: Page) {
  return page.evaluate(() => {
    const map = window.__basemapTestMap!;
    return {
      center: map.getCenter().toArray().map(number => Number(number.toFixed(6))),
      zoom: Number(map.getZoom().toFixed(5)),
      pitch: Math.round(map.getPitch()),
      bearing: Math.round(map.getBearing()),
    };
  });
}

async function move(page: Page, zoom: number) {
  await page.evaluate(level => {
    window.__basemapTestMap!.jumpTo({ center: [120.311, 36.043], zoom: level, pitch: 20, bearing: 12 });
  }, zoom);
  return camera(page);
}

async function send(page: Page, text: string) {
  await page.getByRole('textbox', { name: '发送消息', exact: true }).fill(text);
  await button(page, '发送消息').click();
}

async function edit(page: Page) {
  await button(page, '标绘工具').click();
  await button(page, '更多').click();
  await button(page, '坐标新增').click();
  await page.getByLabel('对象名称', { exact: true }).fill('保留这个未保存的点');
}

test('弹窗拦截保留原地图，重试后两端可收回并保留相机', async ({ page, workspace }) => {
  await openMap(page);
  const original = await move(page, 14);
  await page.evaluate(() => {
    const open = window.open;
    window.open = () => {
      window.open = open;
      return null;
    };
  });
  await button(page, '独立窗口打开').click();
  await expect(page.getByText(/拦截/)).toBeVisible();
  await expect(map(page)).toBeVisible();
  expect(await camera(page)).toEqual(original);
  const popup = await detach(page);
  await expect(popup).toHaveURL(new RegExp(workspace.session.id));
  await expect.poll(() => camera(popup)).toEqual(original);
  const changed = await move(popup, 16);
  await button(popup, '收回地图').click();
  await expect(map(page)).toBeVisible();
  await expect.poll(() => camera(page)).toEqual(changed);
  await expect.poll(() => popup.isClosed()).toBe(true);
  const again = await detach(page);
  await dock(page).click();
  await expect.poll(() => again.isClosed()).toBe(true);
  await expect(map(page)).toBeVisible();
  await expect.poll(() => camera(page)).toEqual(changed);
});

test('主屏定位分析和新修订，副屏引用后直接关窗恢复图层与选中详情', async ({ page, workspace }) => {
  await openMap(page);
  const popup = await detach(page);
  await send(page, '生成港口观测点周边 500 米的范围，不保存。');
  await page.getByRole('button', { name: /缓冲范围 ·/ }).last().click();
  await expect(popup.getByRole('region', { name: '空间分析结果' })).toContainText('缓冲距离 500 m');
  await expect(map(page)).toHaveCount(0);
  await send(page, '把刚才的同一范围保存到港口位置图层，不发布。');
  await expect(popup.locator('.annotation-heading')).toContainText('草稿 r2', { timeout: 12000 });
  await page.getByRole('button', { name: /查看本次标注/ }).last().click();
  const details = (target: Page) => target.getByRole('region', { name: '标注对象操作' });
  await expect(details(popup)).toContainText('保存的500米范围');
  await button(page, '工作待办').click();
  await expect(button(page, '工作待办')).toHaveAttribute('aria-pressed', 'true');
  await details(popup).getByRole('button', { name: /引用到对话/ }).click();
  await expect(popup.getByRole('status').filter({ hasText: /对话|引用/ })).toContainText('已引用到对话');
  await expect(page.getByLabel('本次引用的标注版本')).toContainText('r2');
  await expect(page).toHaveURL(new RegExp(workspace.session.id));
  await expect(map(page)).toHaveCount(0);
  await button(popup, '混合').click();
  const changed = await move(popup, 15);
  await popup.close();
  await expect(map(page)).toBeVisible();
  await expect(details(page)).toContainText('保存的500米范围');
  await expect(button(page, '混合')).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(() => camera(page)).toEqual(changed);
  await expect.poll(() => page.evaluate(() => !!window.__basemapTestMap?.getSource('analysis:results'))).toBe(true);
});

test('主屏刷新后副屏延迟重载不会误收回，关闭后恢复最近视野', async ({ page, workspace }) => {
  await openMap(page);
  const popup = await detach(page);
  const changed = await move(popup, 15);
  await page.reload();
  await expect(dock(page)).toBeEnabled();
  await expect(popup).toHaveURL(new RegExp(workspace.session.id));
  await popup.route('**/situation?*', async route => {
    // Simulate a reload longer than the old fixed reconnect grace period.
    await new Promise(resolve => setTimeout(resolve, 3000));
    await expect(map(page)).toHaveCount(0);
    await route.continue();
  }, { times: 1 });
  await popup.reload();
  await expect(map(popup)).toBeVisible();
  await expect.poll(() => camera(popup)).toEqual(changed);
  await expect(dock(page)).toBeEnabled();
  await popup.close();
  await expect(map(page)).toBeVisible();
  await expect.poll(() => camera(page)).toEqual(changed);
});

test('取消切换保留副屏输入，明确放弃才跟随目标会话', async ({ page, workspace }) => {
  await openMap(page);
  const popup = await detach(page);
  await edit(popup);
  const next = page.locator('.group-sessions .session-item:not(.selected)').first();
  const dialogs: string[] = [];
  page.once('dialog', async dialog => {
    dialogs.push(dialog.message());
    await dialog.dismiss();
  });
  await next.click();
  expect(dialogs.join()).toContain('未保存');
  await expect(page).toHaveURL(new RegExp(workspace.session.id));
  await expect(popup.getByLabel('对象名称', { exact: true })).toHaveValue('保留这个未保存的点');
  page.once('dialog', dialog => dialog.accept());
  await next.click();
  await expect(page).toHaveURL(new RegExp(workspace.second.id));
  await expect(popup).toHaveURL(new RegExp(workspace.second.id));
  await expect(popup.locator('.annotation-feature-form')).toHaveCount(0);
  await expect(map(popup)).toBeVisible();
});

test('复制主标签页后各自弹出地图，主屏关闭仅冻结对应副屏', async ({ page, workspace }) => {
  await openMap(page);
  const first = await detach(page);
  const copied = page.waitForEvent('popup');
  await page.evaluate(() => { window.open(location.href, '_blank'); });
  const otherHost = await copied;
  await openMap(otherHost);
  const second = await detach(otherHost);
  expect(new URL(first.url()).searchParams.get('channel')).not.toBe(new URL(second.url()).searchParams.get('channel'));
  await expect(second).toHaveURL(new RegExp(workspace.session.id));
  await edit(first);
  await page.close();
  await expect(first.getByText(/主工作区连接已中断/)).toBeVisible({ timeout: 12000 });
  await expect(first.getByLabel('对象名称', { exact: true })).toHaveValue('保留这个未保存的点');
  await expect(dock(otherHost)).toBeEnabled();
  await button(second, '收回地图').click();
  await expect(map(otherHost)).toBeVisible();
  expect(first.isClosed()).toBe(false);
});

test('保存中及回执丢失时收回受阻，副屏保留草稿输入', async ({ page, workspace }) => {
  await openMap(page);
  const popup = await detach(page);
  await edit(popup);
  let release!: () => void;
  const hold = new Promise<void>(resolve => { release = resolve; });
  const pattern = '**/annotation/actions';
  await popup.route(pattern, async route => {
    await hold;
    await route.abort();
  });
  const sent = popup.waitForRequest(pattern);
  await button(popup, '保存对象').click();
  await sent;
  try {
    const messages: string[] = [];
    page.once('dialog', async dialog => {
      messages.push(dialog.message());
      await dialog.dismiss();
    });
    await dock(page).click();
    expect(messages.join()).toContain('保存');
    await expect(popup.getByLabel('对象名称', { exact: true })).toHaveValue('保留这个未保存的点');
  } finally {
    release();
  }
  await expect(popup.getByText('保存结果待确认', { exact: true })).toBeVisible();
  await dock(page).click();
  await expect(popup.getByLabel('对象名称', { exact: true })).toHaveValue('保留这个未保存的点');
  await expect(page).toHaveURL(new RegExp(workspace.session.id));
  await expect(map(page)).toHaveCount(0);
});

test('主屏刷新保留副屏编辑，取消副屏原生刷新提示后仍可继续编辑', async ({ page, workspace }) => {
  await openMap(page);
  const popup = await detach(page);
  await edit(popup);
  await page.reload();
  await expect(dock(page)).toBeEnabled();
  await expect(popup.getByLabel('对象名称', { exact: true })).toHaveValue('保留这个未保存的点');
  const prompt = popup.waitForEvent('dialog').then(async dialog => {
    await dialog.dismiss();
    return dialog.type();
  });
  await popup.evaluate(() => { window.location.reload(); });
  expect(await prompt).toBe('beforeunload');
  await popup.getByLabel('对象名称', { exact: true }).fill('取消后继续编辑');
  await expect(popup).toHaveURL(new RegExp(workspace.session.id));
  popup.once('dialog', dialog => dialog.accept());
  await popup.reload();
  await expect(map(popup)).toBeVisible();
  await expect(popup.locator('.annotation-feature-form')).toHaveCount(0);
  await dock(page).click();
  await expect(map(page)).toBeVisible();
});

test('切换测试席位前收回旧地图，新席位使用独立客户端', async ({ page }) => {
  const env = await setupMapSeats(page);
  try {
    await page.goto('/');
    const selector = page.getByRole('combobox', { name: '测试席位' });
    await expect(selector).toHaveValue('a');
    await button(page, '打开态势地图').click();
    const old = await detach(page);
    await expect(old).toHaveURL(/seatId=a/);
    await selector.selectOption('b');
    await expect(selector).toHaveValue('b');
    await expect.poll(() => old.isClosed()).toBe(true);
    await button(page, '打开态势地图').click();
    const current = await detach(page);
    await expect(current).toHaveURL(/seatId=b/);
    expect(await current.evaluate(() => sessionStorage.getItem('axon.test-seat'))).toBe('b');
    await button(current, '收回地图').click();
    await expect(map(page).filter({ visible: true })).toHaveCount(1);
    expect(env.errors).toEqual([]);
  } finally {
    await env.close();
  }
});

test('来源对象的选择、引用和定位可跨窗往返', async ({ page, context, workspace }) => {
  const object = mapFixtures('popout', '2026-10-11').objects.find(item => item.ref.objectType === 'road')!;
  const systemId = object.ref.systemId;
  const queriedAt = '2026-10-13T00:00:00Z';
  await context.route('**/api/context/catalog', route => route.fulfill({ json: {
    systems: [{ id: systemId, name: '态势验证', objectTypes: ['road'], capabilities: ['situation_current'], areas: [] }],
  } }));
  await context.route(url => url.pathname === '/api/context/situation', route => route.fulfill({ json: {
    systemId, query: route.request().postDataJSON(), queriedAt,
    data: { items: [object], hasMore: false, nextCursor: null, unknownRefs: [], changeCursor: '1', asOf: queriedAt },
  } }));
  await openMap(page);
  await button(page, '图层与对象').click();
  await button(page, '展开来源态势').click();
  await page.locator('.source-query-controls > summary').click();
  await button(page, '查看全部获准态势').click();
  await button(page, '展开道路').click();
  await page.getByRole('region', { name: '来源态势', exact: true }).getByRole('button', { name: new RegExp(object.name) }).click();
  const details = (target: Page) => target.locator('.situation-detail');
  await expect(details(page)).toContainText(object.name);
  const popup = await detach(page);
  await expect(details(popup)).toContainText(object.name);
  await button(popup, '引用到对话').click();
  const chip = page.getByLabel('本次引用的地图对象');
  await expect(chip).toContainText(object.ref.objectId);
  await move(popup, 12);
  await page.setViewportSize({ width: 1150, height: 960 });
  const work = button(page, '工作面板');
  await work.click();
  await chip.getByRole('button').first().click();
  await expect(work).toHaveAttribute('aria-expanded', 'true');
  await expect.poll(async () => (await camera(popup)).center).not.toEqual([120.311, 36.043]);
  await expect(page).toHaveURL(new RegExp(workspace.session.id));
  await dock(page).click();
  await expect(details(page)).toContainText(object.name);
});

test('主屏处于非对话页时，副屏仍可派生新会话并准确跳回绑定任务', async ({ page, workspace }) => {
  await openMap(page);
  const popup = await detach(page);
  await button(popup, '版本与发布').click();
  await popup.getByLabel('发布名称').fill('用于派生的发布版');
  await button(popup, '发布此保存修订').click();
  await expect(popup.getByText(/已发布「用于派生的发布版」/)).toBeVisible();
  await popup.locator('.annotation-browser > summary').click();
  await button(popup, '添加发布版参考').click();
  await expect(popup.getByText('已加入图层参考')).toBeVisible();
  await button(popup, '图层与对象').click();

  await button(page, '工作待办').click();
  await expect(button(page, '工作待办')).toHaveAttribute('aria-pressed', 'true');

  await popup.getByRole('button', { name: /更多操作：参考标注 用于派生的发布版/ }).click();
  await button(popup, '新会话继续标注').click();
  await expect(page).toHaveURL(/\/\?session=/);
  const derivedSessionId = new URL(page.url()).searchParams.get('session')!;
  expect(derivedSessionId).not.toBe(workspace.session.id);
  await expect(popup).toHaveURL(new RegExp(derivedSessionId));
  await expect(popup.locator('.annotation-heading')).toContainText('尚未创建草稿');

  await button(page, '新建对话').click();
  await expect(popup.getByRole('button', { name: '进入任务选择会话', exact: true })).toBeVisible();
  await button(page, '工作待办').click();
  await expect(button(page, '工作待办')).toHaveAttribute('aria-pressed', 'true');
  await button(popup, '进入任务选择会话').click();
  await expect(page).toHaveURL(/\/tasks\/[^/]+\/information\?tab=information/);
});

test('副屏收回在副屏就地确认，浏览器后退取消保留原地址与未保存编辑', async ({ page, workspace }) => {
  await page.locator('.group-sessions .session-item:not(.selected)').first().click();
  await expect(page).toHaveURL(new RegExp(workspace.second.id));
  await page.locator('.group-sessions .session-item:not(.selected)').first().click();
  await expect(page).toHaveURL(new RegExp(workspace.session.id));
  await openMap(page);
  const popup = await detach(page);
  await edit(popup);

  const popupDialogs: string[] = [];
  popup.once('dialog', async dialog => {
    popupDialogs.push(dialog.message());
    await dialog.dismiss();
  });
  await button(popup, '收回地图').click();
  expect(popupDialogs.join()).toContain('未保存');
  await expect(map(page)).toHaveCount(0);
  await expect(popup.getByLabel('对象名称', { exact: true })).toHaveValue('保留这个未保存的点');

  const hostDialogs: string[] = [];
  page.once('dialog', async dialog => {
    hostDialogs.push(dialog.message());
    await dialog.dismiss();
  });
  await page.goBack();
  expect(hostDialogs.join()).toContain('未保存');
  await expect(page).toHaveURL(new RegExp(workspace.session.id));
  await expect(popup).toHaveURL(new RegExp(workspace.session.id));
  await expect(popup.getByLabel('对象名称', { exact: true })).toHaveValue('保留这个未保存的点');

  page.once('dialog', dialog => dialog.accept());
  await page.goBack();
  await expect(page).toHaveURL(new RegExp(workspace.second.id));
  await expect(popup).toHaveURL(new RegExp(workspace.second.id));
  await expect(popup.locator('.annotation-feature-form')).toHaveCount(0);
});

test('正式席位退出登录时立即清理副屏旧身份地图与未保存状态', async ({ page, workspace }) => {
  await expect(page).toHaveURL(new RegExp(workspace.session.id));
  await openMap(page);
  const popup = await detach(page);
  await edit(popup);
  await button(page, '设置').click();
  page.once('dialog', dialog => dialog.accept());
  await button(page, '退出登录').click();
  await expect(page.getByRole('heading', { name: '登录 Axon' })).toBeVisible();
  await expect(popup.getByRole('heading', { name: '登录 Axon' })).toBeVisible();
  await expect(map(popup)).toHaveCount(0);
  await expect(popup.locator('.annotation-workspace')).toHaveCount(0);
});

test('主屏暂停动画帧且无法聚焦时，副屏收回立即关窗，恢复渲染后保留视野', async ({ page, workspace }) => {
  await openMap(page);
  const popup = await detach(page);
  const changed = await move(popup, 16);
  const resume = await page.evaluateHandle(() => {
    const { requestAnimationFrame, cancelAnimationFrame, focus } = window;
    const deferred = new Map<number, FrameRequestCallback>();
    let id = 0;
    window.focus = () => {};
    window.requestAnimationFrame = callback => {
      deferred.set(--id, callback);
      return id;
    };
    window.cancelAnimationFrame = handle => {
      if (!deferred.delete(handle)) cancelAnimationFrame(handle);
    };
    return () => {
      Object.assign(window, { requestAnimationFrame, cancelAnimationFrame, focus });
      deferred.forEach(callback => requestAnimationFrame(callback));
    };
  });
  try {
    await button(popup, '收回地图').click();
    await expect.poll(() => popup.isClosed(), { timeout: 3000 }).toBe(true);
  } finally {
    await resume.evaluate(release => release());
    await resume.dispose();
  }
  await expect(page).toHaveURL(new RegExp(workspace.session.id));
  await expect(map(page)).toBeVisible();
  await expect.poll(() => camera(page)).toEqual(changed);
});

for (const failure of ['地图配置加载', 'WebGL 初始化']) {
  test(`收回后主屏${failure}失败，可重试恢复副屏最后视野`, async ({ page, workspace }) => {
    await openMap(page);
    const popup = await detach(page);
    const changed = await move(popup, 16);
    if (failure === '地图配置加载') {
      await page.route('**/api/context/map-config', route =>
        route.fulfill({ status: 503, json: { message: '测试地图配置暂不可用' } }), { times: 1 });
    } else {
      await page.evaluate(() => {
        const original = HTMLCanvasElement.prototype.getContext;
        HTMLCanvasElement.prototype.getContext = new Proxy(original, {
          apply(target, canvas, args) {
            if (args[0] !== 'webgl2') return Reflect.apply(target, canvas, args);
            HTMLCanvasElement.prototype.getContext = original;
            return null;
          },
        });
      });
    }
    await button(popup, '收回地图').click();
    await expect.poll(() => popup.isClosed()).toBe(true);
    await button(page, '重试加载地图').click();
    await expect(page).toHaveURL(new RegExp(workspace.session.id));
    await expect(map(page)).toBeVisible();
    await expect.poll(() => camera(page)).toEqual(changed);
  });
}

test('外置地图与资料抽屉独立，归位恢复互斥和地图按钮切换', async ({ page, workspace }) => {
  await openMap(page);
  const popup = await detach(page);
  const resources = button(page, '项目资料');
  await resources.click();
  await expect(resources).toHaveAttribute('aria-expanded', 'true');
  await expect(map(popup)).toBeVisible();
  await expect(map(page)).toHaveCount(0);
  await button(popup, '收回地图').click();
  await expect(resources).toHaveAttribute('aria-expanded', 'false');
  await expect(map(page)).toBeVisible();
  await button(page, '收起态势地图').click();
  await expect(map(page)).toBeHidden();
  await button(page, '打开态势地图').click();
  await expect(map(page)).toBeVisible();
  await expect(page).toHaveURL(new RegExp(workspace.session.id));
});

test('外置地图归位不收起工作面板，点击窄对话才收起', async ({ page, workspace }) => {
  await page.setViewportSize({ width: 1680, height: 960 });
  await openMap(page);
  const popup = await detach(page);
  const work = button(page, '工作面板');
  await work.click();
  await expect(work).toHaveAttribute('aria-expanded', 'true');
  await dock(page).click();
  await expect.poll(() => popup.isClosed()).toBe(true);
  await expect(map(page)).toBeVisible();
  await expect(work).toHaveAttribute('aria-expanded', 'true');
  await page.getByRole('textbox', { name: '发送消息' }).click();
  await expect(map(page)).toBeVisible();
  await expect(work).toHaveAttribute('aria-expanded', 'false');
  await expect(page).toHaveURL(new RegExp(workspace.session.id));
});
