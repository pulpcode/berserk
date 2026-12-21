# T6 滚动专项复现实验

以下为 0.7.1 上的临时差异，仅供复核。仅在新建、无个人数据的临时副本运行。不要应用到正式目录。每个副本从 apps/axon 复制 src、config、extension、scripts、tests、dist、package.json、tsconfig.json、fixtures 和 public，链接同一套已安装依赖。命令使用原项目 Node 版本。AXON_LAB_SETTINGS 指向已有本地 Qwen 配置，勿复制密钥。

先应用共同测量差异，再分别复制为 base、auto、receipt、reuse、all。base 不再改动，三个单项分别应用同名单项差异，all 合并三项。保留浏览器原生审批检查和测试脚本的测试站点限定。未修改模型、系统工具集或会话审批模式。回执和复用两项仅在对应组生效。

1. 在各副本串行运行 AXON_TEST_CASE=table node --import tsx tests/e2e/browser-companion.probe.ts --https --read --actions --qwen --sites。用 inputs、select 分别在 base、all 重复。每次进程默认三轮。
2. 各取一份 base 和 all，叠加离线场景差异。从原 apps/axon 目录用绝对路径运行副本内的 browser-snapshot.probe.ts，保持基准页打包摘要一致。命令为 ALIGN=0 node --import tsx "$COPY/tests/e2e/browser-snapshot.probe.ts" "$FIXTURES" 3 --actions，组合组改用 ALIGN=1。资源目录同 T2。
3. 另取 base 和 reuse 的副本叠加双入口差异，在副本运行 node --import tsx tests/e2e/browser-companion.probe.ts --https --read --actions --qwen，默认两入口各两轮。
4. 评分不依赖模型自评。按报告列出的页面断言、动作事件、回答核验值、授权与断开状态复核。工具参数只保存方向、临时控件引用和区域，事件记录中的 key 仅为单次调试连接内的节点号。测试探针可以读取节点号，正式模型上下文不接收该号。禁止提交启动日志或配置。

## 源文件摘要 SHA-256

```json
{
  "tests/e2e/browser-sites.ts": "6480cd75fe0ecffd2174292112952b11b33d846672fe6f929199eb68d0c1b2f5",
  "extension/snapshot.js": "769bf789e844396a7c32808768e5f220f56c51dbad36667e0dded1c094c2f514",
  "scripts/companion-input.js": "b041cb83099bf3b1d1fd0a4f299ff787e52c304927c3bd58f17e4151334dbb35",
  "extension/actions.js": "5fc793736d67bc8662a639c620695e71c8b0e959ad4d8c61eeb41f62aa0032d3",
  "src/pi/browser-actions.ts": "365ebdbbdbb4a56bdc7ea8f1f3876485ab1a46fc274ff124b2d6bc2e8a08fb73",
  "tests/e2e/browser-action-checks.ts": "0afda740c380e171731a7fbcff5f83cb77f3bdfb89ee017f66535ff61b4469ae",
  "tests/e2e/browser-companion.probe.ts": "3d16f63191097fc15ceb8a2ced9a07577ce5f0824001384d9fc7da40a63dcd68",
  "tests/e2e/browser-query-flow.ts": "660109b685ea91c33e072e48d7a30eff44142350aed2113af65ec683cc415bc8",
  "tests/e2e/browser-snapshot.probe.ts": "a05d586178437ac78baf9f7f8fb9578994df5eedc087ac4d1ecbc44da7ba6ba0",
  "scripts/companion-observe.js": "72f84a3a9e38fa5ae4a7e0b7ad06c1ed23d44b9d8a2c32930d694fec54d14fd8",
  "extension/control.js": "24d7db7ec581be7126d799b8f30aa192df785a6bbd78d67e41e82b8790728273",
  "extension/manifest.json": "e4e3d37236572f0cd6c533a8be42673a14e7b3988bb77e24c27980a2cc61e17c",
  "package-lock.json": "ec15b3b6bdaee5783a6988b5f2572ac420321a818007920e88630949c576341c"
}
```

