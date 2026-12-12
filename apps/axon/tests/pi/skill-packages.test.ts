import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm, writeFile, mkdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { expect, test, vi } from 'vitest';
import { SessionService } from '../../src/session/session-service.js';
import { SkillService } from '../../src/skills/service.js';
import { packageMethod } from '../../src/resources/skill-package.js';
import { decodeComposerInput, COMPOSER_INPUT_V7 } from '../../src/pi/composer-input.js';
import { fakeRuntime, testConfig } from './fake-runtime.js';
import { DockerExecutionService, type DockerRunner } from '../../src/execution/docker.js';

test('parallel delegated calls activate the same organization package once in their shared request mount', async () => {
  const root = await mkdtemp(join(tmpdir(), 'axon-child-skill-'));
  const config = testConfig(root);
  let skillId: string;
  const fake = await fakeRuntime(config, (_context, index) => index === 0 ? {
    tools: ['检查事实', '检查遗漏'].map(task => ({name: 'subagent', arguments: { agent: 'reviewer', task, skillId }})),
  } : {text: '检查完成'});
  const lab = await SessionService.create(config, fake.runtime);
  try {
    lab.skills.close();
    lab.skills = await SkillService.open(root);
    const actor = { userId: 'fixture-admin', assertAdministrator() {} };
    const source = '---\nname: shared-method\ndescription: 共同核对方法\n---\nSHARED-METHOD-MARKER\n';
    const draft = await lab.skills.create(actor, {clientActionId: randomUUID(), files: [
      {path: 'SKILL.md', contentBase64: Buffer.from(source).toString('base64')},
      {path: 'assets/guide.txt', contentBase64: Buffer.from('shared guide').toString('base64')},
    ]});
    skillId = draft.skill.skillId;
    await lab.skills.setPolicy(actor, skillId, {expectedRevision: 0, mode: 'all', seatIds: [], clientActionId: randomUUID()});
    await lab.skills.publish(actor, skillId, {expectedDraftRevision: draft.draft!.draftRevision, expectedCurrentRevisionId: null,
      releaseNotes: '共同核对', clientActionId: randomUUID()});
    const materialize = lab.skills.materializePackage.bind(lab.skills);
    const writing = vi.spyOn(lab.skills, 'materializePackage').mockImplementation(async (...args) => {
      // Keep the exclusive file creation pending until both native calls have been admitted.
      await vi.waitFor(() => expect(lab.capabilities.activeRequestCount('role-reviewer')).toBe(2));
      const mounted = await materialize(...args);
      expect(await readFile(join(mounted.root, 'shared-method/assets/guide.txt'), 'utf8')).toBe('shared guide');
      return mounted;
    });
    const session = await lab.createSession();
    await lab.start(session.id, '分别检查事实和遗漏').run(() => {});
    const result = lab.get(session.id);
    expect(result.lastResult?.status).toBe('succeeded');
    expect(result.subagents?.map(child => child.status)).toEqual(['succeeded', 'succeeded']);
    expect(writing).toHaveBeenCalledTimes(1);
    for (const child of fake.calls.slice(1, 3)) expect(JSON.stringify(child.context.messages)).toContain('SHARED-METHOD-MARKER');
  } finally { await lab.close(); await rm(root, {recursive: true, force: true}); }
}, 30000);

