const fs=require('node:fs'),assert=require('node:assert/strict'),crypto=require('node:crypto')
const data=JSON.parse(fs.readFileSync(process.argv[2])),base=JSON.parse(fs.readFileSync(process.argv[3]))
for(const k of ['model','goals','fixtures','prompt','browser','platform','arch','node','playwright'])assert.deepEqual(data[k],base[k])
assert.equal(data.scriptHash,crypto.createHash('sha256').update(fs.readFileSync('ab.cjs')).digest('hex'))
const tasks=Object.keys(base.goals),expected=[]
for(let round=1;round<=3;round++) for(const [i,name] of tasks.entries())for(const mode of (round+i)%2?['A2','A4']:['A4','A2'])expected.push([mode,round,name])
assert.deepEqual(data.results.map(r=>[r.mode,r.round,r.name]),expected)
const targets={
 'react-query':[['fill',/^textbox/]],'same-frame':[['fill',/^form textbox/]],
 'selenium-form':[['fill',/textbox Text input/],['set_checked',/checkbox Default checkbox/],['select',/combobox Dropdown \(select\)/]],
 'react-add':[['fill',/textbox What needs/]],'react-check':[['fill',/textbox What needs/],['set_checked',/checkbox Toggle Todo/]],
 'delayed-date':[['select',/^combobox/]],'enter-submit':[['fill',/^form textbox/]],'editor':[['fill',/^editor/]]}
const sum=a=>a.reduce((x,y)=>x+y,0)
const rows=data.results.map(r=>{
 assert.equal(r.want,base.results.find(t=>t.name===r.name).want)
 assert.equal(r.ok,r.got===r.want)
 assert(!r.cleanup&&/not attached/.test(r.postDetach))
 assert(r.trace.length>0&&r.trace.length<=7&&['limit','done','stop'].includes(r.end))
 assert.equal(r.schemas.length,r.mode==='A2'?6:4)
 const calls=[]
 for(const s of r.trace){
   const u=s.usage
   assert(u.totalTokens>0&&u.input+u.cacheRead+u.cacheWrite+u.output===u.totalTokens)
   assert(!['error','aborted'].includes(s.stop))
   for(const x of s.reply.filter(x=>x?.name)){
    const line=r.observations[s.snapshotIndex].s.output.split('\n').find(l=>l.startsWith(x.args.ref+' '))
    calls.push({name:x.name.slice(8),target:line?.replace(/^e\d+ /,'')||'',args:x.args})
   }
 }
 const scores=(targets[r.name]||[]).map(([kind,re])=>{
  const want=r.mode==='A4'?'set':kind, matched=calls.filter(c=>re.test(c.target))
  const first=matched[0]?.name||'missing'
  const correct=matched.find(c=>c.name===want)
  return {kind,first,hit:+(first===want),eventual:+!!correct,typed:+(!!correct&&typeof(correct.args.checked??correct.args.value)===(kind==='set_checked'?'boolean':'string'))}
 })
 const add=f=>sum(r.trace.map(f))
 const u0=r.trace[0].usage
 return {mode:r.mode,round:r.round,name:r.name,scores,end:r.end,pass:+r.ok,strict:+(r.ok&&r.end==='done'),falseDone:+(!r.ok&&r.end==='done'),steps:r.trace.length,tools:calls.length,errors:add(s=>s.errors?.length||0),skips:add(s=>+(s.result?.dispatched===false)),mixed:add(s=>+(s.reply.some(x=>typeof x==='string'&&x.includes('DONE'))&&s.reply.some(x=>x?.name))),ms:r.inputMs,modelMs:add(s=>s.modelMs),obsMs:sum(r.observations.map(o=>o.ms)),firstInput:u0.input+u0.cacheRead+u0.cacheWrite,input:add(s=>s.usage.input+s.usage.cacheRead+s.usage.cacheWrite),cached:add(s=>s.usage.cacheRead),output:add(s=>s.usage.output),tokens:add(s=>s.usage.totalTokens),targetCount:scores.length,firstHits:sum(scores.map(x=>x.hit)),eventual:sum(scores.map(x=>x.eventual)),typed:sum(scores.map(x=>x.typed))}
})
const agg=rs=>({...Object.fromEntries(Object.keys(rows[0]).filter(k=>typeof rows[0][k]==='number'&&k!=='round').map(k=>[k,sum(rs.map(r=>r[k]))])),medianMs:rs.map(r=>r.ms).sort((a,b)=>a-b)[Math.floor(rs.length/2)]})
const output={}
for(const mode of ['A2','A4']){
 const selected=rows.filter(r=>r.mode===mode)
 assert.equal(agg(selected).targetCount,33)
 output[mode]={total:agg(selected),rounds:[1,2,3].map(n=>agg(selected.filter(r=>r.round===n))),tasks:Object.fromEntries(tasks.map(n=>[n,agg(selected.filter(r=>r.name===n))])),rows:selected}
}
console.log(JSON.stringify(output,null,2))
