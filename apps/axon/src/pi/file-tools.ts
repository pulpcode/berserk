import { guardedTool, safetyTraits, approvalPolicy, type GuardedTool } from './guarded-tools.js';
import { ReadFileState, type FileReadStamp } from './read-file-state.js';
import { classifyWorkspacePath } from '../execution/workspace-paths.js';
import { evaluateCommand, type CommandDecision } from '../execution/command-policy.js';
import { createHash } from 'node:crypto';
import { mkdir, unlink } from 'node:fs/promises';
import { openSync, closeSync, writeSync, fsyncSync } from 'node:fs';
import { basename, dirname, join, posix } from 'node:path';
import { tmpdir } from 'node:os';
import { createReadToolDefinition, createWriteToolDefinition, createEditToolDefinition, createBashToolDefinition, createLsToolDefinition, createFindToolDefinition, defineTool, type SessionManager } from '@earendil-works/pi-coding-agent';
import { Type } from 'typebox';
import type { RequestSandbox } from '../execution/docker.js';
import type { FileService } from '../files/service.js';
import type { FileOutput } from '../contracts/index.js';
import { resultDatasetMaxBytes } from '../contracts/result-dataset.js';
import { checkDirectory } from '../resources/files.js';
import { FILE_OUTPUT } from './file-history.js';
import { datasetBashResult } from './result-dataset-receipt.js';

/** Pi's accumulator uses a host temporary path. All external forms use our own durable log. */
export function mapBashLogText(text: string, virtualLog: string) {
  const escapedPrefix = join(tmpdir(), 'pi-bash-').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return text.replace(new RegExp(`${escapedPrefix}[a-f0-9]+\\.log`, 'g'), virtualLog)
    .replace(/(?:\/[\w.-]+)+\/pi-bash-[^\s\])"']+\.log/g, virtualLog);
}
function countTextLines(bytes: Buffer): number {
  if (bytes.length === 0) return 0;
  return bytes.toString('utf8').replace(/\r?\n$/, '').split('\n').length;
}

