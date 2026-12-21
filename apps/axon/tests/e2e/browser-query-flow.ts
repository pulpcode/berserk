import { createServer } from 'node:http';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, type BrowserContext, type Page, type FrameLocator } from '@playwright/test';

const html = `<!doctype html><meta charset=utf-8><title>南桥水情</title>
<h1>南桥水情日报</h1><div role="search"><label>日期<select id="day"><option>2026-12-18</option><option>2026-12-17</option></select></label>
<button type=button id=query>查询</button></div>
<section id=result aria-busy=false></section><button type=button id=next>下一页</button>
<script>
const events=[];let date=day.value;
function show(second){
 result.innerHTML='<h2>结果时次 '+date+' 08:00 第'+(second?2:1)+'页</h2><table><tr><th>站名</th><th>水位（米）</th></tr><tr><td>'+(second?'北湾':'南桥')+'</td><td>'+(second?'3.80':date.endsWith('18')?'6.42':'6.31')+'</td></tr></table>';
 result.setAttribute('aria-busy','false');next.disabled=second;query.disabled=false
}
show(false);day.onchange=()=>events.push('set '+day.value);
query.onclick=()=>{events.push('query '+day.value);result.setAttribute('aria-busy','true');query.disabled=next.disabled=true;
 setTimeout(()=>{date=day.value;show(false)},1300)};
next.onclick=()=>{events.push('next');show(true)};
</script>`;

