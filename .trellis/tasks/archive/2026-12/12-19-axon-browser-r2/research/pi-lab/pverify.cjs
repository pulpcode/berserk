const fs=require('node:fs'),assert=require('node:assert/strict'),crypto=require('node:crypto')
const data=JSON.parse(fs.readFileSync(process.argv[2])),base=JSON.parse(fs.readFileSync(process.argv[3]))
for(const key of ['fixtures','browser','playwright','arch','platform','node','goals','model'])assert.deepEqual(data[key],base[key])
assert.equal(data.scriptHash,crypto.createHash('sha256').update(fs.readFileSync('pi.cjs')).digest('hex'))
assert.deepEqual(data.results.map(r=>[r.round,r.name]),[1,2,3].flatMap(i=>base.results.map(r=>[i,r.name])))
const sum=a=>a.reduce((s,x)=>s+x,0)
const rows=data.results.map(r=>{
 assert.equal(r.want,base.results.find(t=>t.name===r.name).want)
 assert.equal(r.ok,r.want===r.got)
 if(r.errors.length||r.error)assert(!r.ok)
 assert(!r.cleanup&&/not attached/.test(r.postDetach))
 assert(r.trace.length>0&&r.trace.length<=7&&['limit','done','stop'].includes(r.end))
 for(const {usage:u,stop} of r.trace){
   assert(u.totalTokens>0&&u.input+u.cacheRead+u.cacheWrite+u.output===u.totalTokens)
   assert(!['error','aborted'].includes(stop))
 }
 const add=f=>sum(r.trace.map(f))
 const ids=r.trace.filter(x=>x.result).map(x=>JSON.stringify([x.action,x.result.target]))
 return {name:r.name,round:r.round,pass:+r.ok,strict:+(r.ok&&r.end==='done'),end:r.end,calls:r.trace.length,actions:ids.length,duplicates:ids.length-new Set(ids).size,errors:add(s=>s.errors?.length||0),ms:r.inputMs,modelMs:add(s=>s.modelMs),observeMs:sum(r.observations.map(o=>o.ms)),dispatchMs:add(s=>s.dispatchMs||0),input:add(s=>s.usage.input+s.usage.cacheRead+s.usage.cacheWrite),cached:add(s=>s.usage.cacheRead),output:add(s=>s.usage.output),tokens:add(s=>s.usage.totalTokens)}
})
const total=rs=>Object.fromEntries(Object.keys(rows[0]).filter(k=>typeof rows[0][k]==='number'&&k!=='round').map(k=>[k,sum(rs.map(r=>r[k]))]))
console.log(JSON.stringify({totals:total(rows),rounds:[1,2,3].map(i=>total(rows.filter(r=>r.round===i))),tasks:base.results.map(r=>({name:r.name,...total(rows.filter(x=>x.name===r.name))})),rows},null,2))
