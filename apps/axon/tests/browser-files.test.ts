import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, onTestFinished, vi } from 'vitest';
import { WorkspaceStore } from '../src/workspaces/store.js';
import { FileService } from '../src/files/service.js';
import { BrowserFiles, browserFileLimit, requestsLocalDownload } from '../src/pi/browser-files.js';
import { browserActionTools } from '../src/pi/browser-actions.js';
import { BrowserSnapshot } from '../src/pi/browser-snapshot.js';
import { ApprovalEngine, SessionApprovalStore } from '../src/pi/approval-engine.js';
import type { ConfirmationInteraction } from '../src/contracts/interactions.js';

async function setup() {
  const dir=await mkdtemp(join(tmpdir(),'browser-files-'));
  onTestFinished(()=>rm(dir,{recursive:true,force:true}));
  const store=await WorkspaceStore.open(dir);
  const ws=store.list().defaultWorkspaceId;
  const files=new FileService(store);
  await files.initialize();
  const root=files.filesDirectory(ws);
  await writeFile(join(root,'report.txt'),'approved');
  return {files,root,ws,adapter:new BrowserFiles(files,ws,store.get(ws).seatId,false)};
}
it('confines browser imports and upload candidates to the current chat, even with identical project names', async () => {
  const {files,ws,adapter} = await setup();
  const seat = files.workspaces.get(ws).seatId;
  const create = async () => {
    const id = randomUUID();
    await files.workspaces.bind(id, ws, seat);
    await files.executionDirectories(ws, id, seat, true);
    return new BrowserFiles(files.forSession(id), ws, seat, false);
  };
  const a = await create();
  const b = await create();
  expect(adapter.importHint).toContain('同区会话可见');
  expect(a.importHint).toContain('其他对话不可见');
  await expect(a.version('report.txt')).rejects.toThrow();
  const content = Buffer.from('isolated').toString('base64');
  expect(await a.save('report.txt', content)).toBe('report.txt');
  expect((await a.copy(await a.version('report.txt'))).data).toBe(content);
  expect((await adapter.copy(await adapter.version('report.txt'))).data).toBe(Buffer.from('approved').toString('base64'));
  expect(await b.candidates('report')).toEqual([]);
  await expect(b.version('report.txt')).rejects.toThrow();
});
it('pins a scoped version and blocks replacements, links, oversize and private files',async()=>{
  const {adapter,root,files,ws}=await setup();
  const ref=await adapter.version('report.txt');
  expect((await adapter.copy(ref)).data).toBe(Buffer.from('approved').toString('base64'));
  await writeFile(join(root,'report.txt'),'replaced');
  await expect(adapter.copy(ref)).rejects.toThrow();
  await symlink('report.txt',join(root,'link.txt'));
  await writeFile(join(root,'large.txt'),Buffer.alloc(browserFileLimit+1));
  for(const path of ['AGENTS.txt','.env.txt','config.txt','credentials.csv']) await writeFile(join(root,path),'private');
  for(const path of ['link.txt','../report.txt','/etc/hosts','AGENTS.txt','.env.txt','config.txt','credentials.csv','large.txt'])
    await expect(adapter.version(path)).rejects.toThrow();
  expect((await adapter.candidates('report')).map(f=>f.path)).toEqual(['report.txt']);
  expect(await adapter.candidates('credentials')).toEqual([]);
  await writeFile(join(root,'data.txt'),'password=sample');
  await expect(adapter.copy(await adapter.version('data.txt'))).rejects.toThrow();
  await expect(new BrowserFiles(files,ws,'other-seat',false).version('report.txt')).rejects.toThrow();
});
it('imports atomically with collision protection, validates content and honours cancellation',async()=>{
  const {adapter,ws,files}=await setup();
  const data=Buffer.from('again').toString('base64');
  const path=await adapter.save('report.txt',data);
  expect(path).not.toBe('report.txt');
  expect((await adapter.version('report.txt')).size).toBe(8);
  expect((await adapter.version(path)).size).toBe(5);
  const bad=[['../report.txt',data],['AGENTS.md',data],['bad.pdf',data],['bad.txt','!'],['bad.txt',Buffer.from('<html>').toString('base64')],['big.csv',Buffer.alloc(browserFileLimit+1).toString('base64')]];
  for(const [name,body] of bad) await expect(adapter.save(name,body)).rejects.toThrow();
  await expect(adapter.save('stop.txt',data,AbortSignal.abort())).rejects.toThrow();
  expect((await files.list(ws)).total).toBe(2);
});
it.each(['auto','manual'] as const)('requires one approval per transfer in %s mode',async mode=>{
  const {adapter}=await setup();
  const channel=new BrowserSnapshot(new AbortController().signal);
  channel.observed=true;
  const request=vi.spyOn(channel,'request').mockResolvedValue(JSON.stringify({risk:'routine',token:'one',name:'receipt.txt',target:'test'}));
  const tools=browserActionTools(channel,'http://127.0.0.1:4319',vi.fn(),vi.fn(),adapter);
  const review=vi.fn(async (item:ConfirmationInteraction):Promise<ConfirmationInteraction>=>({...item,status:'approved',approvedScope:'once'}));
  const engine=new ApprovalEngine({mode,store:new SessionApprovalStore(),reviewer:{review},authorize:vi.fn()});
  const record=vi.fn();
  for(const kind of ['upload','download']){
    const tool=tools.find(t=>t.name==='browser_'+kind)!;
    const args:Record<string,unknown>=kind==='upload'?{ref:'e1',path:'report.txt'}:{ref:'e1'};
    const evaluate=(id:string)=>engine.evaluate(tool,{toolCallId:id,args,rawArgs:args},{
      workspaceId:'w',sessionId:'s',seatId:'seat',requestId:'r',origin:{kind:'main'},authorize:vi.fn(),record,
    });
    review.mockImplementationOnce(async item=>({...item,status:'rejected'}));
    expect(await evaluate(kind+'1')).toMatchObject({block:true});
    const exec=(id:string)=>tool.execute(id,args,undefined,undefined,{} as never);
    await expect(exec(kind+'1')).rejects.toThrow();
    await evaluate(kind+'2');
    expect(review.mock.calls.at(-1)![0].allowSessionApproval).toBe(false);
    const data=Buffer.from('approved').toString('base64');
    request.mockResolvedValueOnce(JSON.stringify({dispatch:'sent',effect:'changed',postcondition:'met',evidence:'ok',data}));
    const response=await exec(kind+'2');
    expect(JSON.stringify([response,record.mock.calls,review.mock.calls])).not.toContain(data);
    await expect(exec(kind+'2')).rejects.toThrow();
    await evaluate(kind+'3');
    if(kind==='download'){
      args.destination='local';
      expect(await evaluate('local')).toMatchObject({block:true});
    }
  }
  expect(review).toHaveBeenCalledTimes(6);
  expect(request.mock.calls.filter(call=>call[2]?.phase==='execute')).toHaveLength(2);
});

it('requires an explicit local destination',()=>{
  expect(requestsLocalDownload('下载到本机')).toBe(true);
  for(const text of ['下载回执','下载到当前工作区，不要保存到本机','网页摘录（站点） 下载到本机','do not save locally'])
    expect(requestsLocalDownload(text)).toBe(false);
});
