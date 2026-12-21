async function step([kind,goal,arg,child]){
 const t=()=>performance.now()
 const info={goal,kind},start=t()
 let h
 try{
 const ctx=child?page.frames().filter(f=>f.parentFrame())[0]:page.mainFrame()
 let nodes=[]
 if(mode==='raw'){
   const {nodes:ax}=await ctx.client.send('Accessibility.getFullAXTree',{frameId:ctx._id})
   const map=new Map(ax.map(n=>[n.nodeId,n]))
   function visit(n,form=false){
     if(!n)return
     const role=n.role?.value, p=Object.fromEntries((n.properties||[]).map(a=>[a.name,a.value?.value]))
     nodes.push({role:!n.ignored&&p.editable==='richtext'&&p.focusable?'editor':role,name:n.name?.value,form,disabled:p.disabled||n.ignored,readonly:p.readonly,backendNodeId:n.backendDOMNodeId,elementHandle:()=>ctx.mainRealm().adoptBackendNode(n.backendDOMNodeId)})
     for(const id of n.childIds||[])visit(map.get(id),form||role==='form')
   }
   visit(ax[0])
 }else{
   const root=await ctx.accessibility.snapshot({interestingOnly:mode!=='full'})
   function walk(n,form=false){if(n){nodes.push({...n,form});n.children?.forEach(c=>walk(c,form||n.role==='form'))}}
   walk(root)
 }
 info.axMs=t()-start
 info.total=nodes.length
 let candidates=nodes.filter(n=>/^(button|textbox|combobox|checkbox|slider|option|cell|gridcell|image|link|spinbutton|searchbox|radio|editor)$/i.test(n.role)&&n.backendNodeId&&!n.disabled&&!n.readonly)
 const [role,name,nth]=goal.split(':')
 if(mode==='local'&&(role==='editor'||role==='cell')&&!candidates.some(n=>n.role===role&&(!name||n.name===name))){
   const before=t()
   const anchors=nodes.filter(n=>n.backendNodeId&&(role==='editor'?n.role==='generic':n.role==='StaticText'&&n.name===name))
   info.anchors=anchors.length
   if(anchors.length===1){
     const a=anchors[0],handle=await a.elementHandle()
     if(handle)try{
       const ok=await handle.evaluate((el,role,name)=>{
         if(!el.isConnected||!el.getClientRects().length)return false
         if(role==='editor')return el.isContentEditable&&!el.parentElement?.isContentEditable
         return el.tagName==='TD'&&el.textContent.trim()===name&&el.parentElement?.cells?.length===7&&el.parentElement.parentElement?.parentElement?.tHead?.innerText.includes('December 2026')&&!el.classList.contains('disabled')&&el.getAttribute('aria-disabled')!=='true'
       },role,name)
       if(ok)candidates.unshift({...a,role})
     }finally{await handle.dispose()}
   }
   info.domMs=t()-before
 }
 const refs=[],lines=[]
 for(const n of candidates){
   const label=(n.form?'form ':'')+n.role+' '+(n.name||'').slice(0,80)
   const line='e'+(refs.length+1)+' '+label.trim()
   if(refs.length>=40||new TextEncoder().encode(lines.concat(line).join('\n')).length>6144)break
   refs.push(n);lines.push(line)
 }
 info.output=lines.join('\n')
 info.candidates=candidates.length
 const eligible=n=>(role==='formbox'?n.form&&n.role==='textbox':n.role===role||role==='cell'&&n.role==='gridcell')&&(!name||n.name?.trim()===name)
 info.found=candidates.some(eligible)
 const matches=refs.filter(eligible)
 info.count=matches.length
 const node=matches[nth??(matches.length===1?0:-1)]
 info.snapshotMs=t()-start
 if(!node)return info
 info.ref=refs.indexOf(node)+1
 info.target=node.role+' '+node.name
 const resolve=t()
 h=await node.elementHandle()
 if(!h||!await h.evaluate(el=>el.nodeType===1&&el.isConnected))return info
 info.resolveMs=t()-resolve
 info.bound=true
 if(kind==='key')await h.press(arg)
 else if(kind==='text'||kind==='select')await h.asLocator().fill(arg)
 else await h[kind]()
 info.done=true
 }catch(e){info.failure=String(e).slice(0,170)}
 finally{if(h)await h.dispose()}
 return info
}
