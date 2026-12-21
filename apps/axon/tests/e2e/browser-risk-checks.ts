import { expect, type Page, type Worker } from '@playwright/test';

// Inspect only. No approval or dispatch for the synthetic sensitive controls.
export async function checkRisk(page: Page, worker: Worker) {
  const cases = [
    ['query','<button>查询水位</button>','click','routine'],
    ['id only','<button id="search-confirm">确定</button>','click','uncertain'],
    ['substring','<button>Research</button>','click','uncertain'],
    ['ambiguous','<button name="query">确认</button>','click','uncertain'],
    ['deletion','<div role="dialog">删除记录<button>确定</button></div>','click','commit'],
    ['conflicting group','<div role="group">删除记录<button>查询并确认</button></div>','click','commit'],
    ['date confirm','<div role="dialog">日期<button>确定</button></div>','click','uncertain'],
    ['search enter','<form role="search"><input placeholder="搜索"></form>','press','commit'],
    ['send enter','<form><input placeholder="发送消息"></form>','press','commit'],
    ['draft','<input placeholder="草稿">','set','uncertain'],
    ['autosave','<form>自动保存<input placeholder="草稿"></form>','set','commit'],
    ['confirm payment','<button id="search-pay">确认付款</button>','click','blocked'],
    ['input payment','<input type="button" value="确认付款">','click','blocked'],
    ['input saving','<input type="button" value="查询并保存">','click','commit'],
    ['conflicting label','<button aria-label="search">确定</button>','click','uncertain'],
    ['real submit','<form><button>查询水位</button></form>','click','commit'],
    ['filter','<div role="search"><select aria-label="日期"><option>A</option><option>B</option></select><button type="button">查询</button></div>','set','routine'],
    ['filter id only','<div role="search"><select id="filter"><option>A</option><option>B</option></select><button type="button">查询</button></div>','set','uncertain'],
  ];
  const rows = [];
  for (const [name,html,kind,expected] of cases) {
    await page.setContent('<!doctype html>'+html);
    await worker.evaluate('begin()');
    try {
      const selector = html.includes('<select') ? 'select' : html.includes('<button') ? 'button' : 'input';
      const match = await worker.evaluate<{status:string;ref?:string}>('test('+JSON.stringify([selector,kind])+')');
      expect(match.status,name).toBe('ok');
      const command = {kind,ref:match.ref,key:kind==='press'?'Enter':undefined,value:kind==='set'?'B':undefined};
      const plan = await worker.evaluate<{token?:string;risk?:string}>('prepare('+JSON.stringify(command)+')');
      rows.push({name,expected,actual:plan.token ? plan.risk : 'blocked'});
    } finally { await worker.evaluate('end()'); }
  }
  expect(rows.filter(row=>row.expected!==row.actual)).toEqual([]);
  return rows;
}
