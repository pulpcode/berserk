// Additional target identity diagnostic. Uses the identical offline fixtures and adapter code from lab.cjs.
const fs=require('node:fs'),path=require('node:path')
const source=fs.readFileSync(path.join(__dirname,'lab.cjs'),'utf8')
const prefix=source.slice(0,source.indexOf('async function run(mode'))
const common=prefix.replace('Object.assign(globalThis,{attach,detach,step})',`
let target
globalThis.observe=async function(mode,variant){
 if(mode==='nano'){
   const s=await session.call('snapshot',{window:'page'})
   const line=s.text.split(String.fromCharCode(10)).find(l=>l.includes('\u5207\u6362\u81f3\u4e0b\u4e00\u65f6\u6b21'))
   if(!line)throw Error('no action in snapshot')
   target=variant.startsWith('pin')?{ref:line.split('[')[1].split(']')[0]}:{role:'button',name:'\u5207\u6362\u81f3\u4e0b\u4e00\u65f6\u6b21'}
   return line
 }
 const name='\u5207\u6362\u81f3\u4e0b\u4e00\u65f6\u6b21'
 const snap=mode==='crx'?await page.locator('body').ariaSnapshot():JSON.stringify(await page.accessibility.snapshot())
 if(!snap.includes(name))throw Error('no action in snapshot')
 const l=mode==='crx'?page.getByRole('button',{name,exact:true}):page.locator('::-p-aria('+name+'[role="button"])')
 target=variant.startsWith('pin')?await (mode==='crx'?l.elementHandle():l.waitHandle()):l
 return 'found in accessibility snapshot'
}
globalThis.act=async function(mode){
 if(mode==='nano'){
  const r=await session.call('click',{target,timeoutMs:2600})
  if(!r.ok)throw Error(JSON.stringify(r.error))
 }else await target.click()
}
Object.assign(globalThis,{attach,detach,step})`)
const body=`
;(async()=>{
 const mode=process.argv[4], {ctx,sw,dir}=await start(mode)
 const out=[]
 try{
 for(const variant of ['normal','pin','lookup','pin-late','lookup-late']){
   const page=await ctx.newPage()
   const r={mode,variant}
   out.push(r)
   await page.goto(origin+'/water')
   const id=await sw.evaluate(async url=>(await chrome.tabs.query({})).find(t=>t.url===url&&t.active).id,page.url())
   try{
     await sw.evaluate(id=>globalThis.attach(id),id)
     r.observed=await sw.evaluate(d=>globalThis.observe(...d),[mode,variant])
     if(variant!=='normal')await page.evaluate(()=>{
       const old=document.querySelector('#update'),clone=old.cloneNode(true)
       clone.onclick=()=>document.body.dataset.replaced='clicked'
       old.replaceWith(clone)
     })
     if(variant.endsWith('-late'))await page.waitForTimeout(2500)
     await sw.evaluate(m=>globalThis.act(m),mode)
   }catch(e){r.error=e.message.split(String.fromCharCode(10))[0].slice(0,240)}
   finally{
    r.state=await page.evaluate(()=>document.body.dataset.replaced||document.querySelector('#level').textContent)
    await sw.evaluate(()=>globalThis.detach())
    await page.close()
   }
 }
 console.log(JSON.stringify(out,null,2))
 }finally{await ctx.close();fs.rmSync(dir,{recursive:true,force:true})}
})().catch(e=>{console.error(e);process.exitCode=1})
`
const child=require('node:child_process'), file=path.join(__dirname,'identity-generated.cjs')
fs.writeFileSync(file,common+body,{flag:'wx'})
try{
 for(const mode of ['crx','pp','nano']){
  const data=child.execFileSync(process.execPath,[file,process.argv[2],'1',mode],{timeout:70000})
  fs.writeFileSync(path.join(__dirname,'identity-'+mode+'.json'),data)
 }
}finally{fs.unlinkSync(file)}
