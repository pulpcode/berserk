import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, readdir, rename, rm, stat, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { afterEach, expect, it, vi } from 'vitest';
import { WorkspaceStore } from '../../src/workspaces/store.js';
import { FileService, type OpenFile } from '../../src/files/service.js';

const temp: string[] = [];
afterEach(async () => {
  vi.useRealTimers();
  for (const path of temp.splice(0)) await rm(path, { recursive: true, force: true });
});

async function fixture() {
  const path = await mkdtemp(join(tmpdir(), 'axon-chat-files-'));
  temp.push(path);
  const store = await WorkspaceStore.open(path);
  const workspace = store.get().id;
  const first = randomUUID(), second = randomUUID();
  await store.bind(first, workspace);
  await store.bind(second, workspace);
  const owner = { sessionId: first, requestId: randomUUID(), seatId: store.seatId, actorUserId: 'alice', isolated: true };
  const other = { ...owner, sessionId: second, requestId: randomUUID() };
  const files = new FileService(store);
  await files.initialize();
  const project = files.filesDirectory(workspace);
  const dirs = await files.executionDirectories(workspace, first, store.seatId, true);
  const upload = async (name: string, body: string) => {
    const { uploadId } = await files.createUpload(workspace, {name, size: Buffer.byteLength(body), purpose: 'chat'}, store.seatId, 'alice');
    return files.receiveUpload(workspace, uploadId, Readable.from([Buffer.from(body)]), undefined, store.seatId, 'alice');
  };
  return { files, store, workspace, first, second, owner, other, project, dirs, upload };
}
async function text(file: OpenFile) {
  let value = '';
  for await (const chunk of file.stream) value += chunk.toString();
  return value;
}

it('keeps draft content private to its uploader, cancels only drafts and leaves the project empty', async () => {
  const { files, workspace, first, upload, dirs, project } = await fixture();
  const draft = await upload('计划.md', '草稿');
  expect(draft).toMatchObject({ purpose: 'chat', status: 'completed', name: '计划.md' });
  expect(draft.path).toBeUndefined();
  expect(Date.parse(draft.expiresAt!)).toBeGreaterThan(Date.now());
  const id = draft.uploadId;
  expect(await text(await files.openDraft(workspace, id, undefined, 'alice'))).toBe('草稿');
  await expect(files.openDraft(workspace, id, undefined, 'bob')).rejects.toMatchObject({ statusCode: 404 });
  await expect(files.cancelUpload(workspace, id, undefined, 'bob')).rejects.toMatchObject({ statusCode: 404 });
  await expect(files.openInput(workspace, first, id)).rejects.toMatchObject({ statusCode: 404 });
  await expect(files.resolveInputs(workspace, { uploadIds: [id] })).rejects.toThrow();
  expect(await readdir(project)).toEqual([]);
  expect(await readdir(dirs.inputsDir)).toEqual([]);
  expect(await files.cancelUpload(workspace, id, undefined, 'alice')).toMatchObject({ status: 'cancelled' });
  expect(await readdir(join(files.storageDirectory(workspace), 'drafts'))).toEqual([]);
  await expect(files.openDraft(workspace, id, undefined, 'alice')).rejects.toMatchObject({ statusCode: 410 });
});

it('checks a whole message before reserving, survives restart and never exposes pending or foreign files', async () => {
  const { files, store, workspace, first, second, owner, other, upload, dirs, project } = await fixture();
  const a = await upload('a.txt', 'aaa'), b = await upload('a.txt', 'bbb');
  const attachments = [{uploadId:a.uploadId}, {uploadId:b.uploadId}];
  await expect(files.prepareInputs(workspace, { attachments: [...attachments, {path:'missing'}] }, owner)).rejects.toMatchObject({code:'FILE_NOT_FOUND'});
  await expect(files.prepareInputs(workspace, { attachments }, {...owner,actorUserId:'bob'})).rejects.toMatchObject({statusCode:404});
  const refs = await files.prepareInputs(workspace, { attachments }, owner);
  expect(refs.map(f=>f.path)).toEqual([a.uploadId+'/a.txt',b.uploadId+'/a.txt']);
  await expect(files.cancelUpload(workspace, a.uploadId, undefined, 'alice')).rejects.toMatchObject({code:'ATTACHMENT_RESERVED'});
  await expect(files.prepareInputs(workspace, { attachments }, other)).rejects.toMatchObject({code:'ATTACHMENT_RESERVED'});
  const restart = new FileService(store);
  await restart.initialize();
  await restart.reconcileInputs(() => undefined);
  expect(await readdir(dirs.inputsDir)).toEqual([]);
  await expect(restart.cancelUpload(workspace, b.uploadId, undefined, 'alice')).rejects.toMatchObject({code:'ATTACHMENT_RESERVED'});
  await restart.reconcileInputs((s,r) => s === first && r === owner.requestId);
  expect(await readFile(join(dirs.inputsDir,refs[0].path),'utf8')).toBe('aaa');
  expect(await text(await restart.openInput(workspace, first,b.uploadId))).toBe('bbb');
  await expect(restart.openDraft(workspace,a.uploadId,undefined,'alice')).rejects.toMatchObject({statusCode:404});
  await expect(restart.openInput(workspace,second,a.uploadId)).rejects.toMatchObject({statusCode:404});
  await expect(restart.prepareInputs(workspace,{ attachments:[{inputId:a.uploadId}] },other)).rejects.toMatchObject({statusCode:404});
  expect((await restart.cancelUpload(workspace,a.uploadId,undefined,'alice')).status).toBe('completed');
  const again = await restart.prepareInputs(workspace,{ attachments:[{inputId:a.uploadId}] },owner);
  expect(again).toEqual(refs.slice(0,1));
  await restart.verifySessionInput(workspace,first,refs[0]);
  expect(await readdir(project)).toEqual([]);
  expect(await readdir(join(files.storageDirectory(workspace),'drafts'))).toEqual([]);
});

