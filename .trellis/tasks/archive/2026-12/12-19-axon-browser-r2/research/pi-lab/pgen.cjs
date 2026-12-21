const fs=require('fs')
let gen=fs.readFileSync('qgen.cjs','utf8')
const base=fs.readFileSync('agent.js','utf8').split('const prompt=')[0]
fs.writeFileSync('piagent.js',base+fs.readFileSync('loop.js','utf8'))
gen=gen.replace("readFileSync('agent.js'","readFileSync('piagent.js'").replace("writeFileSync('qwen.cjs'","writeFileSync('pi.cjs'").replace('row.end="error"','row.end=e.message==="limit"?"limit":"error"')
.replace("else if(op==='select')await h.select(arg)",`else if(op==='select'){
 const opts=await h.evaluate(el=>Array.from(el.options||[],o=>({value:o.value,text:o.text,disabled:o.disabled})))
 const hits=opts.filter(x=>!x.disabled&&x.value===arg)
 const options=hits.length?hits:opts.filter(x=>!x.disabled&&x.text===arg)
 if(options.length!==1)return {ok:false,options}
 await h.select(options[0].value)
 const actual=await h.evaluate(el=>el.value)
 return {ok:actual===options[0].value,selected:actual,label:options[0].text}
 }`)
.replace("return n.role+' '+n.name",`const state=await h.evaluate(el=>({connected:el.isConnected,focused:el===el.ownerDocument.activeElement,value:el.isContentEditable?el.innerText:el.value,checked:el.checked,hover:el.matches(':hover')})).catch(()=>({connected:false}))
 return {target:n.role+' '+n.name,dispatched:true,state,...(op==='fill'?{matched:state.value===arg}:{})}`)
gen=gen.replace("args:['--disable-extensions-except=", "args:['--disable-gpu','--disable-extensions-except=")
fs.writeFileSync('make.cjs',gen)
require('./make.cjs')

let main=fs.readFileSync('pi.cjs','utf8').replace("args:['--disable-extensions-except=", "args:['--disable-gpu','--disable-extensions-except=")
.replace("const lab={},results=[]","const lab={},results=fs.existsSync(process.env.OUT+'.jsonl')?fs.readFileSync(process.env.OUT+'.jsonl','utf8').trim().split('\\n').map(x=>JSON.parse(x)):[]")
.replace("results.push(await run(mode,lab[mode],task,round))","if(!results.some(r=>r.round===round&&r.name===task[0]))results.push(await run(mode,lab[mode],task,round))")
.replace("fs.appendFileSync(process.env.OUT", "if(row.issue&&row.end==='error')throw Error(row.issue);fs.appendFileSync(process.env.OUT")
fs.writeFileSync('pi.cjs',main)