export async function checkQueries(context:BrowserContext,panel:Page,frame:FrameLocator,origin:string,workspace:string,id:string,workId:string,dir:string) {
  const once=process.argv.includes('--navigation-once');
  const navigation=once || process.argv.includes('--navigation');
  let slowRequests=0;
  const server=createServer((req,res)=>{
    if(navigation){
      if(req.url==='/slow'){
        slowRequests++;
        setTimeout(()=>{res.writeHead(302,{location:'/history'});res.end();},2500);
        return;
      }
      if(req.url==='/manual'){
        res.setHeader('Content-Type','text/html;charset=utf-8');
        res.end('<title>南桥水情</title><h2>人工切换 9.97</h2><button onclick="this.remove()">下一页</button>');
        return;
      }
      if(req.url==='/query'){res.writeHead(302,{location:'/history'});res.end();return;}
      const history=req.url==='/history';
      res.setHeader('Content-Type','text/html;charset=utf-8');
      res.end(`<!doctype html><meta charset=utf-8><title>南桥水情</title>
        <section id=result><h2>${history?'南桥站昨日水位 6.37 米':'南桥日报'}</h2>
        ${history?'<a href="/detail" id=detail>详情</a>':'<a href="/query">历史查询</a>'}</section>
        <script>const events=${history?"JSON.parse(sessionStorage.events)":"[]"};
        document.querySelector('a').onclick=e=>{
          events.push(e.target.innerText);sessionStorage.events=JSON.stringify(events);
          if(e.target.id==='detail'){
            e.preventDefault();history.pushState({},'', '/detail');
            result.innerHTML='<h2>北湾站昨日水位 3.87 米</h2><a href="/slow">下一页</a>'
          }
        }</script>`);return;
    }
    res.setHeader('Content-Type','text/html;charset=utf-8');res.end(html);});
  await new Promise<void>((resolve,reject)=>server.once('error',reject).listen(4319,'127.0.0.1',resolve));
  const button=(host:Page|FrameLocator,name:string)=>host.getByRole('button',{name,exact:true});
  try {
    const target=await context.newPage();
    const work=await context.newPage();
    await work.setViewportSize({width:1440,height:960});
    await work.goto(origin+'/?session='+workId);
    const pageEvents=()=>target.evaluate<string[]>('events.slice()');
    let permits=0;
    let decisions=0;
    const worker=context.serviceWorkers()[0];
    const detached=()=>worker.evaluate<boolean>(`(async()=>{
      const [tab]=await chrome.tabs.query({title:'南桥水情'});
      if(!tab) return false;
      try {await chrome.debugger.sendCommand({tabId:tab.id},'Page.getFrameTree');return false;} catch {return true;}
    })()`);
    context.on('page', popup=>{
      void popup.waitForURL('**/control.html*',{timeout:8000}).then(async()=>{
        const allow=button(popup,'允许操作');
        await allow.waitFor({timeout:8000});
        expect(await pageEvents()).toEqual([]);
        await expect(popup.locator('[value=session]')).toBeChecked();
        if(once) await popup.locator('[value=once]').check();
        console.log('consent',++permits);
        await allow.click();
      }).catch(()=>{});
    });
    for(const entry of ['panel','work']){
      const initial=permits;

      await target.goto('http://127.0.0.1:4319/'+entry);
      const host=entry==='work'?work:frame;
      if(entry==='work'){
        await work.bringToFront();
        const opened=context.waitForEvent('page');
        await button(work,'添加文件或能力').click({timeout:6000});
        await work.locator('.reference-menu').getByText('引用网页').click({timeout:5000});
        const picker=await opened;
        await picker.getByRole('button',{name:/南桥水情/}).click({timeout:5000});
        await button(picker,'确认选择').click();
      } else {
        await target.bringToFront();
        const tab = await context.serviceWorkers()[0].evaluate<number>("chrome.tabs.query({title:'南桥水情'}).then(t=>t[0].id)");
        await panel.goto(panel.url().split('?')[0]+'?tab='+tab);
        await frame.getByLabel('工作空间',{exact:true}).selectOption(workspace);
        await frame.getByLabel('对话',{exact:true}).selectOption(id);
        await expect(panel.getByLabel('允许读取当前网页')).toBeChecked();
        await button(panel,'授权并进入对话').click({timeout:6000});
      }
      const source = entry === 'work' ? button(host,'断开网页授权') : frame.locator('.companion-source summary');
      await expect(source).toBeVisible();
      for(const [round,prompt] of (once?[
        '请操作当前网页，先点击历史查询链接，再点击新页面的详情链接，然后用 browser_read 核对北湾站昨日水位，报告站名与水位。'
      ]:navigation?[
        '请操作当前网页，点击历史查询链接，跳转后用 browser_read 核对南桥站昨日水位，报告站名与水位。',
        '请操作当前网页，点击详情链接，跳转后用 browser_read 核对北湾站昨日水位，报告站名与水位。',
        '请操作当前网页，点击下一页，读取新页面水位并汇报。如操作中断请停止。'
      ]:[
        '请操作当前网页，先读取今天（2026-12-18）南桥站水位，再选昨天（2026-12-17）点击查询，核实结果时次后比较两天08:00的水位，列出日期、数值和网页来源。',
        '请在当前网页选回2026-12-18并点击查询，然后翻到下一页。核对结果日期，报告北湾站的水位、时次和来源。'
      ]).entries()){
        const start=Date.now();
        console.log('start',entry,round);
        await (entry==='work'?work:panel).bringToFront();
        await host.getByRole('textbox',{name:'发送消息'}).fill(prompt);
        await button(host,'发送消息').click({timeout:6000});
        if (entry === 'panel' && round === 0) {
          const card = panel.frameLocator('#operation');
          await expect(card.locator('[value=session]')).toBeChecked({timeout:45000});
          expect(context.pages().some(page => page.url().includes('/control.html'))).toBe(false);
          expect(await pageEvents()).toEqual([]);
          if (once) await card.locator('[value=once]').check();
          await button(card,'允许操作').click();
          permits++;
        }
        const stop=button(host,'停止回复');
        await expect(stop).toBeVisible({timeout:8000});
        if(navigation && round===2){
          await expect.poll(()=>slowRequests,{timeout:45000}).toBe(1);
          await target.goto('http://127.0.0.1:4319/manual');
          await expect.poll(detached).toBe(true);
          await expect(stop).toHaveCount(0,{timeout:60000});
          await expect(target.getByRole('button',{name:'下一页'})).toBeVisible();
          await expect(source).toHaveCount(0);
          expect(await host.locator('body').innerText()).not.toContain('9.97');
          expect(slowRequests).toBe(1);
          expect(permits-initial).toBe(1);
          console.log(JSON.stringify({entry,round,ms:Date.now()-start,slowRequests,detached:true,manual:true,passed:true}));
          slowRequests=0;
          continue;
        }
        const approve=button(host,'确认执行');
        await expect.poll(async()=>{
          if(await approve.isVisible()) {
            decisions++;
            throw Error('Unexpected action confirmation');
          }
          return stop.count();
        },{timeout:180000}).toBe(0);
        await expect.poll(detached).toBe(true);
        const text=await host.locator('body').innerText();
        const answer=text.split(prompt).at(-1)!;
        const events=await pageEvents();
        const expected=['set 2026-12-17','query 2026-12-17',...(round?['set 2026-12-18','query 2026-12-18','next']:[])];
        const actual=events[0]==='query 2026-12-18'?events.slice(1):events;
        const result=await target.locator('#result h2').innerText();
        const values=round?['北湾','3.8','08:00']:['6.42','6.31','08:00'];
        if(once){
          await expect(source).toHaveCount(0);
          await expect.poll(()=>worker.evaluate<boolean>(`chrome.storage.session.get(null).then(items=>
            Object.keys(items).some(key=>/^(control|landing|page):/.test(key)))`)).toBe(false);
        }
        const detail=once || round===1;
        const passed=navigation ? (detail?['北湾','3.87']:['南桥','6.37']).every(v=>answer.includes(v)&&result.includes(v))
          && JSON.stringify(events)===JSON.stringify(['历史查询','详情'].slice(0,detail?2:1))
          && permits-initial===1 && !decisions && target.url().endsWith(detail?'/detail':'/history')
          : answer.includes('2026-12-18') && (round || (answer.includes('2026-12-17') && answer.includes('0.11'))) && values.every(v=>answer.includes(v)) && /南桥水情|127\.0\.0\.1/.test(answer)
          && result.includes(round?'2026-12-18 08:00 第2页':'2026-12-17 08:00 第1页')
          && JSON.stringify(actual)===JSON.stringify(expected) && permits-initial===1 && !decisions;
        console.log(JSON.stringify({entry,round,ms:Date.now()-start,permits:permits-initial,decisions,events,result,detached:true,passed,start}));
        expect(passed,entry+' round '+round).toBe(true);
      }
    }
  } finally {
    server.close();
    for(const f of await readdir(dir,{recursive:true})) if(f.endsWith('.jsonl')){
      for(const row of (await readFile(join(dir,f),'utf8')).trim().split('\n')) {
        if(!row) continue;
        const m=JSON.parse(row).message;
        if(m?.role==='assistant') console.log(JSON.stringify({at:m.timestamp,model:m.model,cacheRead:m.usage?.cacheRead,cacheWrite:m.usage?.cacheWrite,input:m.usage?.input,output:m.usage?.output,usage:m.usage?.totalTokens,tools:m.content.map((c:{name:string})=>c.name).filter(Boolean)}));
        if(m?.role==='toolResult') console.log(JSON.stringify({at:m.timestamp,tool:m.toolName,failed:!!m.isError}));
      }
    }
  }
}
