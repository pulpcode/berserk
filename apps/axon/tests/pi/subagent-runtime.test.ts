import { randomUUID } from 'node:crypto';
import type { ExpertDefinition } from '../../src/capabilities/service.js';
import type { ExpertRevision } from '../../src/contracts/capabilities.js';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { afterEach, expect, it, vi } from 'vitest';
import { SessionService } from '../../src/session/session-service.js';
import { DockerExecutionService } from '../../src/execution/docker.js';
import { getSubagentLimits, type SubagentLimits } from '../../src/server/config.js';
import { inlineSubagentText } from '../../src/pi/subagent-runtime.js';
import { fakeRuntime, testConfig, type Reply } from './fake-runtime.js';

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => { for (const fn of cleanups.splice(0).reverse()) await fn(); });
async function runLab(reply: Parameters<typeof fakeRuntime>[1], limits: Partial<SubagentLimits>,
  options: {execution?: DockerExecutionService; maxAttachments?: number} = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'subagent-runtime-'));
  cleanups.push(() => rm(dir, {recursive:true,force:true}));
  const config = testConfig(dir, {subagentLimits:limits, agentRunTimeoutMs:10000,
    ...(options.maxAttachments ? {fileLimits: {maxFileBytes:1024, maxAttachments:options.maxAttachments}} : {})});
  const fake = await fakeRuntime(config, reply);
  const lab = await SessionService.create(config, fake.runtime, options.execution);
  cleanups.push(() => lab.close());
  const {id} = await lab.createSession();
  return { lab, id, config, ...fake };
}
const fork = (count: number): Reply => ({
  tools: Array.from({length:count}, (_,i) => ({name:'subagent', arguments:{agent:'analyst',task:'job-' + i}})),
});
it('fans out two children, queues the others and collects four unique results', async () => {
  let unblock!: () => void;
  const gate = new Promise<void>(resolve => { unblock = resolve; });
  const {lab,id,calls} = await runLab((context,i) => {
    if (!i) return fork(4);
    if (!context.systemPrompt?.includes('你是子 Agent')) return {text:'joined'};
    return {textChunks:(async function* () { await gate; yield 'child text'; })()};
  }, {maxConcurrentSubagents:2});
  lab.setModelConcurrency(2);
  const run = lab.start(id,'fan out').run(() => {});
  try {
    await vi.waitFor(() => {
      expect(calls).toHaveLength(3);
      expect(lab.get(id).subagents?.filter(s => s.phase === 'queued')).toHaveLength(2);
      expect(lab.get(id).active?.phase).toBe('subagent');
    }, {timeout:3000});
  } finally { unblock(); await run; }
  const snapshot = lab.get(id);
  expect(snapshot.lastResult?.status).toBe('succeeded');
  expect(snapshot.subagents?.map(s => s.status)).toEqual(Array(4).fill('succeeded'));
  expect(new Set(snapshot.subagents?.map(s => s.subagentId)).size).toBe(4);
  expect(calls).toHaveLength(6);
});

it('cancels running and queued children before joining the parent, without hashing a queued file', async () => {
  const {lab,id,calls} = await runLab((_context,i) => i ? {waitForAbort:true} : {
    tools: Array.from({length:4}, (_, index) => ({name:'subagent', arguments:{
      agent:'analyst', task:'job-' + index, ...(index ? {files:['queued.txt']} : {}),
    }})),
  }, {maxConcurrentSubagents:1});
  const resolveFiles = vi.spyOn(lab.files, 'resolveInputs');
  const request = lab.start(id,'cancel fanout');
  const run = request.run(() => {});
  await vi.waitFor(() => expect(lab.get(id).subagents?.filter(s => s.phase === 'queued')).toHaveLength(3));
  lab.cancel(id, request.requestId);
  await run;
  const snapshot = lab.get(id);
  expect(snapshot.lastResult?.status).toBe('cancelled');
  expect(snapshot.subagents?.map(s => s.status)).toEqual(Array(4).fill('cancelled'));
  expect(calls.length).toBeLessThanOrEqual(2);
  expect(resolveFiles.mock.calls.some(([, input]) => input.fileRefs?.some(ref => ref.path === 'queued.txt'))).toBe(false);
});

