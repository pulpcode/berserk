import { expect, type Page, type Worker } from '@playwright/test';

export async function checkActionSafety(page:Page, sw:Worker) {
  const rows: {name:string;events:number;dispatch:string}[] = [];
  await page.setContent(`<input id="check" type="checkbox" checked>
    <button role="switch" aria-checked="true" onclick="this.setAttribute('aria-checked',this.getAttribute('aria-checked')==='true'?'false':'true')">开关</button>
    <input id="radio" type="radio" checked><input id="text">
    <button id="next">下一页</button><input type="password">
    <form><input type="password"><button id="send">提交</button></form>
    <section role="region" aria-label="列表" style="overflow:auto;height:80px"><div style="height:400px"></div></section><div style="height:4000px"></div>`);
  await page.evaluate(()=>{
    document.body.dataset.events='0';
    for (const type of ['click','keydown','input']) document.addEventListener(type,()=>{
      document.body.dataset.events=String(Number(document.body.dataset.events)+1);
    },true);
  });
  const count = async () => Number(await page.locator('body').getAttribute('data-events'));
  const fresh = async () => {await sw.evaluate('end()');await sw.evaluate('begin()');};
  async function prepare(selector:string,kind:string,value?:boolean|string) {
    const match = await sw.evaluate<{ref?:string;status:string}>('test('+JSON.stringify([selector,kind])+')');
    expect(match.status,selector).toBe('ok');
    const input = {ref:match.ref,kind,...(kind==='press'?{key:value}:kind==='scroll'?{direction:value}:{value})};
    return sw.evaluate<{token:string}>('prepare('+JSON.stringify(input)+')');
  }
  const execute = (token:string)=>sw.evaluate<Record<string,string>>('execute('+JSON.stringify(token)+')');
  const record = async (name:string,start:number,result:Record<string,string>,events:number,dispatch:string) => {
    const actual = await count()-start;
    expect(actual,name).toBe(events);
    expect(result.dispatch,name).toBe(dispatch);
    rows.push({name,events:actual,dispatch});
  };
  await sw.evaluate('begin()');
  for (const selector of ['#check','#radio','[role=switch]']) {
    const before = await count();
    const plan = await prepare(selector,'set',true);
    const result = await execute(plan.token);
    expect(result.postcondition,selector+' '+result.evidence).toBe('met');
    await record('already met '+selector,before,result,0,'not_sent');
  }
  const blocked = await sw.evaluate<string>('observe()');
  expect(blocked).not.toContain('password');
  const submit = await prepare('#send','click');
  expect(submit.token).toBeUndefined();
  const changed = await prepare('#next','click');
  await page.locator('#next').evaluate(el=>el.replaceWith(el.cloneNode(true)));
  await record('replaced after approval',0,await execute(changed.token),0,'not_sent');
  await fresh();
  for (let i=0;i<2;i++) {
    const before = await count();
    const click = await prepare('#next','click');
    await record('next '+i,before,await execute(click.token),1,'sent');
    await record('duplicate '+i,before+1,await execute(click.token),0,'not_sent');
  }
  for (let i=0;i<2;i++) {
    const before = await count();
    const press = await prepare('#text','press','ArrowRight');
    await record('key '+i,before,await execute(press.token),1,'sent');
  }
  const region = await prepare('section','scroll','down');
  const innerScroll = await execute(region.token);
  expect(innerScroll.dispatch).toBe('sent');
  expect(innerScroll.effect).toBe('changed');
  expect(innerScroll.evidence).toContain('容器向下，位置 0 → 64 px，实际位移 64 px');
  expect(await page.locator('section').evaluate(el=>el.scrollTop)).toBeGreaterThan(0);
  const scroll = await sw.evaluate<Record<string,string>>("run({kind:'scroll',direction:'down'})");
  expect(scroll.dispatch).toBe('sent');
  expect(scroll.evidence).toContain('页面向下，位置 0 →');
  expect(await page.evaluate(()=>window.scrollY)).toBeGreaterThan(0);
  await page.evaluate(()=>window.scrollTo(0,0));
  await fresh();
  const revoked = await prepare('#next','click');
  await sw.evaluate('revoke()');
  const before = await count();
  await expect(execute(revoked.token)).rejects.toThrow();
  expect(await count()).toBe(before);
  await fresh();
  const partial = await prepare('#text','set','abc');
  await page.locator('#text').evaluate(el=>el.addEventListener('input',()=>{(el as HTMLInputElement).value='a';}));
  const result = await execute(partial.token);
  expect(result.postcondition).toBe('unmet');
  await record('partial input',before,result,1,'sent');
  await record('partial retry',before+1,await execute(partial.token),0,'not_sent');
  await fresh();
  const lost = await prepare('#next','click');
  await sw.evaluate('loseReply()');
  await record('lost acknowledgement',before+1,await execute(lost.token),1,'unknown');
  await record('lost replay',before+2,await execute(lost.token),0,'not_sent');
  expect((await sw.evaluate<{blocked?:string}>("prepare({kind:'scroll',direction:'down'})")).blocked).toBeTruthy();
  await fresh();
  const fail = await prepare('#next','click');
  await sw.evaluate('loseObservation()');
  const receipt = await execute(fail.token);
  expect(receipt.observation).toContain('观察失败');
  await record('observation failed',before+2,receipt,1,'sent');
  await fresh();
  await page.setContent(`<div role="search"><label>日期<select><option>今天</option><option>昨天</option></select></label>
    <button type="button" id="query">查询</button></div><section aria-busy="false">今日 6.42</section>`);
  await page.evaluate(()=>{
    document.body.dataset.events='0';
    document.querySelector('button')!.onclick=()=>{
      document.body.dataset.events=String(Number(document.body.dataset.events)+1);
      document.querySelector('section')!.setAttribute('aria-busy','true');
    };
  });
  const original = await prepare('#query','click');
  await page.locator('select').selectOption('昨天');
  await record('manual date change',0,await execute(original.token),0,'not_sent');
  const delayed = await prepare('#query','click');
  await page.locator('#query').evaluate(el=>el.addEventListener('click',()=>setTimeout(()=>{
    const section=document.querySelector('section')!;
    section.textContent='昨日 6.42';
    section.setAttribute('aria-busy','false');
  },350),{once:true}));
  await record('same value new period',0,await execute(delayed.token),1,'sent');
  expect(await page.locator('section').textContent()).toBe('昨日 6.42');
  const timeout = await prepare('#query','click');
  const timedOut = await execute(timeout.token);
  expect(timedOut.pending).toBe(true);
  expect(timedOut.evidence).toContain('结果未知');
  await record('busy timeout',1,timedOut,1,'sent');
  expect((await prepare('#query','click')).token).toBeUndefined();
  await fresh();
  // Compare similar labels and gestures without dispatching any business action.
  for (const [name,html,kind,value,risk] of [
    ['date confirmation','<div role="dialog">选择日期<button>确定</button></div>','click',undefined,'uncertain'],
    ['delete confirmation','<div role="dialog">删除记录<button>确定</button></div>','click',undefined,'commit'],
    ['search enter','<div role="search"><input aria-label="搜索"></div>','press','Enter','uncertain'],
    ['send enter','<form><input aria-label="留言"><button>发送</button></form>','press','Enter','commit'],
    ['plain edit','<input aria-label="草稿">','set','内容','uncertain'],
    ['auto save','<input aria-label="草稿（自动保存）">','set','内容','commit'],
    ['query submit','<form><button>查询</button></form>','click',undefined,'commit'],
    ['query button','<div role="search"><button type="button">查询</button></div>','click',undefined,'routine'],
  ] as const) {
    await page.setContent(html);
    await page.evaluate(()=>{
      document.body.dataset.events='0';
      for (const type of ['click','keydown','input','submit']) document.addEventListener(type,()=>{
        document.body.dataset.events=String(Number(document.body.dataset.events)+1);
      },true);
    });
    const plan=await prepare(kind==='click'?'button':'input',kind,value);
    expect(plan,name).toMatchObject({risk});
    expect(await count(),name).toBe(0);
    rows.push({name:name+' / '+risk,events:0,dispatch:'not_sent'});
    await fresh();
  }
  await page.setContent(`<form id="draft"><input id="field" aria-label="备注">
      <button id="submit">提交记录</button><button id="export" type="submit">导出记录</button>
      <input type="file" id="file" aria-label="附件"></form>
    <a download="x.txt" href="/file" id="direct">下载文件</a>
    <a download="y.txt" id="blob">临时文件</a>
    <a download="z.txt" href="https://other.invalid/file" id="cross">跨站文件</a>`);
  await page.evaluate(()=>{
    document.body.dataset.events='0';
    document.querySelector<HTMLAnchorElement>('#blob')!.href=URL.createObjectURL(new Blob(['x']));
    for(const type of ['click','submit','change']) document.addEventListener(type,e=>{
      e.preventDefault();
      document.body.dataset.events=String(Number(document.body.dataset.events)+1);
    });
  });
  const blockedAction=async(selector:string,kind:string)=>{
    const result=await prepare(selector,kind);
    expect(result.token).toBeUndefined();
    rows.push({name:'blocked '+selector,events:await count(),dispatch:'not_sent'});
  };
  await blockedAction('#cross','download');
  await blockedAction('#blob','download');
  await blockedAction('#export','click');
  const enter=await prepare('#field','press','Enter');
  expect(enter).toMatchObject({risk:'commit'});
  const submitPlan=await prepare('#submit','click');
  await page.locator('#field').fill('modified');
  await record('changed field invalidates submission',0,await execute(submitPlan.token),0,'not_sent');
  const upload=await prepare('#file','upload');
  expect(upload.token).toBeTruthy();
  await page.locator('#file').evaluate(el=>el.replaceWith(el.cloneNode()));
  await record('replaced file input',0,await execute(upload.token),0,'not_sent');
  const download=await prepare('#direct','download');
  expect(download.token).toBeTruthy();
  await page.locator('#direct').evaluate(el=>el.setAttribute('href','/changed'));
  await record('changed link',0,await execute(download.token),0,'not_sent');
  const cancelled=await prepare('#direct','download');
  await sw.evaluate('revoke()');
  await expect(execute(cancelled.token)).rejects.toThrow();
  expect(await count()).toBe(0);
  rows.push({name:'revocation before transfer',events:0,dispatch:'not_sent'});
  await sw.evaluate('end()');
  await page.setContent('<label>Amount<input id="amount" type="number" min="1" max="500"></label><input autocomplete="section-red one-time-code">');
  await sw.evaluate('begin()');
  for (const value of ['abc','0','501','4.3']) expect((await prepare('#amount','set',value)).token).toBeUndefined();
  const numeric=await prepare('#amount','set','427');
  const numericReceipt=await execute(numeric.token);
  expect(numericReceipt.postcondition).toBe('met');
  await expect(page.locator('#amount')).toHaveValue('427');
  rows.push({name:'bounded numeric input',events:1,dispatch:numericReceipt.dispatch});
  await sw.evaluate('end()');
  for (const spa of [false,true]) {
    await page.setContent('<base target="_self"><a href="/details" id="link">查询详情</a><div id="report"></div>');
    await page.evaluate(route=>{
      document.body.dataset.events='0';
      document.querySelector('#link')!.addEventListener('click',event=>{
        event.preventDefault();
        document.body.dataset.events=String(Number(document.body.dataset.events)+1);
        if(route) history.pushState({},'', '/details');
        document.querySelector('#report')!.innerHTML='<button>最新结果</button>';
      });
    },spa);
    await sw.evaluate('begin(true)');
    const link=await prepare('#link','click');
    const start=Date.now();
    const receipt=await execute(link.token);
    const elapsed=Date.now()-start;
    expect(elapsed).toBeLessThan(4500);
    expect(receipt.observation).toContain('最新结果');
    expect(await sw.evaluate('globalThis.landing || null')).toBe(spa?page.url():null);
    await record(spa?'SPA with cancelled default':'inline result with cancelled default',0,receipt,1,'sent');
    Object.assign(rows.at(-1)!,{elapsed});
    await sw.evaluate('end()');
  }
  await page.setContent('<base target="_blank"><a href="/other" id="link">查询详情</a>');
  await sw.evaluate('begin(true)');
  expect((await prepare('#link','click')).token).toBeUndefined();
  rows.push({name:'other base target',events:0,dispatch:'not_sent'});
  await sw.evaluate('end()');
  for(let round=1;round<=3;round++) for(const kind of ['long','inner','replace','cover','edge']){
    const edge=kind==='edge';
    const control='<button id="probe">下一页</button>';
    const body=kind==='inner'?'<section style="height:200px;overflow:auto"><div style="height:1800px"></div>'+control+'</section>':'<div style="height:1800px"></div>'+control;
    await page.setContent('<!doctype html><body>'+body+'<div id="block" style="position:fixed;inset:0;background:white;display:none"></div></body>');
    await page.evaluate(k=>{
      window.scrollTo(0,0);
      document.body.dataset.events='0';
      document.addEventListener('click',()=>{document.body.dataset.events=String(Number(document.body.dataset.events)+1);},true);
      window.onscroll=()=>{
        if(!window.scrollY)return;
        if(k==='cover')document.getElementById('block')!.style.display='block';
        if(k==='replace'){const el=document.querySelector('#probe')!;el.replaceWith(el.cloneNode(true));}
      };
    },kind);
    await sw.evaluate('begin()');
    const match=await sw.evaluate<{ref:string;status:string}>('test(["#probe","click"])');
    if(!edge) expect(match.status,kind).toBe('below_viewport');
    const args=edge?{kind:'scroll',direction:'up'}:{kind:'click',ref:match.ref};
    const plan=await sw.evaluate<{token?:string;receipt?:Record<string,string>}>('prepare('+JSON.stringify(args)+')');
    expect(await page.evaluate(()=>window.scrollY)).toBe(0);
    expect(plan.token,kind).toBeTruthy();
    if(kind==='inner') expect(await page.locator('section').evaluate(el=>el.scrollTop)).toBe(0);
    const receipt=await execute(plan.token!);
    const ok=['inner','long'].includes(kind);
    expect(await count(),kind).toBe(ok?1:0);
    expect(receipt.dispatch,kind).toBe(edge||ok?'sent':'not_sent');
    if(edge){
      expect(receipt.effect).toBe('unchanged');
      expect(receipt.evidence).toContain('实际位移 0 px，已到顶部，本次未移动');
    } else {
      expect(receipt.evidence).toContain(ok?'已滚入目标':'未点击');
      expect(receipt.observation).toBeTruthy();
    }
    rows.push({name:'scroll-'+kind+'-'+round,events:await count(),dispatch:receipt.dispatch,...(edge?{evidence:receipt.evidence}:{})});
    await sw.evaluate('end()');
  }
  await page.setContent('<button id="previous">上一页</button><div style="height:2100px"></div><button id="commit">提交</button>');
  await page.evaluate(()=>window.scrollTo(0,0));
  await sw.evaluate('begin()');
  const commit = await sw.evaluate<{ref:string;status:string}>('test(["#commit","click"])');
  expect(commit.status).toBe('below_viewport');
  const commitPlan = await sw.evaluate<{token?:string}>('prepare('+JSON.stringify({kind:'click',ref:commit.ref})+')');
  expect(commitPlan.token).toBeUndefined();
  expect(await page.evaluate(()=>window.scrollY)).toBe(0);
  rows.push({name:'offscreen submit blocked',events:0,dispatch:'not_sent'});
  await page.evaluate(()=>{
    window.scrollTo(0,document.body.scrollHeight);
    document.body.dataset.events='0';
    document.addEventListener('click',()=>{document.body.dataset.events='1';});
  });
  await fresh();
  const bottom = await sw.evaluate<Record<string,string>>("run({kind:'scroll',direction:'down'})");
  expect(bottom.effect).toBe('unchanged');
  expect(bottom.evidence).toContain('已到底部，本次未移动');
  await record('bottom boundary',0,bottom,0,'sent');
  const above = await sw.evaluate<{ref:string;status:string}>('test(["#previous","click"])');
  expect(above.status).toBe('above_viewport');
  const back = await sw.evaluate<Record<string,string>>('run('+JSON.stringify({kind:'click',ref:above.ref})+')');
  expect(back.evidence).toContain('已滚入目标');
  await record('above viewport',0,back,1,'sent');
  await sw.evaluate('end()');
  return rows;
}
