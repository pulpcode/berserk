import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';

// Run the extension's actual self-contained function in the synthetic page.
const script = readFileSync('extension/extract.js', 'utf8').replace('export function extractPage', 'function extractPage');
async function extract(page: Page, scope = 'document', expectedSelection?: string, segment = 1) {
  await page.addScriptTag({ content: script });
  const result = await page.evaluate(({ scope, expectedSelection, page: segment }) => {
    const read = (window as unknown as { extractPage: (input: object) => unknown }).extractPage;
    return read({ scope, expectedSelection, page: segment });
  }, { scope, expectedSelection, page: segment });
  expect(Buffer.byteLength(JSON.stringify(result))).toBeLessThanOrEqual(32 * 1024);
  return result;
}

test('只读已授权内容，保留表头、单位和空字段，排除敏感控件与隐藏内容', async ({ page }) => {
  await page.route('https://water.example/**', route => route.fulfill({ contentType: 'text/html; charset=utf-8', body: `
    <title>水情日报</title><nav>SECRET</nav><main><h2>水位</h2><p>水<b>情</b></p><ul><li>已更新</li></ul>
    <input value="SECRET"><textarea>SECRET</textarea><div contenteditable>SECRET</div>
    <div style="opacity:0">SECRET</div><div style="display:none"><p>SECRET</p></div>
    <div aria-hidden="true">SECRET</div><iframe sandbox srcdoc="SECRET"></iframe>
    <table aria-rowcount="100"><tr><th>站点</th><th>水位(m)</th><th>备注</th></tr>
    <tr><td>南桥<span hidden>SECRET</span></td><td>6.42</td><td></td></tr></table></main>` }));
  await page.goto('https://water.example/path?token=SECRET#SECRET');
  const result = await extract(page);
  expect(JSON.stringify(result)).not.toContain('SECRET');
  expect(result).toMatchObject({
    source: { title: '水情日报', host: 'water.example' },
    blocks: [{ type: 'heading', text: '水位', level: 2 }, { type: 'paragraph', text: '水情' },
      { type: 'item', text: '已更新' },
      { type: 'table', headers: ['站点', '水位(m)', '备注'], rows: [['南桥', '6.42', '']] }],
    coverage: { partial: true, rowsRead: 1, reason: '嵌入页面未读取；仅含已加载行' },
  });
});

test('选区变化、消失或涉及编辑区时不得扩大到正文', async ({ page }) => {
  await page.setContent('<p>可见文本</p><p contenteditable>敏感文本</p>');
  const select = (index: number) => page.evaluate(i => {
    const range = document.createRange();
    range.selectNodeContents(document.querySelectorAll('p')[i]);
    getSelection()!.removeAllRanges();
    getSelection()!.addRange(range);
  }, index);
  await select(0);
  expect(await extract(page, 'selection', '可见文本')).toMatchObject({ blocks: [{ text: '可见文本' }] });
  await select(1);
  expect(await extract(page, 'selection', '可见文本')).toEqual({ error: 'RESELECT_TEXT' });
  expect(await extract(page, 'selection', '敏感文本')).toEqual({ error: 'RESELECT_TEXT' });
  await page.evaluate(() => getSelection()!.removeAllRanges());
  expect(await extract(page, 'selection', '可见文本')).toEqual({ error: 'RESELECT_TEXT' });
});

test('UTF-8 上限包含来源与截断提示，超限表格行整体跳过', async ({ page }) => {
  const large = '水🌊'.repeat(6000);
  await page.setContent(`<table><tr><th>站点</th></tr><tr><td>${large}</td></tr><tr><td>南桥</td></tr></table><p>${large}</p>`);
  expect(await extract(page)).toMatchObject({
    blocks: [{ rows: [['南桥']] }, { text: expect.stringContaining('水🌊') }],
    coverage: { rowsRead: 1, partial: true, reason: expect.stringContaining('超限行') },
  });
  await page.setContent(`<table><tr><th>${large}</th></tr><tr><td>南桥</td></tr></table>`);
  expect(await extract(page)).toMatchObject({ blocks: [], coverage: { partial: true, reason: '表头超过字节限制' } });
  await page.setContent('<main><input value="私密"></main>');
  expect(await extract(page)).toEqual({ error: 'NO_READABLE_CONTENT' });
});

test('合并行不能错配列名，折叠内容不可见，未指定范围时拒绝读取', async ({ page }) => {
  await page.setContent(`<details><summary>概述</summary>私密<span>私密</span></details>
    <table><tr><th>区</th><th>测值</th></tr><tr><td rowspan="2">南区</td><td>12</td></tr><tr><td>13</td></tr></table>`);
  expect(await extract(page, 'invalid')).toEqual({ error: 'INVALID_SCOPE' });
  const result = await extract(page);
  expect(result).toMatchObject({ blocks: [{text:'概述'}, {headers:['区','测值'], rows:[['南区','12'],['南区','13']]}], coverage: {partial:false, rowsRead:2} });
  expect(JSON.stringify(result)).not.toContain('私密');
});

test('表格中的折叠详情只返回可见摘要', async ({ page }) => {
  await page.setContent('<table><tr><td><details><summary>公开</summary>SECRET</details></td></tr></table>');
  const result = JSON.stringify(await extract(page));
  expect(result).toContain('公开');
  expect(result).not.toContain('SECRET');
});

