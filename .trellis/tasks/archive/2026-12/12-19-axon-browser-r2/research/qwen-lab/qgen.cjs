// Generate inside a temporary copy of the previous framework lab.
const fs=require('fs'),code=fs.readFileSync('lab.cjs','utf8'),prev=fs.readFileSync('hybrid/observe.js','utf8')
const driver=code.slice(code.indexOf(' pp:`')+5,code.indexOf('async function step',code.indexOf(' pp:`')))+`
let refs=[]
async function step({op,ref,arg,child}){
 if(op==='observe'){
 const ctx=child?page.frames().filter(f=>f.parentFrame())[0]:page.mainFrame()
 const nodes=[],t=()=>performance.now(),info={}
 `+prev.slice(prev.indexOf('   const root='),prev.indexOf(' const eligible')).replace(' }\n info.axMs=t()-start','').replace(/ const \[role.*\n/,'').replace("role==='editor'&&","").replace('{...a,role}',"{...a,role:'editor'}").replace('const refs=[],lines=[]','refs=[];const lines=[]').replace("const line='e'", "const state=[n.focused?'focused':'',n.checked===undefined?'':'checked='+n.checked,n.value===undefined?'':'value='+String(n.value).slice(0,50)].filter(Boolean).join(' ');const line='e'").replace('label.trim()',"(label+' '+state).trim()")+`
 info.status=nodes.filter(n=>n.role==='StaticText'&&n.name).slice(-6).map(n=>n.name.slice(0,64))
 return info
 }
 const n=refs[Number(ref.slice(1))-1];refs=[]
 if(!n||n.role==='link'||/password|file input/i.test(n.name))throw Error('unsupported target')
 const h=await n.elementHandle()
 try{
 if(!h||!await h.evaluate(el=>el.isConnected))throw Error('stale')
 if(op==='key'&&['Tab','Enter','ArrowRight','ArrowLeft','Space'].includes(arg))await h.press(arg)
 else if(op==='fill'&&typeof arg==='string'&&arg.length<=80)await h.asLocator().setTimeout(1800).fill(arg)
 else if(op==='select')await h.select(arg)
 else if(['click','hover'].includes(op))await h[op]()
 else throw Error('bad op')
 return n.role+' '+n.name
 }finally{await h?.dispose()}
}
`
const setup=fs.readFileSync('agent.js','utf8')
const body=code.slice(0,code.indexOf('const adapters='))+'const adapters='+JSON.stringify({real:driver})+'\n'+setup+'\n'+code.slice(code.indexOf('const common='))
fs.writeFileSync('qwen.cjs',body.replace("await page.waitForSelector(steps[0][1].split('|')[0])",'await page.waitForLoadState("load")')
.replace(/for\(const step of steps\).*?\n/,'try{await solve(row,sw,file==="frame")}catch(e){row.issue=e.message.slice(0,160);row.end="error"}\n')
.replace('while(performance.now()-start<1100)','while(false)')
.replace('return row\n}',"fs.appendFileSync(process.env.OUT+'.jsonl',JSON.stringify(row)+'\\n');return row\n}")
.replace('buildStats,browser','model:m.model,prompt,goals,buildStats,browser'))