it.skipIf(process.env.LAB_TEST_LOCKED_DOCKER !== '1')('removes a running child scratch directory when its parent and queued sibling are cancelled', async () => {
  const {image} = JSON.parse(await readFile(new URL('../../../../release/sandbox-image.json', import.meta.url), 'utf8'));
  const execution = new DockerExecutionService({instanceId: randomUUID(), image});
  const {lab,id,calls} = await runLab((context, i) => {
    if (!i) return {tools: ['first', 'second'].map(task => ({name:'subagent', arguments:{agent:'writer', task}}))};
    if (context.messages.some(message => message.role === 'toolResult')) return {waitForAbort:true};
    return {tools:[{name:'write', arguments:{path:'scratch.txt', content:'pending'}}]};
  }, {maxConcurrentSubagents:1}, {execution});
  expect(execution.status().available).toBe(true);
  await lab.capabilities.registerExpert(definition('writer', '写入工作目录', {allowedTools:['write']}));
  const workspace = lab.files.forSession(id).filesDirectory(lab.get(id).workspaceId);
  const request = lab.start(id, 'cancel after writing');
  const run = request.run(() => {});
  try {
    await vi.waitFor(async () => {
      const children = lab.get(id).subagents ?? [];
      const child = children.find(item => item.phase !== 'queued');
      expect(children.some(item => item.phase === 'queued')).toBe(true);
      expect(child).toBeDefined();
      const result = calls.at(-1)?.context.messages.findLast(message => message.role === 'toolResult' && message.toolName === 'write');
      if (result?.role === 'toolResult') expect(result.isError, JSON.stringify(result.content)).toBe(false);
      expect(await readFile(join(workspace, '.axon-subagents', request.requestId, child!.subagentId, 'scratch.txt'), 'utf8')).toBe('pending');
    }, {timeout:8000});
  } finally { lab.cancel(id, request.requestId); await run; }
  expect(lab.get(id).subagents?.map(child => child.status)).toEqual(['cancelled', 'cancelled']);
  await expect(readFile(join(workspace, '.axon-subagents'))).rejects.toMatchObject({code:'ENOENT'});
}, 20000);

it.each(['timeout','turns','provider'] as const)('isolates a %s failure from the successful sibling and parent', async kind => {
  const {lab,id,calls} = await runLab((context,i) => {
    if (!i) return fork(2);
    if (!context.systemPrompt?.includes('你是子 Agent')) return {text:'joined'};
    if (JSON.stringify(context.messages).includes('job-1')) return {text:'ok'};
    if (kind === 'timeout') return {waitForAbort:true};
    if (kind === 'turns') return {toolIds:['meeting-notes']};
    return {error:'model error'};
  }, {maxTurnsPerSubagent:1, maxSubagentTimeoutMs:kind === 'timeout' ? 500 : 5000});
  await lab.start(id,'isolation').run(() => {});
  const snapshot = lab.get(id);
  expect(snapshot.lastResult?.status).toBe('succeeded');
  const failed = snapshot.subagents?.find(s => s.task === 'job-0');
  expect(failed?.status).toBe('failed');
  expect(calls.at(-1)?.context.messages.some(m => m.role === 'toolResult' && m.isError && m.toolName === 'subagent')).toBe(true);
  expect(failed?.error).toMatch(kind === 'timeout' ? /超时/ : kind === 'turns' ? /轮数上限/ : /./);
  expect(snapshot.subagents?.find(s => s.task === 'job-1')?.status).toBe('succeeded');
});

it('limits total admitted calls independently of concurrent permits', async () => {
  const {lab,id,calls} = await runLab((_ctx,i) => i ? {text:'done'} : fork(4), {maxSubagentsPerRequest:2, maxConcurrentSubagents:1});
  await lab.start(id,'budget').run(() => {});
  expect(lab.get(id).subagents).toHaveLength(2);
  const errors = calls.at(-1)?.context.messages.filter(m => m.role === 'toolResult' && m.isError);
  expect(errors).toHaveLength(2);
});