test.skipIf(process.env.LAB_TEST_LOCKED_DOCKER !== '1')('a child can use assets from its own selected package in the shared read-only mount', async () => {
  const root = await mkdtemp(join(tmpdir(), 'axon-child-mounted-method-'));
  const config = testConfig(root);
  const {image} = JSON.parse(await readFile(new URL('../../../../release/sandbox-image.json', import.meta.url), 'utf8'));
  let childSkill = '', childRoot = '', parentRoot = '';
  const fake = await fakeRuntime(config, (ctx, index) => {
    if (!index) return {tools:[{name:'subagent', arguments:{agent:'asset-reader',task:'核对方法附件。',skillId:childSkill}}]};
    if (ctx.systemPrompt?.includes('你是子 Agent') && ctx.messages.at(-1)?.role === 'user') return {tools:[
      {name:'read',arguments:{path:childRoot + '/assets/guide.txt'}},
      {name:'ls',arguments:{path:childRoot + '/assets'}},
      {name:'grep',arguments:{path:childRoot + '/assets',pattern:'OWN-METHOD-ASSET'}},
      {name:'find',arguments:{path:childRoot + '/assets',pattern:'*.txt'}},
      {name:'read',arguments:{path:parentRoot + '/assets/guide.txt'}},
      {name:'ls',arguments:{path:'/skills'}},
    ]};
    return {text: '核对完成。'};
  });
  const execution = new DockerExecutionService({instanceId:randomUUID(),image});
  const lab = await SessionService.create(config, fake.runtime, execution);
  try {
    expect(execution.status().available).toBe(true);
    lab.skills.close();
    lab.skills = await SkillService.open(root);
    const actor = { userId: 'fixture-admin', assertAdministrator() {} };
    async function publish(name: string, asset: string) {
      const method = '---\nname: ' + name + '\ndescription: 核对附件\n---\n按 assets/guide.txt 核对。\n';
      const draft = await lab.skills.create(actor, {clientActionId:randomUUID(),files:[
        {path:'SKILL.md',contentBase64:Buffer.from(method).toString('base64')},
        {path:'assets/guide.txt',contentBase64:Buffer.from(asset).toString('base64')},
      ]});
      const id = draft.skill.skillId;
      await lab.skills.setPolicy(actor,id,{expectedRevision:0,mode:'all',seatIds:[],clientActionId:randomUUID()});
      const version = await lab.skills.publish(actor,id,{expectedDraftRevision:draft.draft!.draftRevision,expectedCurrentRevisionId:null,releaseNotes:'附件',clientActionId:randomUUID()});
      return packageMethod(await lab.skills.resolve(version,lab.skillPrincipal('test-seat')));
    }
    const parentMethod = await publish('parent-method','PARENT-ONLY-ASSET');
    const childMethod = await publish('child-method','OWN-METHOD-ASSET');
    parentRoot = parentMethod.resourceRoot!; childRoot = childMethod.resourceRoot!; childSkill = childMethod.id;
    await lab.capabilities.registerExpert({expertId:'asset-reader',name:'文件检查',description:'检查方法附件',instructions:'核实文件内容。',
      releaseVersion:'1.0.0',modes:['delegated'],selectable:false,system:false,allowedTools:['read','ls','grep','find'],skills:[]});
    const session = await lab.createSession();
    const {id,hash,revisionId,packageDigest} = parentMethod;
    await lab.start(session.id,'请核对附件。',{skill:{id,hash,revisionId,packageDigest}}).run(()=>{});
    const lastChild = fake.calls.find(call => call.context.systemPrompt?.includes('你是子 Agent') && call.context.messages.some(m => m.role === 'toolResult'));
    const results = lastChild?.context.messages.filter(m => m.role === 'toolResult') ?? [];
    expect(results.map(r => r.isError)).toEqual([false,false,false,false,true,true]);
    expect(JSON.stringify(results[0].content)).toContain('OWN-METHOD-ASSET');
    for (const i of [1,2,3]) expect(JSON.stringify(results[i].content)).toContain('guide.txt');
    expect(JSON.stringify(results)).not.toContain('PARENT-ONLY-ASSET');
    expect(lab.get(session.id).subagents?.[0].status).toBe('succeeded');
  } finally { await lab.close(); await rm(root,{recursive:true,force:true}); }
}, 30000);

