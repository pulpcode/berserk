const fs=require('node:fs'),path=require('node:path')
const {dir}=path.parse(__filename)
const loop=fs.readFileSync(path.join(dir,'loop.js'),'utf8')
const body=loop.slice(loop.indexOf('const dir='),loop.indexOf(' const config=')).replace(/ const model=.*\n/,'').replace('const initial=await observe()','')
const checks=[
 ['browser_press',{key:'Enter'},false],
 ['browser_press',{ref:'e2',key:'Escape'},false],
 ['browser_click',{ref:'#test'},false],
 ['browser_fill',{ref:'e1',value:'A'.repeat(81)},false],
 ['browser_select',{ref:'e1'},false],
 ['browser_press',{ref:'e1',key:'Enter'},true]]
const out=path.join(dir,'check-generated.cjs')
fs.writeFileSync(out,body+`
 const {validateToolArguments}=await sdk.then(x=>x[2])
 const results=[]
 for(const [name,args,valid] of ${JSON.stringify(checks)}){
 let accepted=true
 try{validateToolArguments(tools.find(t=>t.name===name),{type:'toolCall',name,id:'mock',arguments:args})}
 catch(e){accepted=false}
 results.push({name,args,valid,accepted})
 if(valid!==accepted)process.exitCode=1
 }
 console.log(JSON.stringify(results,null,2))
}
solve({})
`)
require(out)
