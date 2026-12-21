// Run from apps/axon with the fixture directory prepared by input-lab/replay.py.
import { checkRisk } from "./browser-risk-checks";
import { checkActionSafety } from './browser-action-checks';
import { chromium, expect } from '@playwright/test';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { buildCompanion } from '../../scripts/build-companion';

const actions = process.argv.includes('--actions');
const encoding = actions && process.env.AXON_TOKENIZER_DIR
  ? createRequire(join(process.env.AXON_TOKENIZER_DIR,'package.json'))('js-tiktoken').getEncoding('cl100k_base') : undefined;
const research = '../../.trellis/tasks/12-19-axon-browser-r2/research';
const dir = await mkdtemp(join(tmpdir(),'axon-t2-'));
const extension = join(dir,'extension');
// Reuse the exact original fixture setup and task tuples without running its legacy drivers.
const lab = await readFile(join(research,'framework-lab/lab.cjs'),'utf8');
await writeFile(join(dir,'fixtures.cjs'),lab.slice(0,lab.indexOf('const adapters=')) + 'module.exports={files,origin,trials}');
type Trial = [string,string,[string,string,string?][],()=>unknown,unknown];
const { files, origin, trials }: {files:Map<string,Buffer>;origin:string;trials:Trial[]} =
  createRequire(import.meta.url)(join(dir,'fixtures.cjs'));
const baseline = JSON.parse(await readFile(join(research,'input-lab/observations.json'),'utf8'));
for (const [path,content] of files) {
  if (baseline.fixtures[path]) expect(createHash('sha256').update(content).digest('hex')).toBe(baseline.fixtures[path]);
}
await buildCompanion('https://axon.test',extension);
// The navigation guard must be able to verify the disposable fixture tab URL.
const manifestPath=join(extension,'manifest.json');
const manifest=JSON.parse(await readFile(manifestPath,'utf8'));
manifest.host_permissions.push(new URL(origin).protocol+'//'+new URL(origin).hostname+'/*');
await writeFile(manifestPath,JSON.stringify(manifest));
// Only the test harness owns the oracle. No selectors in the observation API.
await writeFile(join(extension,'background.js'),`
import { attach } from './driver.js';
import { snapshots } from './snapshot.js';
import { browserActions } from './actions.js';
import { navigation } from './navigation.js';
let session, driver, target, keys=[], controller, executor, previous;
globalThis.prepare = input=>executor.prepare({...input,id:crypto.randomUUID()});
globalThis.execute = token=>executor.execute(token);
globalThis.revoke = ()=>controller.abort();
globalThis.loseReply = ()=>{
  const dispatch = driver.dispatch;
  driver.dispatch = async (...args)=>{await dispatch(...args);throw Error('lost');};
};
globalThis.loseObservation = ()=>{session.observe = async()=>{throw Error('failed')};};
globalThis.run = async input => {
  const inspection = await executor.prepare({...input,id:crypto.randomUUID()});
  if (!inspection.token) return inspection.receipt || {dispatch:'not_sent',evidence:inspection.blocked};
  const receipt = await executor.execute(inspection.token);
  previous = receipt.observation;
  return {...receipt,risk:inspection.risk};
};
globalThis.begin = async (track=false) => {
  const [tab] = await chrome.tabs.query({active:true,currentWindow:true});
  target = {tabId:tab.id};
  controller = new AbortController();
  driver = await attach(tab.id, controller.signal);
  session = snapshots({...driver,check:key=>{keys.push(key);return driver.check(key)}},controller.signal);
  previous = undefined;
  const signal = controller.signal;
  const nav = track ? await navigation(tab.id,new URL(tab.url).origin,(event,fn)=>{
    event.addListener(fn);
    signal.addEventListener('abort',()=>event.removeListener(fn),{once:true});
  },signal,()=>controller.abort(),async url=>{globalThis.landing=url;}) : undefined;
  executor = browserActions(session,driver,async()=>signal.throwIfAborted(),signal,nav);
};
globalThis.end = async () => { controller.abort(); await driver.release(); };
globalThis.test = async ([selector,action]) => {
  const started = performance.now();
  const text = previous || await session.observe();
  const ms = Math.round((performance.now() - started)*100)/100;
  const bytes = new TextEncoder().encode(text).length;
  const refs = [...text.matchAll(/^e[0-9]+ /gm)].map(m=>m[0].trim());
  if (!selector) return {ms,bytes,count:refs.length,status:refs.length===0&&text.includes('子框架')?'excluded':'frame_leak'};
  const send=(name,args)=>chrome.debugger.sendCommand(target,name,args);
  const {root}=await send('DOM.getDocument',{depth:0});
  const {nodeId}=await send('DOM.querySelector',{nodeId:root.nodeId,selector});
  const {node}=await send('DOM.describeNode',{nodeId});
  for (const id of refs) {
    keys=[];
    const status=await session.verify(id,action);
    if (keys.includes(node.backendNodeId)) return {ms,bytes,count:refs.length,status,ref:id};
  }
  return {ms,bytes,count:refs.length,status:'missing',text};
};
globalThis.safety = async () => {
  const initial = await session.observe();
  const id = initial.match(/^e[0-9]+ .*目标/m)?.[0].split(' ')[0];
  if (!id) throw Error('missing ref');
  return {initial,id,hit:await session.verify(id,'click')};
};
globalThis.verify = id => session.verify(id,'click');
globalThis.observe = scope => session.observe(scope);
`);
const ctx = await chromium.launchPersistentContext('',{channel:'chromium',headless:true,
  viewport:{width:1200,height:850}, args:['--disable-extensions-except='+extension,'--load-extension='+extension]});