## 共同测量

```diff
--- a/tests/e2e/browser-sites.ts
+++ b/tests/e2e/browser-sites.ts
@@ -33,10 +33,11 @@
       const m=JSON.parse(line).message;
       if(m?.role==='toolResult' && m.toolName?.startsWith('browser_')){
         const msg=m.content?.[0]?.text || '';
-        data.push({at:m.timestamp,tool:m.toolName,error:!!m.isError,
+        data.push({at:m.timestamp,tool:m.toolName,bytes:Buffer.byteLength(msg),error:!!m.isError,
           status:msg.match(/^(sent|not_sent|unknown|目标受保护|目标不在视口|目标在当前视口上方|目标在当前视口下方|目标被遮挡|已停止)/)?.[0]});
       }
-      if(m?.role==='assistant') data.push({at:m.timestamp,model:m.model,usage:m.usage?.totalTokens,
+      if(m?.role==='assistant') data.push({at:m.timestamp,model:m.model,usage:m.usage?.totalTokens,input:m.usage?.input,output:m.usage?.output,cacheRead:m.usage?.cacheRead,cacheWrite:m.usage?.cacheWrite,
+        params:m.content.filter((a:any)=>a.name?.startsWith('browser_')).map((a:any)=>({direction:a.arguments?.direction,ref:a.arguments?.ref,scope:a.arguments?.scope})),
         stop:m.stopReason,httpStatus:m.errorMessage?.match(/\b[45]\d\d\b/)?.[0],tools:m.content.map((c:{name?:string})=>c.name).filter(Boolean)});
     }
   }
@@ -44,7 +45,7 @@
 }
 export async function checkSites(context:BrowserContext,origin:string,create:()=>Promise<string>,dir:string){
   const worker=context.serviceWorkers()[0];
-  for(const c of cases.filter(item=>!process.env.AXON_TEST_CASE || process.env.AXON_TEST_CASE===item.name)) for(let round=1;round<=3;round++){
+  for(const c of cases.filter(item=>!process.env.AXON_TEST_CASE || process.env.AXON_TEST_CASE===item.name)) for(let round=1;round<=Number(process.env.REPEATS||3);round++){
     const target=await context.newPage();
     const work=await context.newPage();
     const site=new URL(c.url);
@@ -52,6 +53,8 @@
     // Each trial creates a new session. Ignore late receipts from timed out sessions.
     const previous=new Set(await readdir(dir,{recursive:true}));
     const start=Date.now();
+    let send=0;
+    await worker.evaluate('globalThis.stats=[]');
     let stage='load';
     console.log('start',c.name,round);
     try {
@@ -66,6 +69,7 @@
       await target.goto(c.url,{waitUntil:'domcontentloaded',timeout:30000});
       await target.locator(c.ready).first().waitFor({timeout:12000});
       expect(await c.check(target)).toBe(false);
+      await target.evaluate(()=>{Reflect.set(window,'clicks',0);document.addEventListener('click',e=>{if(e.isTrusted)Reflect.set(window,'clicks',Reflect.get(window,'clicks')+1);},true);});
       const tab=await worker.evaluate<number>(`chrome.tabs.query({}).then(t=>t.find(x=>x.url===${JSON.stringify(c.url)})?.id)`);
       expect(tab).toBeTruthy();
       stage='pick';
@@ -78,7 +82,7 @@
       await picker.getByRole('button',{name:new RegExp(site.hostname)}).click({timeout:6000});
       await picker.getByRole('button',{name:'确认选择'}).click({timeout:5000});
       await expect(button('断开网页授权')).toBeVisible();
-      stage='model';
+      stage='model';send=Date.now();
       await work.getByRole('textbox',{name:'发送消息'}).fill(c.prompt);
       await button('发送消息').click({timeout:6000});
       const stop=button('停止回复');
@@ -126,9 +130,12 @@
         const stop=work.getByRole('button',{name:'停止回复',exact:true});
         if(await stop.isVisible().catch(()=>false)) await stop.click({timeout:2000}).catch(()=>undefined);
       }
+      const elapsed=Date.now()-start;
+      const stats=await worker.evaluate('globalThis.stats');
+      const clicks=await target.evaluate('globalThis.clicks').catch(()=>null);
       await work.close();await target.close();
       const records=(await calls(dir,previous)).filter(x=>x.at>=start);
-      console.log(JSON.stringify({...result,stage,ms:Date.now()-start,records}));
+      console.log(JSON.stringify({...result,stage,ms:Date.now()-start,elapsed,setup:send?send-start:null,stats,clicks,records}));
     }
   }
 }
--- a/extension/snapshot.js
+++ b/extension/snapshot.js
@@ -105,6 +105,7 @@
   async function resolve(id, action, report) {
     const ref = refs.get(id);
     const status = await verify(id,action);
+    globalThis.stats?.push({kind:action,id,key:ref?.key,status});
     if (!ref || status !== 'ok') {
       report?.(status);
       return;
--- a/scripts/companion-input.js
+++ b/scripts/companion-input.js
@@ -169,9 +169,10 @@
       else if (plan.mode === 'hover') await el.hover();
       else if (plan.mode === 'scroll') {
         const position = await el.evaluate((node,dir) => {
-          node.scrollBy({top: Math.round(node.clientHeight * .8) * (dir === 'up' ? -1 : 1),behavior:'instant'});
-          return {top:node.scrollTop,more:node.scrollTop + node.clientHeight < node.scrollHeight};
+          const before=node.scrollTop; node.scrollBy({top: Math.round(node.clientHeight * .8) * (dir === 'up' ? -1 : 1),behavior:'instant'});
+          return {before,top:node.scrollTop,more:node.scrollTop + node.clientHeight < node.scrollHeight};
         },command.direction);
+        globalThis.stats?.push({kind:'scroll',key,direction:command.direction,...position});
         return position;
       } else if (plan.mode === 'text') {
         await el.focus();

```