test('隐藏框架和画布不误报缺失', async ({page}) => {
  await page.setContent('<main><p>报表</p><div hidden><iframe></iframe></div><canvas aria-hidden="true"></canvas></main>');
  expect(await extract(page)).toMatchObject({coverage: {partial: false}});
});

test('沙箱嵌入页面与可见画布提示缺失', async ({page}) => {
  await page.route('https://report.example/**', route => route.fulfill({contentType:'text/html; charset=utf-8',
    body: '<main><p>报表</p><canvas>内部数据</canvas><iframe sandbox srcdoc="内部数据"></iframe></main>'}));
  await page.goto('https://report.example/');
  expect(await extract(page)).toMatchObject({
    blocks: [{text: '报表'}], coverage: {partial: true, reason: '画布内容未读取；嵌入页面未读取'},
  });
});

test('多级表头、跨列和行组内的 rowspan=0，保留空值', async ({page}) => {
  await page.setContent(`<table><thead><tr><th rowspan="2">片区</th><th colspan="2">水量</th></tr>
    <tr><th>昨日</th><th>今日</th></tr></thead><tbody><tr><td rowspan="0">西区</td><td>71</td><td>92</td></tr>
    <tr><td colspan="2">停报</td></tr></tbody><tbody><tr><td>北区</td><td></td><td>10</td></tr></tbody></table>`);
  expect(await extract(page)).toMatchObject({blocks:[{headers:['片区','水量 / 昨日','水量 / 今日'],
    rows:[['西区','71','92'],['西区','停报','停报'],['北区','','10']]}],coverage:{partial:false}});
  await page.setContent('<table><tr><th>A</th><th>B</th></tr><tr><td colspan="999">错列</td></tr></table>');
  expect(await extract(page)).toMatchObject({coverage:{partial:true,rowsRead:0}});
});

test('可见同源嵌入页按文档顺序读取，跨源及隐藏内容不输出', async ({page}) => {
  await page.route('https://*.example/**', route => route.fulfill({contentType:'text/html; charset=utf-8',
    body: route.request().url().includes('other.example') ? 'SECRET' :
      `<main>开头<iframe srcdoc="<p>西闸 17:43</p><input value='SECRET'><span hidden>SECRET</span>"></iframe>
       <iframe style="display:none" srcdoc="SECRET"></iframe><iframe src="https://other.example/"></iframe>末尾</main>`}));
  await page.goto('https://water.example/');
  const result = await extract(page);
  expect(result).toMatchObject({blocks:[{text:'开头'},{text:'【嵌入页面开始】'},{text:'西闸 17:43'},
    {text:'【嵌入页面结束】'},{text:'末尾'}],coverage:{partial:true,reason:'嵌入页面未读取'}});
  expect(JSON.stringify(result)).not.toContain('SECRET');
});

test('中文长段按字符续读，跨段表格重复表头且不拆行', async ({page}) => {
  const text = '水🌊"'.repeat(5200);
  const rows = Array.from({length:600}, (_,i)=> [String(i),'北湾'.repeat(12)]);
  await page.setContent('<p>'+text+'</p><table><tr><th>序号</th><th>站点</th></tr>'+
    rows.map(([id,name])=>'<tr><td>'+id+'</td><td>'+name+'</td></tr>').join('')+'</table>');
  const actual: string[][] = [];
  let received = '';
  for (let i=1;i<=8;i++) {
    const part = await extract(page,'document',undefined,i) as {
      blocks: {text?:string;headers?:string[];rows?:string[][]}[];coverage:{nextPage?:number}
    };
    for (const block of part.blocks) {
      if (block.rows) {
        expect(block.headers).toEqual(['序号','站点']);
        actual.push(...block.rows);
      } else received += block.text;
    }
    if (!part.coverage.nextPage) break;
    expect(part.coverage.nextPage).toBe(i+1);
  }
  expect(received).toBe(text);
  expect(actual).toEqual(rows);
  expect(await extract(page,'selection','水',2)).toEqual({error:'INVALID_PAGE'});
});

test('超长页到达预算后不再提供续读，越界段被拒绝', async ({page}) => {
  await page.setContent('<main>' + '雨'.repeat(100000) + '末尾</main>');
  const result = await extract(page,'document',undefined,8);
  expect(result).toMatchObject({coverage:{page:8,partial:true,reason:expect.stringContaining('已达读取上限')}});
  expect(JSON.stringify(result)).not.toMatch(/nextPage|末尾/);
  expect(await extract(page,'document',undefined,9)).toEqual({error:'INVALID_PAGE'});
});

test('同源嵌套深度受限，选区不能扩大到子文档', async ({page}) => {
  await page.setContent('<main><p>选中正文</p></main>');
  await page.evaluate(() => {
    let doc = document;
    for (let depth = 1; depth <= 4; depth++) {
      const frame = doc.createElement('iframe');
      (doc.querySelector('main') || doc.body).append(frame);
      doc = frame.contentDocument!;
      doc.body.append('框架' + depth);
    }
    const range = document.createRange();
    range.selectNodeContents(document.querySelector('p')!);
    getSelection()!.addRange(range);
  });
  expect(await extract(page,'selection','选中正文')).toMatchObject({blocks:[{text:'选中正文'}]});
  const result = await extract(page);
  expect(result).toMatchObject({coverage:{partial:true,reason:'嵌入页面未读取'}});
  expect(JSON.stringify(result)).toContain('框架3');
  expect(JSON.stringify(result)).not.toContain('框架4');
});
