import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { buffer } from 'node:stream/consumers';
import { expect, it } from 'vitest';
import { DockerExecutionService } from '../../src/execution/docker.js';
import type { FileOutput } from '../../src/contracts/index.js';
import { SessionService } from '../../src/session/session-service.js';
import { fakeRuntime, testConfig } from './fake-runtime.js';

it.skipIf(process.env.LAB_TEST_LOCKED_DOCKER !== '1')('carries a scoped file from the locked child sandbox through promotion, delivery and audited replay', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'subagent-delivery-'));
  const { image } = JSON.parse(await readFile(new URL('../../../../release/sandbox-image.json', import.meta.url), 'utf8'));
  const config = testConfig(dir);
  const body = '文档检查通过。'.repeat(1200);
  let fileId: string | undefined;
  let childStage = 0;
  let promoted = false;
  let input: string;
  const fake = await fakeRuntime(config, (ctx, i) => {
    if (!i) return {tools:[
      {name:'subagent', arguments:{agent:'document-helper', task:'清点已上传的文档。', files:[input, '/project/input.txt']}},
      {name:'subagent', arguments:{agent:'document-helper', task:'检查内联命令策略。'}},
    ]};
    if (ctx.systemPrompt?.includes('你是子 Agent')) {
      if (ctx.messages.some(m => m.role === 'user' && JSON.stringify(m.content).includes('检查内联命令策略。'))) {
        return ctx.messages.some(m => m.role === 'toolResult')
          ? {text:''}
          : {tools:[{name:'bash', arguments:{command:'python -c "print(1)"'}}]};
      }
      const steps = [
        { name:'write', arguments:{path:'notes.md', content:'本轮清点结果'} },
        { name:'edit', arguments:{path:'notes.md', edits:[{oldText:'本轮清点结果',newText:'清点完成'}]} },
        { name:'bash', arguments:{command:'cat ' + input + ' | wc -l > count'} },
        { name:'read', arguments:{path:input} },
        { name:'ls', arguments:{path:'/project'} },
        { name:'find', arguments:{pattern:'*.txt', path:'/project'} },
        { name:'grep', arguments:{pattern:'two', path:'/inputs',literal:true} },
        { name:'subagent_artifact_save', arguments:{path:'count', name:'count.txt'} },
      ];
      const step = steps[childStage++];
      return step ? {tools:[step]} : {text:body};
    }
    const message = ctx.messages.find(entry => entry.role === 'toolResult' && entry.toolName === 'subagent' && !entry.isError);
    if (!promoted && message?.role === 'toolResult') {
      const text = message.content.map(block => block.type === 'text' ? block.text : '').join('');
      fileId = [...text.matchAll(/\{[^{}]*\}/g)].map(match => {
        try { return JSON.parse(match[0]); } catch { return undefined; }
      }).find(ref => ref?.name === 'count.txt')?.artifactId;
      if (fileId) {
        promoted = true;
        return {tools:[{name:'subagent_artifact_promote', arguments:{artifactId:fileId,targetPath:'count.txt',deliverToUser:true}}]};
      }
    }
    return {text:'完成清点。'};
  });
  let lab: SessionService | undefined;
  try {
    const execution = new DockerExecutionService({instanceId: randomUUID(), image});
    lab = await SessionService.create(config, fake.runtime, execution);
    expect(execution.status()).toMatchObject({available:true});
    lab.setModelConcurrency(1);
    await lab.capabilities.registerExpert({expertId:'document-helper', releaseVersion:'1.0', name:'文档助手',
      description:'清点受控文件', instructions:'按任务处理输入文件。', modes:['delegated'], selectable:false, system:false,
      allowedTools:['read','write','edit','bash','ls','find','grep','subagent_artifact_save'], skills:[]});
    const { id, workspaceId } = await lab.createSession();
    const project = lab.files.filesDirectory(workspaceId);
    const workspace = lab.files.forSession(id).filesDirectory(workspaceId);
    await writeFile(join(project,'input.txt'), 'a different file\n');
    const bytes = Buffer.from('one\ntwo\n');
    const {uploadId} = await lab.files.createUpload(workspaceId, {name:'input.txt', size:bytes.length, purpose:'chat'});
    await lab.files.receiveUpload(workspaceId, uploadId, Readable.from([bytes]));
    input = '/inputs/' + uploadId + '/input.txt';
    const deliveries: FileOutput[] = [];
    await lab.start(id,'清点文件',{attachments:[{uploadId}]}).run(event => {
      if (event.type === 'files.output') deliveries.push(event.file);
      if (event.type === 'interaction.updated' && event.interaction.kind === 'confirmation' && event.interaction.status === 'pending') {
        lab!.respondInteraction(id, event.interaction.interactionId, { requestId: event.requestId, kind: 'confirmation', decision: 'reject' });
      }
    });
    const children = lab.get(id).subagents!;
    const child = children.find(item => item.task === '清点已上传的文档。');
    expect(children.find(item => item.task === '检查内联命令策略。')).toMatchObject({status:'failed'});
    expect(child, JSON.stringify(child)).toMatchObject({status:'succeeded', resultTruncated:true,
      artifacts:[{name:'count.txt',kind:'file'}, {name:'full-result.md',kind:'full_output',size:Buffer.byteLength(body)}]});
    const turns = fake.calls.filter(call => call.context.systemPrompt?.includes('你是子 Agent') && call.context.messages.some(m => m.role === 'user' && JSON.stringify(m.content).includes('清点已上传的文档。')));
    const results = turns.at(-1)!.context.messages.filter(m => m.role === 'toolResult');
    expect(results.map(m => [m.toolName, m.isError])).toEqual([
      ['write',false],['edit',false],['bash',false],['read',false],['ls',false],['find',false],['grep',false],['subagent_artifact_save',false],
    ]);
    for (const m of results.filter(item => ['ls','find','grep'].includes(item.toolName))) {
      expect(JSON.stringify(m.content)).toContain('input.txt');
      expect(JSON.stringify(m.content)).not.toContain('.axon-subagents');
    }
    expect(fileId).toBe(child!.artifacts![0].artifactId);
    expect(deliveries).toHaveLength(1);
    expect((await readFile(join(workspace,'count.txt'),'utf8')).trim()).toBe('2');
    await expect(readFile(join(project,'count.txt'))).rejects.toMatchObject({code:'ENOENT'});
    expect((await buffer((await lab.files.openDownload(workspaceId, deliveries[0].downloadId)).stream)).toString().trim()).toBe('2');
    await expect(readFile(join(workspace,'notes.md'))).rejects.toMatchObject({code:'ENOENT'});
    await expect(readFile(join(workspace,'.axon-subagents'))).rejects.toMatchObject({code:'ENOENT'});
    expect(lab.get(id).lastResult?.status).toBe('succeeded');
    await lab.close();
    lab = await SessionService.create(config, fake.runtime);
    expect(lab.get(id).recoveryWarning).toBeFalsy();
    expect(lab.get(id).subagents).toEqual(children);
    const saved = child!.artifacts![0];
    const blob = join(lab.files.storageDirectory(workspaceId),'subagent-artifacts',child!.parentRequestId,child!.subagentId,saved.artifactId + '-' + saved.name);
    await writeFile(blob, Buffer.alloc(saved.size, 120));
    await lab.close();
    lab = await SessionService.create(config, fake.runtime);
    expect(lab.get(id).recoveryWarning).toBeTruthy();
  } finally { try { await lab?.close(); } finally { await rm(dir, {recursive:true,force:true}); } }
}, 60000);