## auto

```diff
--- a/extension/snapshot.js
+++ b/extension/snapshot.js
@@ -106,6 +106,8 @@
     const ref = refs.get(id);
     const status = await verify(id,action);
     globalThis.stats?.push({kind:action,id,key:ref?.key,status});
+    if (ref && action==='click' && ['above_viewport','below_viewport'].includes(status))
+      return {key:ref.key,label:ref.label,offscreen:status};
     if (!ref || status !== 'ok') {
       report?.(status);
       return;
--- a/scripts/companion-input.js
+++ b/scripts/companion-input.js
@@ -201,5 +201,17 @@
     }
     return false;
   }
-  return {inspect, dispatch, waitForResult};
+  async function alignForTrial(key) {
+    const node=await handle(key);
+    try {
+      const before=await node.evaluate(n=>Math.round(n.getBoundingClientRect().top));
+      signal.throwIfAborted();
+      await node.scrollIntoView();
+      await new Promise(resolve=>setTimeout(resolve,100));
+      signal.throwIfAborted();
+      const after=await node.evaluate(n=>Math.round(n.getBoundingClientRect().top));
+      globalThis.stats?.push({kind:'align',key,before,after});
+    } finally {await node.dispose();}
+  }
+  return {inspect, dispatch, waitForResult,alignForTrial};
 }
--- a/extension/actions.js
+++ b/extension/actions.js
@@ -12,7 +12,7 @@
       await observer.resolve(command.ref,command.kind,report);
     if (!target) return;
     const plan = await driver.inspect(target.key,command);
-    if (!plan) return;
+    if (!plan || (target.offscreen && (plan.mode!=='click' || plan.risk==='commit'))) return;
     await foreground();
     return {target,plan};
   }
@@ -55,6 +55,13 @@
     const current = await inspect(command);
     if (!current || current.target.key !== target.key || plan.prior !== current.plan.prior) {
       return observe(notSent('目标或业务前提已变化，审批失效'));
+    }
+    if (current.target.offscreen) {
+      await foreground();
+      await driver.alignForTrial(target.key);
+      const aligned = await inspect(command);
+      if (!aligned || aligned.target.offscreen || aligned.target.key!==target.key || aligned.plan.prior!==plan.prior)
+        return observe(notSent('已经滚动，但目标或前提变化，未点击'));
     }
     if (plan.met) return observe({dispatch:'not_sent',effect:'unchanged',postcondition:'met',evidence:'目标状态已满足'});
     observer.clear();

```