it('releases failed submissions, rejects expired drafts and never collects a reserved batch', async () => {
  vi.useFakeTimers({toFake:['Date']});
  const {store, files,workspace,owner,upload,first}=await fixture();
  const draft=await upload('xx.md','doc');
  const attachments=[{uploadId:draft.uploadId}];
  await files.prepareInputs(workspace,{attachments},owner);
  await files.settleInputs(workspace,first,owner.requestId,false);
  await files.prepareInputs(workspace,{attachments},owner);
  const expired=await upload('old.txt','old');
  vi.setSystemTime(Date.now()+25*60*60*1000);
  await expect(files.openDraft(workspace,expired.uploadId,undefined,'alice')).rejects.toMatchObject({code:'DRAFT_EXPIRED'});
  const restart=new FileService(store);
  await restart.initialize();
  await restart.reconcileInputs(()=>true);
  expect(await text(await restart.openInput(workspace,first,draft.uploadId))).toBe('doc');
  await expect(restart.prepareInputs(workspace,{attachments:[{uploadId:expired.uploadId}]},owner)).rejects.toMatchObject({code:'DRAFT_EXPIRED'});
  expect(await readdir(join(files.storageDirectory(workspace),'drafts'))).toEqual([]);
});

it.each(['reservations', 'uploads'])('retains a damaged %s record without blocking another session on restart', async kind => {
  vi.useFakeTimers({ toFake: ['Date'] });
  const { files, workspace, store, owner, other, first, second, upload } = await fixture();
  const a = await upload('a.txt', 'aaa'), b = await upload('b.txt', 'bbb');
  await files.prepareInputs(workspace, { attachments: [{ uploadId: a.uploadId }] }, owner);
  await files.prepareInputs(workspace, { attachments: [{ uploadId: b.uploadId }] }, other);
  const root = files.storageDirectory(workspace);
  const damaged = join(root, kind, (kind === 'reservations' ? first : a.uploadId) + '.json');
  const healthy = await readFile(damaged);
  await writeFile(damaged, '{');
  vi.setSystemTime(Date.now() + 25 * 60 * 60 * 1000);
  const restart = new FileService(store);
  const failures: string[] = [];
  await restart.initialize();
  await restart.reconcileInputs(() => true, session => failures.push(session));
  expect(failures).toEqual([first]);
  expect(await readFile(join(root, 'drafts', a.uploadId, 'a.txt'), 'utf8')).toBe('aaa');
  expect(await text(await restart.openInput(workspace, second, b.uploadId))).toBe('bbb');
  await expect(restart.cancelUpload(workspace, a.uploadId, undefined, 'alice')).rejects.toThrow();
  await writeFile(damaged, healthy);
  await restart.initialize();
  await restart.reconcileInputs(() => true);
  expect(await text(await restart.openInput(workspace, first, a.uploadId))).toBe('aaa');
});

it('finishes an interrupted rename and rejects same-size damage to a committed original', async () => {
  const { files, workspace, store, owner, first, dirs, upload } = await fixture();
  const { uploadId } = await upload('a.txt', 'abc');
  await files.prepareInputs(workspace, { attachments: [{ uploadId }] }, owner);
  await rename(join(files.storageDirectory(workspace), 'drafts', uploadId), join(dirs.inputsDir, uploadId));
  const restart = new FileService(store);
  await restart.initialize();
  await restart.reconcileInputs(() => true);
  expect(await text(await restart.openInput(workspace, first, uploadId))).toBe('abc');
  await writeFile(join(dirs.inputsDir, uploadId, 'a.txt'), 'xyz');
  await expect(restart.openInput(workspace, first, uploadId)).rejects.toMatchObject({ code: 'RESOURCE_STATE_INVALID' });
});

