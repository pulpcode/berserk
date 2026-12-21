// Run from apps/axon. Only temporary, isolated profiles and loopback fixtures.
import {createServer} from 'node:http'
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createRequire} from 'node:module'
import {buildCompanion} from '../../../../apps/axon/scripts/build-companion.ts'
const local=createRequire(process.cwd()+'/package.json')
const {chromium}=local('playwright'), {build}=local('esbuild')
const root=await mkdtemp(join(tmpdir(),'axon-navigation-'))
const rounds=Number(process.argv[2]||3)
const sites=[],servers=[],rows=[]
let requests=[]
const A=i=>sites[0]+i,B=i=>sites[1]+i
const routes={
 '/host':[302,()=>B('/foreign').replace('127.0.0.1','localhost')],
 '/same':[302,()=>A('/hop')],'/hop':[307,()=>A('/end')],
 '/cross':[301,()=>B('/foreign')],'/foreign':[303,()=>A('/return')],'/return':[308,()=>A('/end')],
 '/post':[307,()=>B('/foreign')],'/slow':[302,()=>A('/end')]
}
const cases=['direct','same','cross','post','client','meta','spa','hash','manual','typedProxy','race','script','back','idleRoundTrip','lateAttach','iframe','idleSame','host','sameDest','stateOnly']
function body(path){
 if(path==='/bounce')return '<script>setTimeout(()=>location.replace("'+A('/end')+'"),80)</script>'
 if(path==='/meta')return '<meta http-equiv="refresh" content="0;url='+A('/end')+'">'
 if(!path.startsWith('/start/'))return '<p>Arrived</p>'
 const kind=path.split('/').pop()
 const dest=({host:'/host',same:'/same',cross:'/cross',client:B('/bounce'),meta:B('/meta'),race:'/slow'})[kind]||'/end'
 let html='<a id="go" href="'+dest+'">Open</a>'
 if(kind==='sameDest')html='<a id="go" href="/end" onclick="event.preventDefault();setTimeout(()=>location.href=this.href,1000)">Open</a>'
 if(kind==='stateOnly')html='<button id="go" onclick="history.pushState({view:2},document.title,location.href)">State</button>'
 if(kind==='post')html='<form method="post" action="/post"><button id="go">Submit</button></form>'
 if(kind==='spa')html='<button id="go" onclick="history.pushState({},0,\'/route\')">History</button>'
 if(kind==='hash')html='<a id="go" href="#new">Hash</a>'
 if(kind==='iframe')html='<button id="go" onclick="document.body.appendChild(document.createElement(\'iframe\')).src=\'/cross\'">iframe</button>'
 return html+' <a id="other" href="'+(kind==='sameDest'?'/end':'/manual')+'">Other</a><script>sessionStorage.clear();document.addEventListener("click",e=>sessionStorage.setItem("clicks",(sessionStorage.clicks||"")+e.target.id+":"+e.isTrusted+" "),true)</script>'
}
function serve(req,res){
 const path=req.url
 if(req.headers['sec-fetch-dest']==='document') requests.push({url:'http://'+req.headers.host+path,method:req.method})
 if(path!=='/start/back')res.setHeader('Cache-Control','no-store')
 res.setHeader('Content-Type','text/html;charset=utf-8')
 if(path==='/favicon.ico'){res.writeHead(204);res.end();return}
 const rule=routes[path]
 if(rule) {setTimeout(()=>{res.writeHead(rule[0],{location:rule[1]()});res.end()},path==='/slow'?1400:0);return}
 res.end(body(path))
}
const worker=`
import {attach} from './nav.js'
import {pathGuard} from './navigation.js'
let guard,interrupted

let id,driver,p,frame,events=[],active=false
const emit=(kind,fields)=>{if(active)events.push({kind,...fields})}
chrome.debugger.onEvent.addListener((target,method,v)=>{
 if(target.tabId!==id||target.sessionId)return
 if(active)guard?.event(method,v)
 if(method==='Network.requestWillBeSent'&&v.type==='Document')emit('request',{url:v.request.url,main:v.frameId===frame,method:v.request.method,requestId:v.requestId,loader:v.loaderId,redirect:v.redirectResponse?.url,status:v.redirectResponse?.status,gesture:v.hasUserGesture,initiator:v.initiator.type})
 if(method==='Network.loadingFailed'&&v.type==='Document')emit('failed',{requestId:v.requestId,reason:v.errorText})
 if(method==='Page.frameNavigated'&&!v.frame.parentId){frame=v.frame.id;emit('commit',{url:v.frame.url,loader:v.frame.loaderId})}
 if(method==='Page.navigatedWithinDocument'&&v.frameId===frame)emit('within',{url:v.url,nav:v.navigationType})
 if(method==='Page.frameRequestedNavigation'&&v.frameId===frame)emit('intent',{url:v.url,reason:v.reason})
})
for(const key of ['onBeforeNavigate','onCommitted','onHistoryStateUpdated','onReferenceFragmentUpdated','onErrorOccurred','onCompleted']){
 chrome.webNavigation?.[key].addListener(e=>{if(e.tabId===id&&e.frameId===0)emit(key,{url:e.url,doc:e.documentId,type:e.transitionType,flags:e.transitionQualifiers,error:e.error})})
}
chrome.tabs.onUpdated.addListener((tab,change)=>{if(tab===id&&(change.url||change.status))emit('tab',{url:change.url,status:change.status})})
globalThis.start=async(attached)=>{
 id=(await chrome.tabs.query({active:true,currentWindow:true}))[0].id
 events=[];guard=undefined;interrupted=false
 if(attached)await connect()
 active=true
}
async function connect(){
 driver=await attach(id,new AbortController().signal)
 p=driver.page
 const send=(method)=>chrome.debugger.sendCommand({tabId:id},method)
 await send('Network.enable'); await send('Page.enable')
 frame=(await send('Page.getFrameTree')).frameTree.frame.id
 guard=pathGuard(new URL(p.url()).origin,frame,()=>{interrupted=true})
 p.on('response',r=>{const q=r.request();if(q.isNavigationRequest()&&q.frame()===p.mainFrame())emit('response',{url:q.url(),status:r.status(),chain:q.redirectChain().map(x=>x.url())})})
 p.on('framenavigated',f=>{if(f===p.mainFrame())emit('puppet',{url:f.url()})})
}
globalThis.late=connect
globalThis.act=async()=>{
 const href=await p.$eval('#go',node=>node.href)
 if(href&&new URL(href).origin===new URL(p.url()).origin)guard.begin(href)
 emit('dispatch',{});await p.click('#go')
}
globalThis.visit=url=>chrome.tabs.update(id,{url}).then(()=>true)
globalThis.finish=async()=>{
 emit('guard',{interrupted,continued:!!guard?.destination&&!interrupted})
 active=false
 if(driver)await driver.release()
 driver=p=undefined
 return events
}
`
async function run(extra){
 const dir=join(root,extra?'with':'base')
 await buildCompanion('https://axon.test',dir)
 const manifest=JSON.parse(await readFile(join(dir,'manifest.json')))
 manifest.host_permissions.push('http://127.0.0.1/*')
 if(extra)manifest.permissions.push('webNavigation')
 await writeFile(join(dir,'manifest.json'),JSON.stringify(manifest))
 const source=(await readFile('scripts/companion-driver.js','utf8')).replace('return { ...inputDriver','return { page:pages[0], ...inputDriver')
 await build({stdin:{contents:source,resolveDir:join(process.cwd(),'scripts')},outfile:join(dir,'nav.js'),target:'chrome116',platform:'browser',format:'esm',bundle:true,plugins:[{name:'node-stub',setup(ctx){
 ctx.onResolve({filter:/^(node:path|@puppeteer\/browsers)$/},({path})=>({path,namespace:'stub'}))
 ctx.onLoad({filter:/.*/,namespace:'stub'},()=>({contents:'module.exports=new Proxy({},{get(){throw Error("Node only")}})'}))
 }}]})
 await writeFile(join(dir,'background.js'),worker)
 const ctx=await chromium.launchPersistentContext('',{channel:'chromium',headless:true,args:['--disable-extensions-except='+dir,'--load-extension='+dir]})
 try{
 const sw=ctx.serviceWorkers()[0]||await ctx.waitForEvent('serviceworker',{timeout:8000})
 const available=await sw.evaluate('!!chrome.webNavigation')
 if(available!==extra)throw Error('unexpected permission')
 for(let round=1;round<=rounds;round++)for(const name of cases){
 const page=await ctx.newPage()
 page.setDefaultTimeout(4500)
 const initial=A('/start/'+(['manual','script','typedProxy'].includes(name)?'direct':name))
 await page.goto(initial)
 const detached=['idleRoundTrip','lateAttach','idleSame'].includes(name)
 await sw.evaluate(flag=>globalThis.start(flag),!detached)
 requests=[]
 let error
 try{
 if(name==='manual')await page.locator('#go').click()
 else if(name==='typedProxy')await sw.evaluate(url=>globalThis.visit(url),A('/end'))
 else if(name==='script')await page.evaluate(()=>{setTimeout(()=>location.href='/end',10)})
 else if(detached){
   if(name==='lateAttach')await page.goto(A('/cross'))
   else if(name==='idleSame')await page.goto(A('/same'))
   else {await page.goto(B('/offsite'));await page.goto(initial)}
   await sw.evaluate('late()')
 }else{
   const other=['race','sameDest'].includes(name)?await page.locator('#other').boundingBox():null
   if(name==='sameDest'){await sw.evaluate('act()');await page.mouse.click(other.x+5,other.y+4)}else if(other){
    const started=new Promise((resolve,reject)=>{const timer=setInterval(()=>{if(requests.length){clearInterval(timer);resolve()}},3);setTimeout(()=>{clearInterval(timer);reject(Error('no first request'))},2000)})
    const pending=sw.evaluate('act()')
    await started
    await page.mouse.click(other.x+5,other.y+4)
    await pending
   }else await sw.evaluate('act()')
 }
 const end=({stateOnly:initial,spa:A('/route'),hash:initial+'#new',idleRoundTrip:initial,race:A('/manual')})[name]||A('/end')
 if(name==='iframe')await page.waitForFunction(()=>[...document.querySelectorAll('iframe')].some(f=>f.contentDocument?.URL.endsWith('/end')))
 else await page.waitForURL(end,{waitUntil:'domcontentloaded'})
 if(name==='stateOnly')await page.waitForFunction(()=>history.state?.view===2)
 if(name==='back'){await page.goBack();await page.waitForURL(initial)}
 }catch(e){error=e.message.slice(0,140)}
 await page.waitForTimeout(120)
 const events=await sw.evaluate('finish()')
 const row={extra,round,name,error,requests:requests.slice(),events,final:page.url(),clicks:await page.evaluate(()=>sessionStorage.clicks||'').catch(()=>null)}
 rows.push(row)
 console.error(extra,round,name,error||'ok',requests.length,events.filter(e=>e.kind==='request'&&e.main).length)
 await page.close()
 }
 return ctx.browser()?.version()
 }finally{await ctx.close()}
}
try{
 for(let i=0;i<2;i++){
  const server=createServer(serve)
  await new Promise(r=>server.listen(0,'127.0.0.1',r))
  servers.push(server);sites.push('http://127.0.0.1:'+server.address().port)
 }
 const version=await run(false)
 await run(true)
 console.log(JSON.stringify({version,puppeteer:local('puppeteer-core/package.json').version,sites,rounds,rows},null,2))
 if(rows.some(x=>x.error))process.exitCode=1
}finally{servers.forEach(s=>s.close());await rm(root,{recursive:true,force:true})}