test('a published package works without a trial, retains exact native input and rejects stale package selections',async()=>{
  const root=await mkdtemp(join(tmpdir(),'axon-r3-method-')); const config=testConfig(root);
  const fake=await fakeRuntime(config,()=>({text:'按固定方法完成'}));
  let lab=await SessionService.create(config,fake.runtime);
  try {
    // Fixture management authority is injected only into the isolated core service.
    lab.skills.close();lab.skills=await SkillService.open(root);
    const actor={userId:'fixture-admin',assertAdministrator:()=>{}};
    const draft=await lab.skills.create(actor,{clientActionId:randomUUID()}); const id=draft.skill.skillId;
    const source='---\nname: fixed-method\ndescription: 固定包方法\n---\n原样使用 R3-MARKER。\n';
    const saved=await lab.skills.saveDraft(actor,id,{expectedDraftRevision:1,files:[{path:'SKILL.md',contentBase64:Buffer.from(source).toString('base64')}]});
    await lab.skills.setPolicy(actor,id,{expectedRevision:0,mode:'all',seatIds:[],clientActionId:randomUUID()});
    const published=await lab.skills.publish(actor,id,{expectedDraftRevision:saved.draftRevision,expectedCurrentRevisionId:null,releaseNotes:'方法首发，不试用',clientActionId:randomUUID()});
    const pkg=await lab.skills.resolve(published,{userId:'seat:test-seat',seatId:'test-seat'});
    const method=packageMethod(pkg); const session=await lab.createSession();
    const selected={id,hash:method.hash,revisionId:method.revisionId,packageDigest:method.packageDigest};
    await lab.start(session.id,'按此方法处理',{skill:selected}).run(()=>{});
    expect(lab.get(session.id).lastResult?.status).toBe('succeeded');
    expect(JSON.stringify(fake.calls[0].context)).toContain('R3-MARKER');
    const jsonl=(await readdir(join(root,'sessions'))).find(name=>name.endsWith(`_${session.id}.jsonl`))!;
    const original=await readFile(join(root,'sessions',jsonl),'utf8');
    expect(original).toContain(COMPOSER_INPUT_V7);
    expect(lab.get(session.id).messages.find(message=>message.role==='user')?.selections?.skill).toMatchObject({schemaVersion:2,packageDigest:pkg.packageDigest,content:source});
    const before=fake.calls.length;
    await lab.start(session.id,'拒绝错误修订',{skill:{...selected,packageDigest:'0'.repeat(64)}}).run(()=>{});
    expect(lab.get(session.id).lastResult?.status).toBe('failed');expect(fake.calls).toHaveLength(before);
    await lab.close();lab=await SessionService.create(config,fake.runtime);
    expect(lab.get(session.id).messages.some(message=>message.selections?.skill?.packageDigest===pkg.packageDigest)).toBe(true);
    expect((await readFile(join(root,'sessions',jsonl),'utf8')).startsWith(original)).toBe(true);
    expect(()=>decodeComposerInput({workspaceId:session.workspaceId,sessionId:session.id,requestId:randomUUID(),skill:method},session.workspaceId,session.id)).toThrow();
  } finally {await lab.close();await rm(root,{recursive:true,force:true});}
},30000);

