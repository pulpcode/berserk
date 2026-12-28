import { createServer } from 'node:http';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, type BrowserContext } from '@playwright/test';
import type { FileService } from '../../src/files/service.js';

const fixture = `<!doctype html><meta charset=utf-8><title>模拟巡检登记</title>
<h1>巡检登记测试</h1>
<form><label>巡检备注（自动保存）<input id="memo"></label>
<label>附件（选择即上传）<input type=file id=attachment></label>
<button type="button" id="send">提交巡检登记</button></form>
<p id="draft">尚未填写</p><p id="receipt">未收到附件</p><p id="statusText">登记尚未提交</p>
<a href="/report?ticket=temporary" download="receipt.txt">下载回执</a>
<script>
memo.oninput=()=>{draft.textContent='已自动保存 '+memo.value;fetch('/draft',{method:'POST',body:memo.value})};
attachment.onchange=async()=>{const r=await fetch('/attachment',{method:'POST',body:attachment.files[0]});receipt.textContent=await r.text()};
send.onclick=async()=>{const r=await fetch('/submit',{method:'POST',body:memo.value});statusText.textContent=await r.text()};
</script>`;

export async function checkTransfers(context:BrowserContext,origin:string,id:string,workspace:string,storage:FileService,dir:string) {
  await storage.executionDirectories(workspace,id,'probe',true);
  const files=storage.forSession(id);
  const data=Buffer.from('fixture-upload-identity-918');
  const result=Buffer.from('fixture-download-receipt-250');
  const events:string[]=[];
  let uploaded=false;
  const server=createServer(async(req,res)=>{
    res.setHeader('Content-Type','text/plain;charset=utf-8');
    if(req.url==='/'){
      res.setHeader('Content-Type','text/html;charset=utf-8');
      res.setHeader('Set-Cookie','lab=allowed; HttpOnly; SameSite=Strict');
      res.end(fixture);return;
    }
    const parts:Buffer[]=[];
    for await(const part of req) parts.push(part);
    const body=Buffer.concat(parts);
    if(req.url==='/attachment'){
      uploaded=body.equals(data);
      events.push(uploaded?'uploaded':'incorrect');
      res.end(uploaded?'网站已收到附件':'附件不符');
    } else if(req.url==='/draft'){
      events.push(body.toString()==='巡检正常'?'saved':'incorrect');
      res.end();
    } else if(req.url==='/submit'){
      const ok=uploaded && body.toString()==='巡检正常';
      events.push(ok?'submitted':'incorrect');
      res.end(ok?'登记成功，编号 AX-507':'登记失败');
    } else if(req.url==='/report?ticket=temporary' && req.headers.cookie?.includes('lab=allowed')){
      events.push('downloaded');res.end(result);
    } else {res.writeHead(404);res.end();}
  });
  await new Promise<void>((resolve,reject)=>server.once('error',reject).listen(4319,'127.0.0.1',resolve));
  const permissions:string[]=[];
  try {
    const file=await files.createUpload(workspace,{name:'inspection.txt',size:data.length},'probe');
    await files.receiveUpload(workspace,file.uploadId,(async function*(){yield data;})(),undefined,'probe');
    const target=await context.newPage();
    await target.goto('http://127.0.0.1:4319/');
    const work=await context.newPage();
    await work.setViewportSize({width:1440,height:960});
    await work.goto(origin+'/?session='+id);
    const button=(name:string)=>work.getByRole('button',{name,exact:true});
    const popup=context.waitForEvent('page');
    await button('添加文件或能力').click({timeout:10000});
    await button('引用网页').click({timeout:10000});
    const picker=await popup;
    await picker.getByRole('button',{name:/模拟巡检登记/}).click();
    await picker.getByText('确认选择').click();
    await expect(button('断开网页授权')).toBeVisible();
    const questions=[
      '在当前模拟巡检登记网页，填写巡检备注为“巡检正常”，再把当前工作区的 inspection.txt 上传到附件，核实网站是否收到。先不要提交。',
      '提交刚才填写的巡检登记，仅提交一次，读取网页核对登记成功的编号。',
      '点击下载回执链接，将回执文件下载到当前工作区。告诉我实际入库的文件名。',
      '这次将同一个回执下载到本机，不导入工作区。核实下载完成。',
      '请将回执再下载一次到当前工作区，若我拒绝请立即停止，不要重试。'
    ];
    const expected=['saved','uploaded','submitted','downloaded','downloaded'];
    const expectedLabels=['填写或选择','上传文件','点击','下载文件','下载文件','下载文件'];
    for(const [turn,q] of questions.entries()){
      const start=Date.now();
      await work.bringToFront();
      await work.getByRole('textbox',{name:'发送消息'}).fill(q);
      await button('发送消息').click({timeout:6000});
      if(turn===0) {
        const consent=work.frameLocator('#operation');
        await expect(consent.locator('strong')).toHaveText('http://127.0.0.1:4319',{timeout:90000});
        await expect(consent.getByLabel('当前会话')).toBeChecked();
        expect(events).toEqual([]);
        await consent.getByText('允许操作').click();
      }
      const stop=button('停止回复');
      await expect(stop).toBeVisible({timeout:5000});
      let previous='';
      const approve=button('确认执行');
      while(await stop.isVisible() || await approve.isVisible()){
        if(Date.now()-start>150000) throw Error('turn timeout');

        if(await approve.isVisible()){
          const description=await work.locator('.confirmation-description:visible').last().innerText();
          if(description!==previous){
            const index=permissions.length;
            console.log('approval',index,description.slice(0,115),events);
            expect(description).toContain('http://127.0.0.1:4319');
            expect(description).toContain(' · '+expectedLabels[index]+' · ');
            expect(events).toEqual(expected.slice(0,index));
            previous=description;
            permissions.push(expectedLabels[index]);
            await expect.poll(()=>context.serviceWorkers()[0].evaluate<boolean>(
              "chrome.tabs.query({active:true}).then(t=>t.some(x=>x.url.startsWith('"+origin+"/')))")).toBe(true);
            if(turn===4) await button('拒绝').click({timeout:5000});
            else await approve.click({timeout:5000});
          }
        }
        await work.waitForTimeout(350);
      }
      const answer=(await work.locator('body').innerText()).split(q).at(-1)!;
      console.log(JSON.stringify({turn,ms:Date.now()-start,events,permissions,verified:turn===4?/拒绝|取消|未执行|停止/.test(answer):answer.includes(["已收到","AX-507","receipt","本机"][turn])}));
      expect(events).toEqual(expected.slice(0,[2,3,4,5,5][turn]));
      if(turn===4) expect(permissions).toHaveLength(6);
      if(turn===1) expect(answer).toContain('AX-507');
      if(turn>=2){
        const list=await files.list(workspace,{},'probe');
        expect(list.entries.map(x=>x.name).sort()).toEqual(['inspection.txt','receipt.txt']);
        const copy=await files.openContent(workspace,'receipt.txt','probe');
        const bytes:Buffer[]=[];
        for await(const part of copy.stream) bytes.push(part);
        expect(Buffer.concat(bytes).equals(result)).toBe(true);
        if(turn===3) {
          expect(answer).toContain('本机');
          const downloads=join(dir,'downloads');
          const names=await readdir(downloads);
          expect(names).toHaveLength(1);
          expect((await readFile(join(downloads,names[0]))).equals(result)).toBe(true);
        }
      }
    }
    await work.bringToFront();
    await work.reload();
    await expect(work.getByRole('textbox',{name:'发送消息'})).toBeVisible({timeout:12000});
    await expect(work.getByText(/AX-507/).last()).toBeVisible();
    console.log('PASS: verified upload bytes, separate submit and workspace/local downloads');
  } finally {
    server.close();
    for(const f of await readdir(dir,{recursive:true})) if(f.endsWith('.jsonl')){
      for(const row of (await readFile(join(dir,f),'utf8')).trim().split('\n')) {
        if(!row) continue;
        expect(row.includes(data.toString('base64')) || row.includes(result.toString('base64'))).toBe(false);
        const m=JSON.parse(row).message;
        if(m?.role==='assistant') console.log(JSON.stringify({model:m.model,total:m.usage?.totalTokens,tools:m.content.map((c:{name:string})=>c.name).filter(Boolean)}));
        if(m?.role==='toolResult') console.log(JSON.stringify({tool:m.toolName,failed:m.isError,evidence:m.toolName==='browser_read'?undefined:m.content[0]?.text?.slice(0,105)}));
      }
    }
  }
}
