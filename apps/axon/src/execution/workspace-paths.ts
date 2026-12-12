import { posix } from 'node:path';

export interface WorkspacePathContext { cwd?: string; workRoot?: string; allowTemporary?: boolean }
export interface WorkspacePathClassification { kind: 'normal' | 'ask_immune' | 'deny'; path: string; reason: string }
const within = (path: string, root: string) => path === root || path.startsWith(root + '/');
/** Lexical policy only; anchored sandbox operations remain the filesystem authority. */
export function classifyWorkspacePath(input: string, context: WorkspacePathContext = {}): WorkspacePathClassification {
  const path = posix.resolve(context.cwd ?? '/workspace', input);
  const result = (kind: WorkspacePathClassification['kind'], reason: string) => ({ kind, path, reason });
  if (!input || /[\0\\]/.test(input)) return result('deny', '无效的工作区写入路径。');
  const scratch = '/workspace/.axon-subagents';
  if (context.workRoot && (!/^\/workspace\/\.axon-subagents\/[\w-]+\/[\w-]+$/.test(context.workRoot))) return result('deny', '子专家工作目录无效。');
  if (within(path, scratch) && (!context.workRoot || !within(path, context.workRoot))) return result('deny', '禁止修改其他子专家的隔离工作区。');
  if (context.allowTemporary && (within(path, '/tmp') || path === '/dev/null')) return result('normal', '沙盒临时输出。');
  if (!within(path, context.workRoot ?? '/workspace')) return result('deny', '禁止修改工作区授权范围以外的路径。');
  if (/(^|\/)\.git\/(hooks(?:\/|$)|config$)/.test(path)
    || /(^|\/)(?:sitecustomize\.py|usercustomize\.py|[^/]*\.pth|\.bashrc|\.bash_profile|\.profile|\.zshrc|\.npmrc|\.yarnrc[^/]*|pip\.conf|\.pypirc|\.netrc|\.env[^/]*)$/.test(path)
    || /(^|\/)\.pip(?:\/|$)/.test(path)) return result('ask_immune', '该路径可影响凭据、包源或自动执行配置，必须逐次确认。');
  return result('normal', '普通工作区路径。');
}
