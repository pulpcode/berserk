// Run next to results.json and snapshot.cjs. Pass framework-lab/main-pp.json as argv[2].
const fs=require('node:fs'), assert=require('node:assert/strict'),crypto=require('node:crypto')
const enc=require('js-tiktoken').getEncoding('o200k_base')
const data=require('./results.json'),base=JSON.parse(fs.readFileSync(process.argv[2]))
assert.equal(crypto.createHash('sha256').update(fs.readFileSync('snapshot.cjs')).digest('hex'),data.scriptHash)
for(const key of ['browser','platform','node','arch','playwright','fixtures'])assert.deepEqual(data[key],base[key])
const modes=process.argv[3]==='hybrid'?['hybrid']:['ax','full','raw','local']
assert.equal(data.results.length,75*modes.length)
const stat=a=>{
 const b=a.slice().sort((x,y)=>x-y),r=n=>+n.toFixed(2)
 return b.length?{n:b.length,p50:r(b[Math.ceil(.5*b.length)-1]),p95:r(b[Math.ceil(.95*b.length)-1]),mean:r(b.reduce((x,y)=>x+y,0)/b.length),sum:r(b.reduce((x,y)=>x+y,0))}:null
}
const summary={}
for(const mode of modes){
 const rows=data.results.filter(r=>r.mode===mode)
 assert.equal(rows.length,75)
 for(const b of base.results){
   const matches=rows.filter(r=>r.name===b.name&&r.round===b.round)
   assert.equal(matches.length,1)
   const r=matches[0]
   assert.deepEqual(r.want,b.want)
   assert.equal(r.ok,r.got===r.want)
   assert.deepEqual(r.errors,[])
   assert(!r.cleanup&&/not attached/.test(r.postDetach))
   assert.equal(r.steps.length,({'react-query':4,'same-frame':2,'water-list':2,'selenium-form':3,datepicker:2,'react-add':2,'react-check':3,'delayed-date':2,'enter-submit':2})[r.name]||1)
   for(const s of r.steps){
     assert(s.snapshotMs>=0&&s.axMs>=0)
     if(s.done)assert(s.found&&s.ref&&s.bound)
     s.tokens=enc.encode(s.output).length
     assert(s.output.split('\n').length<=40&&Buffer.byteLength(s.output)<=6144)
   }
 }
 const all=rows.flatMap(r=>r.steps),ok=rows.filter(r=>r.ok).length
 const stats=steps=>Object.fromEntries(['axMs','snapshotMs','total','tokens','resolveMs','domMs'].map(k=>[k,stat(steps.map(s=>s[k]).filter(Number.isFinite))]))
 const sums=rows.map(r=>r.steps.reduce((sum,s)=>sum+s.tokens,0))
 const tasks=Object.fromEntries([...new Set(rows.map(r=>r.name))].map(name=>{
   const group=rows.filter(r=>r.name===name)
   return [name,{ok:group.filter(r=>r.ok).length,steps:group[0].steps.map(s=>s.goal),failures:group.filter(r=>!r.ok).map(r=>r.error||r.got||'assertion'),...stats(group.map(r=>r.steps.at(-1)))}]
 }))
 summary[mode]={ok,attempts:all.length,found:all.filter(s=>s.found).length,refs:all.filter(s=>s.ref).length,bound:all.filter(s=>s.bound).length,done:all.filter(s=>s.done).length,clipped:all.filter(s=>s.candidates>40).length,all:stats(all),taskTokens:stat(sums),perSuccess:+(stat(sums).sum/ok).toFixed(2),tasks}
}
console.log(JSON.stringify(summary,null,2))
