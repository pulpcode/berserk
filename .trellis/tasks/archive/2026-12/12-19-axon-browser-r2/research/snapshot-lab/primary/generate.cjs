const fs=require('fs'), code=fs.readFileSync('lab.cjs','utf8')
const driver=code.slice(code.indexOf(' pp:`')+5,code.indexOf('async function step',code.indexOf(' pp:`')))+fs.readFileSync('observe.js','utf8')
const cases={
'react-query':['textbox','button:Station','button:NX','button:Query'],
'same-frame':['formbox','button:go'],
'water-level':['button:切换至下一时次'],'water-list':['button:设备巡检','button:加载下一批'],
'selenium-form':['textbox::0','checkbox:Default checkbox','combobox::0'],
'datepicker':['textbox:Date picker','cell:16'],'range-key':['slider'],'css-hover':['image:User Avatar:0'],
'react-add':['textbox','textbox'],'react-check':['textbox','textbox','checkbox::1'],
'delayed-date':['combobox','button:query'],'tab-focus':['textbox::0'],'enter-submit':['formbox','formbox'],
'editor':['editor'],'event-trust-control':['button:check']}
const modes=['ax','full','local','raw']
const body=code.slice(0,code.indexOf('const adapters='))+'const cases='+JSON.stringify(cases)+'\nconst adapters='+JSON.stringify(Object.fromEntries(modes.map(m=>[m,'const mode="'+m+'";\n'+driver])))+'\n'+code.slice(code.indexOf('const common='))
fs.writeFileSync('snapshot.cjs',body.replace(/for\(const mode of \(round%2.*?round\)\)/,'results.push(...await Promise.all(modes.map(mode=>run(mode,lab[mode],task,round))))').replace('await page.waitForSelector(steps[0][1].split(\'|\')[0])','await page.waitForLoadState("load")').replace(/for\(const step of steps\).*?\n/,`
   row.steps=[]
   for(const [i,[kind,,arg]] of steps.entries()){
     const info=await sw.evaluate(step=>globalThis.step(step),[kind,cases[name][i],arg,file==='frame'])
     row.steps.push(info)
     if(!info.done)throw Error(info.failure||'unresolved')
   }
`))