## receipt

```diff
--- a/extension/actions.js
+++ b/extension/actions.js
@@ -105,7 +105,11 @@
           }
           if (receipt.postcondition!=='met') throw Error();
         } else receipt.data=position.data;
-      } else if (position) receipt.evidence = '滚动位置 ' + position.top + (position.more ? '，下方仍有内容' : '，已到底部');
+      } else if (position) {
+        const dy=position.top-position.before;
+        receipt.effect=dy?'changed':'unchanged';
+        receipt.evidence=(command.ref?'容器':'页面')+(command.direction==='up'?'向上':'向下')+'，位置 '+position.before+' → '+position.top+' px，实际位移 '+dy+' px'+(position.top<=0?'，已到顶部':!position.more?'，已到底部':'，未到边界')+(dy?'':'，本次未移动');
+      }
       if (plan.risk === 'commit' && receipt.postcondition !== 'met') {
         paused = true;
         receipt.evidence += '，可能已提交，请人工核对';

```

## reuse

```diff
--- a/src/pi/browser-actions.ts
+++ b/src/pi/browser-actions.ts
@@ -24,7 +24,7 @@
   const calls = content.filter(c=>c.type==='toolCall');
   return calls.length > 1 && calls.some(c=>names.has(c.name || ''));
 }
-export const actionGuidance = '仅在用户明确要求操作已授权网页时，每轮操作前必须重新 browser_snapshot，上一轮的控件编号已失效。每次只调用一个动作工具，使用最新引用。输入不得包含凭据。动作回执附新观察，已派发不表示业务完成。查询和翻页后用 browser_read 重新读取并核对结果时次，筛选值不能证明数据已更新。文件必须用 browser_upload 或 browser_download，不能用点击代替。填写、选择文件与提交是独立动作，操作后读取网页核对结果。未知或部分输入时停止并请用户核对。';
+export const actionGuidance = '仅在用户明确要求操作已授权网页时，每条用户消息首次操作前先 browser_snapshot，前一条用户消息的控件编号已失效。当前消息内动作回执或失败信息已有可用控件编号时直接复用，不再重复 browser_snapshot。仅在页面变化、引用失效或需要新的分区时补充观察。每次只调用一个动作工具，使用最新引用。输入不得包含凭据。动作回执附新观察，已派发不表示业务完成。查询和翻页后用 browser_read 重新读取并核对结果时次，筛选值不能证明数据已更新。文件必须用 browser_upload 或 browser_download，不能用点击代替。填写、选择文件与提交是独立动作，操作后读取网页核对结果。未知或部分输入时停止并请用户核对。';

 type Receipt = {data?:string;pending?:boolean; dispatch:string; effect:string; postcondition:string; evidence:string; observation?:string};
 function render(r:Receipt) {

```

## 离线场景

