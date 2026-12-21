const fs=require('fs')
let code=fs.readFileSync('pi.cjs','utf8')
const a=code.split('const adapters=')[1].split('\n')[0], d=JSON.parse(a).real
const driver=d.replace("if(op==='key'&&",`
 const family=['checkbox','radio','switch'].includes(n.role)?'checked':n.role==='combobox'?'select':['textbox','searchbox','editor'].includes(n.role)?'fill':null
 if(op==='set')op=family
 if(!op||(['checked','select','fill'].includes(op)&&op!==family)||op==='click'&&family==='checked')throw Error('incompatible control; use the correct state tool')
 if(op==='checked'){
   if(typeof arg!=='boolean'||n.role==='radio'&&!arg)throw Error('invalid checked state')
   const checked=await h.evaluate(el=>el.checked)
   if(typeof checked!=='boolean')throw Error('unknown checked state')
   if(checked===arg)return {dispatched:false,matched:true,checked}
   await h.click()
   const actual=await h.evaluate(el=>el.checked)
   return {dispatched:true,matched:actual===arg,checked:actual}
 }
 if(op==='fill'&&typeof arg==='string'&&await h.evaluate((el,x)=>(el.isContentEditable?el.innerText:el.value)===x,arg))return {dispatched:false,matched:true}
 if(op==='key'&&`).replace('await h.select(options[0].value)',`if(await h.evaluate(el=>el.value)===options[0].value)return {dispatched:false,ok:true,selected:options[0].value}
 await h.select(options[0].value)`)
code=code.replace(a,JSON.stringify({real:driver}))
.replace('args.value??args.key','args.value??args.checked??args.key')
.replace('const turn=trace.at(-1)','const turn=trace.at(-1)')
.replace('const result=await sw.evaluate(a=>globalThis.step(a),a)',`let result
   try{result=await sw.evaluate(a=>globalThis.step(a),a)}
   catch(e){turn.fault=e.message.split('\\n')[0];throw Error(turn.fault+'\\n刷新快照\\n'+await observe())}`)
.replace(/ const tools=\[.*\n/,` const tools=[tool('click','点击按钮、链接或需要展开的控件。复选框请使用 '+(row.mode==='A2'?'browser_set_checked':'browser_set'),{},'click'),tool('hover','将鼠标悬停在指定目标上',{},'hover'),
 ...(row.mode==='A2'?[tool('fill','替换文本输入框或编辑区内容',{value},'fill'),tool('select','选择原生下拉框选项。value 为实际选项值或唯一的显示名。',{value},'select'),tool('set_checked','将复选框或开关设为指定状态。单选按钮仅允许选中。',{checked:T.Boolean()},'checked')]:[tool('set','文本框或编辑区填字符串，复选框或开关传布尔值，单选按钮仅传 true，下拉框传选项值字符串或唯一显示名。',{value:T.Union([value,T.Boolean()])},'set')]),
 tool('press','在指定元素上按键，ref 与 key 均必填',{key:T.Union(['Tab','Enter','ArrowRight','ArrowLeft','Space'].map(k=>T.Literal(k)))},'key')]
 row.schemas=tools.map(({name,description,parameters})=>({name,description,parameters}))
`)
.replace('const a=t(),s=await sw.evaluate','const a=t(),s=await sw.evaluate')
.replace('const turn={modelMs:', 'const turn={snapshotIndex:row.observations.length-1,modelMs:')
.replace(/   for\(let round=1;round<=rounds;round\+\+\).*\n/,`   const suite=trials.filter(t=>!t[0].endsWith('-dom'))
   for(let round=1;round<=rounds;round++)for(const [i,task] of suite.entries())for(const mode of ((round+i)%2?['A2','A4']:['A4','A2']))if(!results.some(r=>r.round===round&&r.name===task[0]&&r.mode===mode))results.push(await run(mode,lab.real,task,round))
`)
fs.writeFileSync('ab.cjs',code)