it('counts draft quota per actor, reclaims expired bytes and checks authorization at commit time', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  const { store, workspace } = await fixture();
  const files = new FileService(store, { maxFileBytes: 3, maxAttachments: 1 });
  await files.initialize();
  const create = (actor = 'alice') => files.createUpload(workspace, { name: 'a.txt', size: 3, purpose: 'chat' }, undefined, actor);
  const initial = await Promise.allSettled([create(), create()]);
  expect(initial.map(outcome => outcome.status).sort()).toEqual(['fulfilled', 'rejected']);
  const { uploadId } = await create('bob');
  await files.receiveUpload(workspace, uploadId, Readable.from([Buffer.from('abc')]), undefined, undefined, 'bob');
  await expect(create('bob')).rejects.toMatchObject({ code: 'DRAFT_LIMIT' });
  vi.setSystemTime(Date.now() + 25 * 60 * 60 * 1000);
  const next = await create('bob');
  expect(await readdir(join(files.storageDirectory(workspace), 'drafts'))).toEqual([]);
  const deny = () => { throw new Error('auth expired'); };
  await expect(files.receiveUpload(workspace, next.uploadId, Readable.from([Buffer.from('abc')]), undefined, undefined, 'bob', deny)).rejects.toThrow('auth expired');
  expect(await readdir(join(files.storageDirectory(workspace), 'drafts'))).toEqual([]);
  expect((await create('bob')).status).toBe('pending');
});

it('pins delivery bytes, retains order, serves a session-private work directory and saves independent project copies once', async () => {
  const {files,workspace,first,second,owner,other,upload,dirs,project}=await fixture();
  const scoped=files.forSession(first);
  const otherDirs=await files.executionDirectories(workspace, second, undefined, true);
  expect(otherDirs.inputsDir).not.toBe(dirs.inputsDir);
  expect(otherDirs.logsDir).not.toBe(dirs.logsDir);
  expect(dirs.projectDir).toBe(project);
  const name='同名.md';
  await writeFile(join(project,name),'project');
  await writeFile(join(dirs.workspaceDir,name),'delivered');
  const {downloadId}=await scoped.publish(workspace,{sessionId:first,requestId:randomUUID(),toolCallId:'file_output',path:name});
  await writeFile(join(dirs.workspaceDir,name),'unpublished update');
  const {uploadId}=await upload(name,'my attachment');
  const [projectFile]=await files.resolveInputs(workspace,{fileRefs:[{path:name}]});
  const attachments=[{downloadId},{path:name,hash:projectFile.hash},{uploadId}];
  const refs=await files.prepareInputs(workspace,{attachments},owner);
  expect(refs.map(f=>f.source)).toEqual(['output','project','input']);
  await files.settleInputs(workspace,first,owner.requestId,true);
  expect(await readFile(join(dirs.inputsDir,refs[0].path),'utf8')).toBe('delivered');
  expect((await stat(join(dirs.inputsDir,refs[0].path))).nlink).toBe(1);
  expect(await readdir(otherDirs.inputsDir)).toEqual([]);
  expect(await readdir(otherDirs.workspaceDir)).toEqual([]);
  await expect(files.prepareInputs(workspace,{attachments:[{downloadId}]},other)).rejects.toMatchObject({statusCode:404});
  await expect(files.saveToProject(workspace,second,{downloadId})).rejects.toMatchObject({statusCode:404});
  const save = (copy=false) => files.saveToProject(workspace,first,{downloadId},undefined,copy);
  const results = await Promise.all([save(),save()]);
  expect(results[0]).toEqual(results[1]);
  expect(results[0]).toMatchObject({path:'同名 (1).md',state:'current'});
  const saved = join(project,results[0].path);
  expect(await readFile(saved,'utf8')).toBe('delivered');
  await writeFile(saved,'different version');
  expect((await save()).state).toBe('changed');
  expect(await text(await files.openDownload(workspace,downloadId))).toBe('delivered');
  await unlink(saved);
  expect((await save()).state).toBe('missing');
  expect(await readdir(project)).toEqual([name]);
  expect((await save(true)).state).toBe('current');
  await expect(files.saveToProject(workspace, first, {inputId: uploadId}, undefined, false, () => { throw new Error('auth expired'); })).rejects.toThrow('auth expired');
  const attachment=await files.saveToProject(workspace,first,{inputId:uploadId});
  expect(await readFile(join(project,attachment.path),'utf8')).toBe('my attachment');
  await writeFile(join(project,name),'project changed');
  await expect(files.prepareInputs(workspace,{attachments:[attachments[1]]},owner)).rejects.toMatchObject({code:'FILE_HASH_MISMATCH'});
});