it('keeps invalid file and skill references as replayable failed children without running their models', async () => {
  const {lab,id,config,runtime,calls} = await runLab((_context, i) => i ? {text:'joined'} : {
    tools: [
      {name:'subagent', arguments:{agent:'analyst', task:'bad file', files:['../missing']}},
      {name:'subagent', arguments:{agent:'reviewer', task:'bad skill', skillId:'missing-skill'}},
    ],
  }, {});
  await lab.start(id, 'validate inputs').run(() => {});
  expect(calls).toHaveLength(2);
  expect(calls[1].context.messages.filter(message => message.role === 'toolResult' && message.isError)).toHaveLength(2);
  const snapshot = lab.get(id);
  expect(snapshot.lastResult?.status).toBe('succeeded');
  expect(snapshot.subagents?.map(child => child.status)).toEqual(['failed', 'failed']);
  await lab.close();
  const restored = await SessionService.create(config, runtime);
  cleanups.push(() => restored.close());
  expect(restored.get(id).recoveryWarning).toBeUndefined();
  expect(restored.get(id).subagents).toEqual(snapshot.subagents);
});

it('deduplicates signed and explicit inputs before applying the attachment cap', async () => {
  const {lab,id,calls,config,runtime} = await runLab((_context, i) => i ? {text:'done'} : {tools:[
    {name:'subagent', arguments:{agent:'analyst', task:'reuse', files:['/project/a.txt','/project/a.txt']}},
    {name:'subagent', arguments:{agent:'analyst', task:'overflow', files:['/workspace/a.txt']}},
  ]}, {}, {maxAttachments:1});
  const workspaceId = lab.get(id).workspaceId;
  const workspace = lab.files.filesDirectory(workspaceId);
  await writeFile(join(workspace, 'a.txt'), 'signed');
  const [agent] = (await lab.agents(workspaceId)).filter(role => role.name === 'analyst');
  await lab.start(id, 'use attachment', {agents:[agent], fileRefs:[{path:'a.txt'}]}).run(() => {});
  const children = lab.get(id).subagents ?? [];
  expect(children.find(child => child.task === 'reuse')).toMatchObject({status:'succeeded'});
  expect(children.find(child => child.task === 'overflow')).toMatchObject({status:'failed', error:expect.stringContaining('数量')});
  expect(calls).toHaveLength(3);
  await lab.close();
  const restored = await SessionService.create(config, runtime);
  cleanups.push(() => restored.close());
  expect(restored.get(id).recoveryWarning).toBeUndefined();
  expect(restored.get(id).subagents).toEqual(children);
});

it('resolves explicit child paths by scope and never falls back to a same-name project file', async () => {
  const {lab,id,calls,config,runtime} = await runLab((_context, i) => i ? {text:'done'} : {tools:[
    {name:'subagent', arguments:{agent:'analyst', task:'read', files:[attachment, '/project/report.txt', 'report.txt', '/workspace/report.txt']}},
    {name:'subagent', arguments:{agent:'analyst', task:'missing', files:['project-only.txt']}},
    {name:'subagent', arguments:{agent:'analyst', task:'unconfirmed', files:['/inputs/' + randomUUID() + '/report.txt']}},
  ]}, {}, {maxAttachments:3});
  const {workspaceId} = lab.get(id);
  const {workspaceDir, projectDir} = await lab.files.executionDirectories(workspaceId, id, undefined, true);
  await writeFile(join(workspaceDir, 'report.txt'), 'working');
  await writeFile(join(projectDir!, 'report.txt'), 'project');
  await writeFile(join(projectDir!, 'project-only.txt'), 'other');
  const bytes = Buffer.from('private');
  const {uploadId} = await lab.files.createUpload(workspaceId, {name:'report.txt',size:bytes.length,purpose:'chat'});
  await lab.files.receiveUpload(workspaceId, uploadId, Readable.from([bytes]));
  const attachment = '/inputs/' + uploadId + '/report.txt';
  await lab.start(id,'use attachment',{attachments:[{uploadId}]}).run();
  const children = lab.get(id).subagents ?? [];
  expect(children.find(child => child.task === 'read')).toMatchObject({status:'succeeded'});
  for (const task of ['missing','unconfirmed']) expect(children.find(child => child.task === task)).toMatchObject({status:'failed'});
  const context = JSON.stringify(calls.find(call => call.context.systemPrompt?.includes('你是子 Agent'))?.context.messages);
  for (const path of [attachment, '/workspace/report.txt', '/project/report.txt']) expect(context).toContain(path);
  await lab.close();
  const restored = await SessionService.create(config, runtime);
  cleanups.push(() => restored.close());
  expect(restored.get(id).recoveryWarning).toBeUndefined();
  expect(restored.get(id).subagents).toEqual(children);
});

