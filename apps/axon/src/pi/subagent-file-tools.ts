import { guardedTool, safetyTraits } from './guarded-tools.js';
import { evaluateSubagentCommand } from '../execution/command-policy.js';
import { readFileSync } from 'node:fs';
import { posix } from 'node:path';
import { createWriteToolDefinition, createEditToolDefinition, defineTool } from '@earendil-works/pi-coding-agent';
import { Type } from 'typebox';
import { mountedFileHelper, type RequestSandbox } from '../execution/docker.js';
import type { SubagentSandboxScope } from '../execution/subagent-scope.js';
import { workspaceFileTools, bashGuard } from './file-tools.js';

const discovery = mountedFileHelper + '\n' + readFileSync(new URL('./subagent-discovery.py', import.meta.url), 'utf8');

export function childSandboxTools(sandbox: RequestSandbox, scope: SubagentSandboxScope, signal: AbortSignal,
  activatedSkillRoots: () => string[]) {
  // The locked image's recursive grep/find see the entire bind mount. Restrict
  // directory discovery as well as explicit file access in a delegated session.
  function skillRoot(path: string): string {
    if (path !== '/skills' && !path.startsWith('/skills/')) return '';
    const root = activatedSkillRoots().find(item => path === item || path.startsWith(item + '/'));
    if (!root || posix.normalize(path) !== path) throw new Error('仅可读取本子任务已激活的固定技能包。');
    return root;
  }
  async function inspect<T>(verb: string, path: string, options: object = {}): Promise<T> {
    const allowedSkillRoot = skillRoot(path);
    if (!allowedSkillRoot) await scope.ensureWorkDir(signal);
    const bytes = await sandbox.runFileHelper(['-c', discovery, scope.workRoot, verb, path, JSON.stringify(options), allowedSkillRoot], undefined, signal);
    return JSON.parse(bytes.toString());
  }
  const readFile = (path: string) => skillRoot(path)
    ? sandbox.runFileHelper([sandbox.helperScriptPath('files.py'), 'read', path, String(sandbox.maxReadBytes)], undefined, signal)
    : scope.readFile(path, signal);
  const writeFile = (path: string, content: string) => scope.writeWorkFile(path, content, signal);
  // Pi uses the session cwd in preference to the factory cwd. Child writes
  // are relative to its private directory; existing relative reads remain workspace inputs.
  const write = createWriteToolDefinition(scope.workRoot, {operations:{writeFile, mkdir:async () => {
    signal.throwIfAborted(); // writeWorkFile creates the validated target's parent directories.
  }}});
  const edit = createEditToolDefinition(scope.workRoot, {operations:{readFile, writeFile, access:async path => {
    await inspect('stat', path);
  }}});
  return [
    ...workspaceFileTools({
      access: async path => { await inspect('stat', path); },
      readFile, exists: path => inspect('exists', path),
      stat: async path => { const directory = await inspect<boolean>('stat', path); return {isDirectory: () => directory}; },
      readdir: path => inspect('ls', path),
      glob: (pattern, path, options) => inspect('find', path, {...options, pattern}),
      grep: (path, options) => inspect('grep', path, options),
    }),
    defineTool({...write, executionMode:'sequential', execute:(id, input, abort, update, ctx) =>
      write.execute(id, input, abort, update, {...ctx, cwd:scope.workRoot})}),
    defineTool({...edit, executionMode:'sequential', execute:(id, input, abort, update, ctx) =>
      edit.execute(id, input, abort, update, {...ctx, cwd:scope.workRoot})}),
    defineTool({name:'bash', label:'子专家分析命令', description:'在自己的临时工作目录内执行获准的分析命令。',
      parameters:Type.Object({command:Type.String({minLength:1}), timeout:Type.Optional(Type.Number({exclusiveMinimum:0}))},{additionalProperties:false}),
      executionMode:'sequential', execute: async (_id, params, toolSignal) => {
        const chunks: Buffer[] = [];
        let size = 0;
        const limit = 32 * 1024;
        const execToken = sandbox.beginNetworkExecution?.({
          toolCallId: _id,
          parameters: structuredClone(params as Record<string, unknown>),
          subagentId: scope.subagentId,
        });
        let result: Awaited<ReturnType<typeof scope.exec>>;
        try {
          result = await scope.exec(params.command, {timeout:params.timeout, execToken, skillRoots:activatedSkillRoots(),
            signal:toolSignal ? AbortSignal.any([signal, toolSignal]) : signal,
            onData: bytes => { if (size < limit) chunks.push(Buffer.from(bytes.subarray(0, limit - size))); size += bytes.length; }}, true);
        } finally {
          sandbox.endNetworkExecution?.(execToken);
        }
        const text = Buffer.concat(chunks).toString() + (size > limit ? '\n（命令输出已截断，完整文件可登记为候选产物。）' : '');
        if (result.exitCode !== 0) throw new Error(`命令退出码 ${result.exitCode}。\n${text}`);
        return {content:[{type:'text',text:text || '执行完成。'}], details:{exitCode:result.exitCode}};
      }}),
  ].map(definition => definition.name === 'bash' ? bashGuard(definition,{readFile},evaluateSubagentCommand,scope.workRoot) : guardedTool(definition,{traits:safetyTraits(['write','edit'].includes(definition.name) ? 'R1_WORKSPACE_WRITE' : 'R0_READ')}));
}
