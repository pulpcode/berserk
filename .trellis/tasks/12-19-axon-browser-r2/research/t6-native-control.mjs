import assert from 'node:assert/strict'
import fs from 'node:fs'
import {createRequire} from 'node:module'
import {createHash,X509Certificate} from 'node:crypto'
const {chromium}=createRequire(process.cwd()+'/package.json')('playwright')
const R=process.env.AXON_TEST_TLS_DIR, E=process.argv[2], url='https://127.0.0.1:4510'
const manifest=JSON.parse(fs.readFileSync(E+'/manifest.json','utf8'))
const extID=createHash('sha256').update(Buffer.from(manifest.key,'base64')).digest('hex').slice(0,32).replace(/./g,x=>String.fromCharCode(97+parseInt(x,16)))
const key=new X509Certificate(fs.readFileSync(R+'/local.pem')).publicKey.export({type:'spki',format:'der'})
const spki=createHash('sha256').update(key).digest('base64')
const pp=createRequire(process.cwd()+'/package.json')('puppeteer-core')
const b=await pp.launch({executablePath:chromium.executablePath(),headless:false,pipe:true,enableExtensions:[E],defaultViewport:null,args:['--ignore-certificate-errors-spki-list='+spki,'--enable-unsafe-extension-debugging']})
const sleep=ms=>new Promise(r=>setTimeout(r,ms))
try {
const w=(await b.pages())[0]
await w.goto(url)
await w.waitForSelector('option[value="t6"]')
await w.select('select','t6')
await w.type('input[type=password]',fs.readFileSync(process.env.AXON_TEST_PASSWORD_FILE,'utf8').trim())
await w.keyboard.press('Enter')
await sleep(1100)
const zip=await w.evaluate(async()=>{const meta=await(await fetch('/api/extensions/chrome/version')).json();console.log(meta.version);return [...new Uint8Array(await(await fetch(meta.path)).arrayBuffer())]})
const files=createRequire(process.cwd()+'/package.json')('fflate').unzipSync(Uint8Array.from(zip))
for(const file of ['manifest.json','entry.js','background.js'])assert.deepEqual(Buffer.from(files[file]),fs.readFileSync(E+'/'+file),file)
const https=await import('node:https')
const water=fs.readFileSync('tests/e2e/browser-query-flow.ts','utf8').split('const html = '+String.fromCharCode(96))[1].split(String.fromCharCode(96)+';')[0]
const server=https.createServer({cert:fs.readFileSync(R+'/local.pem'),key:fs.readFileSync(R+'/key.pem')},(req,res)=>{res.setHeader('Content-Type','text/html');res.end(water)})
await new Promise(r=>server.listen(4512,'127.0.0.1',r))
server.unref()
const t=await b.newPage()
await t.goto('https://127.0.0.1:4512/')
const cd=await b.target().createCDPSession()
const tabs=async()=> (await cd.send('Target.getTargets',{filter:[{}]})).targetInfos
await sleep(650)
const id=(await tabs()).find(x=>x.url===t.url()&&x.type==='tab').targetId
console.log(manifest.version,id)
await cd.send('Extensions.triggerAction',{id:extID,targetId:id})
await sleep(2400)
const p=await b.targets().find(x=>x.url().includes('sidepanel.html'))?.asPage()
const f=p.frames().find(x=>x.url().includes("browser-companion"));
await f.waitForSelector('select option:not([value=""])')
const space=await f.evaluate(()=>document.querySelector('select option:not([value=""])').value)
await f.select('select',space)
const check=async checked=>{
 await p.waitForFunction(value=>{const el=document.querySelector('#entry input');return !el.disabled&&el.checked===value&&!document.querySelector('#enter-chat').disabled&&document.querySelector('#web-host').textContent==='127.0.0.1:4512'}, {timeout:5500},checked)
}
await check(true)
console.log('first',await p.evaluate(()=>chrome.permissions.getAll()))
await t.reload();await sleep(600);await check(true)
console.log('reload checked')
await p.click('#entry input');await check(false)
await t.reload();await sleep(600);await check(false)
console.log('reload unchecked')
await p.click('#entry input');await check(true)
await p.click('#enter-chat')
console.log('waiting')
await p.waitForFunction(async()=>Object.keys(await chrome.storage.session.get(null)).some(k=>k.startsWith('page:')),{timeout:6000})
await sleep(1200)
const send=async text=>{
 await f.type('textarea[aria-label="发送消息"]',text)
 await p.keyboard.press('Enter')
}
await send('请把日期切换到 2026-12-17 并点击查询，确认结果时次后告诉我南桥站水位。')
const prompt=await b.waitForTarget(x=>x.url().startsWith('chrome-extension://'+extID+'/control.html'),{timeout:30000})
const permit=await prompt.asPage()
await permit.waitForSelector('form:not([hidden])',{timeout:5000})
const site=await permit.$eval('strong',e=>e.innerText)
if(site!=='https://127.0.0.1:4512')throw Error(site)
assert.equal(await permit.$eval('input:checked',e=>e.value),'session')
assert.deepEqual(await t.evaluate(()=>events),[])
const deny=process.argv.includes('--deny')
await permit.click(deny?'#deny':'form footer button:last-child')
await f.waitForFunction(()=>document.body.innerText.includes('已完成'),{timeout:90000})
const result=await t.evaluate(()=>({actions:events,table:document.querySelector('#result').innerText}))
assert.deepEqual(result.actions,deny?[]:['set 2026-12-17','query 2026-12-17'])
assert.ok(result.table.includes(deny?'6.42':'6.31'))
if (!deny) {
  assert.ok(result.table.includes('2026-12-17 08:00'))
  assert.ok(await f.evaluate(()=>document.body.innerText.includes('6.31')))
} else {
  assert.equal(await p.evaluate(async()=>Object.keys(await chrome.storage.session.get(null)).some(k=>k.startsWith('control:'))),false)
}
console.log('PASS',deny?'deny':'session',result)
}finally{await b.close()}
