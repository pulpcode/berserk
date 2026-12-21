// Run from apps/axon. The argument is a directory of public fixture snapshots.
const {createRequire}=require('node:module')
const local=createRequire(process.cwd()+'/package.json')
const {chromium}=local('playwright')
const fs=require('node:fs'), path=require('node:path'), crypto=require('node:crypto')
const root=process.argv[2], rounds=Number(process.argv[3]||5)
const hash=b=>crypto.createHash('sha256').update(b).digest('hex')
const origin='http://127.0.0.1:4319'
const files=new Map(['web-form.html','hovers','img/avatar-blank.jpg','todomvc','base.css','index.css','js/director.js','js/bundle.js'].map(f=>['/'+f,fs.readFileSync(path.join(root,f))]))
for(const url of ["//cdn.jsdelivr.net/npm/bootstrap@5.1.0/dist/css/bootstrap.min.css","//code.jquery.com/jquery-3.6.0.min.js","//cdn.jsdelivr.net/npm/bootstrap@5.1.0/dist/js/bootstrap.bundle.min.js","//unpkg.com/bootstrap-datepicker@1.9.0/dist/js/bootstrap-datepicker.min.js","//unpkg.com/bootstrap-datepicker@1.9.0/dist/css/bootstrap-datepicker3.min.css","//the-internet.herokuapp.com/js/vendor/jquery-3.7.1.min.js","//the-internet.herokuapp.com/js/foundation/foundation.js","//the-internet.herokuapp.com/js/foundation/foundation.alerts.js","//the-internet.herokuapp.com/css/app.css"]){
 const u=new URL('http:'+url)
 files.set(u.host==='the-internet.herokuapp.com'?u.pathname:u.href,fs.readFileSync(path.join(root,path.basename(url))))
}
files.set('/water',fs.readFileSync('fixtures/water-ops/index.html'))
files.set('/lab',Buffer.from(`<!doctype html><meta charset=utf-8><style>body{padding:60px}div{border:1px solid;width:240px;height:32px}</style>
<input id="a"><input id="b"><button id="test">check</button>
<div contenteditable id="rich"></div>
<select id="day"><option>today</option><option>yesterday</option></select>
<button id="query">query</button><output id="result">today 6.42</output>
<form id="form"><input id="city"><button>go</button></form><output id="sent"></output>
<script>
document.querySelector('#test').onclick=e=>e.target.textContent=e.isTrusted?'accepted':'synthetic'
document.querySelector('#form').onsubmit=e=>{e.preventDefault();document.querySelector('#sent').textContent=document.querySelector('#city').value}
document.querySelector('#query').onclick=()=>{
 const day=document.querySelector('#day').value
 setTimeout(()=>document.querySelector('#result').textContent=day+' 6.42',130)
}
</script>`))
const app=local('esbuild').buildSync({
 stdin:{resolveDir:process.cwd(),loader:'jsx',contents:`
 import React,{useState} from 'react'
 import {createRoot} from 'react-dom/client'
 function App(){
 const [date,setDate]=useState(''), [open,setOpen]=useState(false),[item,setItem]=useState(''),[result,setResult]=useState('2026-12-19 / 6.42')
 return <><input id="date" value={date} onChange={e=>setDate(e.target.value)}/>
 <button id="choose" onClick={()=>setOpen(!open)}>Station</button>
 {open&&<button id="station" role="option" onClick={()=>{setItem('NX');setOpen(false)}}>NX</button>}
 <button id="submit" onClick={()=>setTimeout(()=>setResult(item+' / '+date+' / 6.42'),140)}>Query</button>
 <output id="answer">{result}</output></>
 }
 createRoot(document.getElementById('root')).render(<App/>)
 `},bundle:true,write:false,define:{'process.env.NODE_ENV':'"production"'}
}).outputFiles[0].contents
files.set('/app.js',Buffer.from(app))
files.set('/react',Buffer.from('<div id="root"></div><script src="/app.js"></script>'))
files.set('/frame',Buffer.from('<iframe style="margin:40px;border:0;width:740px;height:480px" src="/lab"></iframe>'))
const trials=[
 ['react-query','react',[['text','#date','2026-12-18'],['click','#choose'],['click','#station'],['click','#submit']],()=>document.querySelector('#answer').textContent,'NX / 2026-12-18 / 6.42'],
 ['same-frame','frame',[['text','iframe|#city','River'],['click','iframe|#form button']],()=>document.querySelector('iframe').contentDocument.querySelector('#sent').textContent,'River'],
 ['range-dom','web-form.html',[['select','input[type=range]','6']],()=>document.querySelector('input[type=range]').value,'6'],
 ['focus-dom','lab',[['focus','#b']],()=>document.activeElement.id,'b'],
 ['submit-dom','lab',[['text','#city','Nanjing'],['submit','#form']],()=>document.querySelector('#sent').textContent,'Nanjing'],
 ['water-level','water',[['click','#update']],()=>document.querySelector('time').textContent+' '+document.querySelector('#level').textContent,'15:00 6.83'],
 ['water-list','water',[['click','nav button:nth-child(3)'],['click','#next']],()=>document.querySelectorAll('main table tr').length,13],
 ['selenium-form','web-form.html',[['text','#my-text-id','Axon'],['click','#my-check-2'],['select','select','2']],()=>[document.querySelector('#my-text-id').value,document.querySelector('#my-check-2').checked,document.querySelector('select').value].join('/'),'Axon/true/2'],
 ['datepicker','web-form.html',[['click','[name=my-date]'],['click','.datepicker-dropdown .datepicker-days tbody tr:nth-child(3) td:nth-child(4)']],()=>document.querySelector('[name=my-date]').value,'12/16/2026'],
 ['range-key','web-form.html',[['key','input[type=range]','ArrowRight']],()=>document.querySelector('input[type=range]').value,'6'],
 ['css-hover','hovers',[['hover','.figure img']],()=>document.querySelector('.figcaption').innerText.includes('user1')&&document.querySelector('.figcaption').offsetHeight>0,true],
 ['react-add','todomvc',[['text','.new-todo','Review'],['key','.new-todo','Enter']],()=>document.querySelector('.todo-list label')?.textContent||'empty','Review'],
 ['react-check','todomvc',[['text','.new-todo','Review'],['key','.new-todo','Enter'],['click','.todo-list .toggle']],()=>document.querySelectorAll('li.completed').length,1],
 ['delayed-date','lab',[['select','#day','yesterday'],['click','#query']],()=>document.querySelector('#result').textContent,'yesterday 6.42'],
 ['tab-focus','lab',[['key','#a','Tab']],()=>document.activeElement.id,'b'],
 ['enter-submit','lab',[['text','#city','Nanjing'],['key','#city','Enter']],()=>document.querySelector('#sent').textContent,'Nanjing'],
 ['editor','lab',[['text','#rich','\u5357\u6865 6.42']],()=>document.querySelector('#rich').innerText,'\u5357\u6865 6.42'],
 ['event-trust-control','lab',[['click','#test']],()=>document.querySelector('#test').textContent,'accepted']
]
const adapters={
 crx:`import {crx} from 'playwright-crx';
let app,page;
async function attach(id){
 app=await crx.start();
 page=await app.attach(id);
 page.setDefaultTimeout(2200)
}
async function detach(){if(app){try{if(page)await app.detach(page)}finally{await app.close();app=page=null}}}
async function step([kind,selector,arg]){
 const [frame,sel]=selector.split('|')
 const l=sel?page.frameLocator(frame).locator(sel):page.locator(frame)
 if(kind==='key')await l.press(arg)
 else if(kind==='text')await l.fill(arg)
 else if(kind==='select')await l.selectOption(arg)
 else if(kind==='hover')await l.first().hover()
 else await l[kind]()
}`,
 pp:`import {connect,ExtensionTransport} from 'puppeteer-core/internal/puppeteer-core-browser.js'
let browser,page;
async function attach(id){
 browser=await connect({transport:await ExtensionTransport.connectTab(id),defaultViewport:null,protocol:'cdp'})
 ;[page]=await browser.pages()
 page.setDefaultTimeout(2200)
}
async function detach(){if(browser)await browser.disconnect();browser=page=null}
async function step([kind,selector,arg]){
 const [frame,sel]=selector.split('|')
 const ctx=sel?await (await page.waitForSelector(frame)).contentFrame():page
 const l=ctx.locator(sel||frame)
 if(kind==='key'){const handle=await l.waitHandle();try{await handle.press(arg)}finally{await handle.dispose()}}
 else if(kind==='text'||kind==='select')await l.fill(arg)
 else await l[kind]()
}`,
 nano:`import {createChromeController} from './src/browser-control/index.ts'
let controller,session;
async function attach(id){
 controller??=await createChromeController()
 session=controller.createSession({confirm:'never'})
 await session.share(id)
 const r=await session.call('snapshot',{window:'page',timeoutMs:3000})
 if(!r.ok)throw Error(JSON.stringify(r.error))
}
async function detach(){if(session)await controller.closeSession(session);session=null}
async function step([kind,sel,arg]){
 const [role,name,nth]={
 '#date':['textbox'], '#choose':['button','Station'], '#station':['button','NX'], '#submit':['button','Query'],
 'iframe|#city':['textbox',undefined,3], 'iframe|#form button':['button','go'],
 '#update':['button','\u5207\u6362\u81f3\u4e0b\u4e00\u65f6\u6b21'],'nav button:nth-child(3)':['button','\u8bbe\u5907\u5de1\u68c0'],'#next':['button','\u52a0\u8f7d\u4e0b\u4e00\u6279'],
 '#my-text-id':['textbox',undefined,0], '#my-check-2':['checkbox','Default checkbox'], select:['combobox',undefined,0],
 '[name=my-date]':['textbox','Date picker'], '.datepicker-dropdown .datepicker-days tbody tr:nth-child(3) td:nth-child(4)':['cell','16'],
 'input[type=range]':['slider'],'.figure img':['image','User Avatar',0],'.new-todo':['textbox'],'.todo-list .toggle':['checkbox',undefined,1],
 '#day':['combobox'],'#query':['button','query'],'#a':['textbox',undefined,0],'#city':['textbox',undefined,3],'#rich':['textbox',undefined,2],'#test':['button','check']
 }[sel]
 const target={role,...(name?{name}:{}),...(nth!=null?{nth}:{})}
 const [op,args]=kind==='key'?['press',{keys:arg}]:['text','select'].includes(kind)?['set',{value:arg}]:[kind,{}]
 const r=await session.call(op,{target,...args,timeoutMs:3000})
 if(!r.ok){
 const snap=await session.call('snapshot',{mode:'all',window:'page'})
 throw Error(JSON.stringify(r.error)+' '+snap.text.slice(0,2900))
 }
}`
}
const common=`
Object.assign(globalThis,{attach,detach,step})
chrome.runtime.onInstalled.addListener(()=>{})
`
const baseDir=__dirname
const esbuild=local('esbuild')
const buildStats={}
function build(mode){
 const result=esbuild.buildSync({stdin:{contents:adapters[mode]+common,resolveDir:baseDir},external:['node:path','../playwright','./bidiOverCdp'],bundle:true,write:false,minify:true,platform:'browser',format:'iife',target:'chrome116',alias:{'@puppeteer/browsers':path.join(baseDir,'src/browser-control/host/puppeteer-browsers-stub.ts')},define:{'process.env.NODE_ENV':'"production"'}})
 const buf=Buffer.from(result.outputFiles[0].contents)
 buildStats[mode]={bytes:buf.length,hash:hash(buf)}
 return buf
}
async function start(mode){
 const dir=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'axon-ab-ext-'))
 fs.writeFileSync(path.join(dir,'manifest.json'),JSON.stringify({name:'Axon lab '+mode,version:'1.0',manifest_version:3,permissions:['debugger','storage',...(mode==='nano'?['webNavigation']:[])],host_permissions:['http://127.0.0.1/*'],background:{service_worker:'worker.js'}}))
 fs.writeFileSync(path.join(dir,'worker.js'),build(mode))
 const ctx=await chromium.launchPersistentContext('',{channel:'chromium',headless:true,viewport:{width:1200,height:850},args:['--disable-extensions-except='+dir,'--load-extension='+dir]})
 ctx.on('weberror',e=>console.error('web',e.error().message));const sw=ctx.serviceWorkers()[0]||await ctx.waitForEvent('serviceworker',{timeout:8000})
 await ctx.route('**/*',route=>{
   const u=new URL(route.request().url()), f=u.origin===origin?u.pathname:u.href
   return files.has(f)?route.fulfill({body:files.get(f),contentType:f.endsWith('.css')?'text/css':f.endsWith('.js')?'application/javascript':f.endsWith('.jpg')?'image/jpeg':'text/html; charset=utf-8'}):route.abort()
 })
 await sw.evaluate(()=>typeof globalThis.attach==='function'||Promise.reject('no attach'));return {ctx,sw,dir}
}
async function run(mode,{ctx,sw},[name,file,steps,check,want],round){
 const page=await ctx.newPage()
 page.setDefaultTimeout(6500)
 const row={name,round,mode,want,errors:[]}
 page.on('pageerror',e=>row.errors.push(e.message.slice(0,120)))
 let id,attached=false
 try{
   await page.addInitScript(()=>{localStorage.clear();sessionStorage.clear()})
   if(file==='web-form.html')await page.clock.setFixedTime(new Date(2026,11,19,12))
   await page.goto(origin+'/'+file)
   await page.waitForSelector(steps[0][1].split('|')[0])
   if(file==='todomvc'&&await page.locator('.todo-list li').count())throw Error('fixture not empty')
   const url=page.url()
   id=await sw.evaluate(async url=>(await chrome.tabs.query({})).find(t=>t.url===url&&t.active)?.id,url)
   if(!id)throw Error('no active tab')
   if(true){
     const start=performance.now()
     await sw.evaluate(id=>globalThis.attach(id),id)
     attached=true
     row.attachMs=Math.round(performance.now()-start)
   }
   const start=performance.now()
   for(const step of steps){row.last=step[1];await sw.evaluate(step=>globalThis.step(step),step)}
   row.inputMs=Math.round(performance.now()-start)
   do{
     row.got=await page.evaluate(check)
     if(row.got===want)break
     await page.waitForTimeout(40)
   }while(performance.now()-start<1100)
   await page.waitForTimeout(100)
   row.got=await page.evaluate(check)
   row.ok=row.got===want
 }catch(e){row.error=e.message.split('    at ')[0].replace(/tab \d+/g,'tab #').replace(/page-content [0-9a-f]+/g,'page-content #').slice(0,3000);row.ok=false}
 finally{
   if(id){
     await sw.evaluate(()=>globalThis.detach()).catch(e=>row.cleanup=e.message.slice(0,120))
     row.postDetach=await sw.evaluate(async id=>{
       try{await chrome.debugger.sendCommand({tabId:id},'Page.getLayoutMetrics');return 'still connected'}
       catch(e){return e.message.replace(/\d+/g,'#')}
     },id)
   }
   await page.close()
 }
 console.error(mode,round,name,row.ok?'PASS':('FAIL '+JSON.stringify(row.got)),row.error?.slice(0,140)||'')
 return row
}
;(async()=>{
 const lab={},results=[]
 try{
   const modes=process.argv.slice(4);for(const mode of modes)lab[mode]=await start(mode)
   const browser=lab[modes[0]].ctx.browser().version()
   for(let round=1;round<=rounds;round++)for(const task of trials.filter(t=>!t[0].endsWith('-dom')))for(const mode of (round%2?modes:[...modes].reverse()))results.push(await run(mode,lab[mode],task,round))
   console.log(JSON.stringify({buildStats,browser,platform:process.platform,arch:process.arch,node:process.version,playwright:local('playwright/package.json').version,scriptHash:hash(fs.readFileSync(__filename)),fixtures:Object.fromEntries([...files].map(([k,b])=>[k,hash(b)])),results},null,2))
 }finally{for(const {ctx,dir} of Object.values(lab)){await ctx.close();fs.rmSync(dir,{recursive:true,force:true})}}
})().catch(e=>{console.error(e);process.exitCode=1})