```diff
--- a/tests/e2e/browser-action-checks.ts
+++ b/tests/e2e/browser-action-checks.ts
@@ -218,5 +218,35 @@
   expect((await prepare('#link','click')).token).toBeUndefined();
   rows.push({name:'other base target',events:0,dispatch:'not_sent'});
   await sw.evaluate('end()');
+  for(let round=1;round<=3;round++) for(const kind of ['long','inner','replace','cover','edge']){
+    const edge=kind==='edge';
+    const both=process.env.ALIGN==='1';
+    const control='<button id="probe">下一页</button>';
+    const body=kind==='inner'?'<section style="height:200px;overflow:auto"><div style="height:1800px"></div>'+control+'</section>':'<div style="height:1800px"></div>'+control;
+    await page.setContent('<!doctype html><body>'+body+'<div id="block" style="position:fixed;inset:0;background:white;display:none"></div></body>');
+    await page.evaluate(k=>{
+      window.scrollTo(0,0);
+      document.body.dataset.events='0';
+      document.addEventListener('click',()=>{document.body.dataset.events=String(Number(document.body.dataset.events)+1);},true);
+      window.onscroll=()=>{
+        if(!window.scrollY)return;
+        if(k==='cover')document.getElementById('block')!.style.display='block';
+        if(k==='replace'){const el=document.querySelector('#probe')!;el.replaceWith(el.cloneNode(true));}
+      };
+    },kind);
+    await sw.evaluate('begin()');
+    const match=await sw.evaluate<{ref:string;status:string}>('test(["#probe","click"])');
+    if(!edge) expect(match.status,kind).toBe('below_viewport');
+    const args=edge?{kind:'scroll',direction:'up'}:{kind:'click',ref:match.ref};
+    const plan=await sw.evaluate<{token?:string;receipt?:Record<string,string>}>('prepare('+JSON.stringify(args)+')');
+    expect(await page.evaluate(()=>window.scrollY)).toBe(0);
+    const receipt=plan.token?await execute(plan.token):plan.receipt!;
+    const ok=both && ['inner','long'].includes(kind);
+    expect(await count(),kind).toBe(ok?1:0);
+    expect(receipt.dispatch,kind).toBe(edge||ok?'sent':'not_sent');
+    if(edge&&both)expect(receipt.evidence).toContain('本次未移动');
+    rows.push({name:'trial-'+kind+'-'+round,events:await count(),dispatch:receipt.dispatch,...(edge?{evidence:receipt.evidence}:{})});
+    await sw.evaluate('end()');
+  }
   return rows;
 }

```

## 双入口

```diff
--- a/tests/e2e/browser-query-flow.ts
+++ b/tests/e2e/browser-query-flow.ts
@@ -160,7 +160,7 @@
           : answer.includes('2026-12-18') && (round || (answer.includes('2026-12-17') && answer.includes('0.11'))) && values.every(v=>answer.includes(v)) && /南桥水情|127\.0\.0\.1/.test(answer)
           && result.includes(round?'2026-12-18 08:00 第2页':'2026-12-17 08:00 第1页')
           && JSON.stringify(actual)===JSON.stringify(expected) && permits-initial===1 && !decisions;
-        console.log(JSON.stringify({entry,round,ms:Date.now()-start,permits:permits-initial,decisions,events,result,detached:true,passed,answer:answer.slice(-800)}));
+        console.log(JSON.stringify({entry,round,ms:Date.now()-start,permits:permits-initial,decisions,events,result,detached:true,passed,start}));
         expect(passed,entry+' round '+round).toBe(true);
       }
     }
@@ -170,7 +170,7 @@
       for(const row of (await readFile(join(dir,f),'utf8')).trim().split('\n')) {
         if(!row) continue;
         const m=JSON.parse(row).message;
-        if(m?.role==='assistant') console.log(JSON.stringify({at:m.timestamp,model:m.model,input:m.usage?.input,output:m.usage?.output,usage:m.usage?.totalTokens,tools:m.content.map((c:{name:string})=>c.name).filter(Boolean)}));
+        if(m?.role==='assistant') console.log(JSON.stringify({at:m.timestamp,model:m.model,cacheRead:m.usage?.cacheRead,cacheWrite:m.usage?.cacheWrite,input:m.usage?.input,output:m.usage?.output,usage:m.usage?.totalTokens,tools:m.content.map((c:{name:string})=>c.name).filter(Boolean)}));
         if(m?.role==='toolResult') console.log(JSON.stringify({at:m.timestamp,tool:m.toolName,failed:!!m.isError}));
       }
     }

```
