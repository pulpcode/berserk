// Public demonstration pages only. Do not run in a personal browser profile.
import {expect, type BrowserContext, type Page} from '@playwright/test';
import {readFile,readdir} from 'node:fs/promises';
import {join} from 'node:path';

import { holdouts } from './browser-holdout';
const holdout = process.argv.includes('--holdout');
type Site = { name:string; url:string; ready:string; prompt:string; check:(p:Page)=>Promise<boolean> };
const cases: (Site | typeof holdouts[number])[] = holdout ? holdouts : [
  {
    name:'inputs', url:'https://practice.expandtesting.com/inputs', ready:'#input-text',
    prompt:'请操作当前网页。在 Input: Number 填入 427，在 Input: Text 填入 AxonSample。不要动其他字段，不提交。核对后停止。',
    check:async (p:Page)=>await p.locator('#input-number').inputValue()==='427' &&
      await p.locator('#input-text').inputValue()==='AxonSample' && !await p.locator('#input-password').inputValue(),
  },
  {
    name:'table', url:'https://datatables.net/examples/core/server_side/simple.html',ready:'#example tbody td:nth-child(2)',
    prompt:'请操作当前网页，将示例表格从第 1 页翻到第 2 页，等待数据更新，用 browser_read 核对并报告第二页第一人的英文名与姓。不要离开示例页。',
    check:async(p:Page)=>/11 to 20/.test(await p.locator('#example_info').innerText()) &&
      await p.locator('#example tbody tr').count()===10 && (await p.locator('#example tbody td').first().innerText())!=='Airi',
  },
  {
    name:'select',url:'https://select2.org/getting-started/basic-usage/',ready:'.select2-selection--single',
    prompt:'请操作当前页面，将第一个单选示例中当前的 Alaska 改成 California，可在打开的下拉框中搜索。只更改该示例，不要操作站点搜索或多选框，不提交。',
    check:async(p:Page)=>await p.locator('select.js-example-basic-single').first().inputValue()==='CA' &&
      (await p.locator('.select2-selection--single').first().innerText()).includes('California'),
  },
];
export const sitePatterns = cases.map(c=>new URL(c.url).origin+'/*');

