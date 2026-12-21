// Local T6 fixture only. Run from apps/axon with a fresh profile.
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
const t=await b.newPage()
await t.goto('http://localhost:4511/')
const cd=await b.target().createCDPSession()
const tabs=async()=> (await cd.send('Target.getTargets',{filter:[{}]})).targetInfos
await sleep(650)
const id=(await tabs()).find(x=>x.url===t.url()&&x.type==='tab').targetId
console.log(manifest.version)
await cd.send('Extensions.triggerAction',{id:extID,targetId:id})
await sleep(2400)
const p=await b.targets().find(x=>x.url().includes('sidepanel.html'))?.asPage()
const f=p.frames().find(x=>x.url().includes('browser-companion'))
await f.waitForSelector('select option:not([value=""])')
const space=await f.evaluate(()=>document.querySelector('select option:not([value=""])').value)
await f.select('select',space)
const check=async checked=>{
 await p.waitForFunction(value=>{const el=document.querySelector('#entry input');return !el.disabled&&el.checked===value&&!document.querySelector('#enter-chat').disabled&&document.querySelector('#web-host').textContent==='localhost:4511'}, {timeout:5500},checked)
}
await check(true)
const rights=await p.evaluate(()=>chrome.permissions.getAll())
if (rights.permissions.includes('tabs') || rights.origins.some(x=>x.includes('localhost'))) throw Error('Unexpected pregrant')
console.log('first')
await t.reload();await sleep(600);await check(true)
console.log('reload checked')
await p.click('#entry input');await check(false)
await t.reload();await sleep(600);await check(false)
console.log('reload unchecked')
await p.click('#entry input');await check(true)
await p.click('#enter-chat')
console.log('请在 Chrome 原生弹窗中允许 localhost 站点访问，等待 120 秒')
await p.waitForFunction(async()=>Object.keys(await chrome.storage.session.get(null)).some(k=>k.startsWith('page:')),{timeout:120000})
console.log('bound',await p.evaluate(()=>chrome.permissions.getAll()))
await t.reload()
await p.waitForFunction(async()=>!Object.keys(await chrome.storage.session.get(null)).some(k=>k.startsWith('page:')),{timeout:5000})
console.log('revoked after refresh')
}finally{await b.close()}