export function workspaceFileTools(sandbox: Pick<RequestSandbox, 'access' | 'stat' | 'exists' | 'readFile' | 'readdir' | 'glob' | 'grep'>, readState?: ReadFileState) {
  const makeRead = (capture: (path:string,bytes:Buffer) => void) => createReadToolDefinition('/workspace', { operations: {
      access: path => sandbox.access(path), detectImageMimeType: async () => undefined,
      readFile: async path => {
        const bytes = await sandbox.readFile(path);
        if (bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) || (bytes[0] === 0xff && bytes[1] === 0xd8)) throw new Error('当前模型不支持直接读取图像；可用脚本检查图像元数据或生成交付文件。');
        try { new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { throw new Error('这是二进制文件，请用脚本和相应库解析，再读取提取的文本。'); }
        if (bytes.includes(0)) throw new Error('这是二进制文件，请用脚本解析。');
        capture(path,bytes);
        return bytes;
      },
    } });
  const read = makeRead(() => {});
  return [
    defineTool({...read,name:'read',executionMode:'parallel',execute:async (...args:Parameters<typeof read.execute>) => {
      let captured: {path:string;bytes:Buffer} | undefined;
      const result = await makeRead((path,bytes) => {captured={path,bytes:Buffer.from(bytes)};}).execute(...args);
      if (captured && readState) {
        const details = result.details as {truncation?:{truncated?:boolean}} | undefined;
        const lines = countTextLines(captured.bytes);
        const partial = (args[1].offset ?? 1) > 1 || (args[1].limit !== undefined && args[1].limit < lines) || !!details?.truncation?.truncated;
        const info = await sandbox.stat(captured.path);
        readState.remember(captured.path,{mtimeMs:info.mtimeMs ?? 0,size:captured.bytes.length,sha256:createHash('sha256').update(captured.bytes).digest('hex'),partial});
      }
      return result;
    }}),
    defineTool({ ...createLsToolDefinition('/workspace', { operations: { exists: path => sandbox.exists(path), stat: path => sandbox.stat(path), readdir: path => sandbox.readdir(path) } }), executionMode: 'parallel' }),
    defineTool({name:'grep',label:'搜索文件内容',description:'在工作目录 /workspace 或本次挂载的只读目录 /inputs、/project、/logs、/skills 中搜索文本。',parameters:Type.Object({pattern:Type.String({minLength:1,maxLength:1024}),path:Type.Optional(Type.String({maxLength:4096})),glob:Type.Optional(Type.String({maxLength:1024})),ignoreCase:Type.Optional(Type.Boolean()),literal:Type.Optional(Type.Boolean()),limit:Type.Optional(Type.Integer({minimum:1,maximum:1000}))},{additionalProperties:false}),executionMode:'parallel',execute:async(_id,params)=>{const path=params.path??'/workspace';const resolved=path.startsWith('/')?path:`/workspace/${path}`;const result=await sandbox.grep(resolved,params);return{content:[{type:'text' as const,text:JSON.stringify(result)}],details:result};}}),
    defineTool({ ...createFindToolDefinition('/workspace', { operations: { exists: path => sandbox.exists(path), glob: (pattern, cwd, options) => sandbox.glob(pattern, cwd, options) } }), executionMode: 'parallel' }),
  ];
}
export function writableFileTools(sandbox: RequestSandbox, options: { readState?: ReadFileState; seatId?: string; background?: boolean; logsDir: string; requestId: string; workspaceId: string; sessionId: string; manager: SessionManager; files: Pick<FileService, 'publish'>; signal: AbortSignal; authorizeDataset?: () => void; output: (file: FileOutput) => void }) {
  const readState = options.readState ?? new ReadFileState();
  const stamp = (bytes:Buffer,mtimeMs:number): FileReadStamp => ({mtimeMs,size:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex'),partial:false});
  const writeFile = async (path:string,content:string) => {
    readState.assertWritable(path,await sandbox.exists(path) ? stamp(await sandbox.readFile(path),(await sandbox.stat(path)).mtimeMs ?? 0) : undefined);
    await sandbox.writeFile(path,content);
    readState.remember(path,stamp(Buffer.from(content),(await sandbox.stat(path)).mtimeMs ?? 0));
  };
  const bash = createBashToolDefinition('/workspace', { exposeSessionEnvironment: false, operations: { exec: (...args) => sandbox.exec(...args) } });
  const commandGuidance = options.background
    ? 'bash 调用由服务端命令规则检查。后台不能等待人工确认；待审或禁止的命令不执行，工具返回原因。可选择获准步骤继续；无法完成时如实说明已完成内容和限制。'
    : 'bash 调用由服务端命令规则检查。需授权的命令会在实际执行前暂停，网页展示完整命令供用户明确确认或拒绝；发起工具调用本身不代表已获批准。不要用 ask_user 代替操作授权。用户拒绝后，不要通过改写命令或其他工具执行同一被拒绝操作。';
  const networkGuidance = sandbox.hasNetworkProxy
    ? 'HTTP/HTTPS 访问受出口代理策略约束，内网连接须经部署策略许可和用户授权'
    : '无网络';
  const tools = [
    defineTool({ ...createWriteToolDefinition('/workspace', { operations: { writeFile, mkdir: (path) => sandbox.mkdir(path) } }), executionMode: 'sequential' }),
    defineTool({ ...createEditToolDefinition('/workspace', { operations: { readFile: path => sandbox.readFile(path), writeFile, access: path => sandbox.access(path) } }), executionMode: 'sequential' }),
    // A custom system prompt replaces Pi's default promptGuidelines; the tool
    // description reaches the provider in both execution modes.
    defineTool({ ...bash, executionMode: 'sequential', description: `${bash.description}\n命令在本次请求的隔离容器中执行，工作目录是 /workspace；${networkGuidance}，不包含模型密钥。\n${commandGuidance}`,
      execute: async (...args: Parameters<typeof bash.execute>) => {
        options.signal.throwIfAborted();
        const directory = join(options.logsDir, options.requestId);
        const name = `${createHash('sha256').update(args[0]).digest('hex')}.log`;
        const virtualLog = `/logs/${options.requestId}/${name}`;
        let fd: number;
        try {
          await mkdir(directory, { recursive: true, mode: 0o700 }); await checkDirectory(directory);
          fd = openSync(join(directory, name), 'wx', 0o600);
        } catch { throw new Error('命令日志不可用，尚未启动命令；请检查存储状态。'); }
        let written = 0;
        let logAvailable = true;
        let datasetBytes = options.authorizeDataset ? Buffer.allocUnsafe(resultDatasetMaxBytes) : undefined;
        const temporaryLogs = new Set<string>();
        const mapped = <T extends { content: Array<{ type: string; text?: string }>; details?: unknown }>(result: T): T => {
          if (result.details && typeof result.details === 'object' && 'fullOutputPath' in result.details
            && typeof result.details.fullOutputPath === 'string' && dirname(result.details.fullOutputPath) === tmpdir()
            && /^pi-bash-[a-f0-9]{16}\.log$/.test(basename(result.details.fullOutputPath))) temporaryLogs.add(result.details.fullOutputPath);
          return { ...result,
          content: result.content.map(block => block.type === 'text' && block.text ? { ...block, text: mapBashLogText(block.text, virtualLog) } : block),
          ...(result.details && typeof result.details === 'object' && 'fullOutputPath' in result.details
            ? { details: { ...result.details, fullOutputPath: virtualLog } } : {}),
          };
        };
        const execToken = sandbox.beginNetworkExecution?.({
          toolCallId: args[0],
          parameters: structuredClone(args[1] as Record<string, unknown>),
        });
        const perCall = createBashToolDefinition('/workspace', { exposeSessionEnvironment: false, operations: {
          exec: (command, cwd, executionOptions) => sandbox.exec(command, cwd, { ...executionOptions, execToken, onData: bytes => {
            try {
              let offset = 0;
              while (offset < bytes.length) offset += writeSync(fd, bytes, offset, bytes.length - offset);
              written += bytes.length;
              if (written > resultDatasetMaxBytes) datasetBytes = undefined;
              else if (datasetBytes) bytes.copy(datasetBytes, written - bytes.length);
            } catch { logAvailable = false; throw new Error('命令日志保存失败。'); }
            executionOptions.onData(bytes);
          } }),
        } });
        let result: Awaited<ReturnType<typeof perCall.execute>> | undefined;
        let failure: Error | undefined;
        try { result = mapped(await perCall.execute(args[0], args[1], args[2], update => {
          const result = mapped(update); args[3]?.(result);
        }, args[4])); }
        catch (error) {
          const message = mapBashLogText(error instanceof Error ? error.message : '命令执行失败。', virtualLog);
          failure = new Error(!logAvailable ? '命令日志不可用，本次执行已停止；已写文件可能保留，请检查后继续。'
            : written && !message.includes(virtualLog) ? `${message}\n已保留命令日志：${virtualLog}` : message);
        }
        try { fsyncSync(fd); }
        catch {
          failure = new Error('命令日志保存未完成；操作可能已执行，请检查文件。');
          await sandbox.stop();
        }
        finally {
          sandbox.endNetworkExecution?.(execToken);
          closeSync(fd);
          await Promise.all([...temporaryLogs].map(path => unlink(path).catch(() => {})));
        }
        if (failure) throw failure;
        if (result && !result.details?.truncation?.truncated && datasetBytes && written) {
          const structured = datasetBashResult(datasetBytes.subarray(0, written), {
            sessionId: options.sessionId, requestId: options.requestId, toolCallId: args[0],
          }, virtualLog);
          if (structured) {
            options.authorizeDataset?.();
            args[2]?.throwIfAborted();
            if (structured.kind === 'receipt') return { content: structured.content, details: structured.details };
            const diagnostic = '[数据集未通过校验，未生成 resultRef] 请修正以下字段后重试：\n' + structured.errors.join('\n');
            return { ...result, content: [...result.content, { type: 'text' as const, text: diagnostic }],
              details: { ...result.details, fullOutputPath: virtualLog } };
          }
        }
        return result!;
      },
    }),
    defineTool({ name: 'file_output', label: '提供文件下载', description: '将工作目录 /workspace 中已生成的普通文件作为交付文件，保存固定下载副本。文件仍保留在工作目录中；请完成内容后调用，成功后网页展示下载卡。',
      parameters: Type.Object({ path: Type.String({ minLength: 1, maxLength: 4096 }) }, { additionalProperties: false }), executionMode: 'sequential',
      execute: async (toolCallId, params, signal) => {
        options.signal.throwIfAborted(); signal?.throwIfAborted();
        const path = params.path.startsWith('/workspace/') ? params.path.slice('/workspace/'.length) : params.path;
        const file = await options.files.publish(options.workspaceId, { sessionId: options.sessionId, requestId: options.requestId, toolCallId, path }, options.signal, options.seatId);
        options.manager.appendCustomEntry(FILE_OUTPUT, file);
        options.output(file);
        return { content: [{ type: 'text', text: `文件已提供下载：${file.name}（${file.size} 字节）。` }], details: { file } };
      },
    }),
  ];
  return tools.map((definition): GuardedTool => {
    if (definition.name === 'bash') return bashGuard(definition,sandbox);
    return guardedTool(definition,{
      traits:{...safetyTraits('R1_WORKSPACE_WRITE'),tier:args => ['write','edit'].includes(definition.name) && classifyWorkspacePath(String(args.path)).kind !== 'normal' ? 'R2_SANDBOX_GUARDED' : 'R1_WORKSPACE_WRITE'},
      precheck:call => {if (!['write','edit'].includes(definition.name)) return; const path = classifyWorkspacePath(String(call.args.path));return path.kind === 'deny' ? {kind:'deny',reason:path.reason} : undefined;},
      checkPermissions:async call => {
        const path=classifyWorkspacePath(String(call.args.path));
        if (['write','edit'].includes(definition.name)) {
          if (await sandbox.exists(path.path)) {
            const current=stamp(await sandbox.readFile(path.path),(await sandbox.stat(path.path)).mtimeMs ?? 0);
            try { readState.assertWritable(path.path,current); }
            catch (error) { return {kind:'recoverable_error',reason:error instanceof Error ? error.message : '文件写入前置校验未通过。'}; }
          } else if (definition.name === 'edit') {
            return {kind:'recoverable_error',reason:`文件不存在：${String(call.args.path)}`};
          }
        }
        return {kind:'ask',policy:approvalPolicy('file.write',path.kind === 'ask_immune' ? path.reason : '确认本次文件变更。'),title:definition.label,description:path.reason,payload:{type:'file',operation:definition.name === 'edit' ? 'edit' : 'write',path:path.path,...(path.kind === 'ask_immune' ? {sensitiveReason:path.reason} : {})},allowSessionApproval:false};
      },
    });
  });
}

export function bashGuard(definition: import('@earendil-works/pi-coding-agent').ToolDefinition, sandbox: Pick<RequestSandbox,'readFile'>, evaluate: (command:string,cwd:string) => CommandDecision = evaluateCommand, cwd = '/workspace'): GuardedTool {
  const decision = (args:Record<string,unknown>) => evaluate(String(args.command),cwd);
  const sessionKeyOf = (args:Record<string,unknown>) => JSON.stringify([cwd,String(args.command ?? '')]);
  return guardedTool(definition,{
    subjectKind:'bash',
    traits:{tier:args => {const policy=decision(args);return policy.decision === 'allow' ? policy.isReadOnly ? 'R0_READ' : 'R1_WORKSPACE_WRITE' : 'R2_SANDBOX_GUARDED';},isReadOnly:args => decision(args).isReadOnly,isConcurrencySafe:() => false,isDestructive:args => decision(args).isDestructive},
    precheck:call => {const policy=decision(call.args);return policy.decision === 'deny' ? {kind:'deny',reason:policy.reason,policy} : policy.decision === 'allow' ? {kind:'allow',policy} : undefined;},
    trust:async call => {
      const policy=decision(call.args);const candidate=policy.sessionTrustCandidate;
      if (!candidate || policy.isDestructive) return;
      const key = sessionKeyOf(call.args);
      if (candidate.kind === 'exact_command') return {key};
      const path=posix.resolve(cwd,candidate.scriptPath);
      let fingerprint:string;
      try {fingerprint=createHash('sha256').update(await sandbox.readFile(path)).digest('hex');} catch {return;}
      return {key,fingerprint,validate:async () => {try {return createHash('sha256').update(await sandbox.readFile(path)).digest('hex') === fingerprint;} catch {return false;}}};
    },
    checkPermissions:async call => {const policy=decision(call.args);const allowSession=!policy.isDestructive && !!policy.sessionTrustCandidate;return {kind:'ask',policy:{decision:'ask',ruleId:policy.decision === 'allow' ? 'mode.manual' : policy.ruleId,reason:policy.reason,version:policy.version},title:'执行命令',description:policy.reason,payload:{type:'bash',command:String(call.args.command),cwd,destructive:policy.isDestructive,writeTargets:policy.writeTargets,...(allowSession ? {sessionKey:sessionKeyOf(call.args)} : {})},allowSessionApproval:allowSession};},
  });
}
