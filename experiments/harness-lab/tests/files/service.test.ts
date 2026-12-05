import { readAttachedReference } from '../../src/authoring/reference-input.js';
import { unzipSync } from 'fflate';
import type { AuthoringProposal } from '../../src/contracts/authoring.js';
import { exportAuthoringProposal } from '../../src/authoring/export.js';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile, readFile, symlink, mkdir, unlink, rename, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { afterEach, describe, expect, it } from 'vitest';
import { WorkspaceStore } from '../../src/workspaces/store.js';
import { disposeSubagentScratch, FileService } from '../../src/files/service.js';
const dirs: string[] = [];
afterEach(async () => { for (const dir of dirs.splice(0)) await rm(dir, {recursive: true, force: true}); });
async function setup(maxFileBytes = 1024 * 1024) {
  const dir = await mkdtemp(join(tmpdir(), 'berserk-files-')); dirs.push(dir);
  const workspaces = await WorkspaceStore.open(dir); const workspaceId = workspaces.list().defaultWorkspaceId;
  const files = new FileService(workspaces, {maxFileBytes}); await files.initialize();
  return {dir, workspaces, workspaceId, files, root: files.filesDirectory(workspaceId)};
}
async function contents(stream: Readable) { let out = ''; for await (const chunk of stream) out += String(chunk); return out; }
describe('ordinary workspace file storage', () => {
  it('publishes simultaneous same-name uploads without overwrite, retains them after chip cancellation, resolves current contents', async () => {
    const {files, workspaceId, root} = await setup();
    const [a,b] = await Promise.all([files.createUpload(workspaceId, {name:'方案.md', size:3}), files.createUpload(workspaceId, {name:'方案.md', size:3})]);
    const saved = await Promise.all([files.receiveUpload(workspaceId,a.uploadId,Readable.from([Buffer.from('one')])),files.receiveUpload(workspaceId,b.uploadId,Readable.from([Buffer.from('two')]))]);
    expect(new Set(saved.map(item => item.path)).size).toBe(2);
    expect(await contents((await files.openContent(workspaceId,saved[0].path!)).stream)).toBe('one');
    expect((await files.cancelUpload(workspaceId,a.uploadId)).status).toBe('completed');
    await writeFile(join(root,saved[0].path!), 'modified');
    expect((await files.resolveInputs(workspaceId,{uploadIds:[a.uploadId]}))[0].size).toBe(8);
    await unlink(join(root,saved[0].path!));
    await expect(files.resolveInputs(workspaceId,{uploadIds:[a.uploadId]})).rejects.toMatchObject({code:'FILE_NOT_FOUND'});
  });
  it('rejects a changed attachment even when its path and size still match', async () => {
    const {files, workspaceId, root, workspaces} = await setup();
    const seatId = workspaces.getAny(workspaceId).seatId!;
    const path = 'reference.txt';
    await writeFile(join(root, path), 'first');
    const refs = await files.resolveInputs(workspaceId, {fileRefs: [{path}]}, seatId);
    await writeFile(join(root, path), 'other');
    await expect(readAttachedReference(files, workspaceId, seatId, refs, {path}, undefined, new AbortController().signal))
      .rejects.toMatchObject({code: 'FILE_HASH_MISMATCH'});
  });

  it('rejects traversal, symlink ancestors/leaves and special files while listing ordinary files', async () => {
    const {files, workspaceId, dir,root} = await setup();
    await mkdir(join(root,'nested')); await writeFile(join(root,'nested','ok.txt'),'ok');
    await writeFile(join(dir,'secret'),'secret'); await symlink(join(dir,'secret'),join(root,'link')); await symlink(dir,join(root,'outside'));
    for (const path of ['../secret','/etc/passwd','link','outside/secret']) await expect(files.openContent(workspaceId,path)).rejects.toThrow();
    expect((await files.list(workspaceId)).entries.map(item=>item.name)).toEqual(['nested']);
    expect(await contents((await files.openContent(workspaceId,'nested/ok.txt')).stream)).toBe('ok');
    // Concurrent directory replacement never permits reading the external secret.
    await rename(join(root,'nested'),join(root,'old')); await symlink(dir,join(root,'nested'));
    await expect(files.openContent(workspaceId,'nested/secret')).rejects.toThrow();
  });
  it('hides scratch before pagination and denies reserved paths through public file operations', async () => {
    const { files, root, workspaceId, workspaces } = await setup();
    const path = '.axon-subagents/request/child';
    await mkdir(join(root, path), { recursive: true });
    await writeFile(join(root, path, 'report'), 'private');
    await writeFile(join(root, 'report'), 'visible');
    expect(await files.list(workspaceId, { limit: 1 })).toMatchObject({ entries: [{ name: 'report' }], total: 1 });
    expect(await files.list(workspaceId, { search: '.axon' })).toMatchObject({ entries: [], total: 0 });
    const sessionId = randomUUID();
    await workspaces.bind(sessionId, workspaceId);
    for (const reserved of [path, '/workspace/' + path, '.AXON-SUBAGENTS/request/child']) {
      await expect(files.list(workspaceId, { path: reserved })).rejects.toThrow();
      await expect(files.openContent(workspaceId, reserved + '/report')).rejects.toThrow();
      await expect(files.resolveInputs(workspaceId, { fileRefs: [{ path: reserved + '/report' }] })).rejects.toThrow();
      await expect(files.publish(workspaceId, { sessionId, requestId: randomUUID(), toolCallId: 'file', path: reserved + '/report' })).rejects.toThrow();
    }
    await expect(files.createUpload(workspaceId, { name: '.axon-subagents', size: 0 })).rejects.toThrow();
  });

  it('cleans only the selected child and empty ancestors without following links', async () => {
    const { root } = await setup();
    const base = join(root, '.axon-subagents', 'request');
    for (const child of ['first', 'second']) await mkdir(join(base, child), { recursive: true });
    await writeFile(join(root, 'keep'), 'keep');
    await symlink(root, join(base, 'first', 'link'));
    await expect(disposeSubagentScratch(root, 'request', '..')).rejects.toThrow();
    await disposeSubagentScratch(root, 'request', 'first');
    expect(await readdir(base)).toEqual(['second']);
    await disposeSubagentScratch(root, 'request', 'second');
    await disposeSubagentScratch(root, 'request', 'second');
    expect(await readdir(root)).toEqual(['keep']);
  });

  it('installs a private copy once and publishes only the expected immutable bytes', async () => {
    const { root, files, workspaceId, workspaces } = await setup();
    const seat = workspaces.get(workspaceId).seatId;
    const bytes = Buffer.from('candidate');
    const path = 'reports/first.txt';
    const installs = await Promise.allSettled([1, 2].map(() => files.installArtifact(workspaceId, path, bytes, seat)));
    expect(installs.filter(r => r.status === 'fulfilled')).toHaveLength(1);
    expect(installs.find(r => r.status === 'rejected')).toMatchObject({ reason: { code: 'FILE_EXISTS' } });
    await symlink(root, join(root, 'linked'));
    await expect(files.installArtifact(workspaceId, 'linked/other', bytes, seat)).rejects.toThrow();
    await expect(files.installArtifact(workspaceId, '.axon-subagents/report', bytes, seat)).rejects.toThrow();
    const sessionId = randomUUID();
    await workspaces.bind(sessionId, workspaceId);
    const input = { sessionId, requestId: randomUUID(), toolCallId: 'promote', path };
    await expect(files.publish(workspaceId, { ...input, expectedHash: '0'.repeat(64) })).rejects.toMatchObject({ code: 'FILE_HASH_MISMATCH' });
    expect(await readdir(join(files.storageDirectory(workspaceId), 'downloads'))).toEqual([]);
    const expectedHash = createHash('sha256').update(bytes).digest('hex');
    const output = await files.publish(workspaceId, { ...input, expectedHash });
    await writeFile(join(root, path), 'changed');
    expect(await files.publish(workspaceId, { ...input, expectedHash })).toEqual(output);
    await expect(files.publish(workspaceId, { ...input, expectedHash, path: 'other' })).rejects.toMatchObject({ code: 'FILE_HASH_MISMATCH' });
  });
  it('exports exact expert and nested Skill files, including concurrent retries, without workspace writes', async () => {
    const { files, workspaceId, workspaces, root } = await setup();
    const sessionId = randomUUID();
    await workspaces.bind(sessionId, workspaceId);
    const seatId = workspaces.get(workspaceId).seatId;
    const base = {
      schemaVersion: 1 as const, ownerUserId: 'author', sessionId, requestId: randomUUID(),
      proposalDigest: 'a'.repeat(64), summary: '候选测试', createdAt: new Date().toISOString(),
    };
    const original = { 'SKILL.md': '---\r\nname: guide\r\n---\r\n正文', 'references/中文.md': '原文\n' };
    const content = { name: '分析专家', description: '简介', instructions: '流程', skillIds: [], allowedTools: ['ask_user'] };
    const skill: AuthoringProposal = { ...base, proposalId: randomUUID(), candidate: {
      kind: 'skill', requirements: {}, files: Object.entries(original).map(([path, text]) => ({path, contentBase64: Buffer.from(text).toString('base64')})),
    }};
    const expert: AuthoringProposal = { ...base, proposalId: randomUUID(), candidate: {kind: 'expert', content} };
    const signal = new AbortController().signal;
    const deliver = (proposal: AuthoringProposal, check = () => {}) =>
      exportAuthoringProposal(files, workspaceId, proposal, proposal.proposalId, seatId, signal, check);
    for (const proposal of [expert, skill]) {
      const [first, retry] = await Promise.all([deliver(proposal), deliver(proposal)]);
      expect(first).toEqual(retry);
      const { stream } = await files.openDownload(workspaceId, first.downloadId, seatId);
      const chunks: Buffer[] = [];
      for await (const chunk of stream) chunks.push(Buffer.from(chunk));
      const entries = unzipSync(Buffer.concat(chunks));
      if (proposal === expert) {
        expect(Object.keys(entries)).toEqual(['expert.json']);
        expect(JSON.parse(Buffer.from(entries['expert.json']).toString())).toEqual(content);
      } else {
        expect(Object.fromEntries(Object.entries(entries).map(([path, bytes]) => [path, Buffer.from(bytes).toString()]))).toEqual(original);
      }
    }
    expect(await readdir(root)).toEqual([]);
    const downloads = join(files.storageDirectory(workspaceId), 'downloads');
    let checks = 0;
    await expect(deliver({ ...expert, proposalId: randomUUID() }, () => {
      if (++checks >= 3) throw Error('授权已撤销');
    })).rejects.toThrow('授权已撤销');
    expect(await readdir(downloads)).toHaveLength(2);
  });

  it('does not leave oversized/partial upload files or repeat completed writes', async () => {
    const {files, workspaceId, root}= await setup(8);
    const upload= await files.createUpload(workspaceId,{name:'input.csv',size:3});
    await expect(files.receiveUpload(workspaceId,upload.uploadId,Readable.from([Buffer.from('oversized')]))).rejects.toMatchObject({code:'FILE_TOO_LARGE'});
    expect(await readdir(root)).toEqual([]); expect((await files.getUpload(workspaceId,upload.uploadId)).status).toBe('failed');
    const done= await files.createUpload(workspaceId,{name:'input.csv',size:3});
    await files.receiveUpload(workspaceId,done.uploadId,Readable.from([Buffer.from('abc')]));
    await files.receiveUpload(workspaceId,done.uploadId,Readable.from([Buffer.from('bad')]));
    expect(await readFile(join(root,'input.csv'),'utf8')).toBe('abc');
  });
  it('keeps immutable download bytes across edits, deletion and restart; scopes seat and call id', async () => {
    const {files, workspaceId, root,workspaces}= await setup();
    const sessionId=randomUUID(); await workspaces.bind(sessionId,workspaceId);
    await writeFile(join(root,'result.md'),'original');
    const input={sessionId,requestId:randomUUID(),toolCallId:'call-1',path:'result.md'};
    const output= await files.publish(workspaceId,input);
    await writeFile(join(root,'result.md'),'changed');
    expect((await files.publish(workspaceId,input)).downloadId).toBe(output.downloadId);
    await unlink(join(root,'result.md'));
    const next=new FileService(workspaces); await next.initialize();
    expect(await contents((await next.openDownload(workspaceId,output.downloadId)).stream)).toBe('original');
    const foreign=await WorkspaceStore.open(workspaces.dataDir,'seat-other');
    expect(foreign.list().workspaces).toHaveLength(0);
    expect(()=>foreign.get(workspaceId)).toThrow();
    expect(foreign.binding(sessionId)).toBeUndefined();
    await expect(new FileService(foreign).openDownload(workspaceId,output.downloadId)).rejects.toThrow();
  });
  it('marks interrupted transfer failed without deleting existing ordinary files', async () => {
    const {files,workspaceId,root,workspaces}=await setup();
    const upload=await files.createUpload(workspaceId,{name:'incomplete',size:4});
    await writeFile(join(root,'keep'),'keep');
    await new FileService(workspaces).initialize();
    expect((await files.getUpload(workspaceId,upload.uploadId)).status).toBe('failed');
    expect(await readFile(join(root,'keep'),'utf8')).toBe('keep');
  });
  it('downloads generated files whose valid names exceed the upload suffix reservation', async () => {
    const {files,workspaceId,root,workspaces}=await setup();
    const sessionId=randomUUID();await workspaces.bind(sessionId,workspaceId);
    const name=`${'a'.repeat(246)}.txt`;
    await writeFile(join(root,name),'generated');
    const output=await files.publish(workspaceId,{sessionId,requestId:randomUUID(),toolCallId:'long-name',path:name});
    const download=await files.openDownload(workspaceId,output.downloadId);
    expect(download.name).toBe(name);
    expect(await contents(download.stream)).toBe('generated');
  });
});
it('cancels a stalled byte stream and does not cancel a foreign upload by guessed id', async () => {
  const {files, workspaceId, root,workspaces}=await setup();
  const upload=await files.createUpload(workspaceId,{name:'slow.bin',size:3});
  const chunks=new Readable({read(){}}); const receiving=files.receiveUpload(workspaceId,upload.uploadId,chunks);
  const outcome=receiving.catch(error=>error);
  await new Promise<void>(resolve=>{ const check=async()=>{if((await files.getUpload(workspaceId,upload.uploadId)).status==='uploading') resolve();else setTimeout(()=>void check(),5);}; void check(); });
  const foreign=await workspaces.create('other');
  await expect(files.cancelUpload(foreign.id,upload.uploadId)).rejects.toThrow();
  expect((await files.getUpload(workspaceId,upload.uploadId)).status).toBe('uploading');
  expect((await files.cancelUpload(workspaceId,upload.uploadId)).status).toBe('cancelled');
  expect(await outcome).toBeInstanceOf(Error);expect(await readdir(root)).toEqual([]);
});
it('reconciles a committed upload after record interruption without duplicating the file',async()=>{
  const {files,workspaceId,workspaces,root}=await setup();
  const upload=await files.createUpload(workspaceId,{name:'saved.txt',size:3});
  const saved=await files.receiveUpload(workspaceId,upload.uploadId,Readable.from([Buffer.from('abc')]));
  const path=join(files.storageDirectory(workspaceId),'uploads',`${upload.uploadId}.json`);
  const record=JSON.parse(await readFile(path,'utf8'));record.status='uploading';record.committing=true;await writeFile(path,JSON.stringify(record));
  const next=new FileService(workspaces);await next.initialize();
  expect((await next.getUpload(workspaceId,upload.uploadId)).status).toBe('completed');
  expect(await readdir(root)).toEqual([saved.path]);
});