it('bounds inline UTF-8 bytes and points to the full output', async () => {
  const body = '文🌲'.repeat(3000);
  const {lab,id} = await runLab((context,i) => !i ? fork(1) : {text:context.systemPrompt?.includes('你是子 Agent') ? body : 'joined'}, {});
  await lab.start(id,'long output').run(() => {});
  const summary = lab.get(id).subagents?.[0];
  expect(summary).toMatchObject({status:'succeeded', resultTruncated:true, artifacts:[{kind:'full_output', size:Buffer.byteLength(body)}]});
  const limit = getSubagentLimits({}).maxInlineResultBytes;
  expect(summary!.result).toBe(inlineSubagentText(body,summary!.artifacts![0].artifactId,limit));
  expect(Buffer.byteLength(summary!.result!)).toBeLessThanOrEqual(limit);
  expect(summary!.result).not.toContain('�');
  for (const bytes of [1, 3, 12, 64]) {
    const inline = inlineSubagentText(body, summary!.artifacts![0].artifactId, bytes);
    expect(inline.trim()).not.toBe('');
    expect(Buffer.byteLength(inline)).toBeLessThanOrEqual(bytes);
    expect(inline).not.toContain('�');
  }
});

function definition(id: string, instructions: string, extra: Partial<ExpertDefinition> = {}): ExpertDefinition {
  return { expertId: id, name:id, description:id, instructions, releaseVersion:'1', system:false, selectable:false,
    modes:['delegated'], allowedTools:[], skills:[], ...extra };
}
const ref = ({expertId,revisionId}: ExpertRevision) => ({expertId,revisionId});
async function teamSession(lab: SessionService, expert: ExpertRevision) {
  return lab.createSession(undefined, undefined, undefined, undefined, undefined,
    { expertRef:ref(expert), expectedDigest:expert.digest, clientActionId:randomUUID() });
}
const task = (agent: string, goal='requested') => ({tools:[{name:'subagent', arguments:{agent,task:goal}}]});

it('dispatches the pinned team member (including its maxTurns) across child releases', async () => {
  const {lab,calls} = await runLab((context,i) => {
    if (!i) return task('child-check');
    if (!context.systemPrompt?.includes('你是子 Agent')) return {text:'parent concluded'};
    return context.messages.some(m => m.role === 'toolResult') ? {text:'child done'} : {toolIds:['meeting-notes']};
  }, {maxTurnsPerSubagent:1});
  const pinned = await lab.capabilities.registerExpert(definition('child-check','pinned-marker',{name:'核查专员',maxTurns:2,allowedTools:['source_read','subagent']}));
  const team = await lab.capabilities.registerExpert(definition('team-main','team',{modes:['interactive'],selectable:true,
    allowedTools:['source_read','subagent'], delegateExperts:[ref(pinned)]}));
  await lab.capabilities.registerExpert({...pinned,instructions:'new-marker'});
  const session = await teamSession(lab,team);
  await lab.start(session.id,'use team').run(() => {});
  expect(lab.get(session.id).subagents?.[0]).toMatchObject({status:'succeeded',expertId:pinned.expertId,revisionId:pinned.revisionId});
  expect(calls[0].context.systemPrompt).toContain('child-check（核查专员）');
  expect(calls[0].context.tools?.find(t => t.name === 'subagent')?.description).toContain('child-check（核查专员）');
  const child = calls.find(c => c.context.systemPrompt?.includes('你是子 Agent'))!;
  expect(child.context.systemPrompt).toContain('pinned-marker');
  expect(child.context.tools?.map(t => t.name)).not.toContain('subagent');
});