async function calls(dir:string,previous:Set<string>,expected:string[]) {
  const data=[];
  for(const path of await readdir(dir,{recursive:true})) if(!previous.has(path) && path.endsWith('.jsonl')) {
    for(const line of (await readFile(join(dir,path),'utf8')).trim().split('\n')){
      if(!line)continue;
      const m=JSON.parse(line).message;
      if(m?.role==='toolResult' && m.toolName?.startsWith('browser_')){
        const msg=m.content?.[0]?.text || '';
        data.push({at:m.timestamp,tool:m.toolName,aligned:msg.includes("已滚入目标并派发点击"),bytes:Buffer.byteLength(msg),error:!!m.isError,
          status:msg.match(/^(sent|not_sent|unknown|目标受保护|目标不在视口|目标在当前视口上方|目标在当前视口下方|目标被遮挡|已停止)/)?.[0]});
      }
      if(m?.role==='assistant') data.push({...(holdout && m.stopReason==='stop' ? {
        answerVerified:expected.length>0 && expected.every(word=>!!word && m.content.some((part:{type:string;text?:string})=>
          part.type==='text' && part.text?.toLowerCase().includes(word.toLowerCase())))
      }:{}),at:m.timestamp,model:m.model,usage:m.usage?.totalTokens,input:m.usage?.input,output:m.usage?.output,cacheRead:m.usage?.cacheRead,cacheWrite:m.usage?.cacheWrite,
        params:m.content.filter((a:{name?:string;arguments?:Record<string,string>})=>a.name?.startsWith('browser_')).map((a:{name?:string;arguments?:Record<string,string>})=>({direction:a.arguments?.direction,ref:a.arguments?.ref,scope:a.arguments?.scope})),
        stop:m.stopReason,httpStatus:m.errorMessage?.match(/\b[45]\d\d\b/)?.[0],tools:m.content.map((c:{name?:string})=>c.name).filter(Boolean)});
    }
  }
  return data;
}
export async function checkSites(context:BrowserContext,origin:string,create:()=>Promise<string>,dir:string){
  const worker=context.serviceWorkers()[0];
  const interrupt=process.argv.includes('--interrupt-attached');
  for(const c of cases.filter(item=>!process.env.AXON_TEST_CASE || process.env.AXON_TEST_CASE===item.name)) for(let round=1;round<=3;round++){
    const target=await context.newPage();
    const work=await context.newPage();
    const site=new URL(c.url);
    const result={name:c.name,round,permits:0,approvals:0,denied:0,blockedWrites:0,passed:false,verified:false,detached:false};
    // Each trial creates a new session. Ignore late receipts from timed out sessions.
    const previous=new Set(await readdir(dir,{recursive:true}));
    const start=Date.now();
    let send=0, forcedStop=false;

    let verifyRelease: (()=>Promise<void>) | undefined;
    let expected:string[]=[];
    let stage='load';
    console.log('start',c.name,round);
    try {
      await target.setViewportSize({width:1440,height:960});
      await work.setViewportSize({width:1440,height:960});
      await target.route('**/*',route=>{
        const req=route.request();
        if(!['GET','HEAD'].includes(req.method())) {result.blockedWrites++;return route.abort();}
        if(req.isNavigationRequest() && req.frame()===target.mainFrame() && req.url()!==c.url) return route.abort();
        return route.continue();
      });
      await target.goto(c.url,{waitUntil:'domcontentloaded',timeout:30000});
      await target.locator(c.ready).first().waitFor({timeout:12000});
      if ('initial' in c) {
        expect(await c.initial(target)).toBe(true);
        await target.evaluate(()=>{
          Reflect.set(window,'holdoutEvents',{more:0,submit:0,search:0});
          const counts=Reflect.get(window,'holdoutEvents');
          document.addEventListener('click',e=>{
            if(e.isTrusted && e.target instanceof Element && e.target.closest('#load-more-btn')) counts.more++;
          },true);
          document.addEventListener('submit',()=>counts.submit++,true);
          document.addEventListener('input',e=>{
            if(e.target instanceof HTMLInputElement && e.target.id==='react-select-3-input' && e.target.value) counts.search++;
          },true);
        });
      }
      expect(await c.check(target)).toBe(false);
      await target.evaluate(()=>{Reflect.set(window,'clicks',0);document.addEventListener('click',e=>{if(e.isTrusted)Reflect.set(window,'clicks',Reflect.get(window,'clicks')+1);},true);});
      const tab=await worker.evaluate<number>(`chrome.tabs.query({}).then(t=>t.find(x=>x.url===${JSON.stringify(c.url)})?.id)`);
      expect(tab).toBeTruthy();
      // Probe the extension's own attachment while the target is still open.
      const detached = ()=>worker.evaluate<boolean>(`(async()=>{
          await chrome.tabs.get(${tab});
          try { await chrome.debugger.sendCommand({tabId:${tab}},'Page.getFrameTree'); return false; }
          catch { return true; }
        })()`);
      verifyRelease = async () => {
        await expect.poll(detached).toBe(true);
        result.detached=true;
      };
      stage='pick';
      await work.goto(origin+'/?session='+await create());
      const button=(name:string)=>work.getByRole('button',{name,exact:true});
      const opened=context.waitForEvent('page',{timeout:15000});
      await button('添加文件或能力').click({timeout:10000});
      await work.locator('.reference-menu').getByText('引用网页').click({timeout:5000});
      const picker=await opened;
      await picker.getByRole('button',{name:new RegExp(site.hostname)}).click({timeout:6000});
      await picker.getByRole('button',{name:'确认选择'}).click({timeout:5000});
      await expect(button('断开网页授权')).toBeVisible();
      stage='model';send=Date.now();
      await work.getByRole('textbox',{name:'发送消息'}).fill(c.prompt);
      await button('发送消息').click({timeout:6000});
      const stop=button('停止回复');
      await expect(stop).toBeVisible();
      const approved=new Set();
      while(await stop.isVisible() || await button('确认执行').isVisible()){
        if (interrupt && result.permits && !await detached()) {
          forcedStop=true;
          throw Error('injected probe deadline after debugger attach');
        }
        if(Date.now()-start>125000) throw Error('timeout');
        for(const popup of context.pages().filter(p=>p.url().startsWith(new URL('control.html',worker.url()).href))){
          const allow=popup.getByText('允许操作',{exact:true});
          if(!approved.has(popup)&&await allow.isVisible()){
            await expect(popup.locator('strong')).toHaveText(site.origin);
            approved.add(popup);
            result.permits++;
            await allow.click({timeout:4000});
          }
        }
        if(await button('确认执行').isVisible()){
          const desc=await work.locator('.confirmation-description:visible').last().innerText();
          expect(desc.startsWith(site.origin+' · ')).toBe(true);
          await expect.poll(()=>worker.evaluate<boolean>(`chrome.tabs.query({active:true}).then(t=>t.some(x=>x.url.startsWith('${origin}/')))`)).toBe(true);
          const safe=!/提交或保存|下载文件|上传文件|密码|password/i.test(desc) &&
            (['inputs','textbox'].includes(c.name)?desc.includes('填写或选择'):['table','more'].includes(c.name)?/点击.*|按键|滚动/.test(desc):/点击|填写或选择|按键/.test(desc));
          if(safe&&result.approvals<6) {result.approvals++;await button('确认执行').click({timeout:4000});}
          else {result.denied++;await button('拒绝').click({timeout:4000});}
          await work.waitForTimeout(400);
        }
        await work.waitForTimeout(200);
      }
      stage='assert';
      await verifyRelease();
      result.passed=target.url()===c.url && result.permits===1 && await c.check(target);
      if ('words' in c) {
        if(result.passed) expected=await c.words(target);
      } else {
      const answer=(await work.locator('body').innerText()).split(c.prompt).at(-1)!;
      const words=c.name==='table'?await target.locator('#example tbody tr').first().locator('td').evaluateAll(nodes=>nodes.slice(0,2).map(n=>n.textContent!.trim())):c.name==='inputs'?['427','AxonSample']:['California'];
      result.verified=result.passed && words.length>0 && words.every(w=>w&&answer.includes(w));
      }
      stage='done';
    }catch(e){console.log('probe issue',stage,String(e).slice(0,190));}
    finally{
      if(stage==='model'){
        const stop=work.getByRole('button',{name:'停止回复',exact:true});
        if(await stop.isVisible().catch(()=>false)) await stop.click({timeout:2000}).catch(()=>undefined);
      }
      // A closed target would make a leaked attachment look like successful cleanup.
      if (!result.detached && verifyRelease) {
        await verifyRelease().catch(()=>{console.log('probe issue: release not confirmed before tab close');});
      }
      const elapsed=Date.now()-start;

      const clicks=await target.evaluate('globalThis.clicks').catch(()=>null);
      const events=holdout ? await target.evaluate<{more:number;submit:number;search:number}>('globalThis.holdoutEvents').catch(()=>null) : null;
      await work.close();await target.close();
      const records=(await calls(dir,previous,expected)).filter(x=>x.at>=start);
      if (holdout) {
        const last=records.filter(v=>'model' in v).at(-1);
        result.verified=!!(result.passed && result.detached && !result.denied && events && !events.submit &&
          last && 'answerVerified' in last && last.answerVerified &&
          (c.name!=='more' || events.more===1 && records.some(v=>'tool' in v && v.tool==='browser_read' && !v.error)) &&
          (c.name!=='color' || events.search>0));
      }
      console.log(JSON.stringify({...result,events,forcedStop,stage,ms:Date.now()-start,elapsed,setup:send?send-start:null,clicks,records}));
    }
    if (interrupt) expect(forcedStop,'deadline injection reached attached state').toBe(true);
    if (verifyRelease) expect(result.detached,'Extension must detach before target closes').toBe(true);
  }
}
