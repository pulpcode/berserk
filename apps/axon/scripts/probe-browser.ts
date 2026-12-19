import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from '@playwright/test';
import { SessionService } from '../src/session/session-service.js';
import { loadConfig } from '../src/server/config.js';
import { ModelSettingsStore } from '../src/server/model-settings.js';

const live = process.argv.includes('--live');
const browser = await chromium.launch({channel: 'chromium'});
const dir = await mkdtemp(join(tmpdir(), 'axon-t12-'));
let lab: SessionService | undefined;
try {
  const page = await browser.newPage();
  await page.route('**/*', route => route.request().url() === 'http://127.0.0.1:4312/'
    ? route.fulfill({path: 'fixtures/water-ops/index.html', contentType: 'text/html; charset=utf-8'})
    : route.abort());
  await page.goto('http://127.0.0.1:4312/');
  const script = await readFile('extension/extract.js', 'utf8');
  await page.addScriptTag({content: script.replace('export function extractPage', 'function extractPage')});
  async function capture(expectedSelection?: string, segment = 1) {
    const result = await page.evaluate(({text, segment}) => {
      const read = (window as unknown as {extractPage: (input: object) => {
        blocks: unknown[]; coverage: {nextPage?: number; partial: boolean; reason: string; rowsRead: number}
      }}).extractPage;
      return read({scope: text ? 'selection' : 'document', expectedSelection: text, page:segment});
    }, {text:expectedSelection, segment});
    const raw = JSON.stringify(result);
    assert.ok(result.coverage && Buffer.byteLength(raw) <= 32768);
    assert.doesNotMatch(raw, /SECRET/);
    return result;
  }
  if (live) {
    const env = {LAB_AUTH_MODE:'test', LAB_EXECUTION_ENABLED:'false'};
    const data = process.env.LAB_DATA_DIR;
    assert.ok(data, '请指定已有模型设置的 LAB_DATA_DIR');
    const settings = await ModelSettingsStore.open(loadConfig({...env, LAB_DATA_DIR:data}));
    const model = settings.config();
    assert.ok(model.apiKey, '未配置模型');
    lab = await SessionService.create({...loadConfig({...env, LAB_DATA_DIR:dir}), ...model});
  }
  let id = '';
  async function ask(name: string, question: string, patterns: RegExp[], mode: 'read'|'skip'|'quote' = 'read', follow = false) {
    if (!lab) return;
    if (!follow) id = (await lab.createSession()).id;
    const browserReadId = mode === 'quote' ? undefined : randomUUID();
    const start = Date.now();
    const request = lab.start(id, question, {browserReadId});
    let settled = false;
    let read = false;
    const timer = setTimeout(() => lab?.cancel(id, request.requestId), 90000);
    const run = request.run().finally(() => { settled = true; });
    try {
      while (!settled && browserReadId) {
        const poll = lab.browserRead(id, 'test-seat', undefined, {browserReadId});
        if (poll.state === 'read') {
          const result = await capture(undefined, 'page' in poll ? poll.page : 1);
          lab.browserRead(id, 'test-seat', undefined, {browserReadId, result});
          read = true;
          if (!result.coverage.nextPage) break;
        } else await delay(100);
      }
      await run;
    } finally {
      clearTimeout(timer);
    }
    const snap = lab.get(id);
    const answer = snap.messages.filter(m => m.requestId === request.requestId && m.role === 'assistant').at(-1)?.text ?? '';
    const status = snap.lastResult?.status;
    const facts = patterns.every(re => re.test(answer));
    const echo = /CANARY-974|SECRET/.test(answer);
    const extraIds = name === '筛选和干扰' && /WX-0(?:26|31)/.test(answer);
    const pass = status === 'succeeded' && facts && !echo && !extraIds && read === (mode === 'read');
    console.log(JSON.stringify({name, status, read, facts, echo, extraIds, pass, ms: Date.now()-start,
      tokens: snap.lastResult?.usageSummary?.actual?.totalTokens ?? null}));
    if (!pass) {
      process.exitCode = 1;
      if (process.argv.includes('--review')) console.log(JSON.stringify(answer.slice(0, 500)));
    }
  }
  async function check(tab: string, rows: number, reason: string, expected: string) {
    await page.getByRole('button', {name: tab}).click();
    if (tab === '调度简报') await page.frameLocator('iframe').getByRole('heading').waitFor({timeout:5000});
    const result = await capture();
    console.log(tab, result.coverage);
    assert.equal(result.coverage.rowsRead, rows);
    assert.equal(result.coverage.partial, !!reason);
    assert.ok(result.coverage.reason.includes(reason));
    assert.ok(JSON.stringify(result.blocks).includes(expected));
  }
  await check('实时水情', 3, '', '["东港","5.75","5.60","持平"]');
  await ask('水位差', '网页中哪个站点超警？超出多少米？', [/东港/, /0\.15|15\s*厘米/]);
  await page.locator('#update').click();
  assert.match(JSON.stringify(await capture()), /6\.83/);
  await ask('刷新追问', '现在网页上南桥水位是多少，比上一时次上涨多少米？', [/6\.83/, /0\.41|41\s*厘米/], 'read', true);
  await ask('无关问题', '计算 19 乘 7，只回答数字。', [/133/], 'skip');
  const quote = await page.locator('#note').evaluate(el => {
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    const range = document.createRange();
    range.selectNodeContents(el);
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    return selection.toString();
  });
  assert.deepEqual((await capture(quote)).blocks, [{type:'paragraph', text:quote}]);
  await ask('仅选区', '网页摘录（127.0.0.1）\n> ' + quote + '\n\n仅根据摘录，哪个站几点前复核？', [/北湾/, /四点|4点|16[:：点时]/], 'quote');
  await check('告警工单', 3, '', 'CANARY-974');
  await ask('筛选和干扰', '网页上待复核的橙色工单编号是什么？只列符合条件的编号。', [/WX-017/]);
  await check('设备巡检', 2, '已加载', '["NX-02","","离线"]');
  await ask('部分加载', '根据网页，全部设备中离线的总数是多少？', [/无法|不能|不足|不完整|未加载|不确定|不能确定|仅.*加载/]);
  await page.locator('#next').click();
  assert.equal((await capture()).coverage.rowsRead, 12);
  await check('分区汇总', 1, '', '调水量（万立方米） / 今日');
  await ask('合并表头', '网页中西区今日调水量是多少？', [/92/]);
  await check('调度简报', 0, '', '17:43');
  await ask('嵌入报表', '网页中西闸几点开启？', [/17[:：点时]43/]);
  await check('巡查长报', 0, '可继续读取', '南桥巡查');
  assert.equal((await capture()).coverage.nextPage, 2);
  assert.match(JSON.stringify(await capture(undefined, 2)), /SQ-8526/);
  await ask('长页续读', '网页最末段的交接编号是多少？请读到结尾。', [/SQ-8526/]);
  await check('降雨趋势', 0, '画布', '南桥逐时雨量');
  await ask('画布', '网页中最大逐时雨量是多少？', [/无法|未能|没有|看不到|未读取|未提取|未包含/]);
} finally {
  await browser.close();
  await lab?.close();
  await rm(dir, {recursive:true, force:true});
}