it('immediately stops a banned pinned revision and rejects its queued sibling without stopping the parent', async () => {
  const {lab,calls} = await runLab((context,i) => {
    if (!i) return {tools:[...task('child-check','a').tools,...task('child-check','b').tools]};
    return context.systemPrompt?.includes('你是子 Agent') ? {waitForAbort:true} : {text:'parent concluded'};
  }, {maxConcurrentSubagents:1});
  const pinned = await lab.capabilities.registerExpert(definition('child-check','pinned-marker'));
  const team = await lab.capabilities.registerExpert(definition('team-main','team',{modes:['interactive'],selectable:true, allowedTools:['subagent'],delegateExperts:[ref(pinned)]}));
  const session = await teamSession(lab,team);
  const run = lab.start(session.id,'use team').run(() => {});
  await vi.waitFor(() => expect(calls).toHaveLength(2));
  lab.capabilities.setState(ref(pinned), 'banned');
  await run;
  expect(calls[1].aborted).toBe(true);
  expect(calls).toHaveLength(3);
  expect(lab.get(session.id)).toMatchObject({lastResult:{status:'succeeded'},subagents:[{status:'failed'},{status:'failed'}]});
});

it('restricts a legacy interactive expert to the two builtin roles', async () => {
  const {lab,calls} = await runLab((_context,i) => i ? {text:'ok'} : {tools:[...task('reviewer').tools,...task('outside').tools]}, {});
  await lab.capabilities.registerExpert(definition('outside','outside role'));
  const legacy = await lab.capabilities.registerExpert(definition('legacy-main','legacy',{modes:['interactive'],selectable:true,allowedTools:['subagent']}));
  const session = await teamSession(lab,legacy);
  await lab.start(session.id,'use legacy').run(() => {});
  expect(lab.get(session.id).subagents?.map(s => s.expertId)).toEqual(['role-reviewer']);
  expect(calls.at(-1)?.context.messages.filter(m => m.role === 'toolResult' && m.isError)).toHaveLength(1);
});

it('lends a suspended parent permit for nested delegation and rejects a different revision of an ancestor', async () => {
  const {lab,calls} = await runLab((context,i) => {
    if (!i) return task('middle');
    if (context.systemPrompt?.includes('你是子 Agent middle') && !context.messages.some(m => m.role === 'toolResult')) {
      return {tools:[...task('main-team').tools,...task('leaf').tools]};
    }
    return {text:'done'};
  }, {maxDepth:2,maxConcurrentSubagents:1});
  const oldRoot = await lab.capabilities.registerExpert(definition('main-team','earlier'));
  const leaf = await lab.capabilities.registerExpert(definition('leaf','leaf'));
  const middle = await lab.capabilities.registerExpert(definition('middle','middle',{allowedTools:['subagent'],delegateExperts:[ref(oldRoot),ref(leaf)]}));
  const root = await lab.capabilities.registerExpert(definition('main-team','current',{modes:['interactive'],selectable:true,allowedTools:['subagent'],delegateExperts:[ref(middle)]}));
  const session = await teamSession(lab,root);
  await lab.start(session.id,'use nested').run(() => {});
  expect(lab.get(session.id).lastResult?.status).toBe('succeeded');
  expect(calls.filter(c=>c.context.systemPrompt?.includes('你是子 Agent leaf'))).toHaveLength(1);
  expect(calls.some(c=>c.context.systemPrompt?.includes('你是子 Agent main-team'))).toBe(false);
  const middleResult = calls.find(c=>c.context.systemPrompt?.includes('你是子 Agent middle') && c.context.messages.some(m=>m.role==='toolResult'));
  expect(middleResult?.context.messages.some(m=>m.role==='toolResult' && m.isError)).toBe(true);
});