test('on-demand skill reads activate only their fixed package and file tools read that request mount',async()=>{
  const root=await mkdtemp(join(tmpdir(),'axon-r3-activation-'));const config=testConfig(root);
  let skillId='',virtual='',workspace='',skills='',visible:string[]=[];const mounts:string[][]=[];
  const ok=(text='')=>({code:0,stdout:Buffer.from(text),stderr:Buffer.alloc(0)});
  const runner:DockerRunner=async(args,options)=>{
    if(args[0]==='info')return ok('linux');
    if(args[0]==='run'){
      mounts.push(args);
      workspace=args.find(a=>a.startsWith('type=bind,src=')&&a.endsWith(',dst=/workspace'))!.slice(14,-15);
      skills=args.find(a=>a.startsWith('type=bind,src=')&&a.endsWith(',dst=/skills,readonly'))!.slice(14,-21);
      visible=await readdir(skills);return ok();
    }
    if(args[0]!=='exec')return ok();
    const statAt=args.findIndex(arg=>arg.includes('info=os.fstat(fd)'));
    if(statAt>=0){const path=args[statAt+1];const target=path.startsWith('/skills/')?join(skills,path.slice(8)):join(workspace,path.replace(/^\/workspace\/?/,''));const info=await stat(target);return ok(JSON.stringify({directory:info.isDirectory(),mtimeMs:info.mtimeMs,size:info.size}));}
    const at=args.indexOf('/opt/berserk/files.py');if(at<0)return ok();const[operation,path]=args.slice(at+1);
    const target=path.startsWith('/skills/')?join(skills,path.slice(8)):join(workspace,path.replace(/^\/workspace\/?/,''));
    if(operation==='exists'){try{await stat(target);return ok('true');}catch{return ok('false');}}
    if(operation==='read')return ok(await readFile(target,'utf8'));
    if(operation==='write'){if(path.startsWith('/skills/'))throw new Error('readonly');await writeFile(target,options?.input??'');return ok();}
    if(operation==='mkdir'){await mkdir(target,{recursive:true});return ok();}
    if(operation==='stat')return ok(JSON.stringify({directory:false}));return ok('true');
  };
  const fake=await fakeRuntime(config,(_context,index)=>index===0?{tools:[{name:'skill_read',arguments:{id:skillId}}]}:index===1?{tools:[{name:'read',arguments:{path:`${virtual}/assets/sample.txt`}}]}:index===2?{tools:[{name:'write',arguments:{path:'/workspace/result.md',content:'模板结果'}}]}:index===3?{tools:[{name:'file_output',arguments:{path:'/workspace/result.md'}}]}:{text:'完成'});
  const lab=await SessionService.create(config,fake.runtime,new DockerExecutionService({instanceId:root},runner));
  try {
    lab.skills.close();lab.skills=await SkillService.open(root);
    const actor={userId:'fixture-admin',assertAdministrator:()=>{}};
    const create=async(name:string)=>{
      const detail=await lab.skills.create(actor,{clientActionId:randomUUID()}),id=detail.skill.skillId;
      const source=`---\nname: ${name}\ndescription: 延迟资源验证\n---\n按需读取assets/sample.txt\n`;
      const draft=await lab.skills.saveDraft(actor,id,{expectedDraftRevision:1,files:[{path:'SKILL.md',contentBase64:Buffer.from(source).toString('base64')},{path:'assets/sample.txt',contentBase64:Buffer.from('SAMPLE-R3').toString('base64')}]});
      await lab.skills.setPolicy(actor,id,{expectedRevision:0,mode:'all',seatIds:[],clientActionId:randomUUID()});
      return lab.skills.publish(actor,id,{clientActionId:randomUUID(),expectedDraftRevision:draft.draftRevision,expectedCurrentRevisionId:null,releaseNotes:'fixture'});
    };
    const selected=await create('on-demand-package');const unused=await create('unused-package');skillId=selected.skillId;
    virtual=packageMethod(await lab.skills.resolve(selected,{userId:'seat:test-seat',seatId:'test-seat'})).resourceRoot!;
    const session=await lab.createSession();await lab.start(session.id,'读取所需技能并生成结果').run(()=>{});
    expect(lab.get(session.id).lastResult?.status, lab.get(session.id).lastResult?.message).toBe('succeeded');
    expect(lab.get(session.id).fileOutputs?.[0]?.name).toBe('result.md');
    expect(JSON.stringify(fake.calls[2].context)).toContain('SAMPLE-R3');
    expect(visible).toEqual([selected.skillId]);expect(visible).not.toContain(unused.skillId);
    expect(mounts[0].filter(arg=>arg.includes('dst=/skills'))).toEqual([`type=bind,src=${skills},dst=/skills,readonly`]);
  }finally{await lab.close();await rm(root,{recursive:true,force:true});}
},30000);
