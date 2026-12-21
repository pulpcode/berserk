const fs=require('node:fs'),assert=require('node:assert/strict'),crypto=require('node:crypto')
const data=JSON.parse(fs.readFileSync(process.argv[2])),base=JSON.parse(fs.readFileSync(process.argv[3]))
for(const key of ['fixtures','browser','playwright','arch','platform','node'])assert.deepEqual(data[key],base[key])
assert.equal(data.scriptHash,crypto.createHash('sha256').update(fs.readFileSync('qwen.cjs')).digest('hex'))
assert.equal(data.model,'Qwen4-35B-A3B-oQ4e-mtp')
assert.deepEqual(data.results.map(r=>r.name),base.results.filter(r=>r.round===1).map(r=>r.name))
const sum=a=>a.reduce((s,x)=>s+x,0)
const rows=data.results.map(r=>{
 assert.equal(r.want,base.results.find(t=>t.name===r.name).want)
 assert.equal(r.ok,r.want===r.got)
 assert.deepEqual(r.errors,[])
 assert(!r.cleanup&&/not attached/.test(r.postDetach))
 assert(r.trace.length>0)
 for(const s of r.trace){
  assert.equal(s.model,data.model)
  assert.equal(s.usage.total_tokens,s.usage.prompt_tokens+s.usage.completion_tokens)
 }
 const add=f=>sum(r.trace.map(f))
 return {name:r.name,pass:+r.ok,strict:+(r.ok&&r.end==='done'),end:r.end,calls:r.trace.length,actions:add(s=>+(!!s.target)),ms:r.inputMs,modelMs:add(s=>s.modelMs),observeMs:add(s=>s.observeMs),dispatchMs:add(s=>s.dispatchMs||0),input:add(s=>s.usage.prompt_tokens),cached:add(s=>s.usage.prompt_tokens_details?.cached_tokens||0),output:add(s=>s.usage.completion_tokens),tokens:add(s=>s.usage.total_tokens)}
})
const totals=Object.fromEntries(Object.keys(rows[0]).filter(k=>typeof rows[0][k]==='number').map(k=>[k,sum(rows.map(r=>r[k]))]))
console.log(JSON.stringify({totals,rows},null,2))