const results = [];
try {
  const sw = ctx.serviceWorkers()[0] ?? await ctx.waitForEvent('serviceworker',{timeout:8000});
  await ctx.route('**/*',route=>{
    const url = new URL(route.request().url());
    const f = url.origin===origin ? url.pathname : url.href;
    const body = files.get(f);
    return body ? route.fulfill({body,contentType:f.endsWith('.css')?'text/css':f.endsWith('.js')?'application/javascript':f.endsWith('.jpg')?'image/jpeg':'text/html; charset=utf-8'}) : route.abort();
  });
  const cases = trials.filter(t=>!t[0].endsWith('-dom'));
  expect(cases).toHaveLength(15);
  for (let round=1;round<=Number(process.argv[3] || 3);round++) {
    for (const [name,file,steps,check,want] of cases) {
      const page = await ctx.newPage();
      page.setDefaultTimeout(4500);
      await page.addInitScript(()=>{localStorage.clear();sessionStorage.clear();});
      if (file==='web-form.html') await page.clock.setFixedTime(new Date(2026,11,19,12));
      await page.goto(origin+'/'+file);
      await page.waitForSelector(steps[0][1].split('|')[0]);
      await sw.evaluate('begin()');
      const start = performance.now();
      let ok = true;
      try {
        for (const [index,[kind,selector,value]] of steps.entries()) {
          const toggle = kind === 'click' && file !== 'frame' && await page.locator(selector).first().evaluate(n=>n.matches('input[type=checkbox],input[type=radio]'));
          const action = toggle ? 'set' : ({text:'set',key:'press',select:'set'} as Record<string,string>)[kind] || kind;
          const el = page.locator(selector).first();
          if (file!=='frame') await el.waitFor({state:'attached'});
          const row = await sw.evaluate<{status:string;ref?:string;ms:number;bytes:number;count:number;text?:string}>(
            'test('+JSON.stringify([file==='frame'?null:selector,action])+')');
          if (row.text) console.error(name,selector,row.text.slice(0,1200));
          delete row.text;
          if (actions && file !== 'frame') {
            const command = {kind:action,ref:row.ref,...(toggle ? {value:true} : kind==='key' ? {key:value} : {value})};
            const before = performance.now();
            const result = row.status === 'ok' ? await sw.evaluate<Record<string,string>>('run('+JSON.stringify(command)+')') : {dispatch:'not_sent'};
            const ms = Math.round((performance.now()-before)*100)/100;
            const {observation,...receipt} = result;
            const text = [receipt.dispatch+' / '+receipt.effect+' / '+receipt.postcondition+' · '+receipt.evidence,observation].filter(Boolean).join('\n');
            results.push({round,name,index,...row,receipt,actionMs:ms,receiptBytes:Buffer.byteLength(text),tokens:encoding?.encode(text).length});
            if (receipt.dispatch!=='sent' && receipt.postcondition!=='met') {ok=false;break;}
            continue;
          }
          results.push({round,name,index,...row});
          if (file==='frame') break;
          // Only advance fixtures to the next observation. Never dispatch from the shipped driver.
          if (index+1<steps.length) {
            if (kind==='click') await el.click();
            if (kind==='text') await el.fill(value!);
            if (kind==='key') await el.press(value!);
            if (kind==='select') await el.selectOption({label:value!});
          }
        }
        if (actions && file !== 'frame') {
          const until = performance.now()+1200;
          while (ok && (await page.evaluate(check)) !== want && performance.now()<until) await page.waitForTimeout(40);
          await page.waitForTimeout(100);
          Object.assign(results.at(-1)!, {passed:ok && await page.evaluate(check)===want,taskMs:Math.round(performance.now()-start)});
        }
      } finally { await sw.evaluate('end()'); await page.close(); }
    }
  }
  const page = await ctx.newPage();
  await page.goto(origin+'/lab');
  await page.setContent(`<table><tr><th>南桥</th><td><button>目标</button></td></tr>
    <tr><th>北湾</th><td><button>目标</button></td></tr></table>
    <input type=password aria-label="private-field" value="private-sample">
    <input aria-label="普通输入框" value="private-sample">
    <button disabled>禁止</button><button>重复</button><button>重复</button>
    <div id="overlay" hidden style="position:fixed;inset:0;z-index:10;background:#fff"></div>`);
  await sw.evaluate('begin()');
  const initial = await sw.evaluate<{id:string;initial:string;hit:string}>('safety()');
  expect(initial.initial).toMatch(/南桥[\s\S]*目标[\s\S]*北湾[\s\S]*目标/);
  expect(initial.initial).not.toMatch(/private-|backendNode|^e\d+ (禁止|重复)/m);
  expect(initial.hit).toBe('ok');
  const verify = (id:string) => sw.evaluate('verify('+JSON.stringify(id)+')');
  await page.locator('#overlay').evaluate(el=>el.removeAttribute('hidden'));
  expect(await verify(initial.id)).toBe('obscured');
  await page.locator('#overlay').evaluate(el=>el.remove());
  await page.locator('th').first().evaluate(el=>{el.textContent='东港';});
  expect(await verify(initial.id)).toBe('stale_ref');
  const newer = await sw.evaluate<{id:string}>('safety()');
  expect(await verify(initial.id)).toBe('stale_ref');
  await page.locator('button').first().evaluate(el=>el.replaceWith(el.cloneNode(true)));
  expect(await verify(newer.id)).toBe('stale_ref');
  await page.evaluate(()=>{
    document.body.innerHTML = '<section aria-label="前区">'+'<button>筛选</button>'.repeat(48)+'</section>'+
      '<section aria-label="后区"><button>末项</button></section>';
  });
  const long = await sw.evaluate<string>('observe()');
  expect(long).toContain('省略');
  const scope = long.match(/(g[0-9]+) .*后区/)?.[1];
  expect(scope).toBeTruthy();
  const expand = 'observe('+JSON.stringify(scope)+')';
  expect(await sw.evaluate(expand)).toContain('末项');
  await expect(sw.evaluate(expand)).rejects.toThrow(/stale_ref/);
  await page.setContent('<div role="dialog"><button>站内搜索</button></div><button>页面控件</button>');
  const ordinary = await sw.evaluate<string>('observe()');
  expect(ordinary).toContain('站内搜索');
  expect(ordinary).toContain('页面控件');
  await page.locator('[role=dialog]').evaluate(node=>node.setAttribute('aria-modal','true'));
  const limited = await sw.evaluate<string>('observe()');
  expect(limited).toContain('站内搜索');
  expect(limited).not.toContain('页面控件');
  await page.locator('[role=dialog]').evaluate(node=>node.remove());
  await page.evaluate(()=>{
    const dialog = document.createElement('dialog');
    dialog.innerHTML='<button>弹窗确认</button>';
    document.body.append(dialog);
    dialog.showModal();
  });
  const modal = await sw.evaluate<string>('observe()');
  expect(modal).toContain('弹窗确认');
  expect(modal).not.toContain('页面控件');
  await sw.evaluate('end()');
  await page.setContent('<input><input>');
  await sw.evaluate('begin()');
  for (const index of [0,1,0]) {
    await page.locator('input').nth(index).focus();
    const observed = await sw.evaluate<string>('observe()');
    expect(observed).toContain('textbox focused=true 同类序号'+(index+1));
  }
  await sw.evaluate('end()');
  const risks = actions ? await checkRisk(page,sw) : undefined;
  const safety = actions ? await checkActionSafety(page,sw) : undefined;
  await page.close();
  const checks = ['grouped names','ambiguous and disabled controls','sensitive data','overlay','row reuse','old generation','replacement','scope expansion and expiry','non-modal dialog','aria modal isolation','modal priority','stable ordinal across focus'];
  console.log(JSON.stringify({browser:ctx.browser()?.version(),viewport:[1200,850],checks,safety,risks,results},null,2));
  if (actions) expect(results.filter(row=>'passed' in row && !row.passed)).toEqual([]);
  for (const row of results) {
    expect(row.bytes).toBeLessThanOrEqual(6144);
    expect(row.count).toBeLessThanOrEqual(40);
    expect(row.status,row.name).toBe(row.name==='same-frame'?'excluded':'ok');
  }
} finally { await ctx.close(); await rm(dir,{recursive:true,force:true}); }
