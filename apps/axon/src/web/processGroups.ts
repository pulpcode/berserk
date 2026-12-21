import type { UiRenderArtifact } from '../contracts/ui-render';
import type { FileOutput, PublicMessage, SessionSnapshot, SubagentSummary } from '../contracts/index';
import { conversationItems, type ConversationItem } from './SubagentCard';

export type ThinkingItem = { kind: 'thinking'; key: string; requestId?: string; text: string; running: boolean };
export type SubagentGroup = { kind: 'subagent-group'; key: string; requestId: string; children: SubagentSummary[] };
type MessageItem = Extract<ConversationItem, { kind: 'message' }> & { blockText?: string; lastTextBlock?: boolean };
export type DisplayItem = Exclude<ConversationItem, { kind: 'message' }> | MessageItem | SubagentGroup | ThinkingItem | { kind: 'file'; key: string; file: FileOutput };
export type ProcessGroup = { kind: 'process'; key: string; requestId: string; items: DisplayItem[]; collapsible: boolean; tools: number; agents: number; categories: string[] };
/** Presentation-only group of adjacent same-request downloads; order and ownership stay untouched. */
export type FileGroup = { kind: 'files'; key: string; requestId: string; files: FileOutput[] };
type UiRenderBlock = { kind: 'ui-render'; key: string; requestId: string; message: PublicMessage; artifact: UiRenderArtifact };
export type ChatBlock = DisplayItem | ProcessGroup | FileGroup | UiRenderBlock;
export const requestOf = (item: ChatBlock) => item.kind === 'process' || item.kind === 'files' || item.kind === 'ui-render' ? item.requestId : item.kind === 'thinking' || item.kind === 'subagent-group' ? item.requestId : item.kind === 'message' ? item.message.requestId : item.kind === 'subagent' ? item.child.parentRequestId : item.kind === 'interaction' ? item.interaction.requestId : item.file.requestId;
const matchesOutput = (message: PublicMessage, file: FileOutput) => message.role === 'tool' && message.toolName === 'file_output' && message.requestId === file.requestId && message.toolCallId === file.toolCallId;

const toolActions: Record<string, string> = {
  browser_read: '读取网页', browser_snapshot: '观察网页',
  browser_click: '点击网页控件', browser_set: '设置网页控件', browser_press: '网页按键',
  browser_hover: '悬停网页控件', browser_scroll: '滚动网页', browser_upload: '上传网页文件', browser_download: '下载网页文件',
  capability_authoring_catalog: '查看能力目录', capability_authoring_read: '读取草稿或回执', capability_authoring_propose: '准备草稿候选', capability_authoring_save: '保存能力草稿', capability_authoring_report: '读取已有报告', capability_authoring_method: '读取创作方法',
  read: '读取文件', write: '写入文件', edit: '修改文件', bash: '执行命令', ls: '列出文件', find: '查找文件',
  file_output: '提供文件', ui_render: '展示结果', task_resource_query: '查询资源', spatial_analyze: '空间分析',
  work_item_list: '查看工作待办', work_item_read: '查看工作详情', work_item_action: '工作交接', work_item_prepare: '准备交接', work_item_commit: '执行交接', handoff_import_file: '复制交接文件',
  'work_item.list': '查看工作待办', 'work_item.read': '查看工作详情', 'work_item.prepare': '准备交接', 'work_item.commit': '执行交接', 'handoff.import_file': '复制交接文件',
  'instructions.update': '更新指令', 'instructions.read': '读取指令', 'skill.read': '读取 Skill', 'source.read': '读取资料', 'source.list': '读取资料',
};
/** Neutral Chinese action for a tool row; unknown tools keep a generic label. */
export function toolActionLabel(toolName?: string): string {
  return toolName && Object.hasOwn(toolActions, toolName) ? toolActions[toolName] : '调用工具';
}
/** Group summaries cite known categories without exposing unknown internal names. */
function toolCategory(toolName?: string): string | undefined {
  if (!toolName) return undefined;
  return Object.hasOwn(toolActions, toolName) ? toolActions[toolName] : '其他工具';
}

function overlap(a: SubagentSummary, b: SubagentSummary): boolean {
  const end = (child: SubagentSummary) => child.completedAt ? Date.parse(child.completedAt)
    : child.status === 'running' || child.status === 'stopping' ? Infinity : NaN;
  return a.parentRequestId === b.parentRequestId && Number.isFinite(Date.parse(a.startedAt)) && Number.isFinite(Date.parse(b.startedAt))
    && Date.parse(a.startedAt) < end(b) && Date.parse(b.startedAt) < end(a);
}

function groupDelegations(items: ConversationItem[], snapshot: SessionSnapshot): Array<ConversationItem | SubagentGroup> {
  const groups = new Map<string, SubagentGroup>();
  const children = snapshot.subagents ?? [];
  for (const message of snapshot.messages) {
    if (message.role !== 'assistant' || !message.requestId || !message.subagentToolCallIds?.length) continue;
    const members = message.subagentToolCallIds.map(id => children.find(child =>
      child.parentRequestId === message.requestId && child.toolCallId === id)).filter(child => child !== undefined);
    if (!members.length) continue;
    const group: SubagentGroup = { kind: 'subagent-group', requestId: message.requestId,
      key: `delegation:${message.requestId}:${message.subagentToolCallIds[0]}`, children: members };
    for (const child of members) groups.set(child.subagentId, group);
  }

  const output: Array<ConversationItem | SubagentGroup> = [];
  const emitted = new Set<SubagentGroup>();
  for (const item of items) {
    if (item.kind !== 'subagent') { output.push(item); continue; }
    const group = groups.get(item.child.subagentId);
    if (group) {
      if (!emitted.has(group)) { output.push(group); emitted.add(group); }
      continue;
    }
    // Older projections omit the assistant's call IDs. Merge adjacent records
    // only when their recorded execution intervals prove that they coexisted.
    const previous = output.at(-1);
    if (previous?.kind === 'subagent' && overlap(previous.child, item.child)) {
      output[output.length - 1] = { kind: 'subagent-group', key: `delegation:${previous.key}`,
        requestId: item.child.parentRequestId, children: [previous.child, item.child] };
    } else if (previous?.kind === 'subagent-group' && !emitted.has(previous) && previous.children.some(child => overlap(child, item.child))) {
      previous.children.push(item.child);
    } else output.push(item);
  }
  return output;
}

/** Presentation only: native evidence controls completion; boundaries never reorder items. */
export function chatBlocks(snapshot: SessionSnapshot): ChatBlock[] {
  const files = [...new Map((snapshot.fileOutputs || []).map(file => [file.downloadId, file])).values()];
  const items: DisplayItem[] = [];
  const usedFiles = new Set<string>();
  const timeline = conversationItems(snapshot.messages, snapshot.subagents || [], snapshot.active?.requestId, snapshot.interactions || []);
  for (const item of groupDelegations(timeline, snapshot)) {
    const outputs = item.kind === 'message' ? files.filter(file => matchesOutput(item.message, file)) : [];
    if (!outputs.length || (item.kind === 'message' && item.message.isError)) {
      if (item.kind === 'message' && item.message.role === 'assistant' && item.message.content) {
        const visible = item.message.content.filter(block => block.text.trim());
        const lastText = visible.findLast(block => block.type === 'text');
        for (const block of visible) {
          if (block.type === 'thinking') items.push({ kind: 'thinking', key: `thinking:${block.id}`, requestId: item.message.requestId, text: block.text, running: item.message.requestId === snapshot.active?.requestId && snapshot.messages.at(-1)?.id === item.message.id && item.message.content.at(-1)?.id === block.id });
          else items.push({ ...item, key: `text:${block.id}`, blockText: block.text, lastTextBlock: block === lastText });
        }
      } else items.push(item);
    }
    for (const file of outputs) if (!usedFiles.has(file.downloadId)) {
      usedFiles.add(file.downloadId); items.push({ kind: 'file', key: `file:${file.downloadId}`, file });
    }
  }
  for (const file of files) if (!usedFiles.has(file.downloadId)) items.push({ kind: 'file', key: `file:${file.downloadId}`, file });
  const finalIds = new Map((snapshot.turns ?? [])
    .filter(turn => turn.status === 'succeeded' && turn.requestId !== snapshot.active?.requestId)
    .map(turn => [turn.requestId, turn.finalMessageId]));
  const finals = new Set<string>();
  for (const message of snapshot.messages) {
    if (message.role === 'assistant' && message.requestId && finalIds.get(message.requestId) === message.id && message.text.trim()) finals.add(message.requestId);
  }
  const blocks: ChatBlock[] = [];
  for (const item of items) {
    const requestId = requestOf(item);
    if (item.kind === 'message' && requestId && item.message.role === 'tool' && item.message.toolName === 'ui_render') {
      const message = item.message;
      const live = message.toolStatus === 'running' && requestId === snapshot.active?.requestId && snapshot.active.status !== 'stopping';
      if (!message.isError && !message.resultMissing && message.toolCallId && message.uiRender && (live || message.toolStatus === 'completed')) {
        blocks.push({ kind: 'ui-render', key: `ui:${requestId}:${message.toolCallId}`, requestId, message, artifact: message.uiRender });
        continue;
      }
      if (message.toolStatus === 'running' && message.id === `ui-preview:${message.toolCallId}`) continue;
    }
    // Every ordinary assistant reply stays visible; only tool results and eligible Agent records fold.
    const process = requestId && (item.kind === 'thinking' ? true : item.kind === 'subagent' ? ['running', 'stopping', 'succeeded'].includes(item.child.status) : item.kind === 'message' && item.message.role === 'tool' && (!item.message.isError || item.message.toolName === 'ui_render') && !item.message.resultMissing && item.message.toolName !== 'file_output' && item.message.toolName !== 'subagent');
    if (!process || !requestId) {
      if (item.kind === 'file') {
        // Only adjacent files with the same known request merge; legacy files keep a single-file wrapper.
        const previous = blocks.at(-1);
        const fileRequest = item.file.requestId || '';
        const group: FileGroup = fileRequest && previous?.kind === 'files' && previous.requestId === fileRequest ? previous : { kind: 'files', key: `files:${fileRequest}:${item.key}`, requestId: fileRequest, files: [] };
        if (group !== previous) blocks.push(group);
        group.files.push(item.file);
        continue;
      }
      blocks.push(item);
      continue;
    }
    const previous = blocks.at(-1);
    const group: ProcessGroup = previous?.kind === 'process' && previous.requestId === requestId ? previous : { kind: 'process', key: `process:${requestId}:${item.key}`, requestId, items: [], collapsible: finals.has(requestId), tools: 0, agents: 0, categories: [] };
    if (group !== previous) blocks.push(group);
    group.items.push(item);
    if (item.kind === 'subagent') { group.agents++; if (item.child.status !== 'succeeded') group.collapsible = false; }
    else if (item.kind === 'message' && item.message.role === 'tool') {
      group.tools++;
      const category = toolCategory(item.message.toolName);
      if (category && !group.categories.includes(category)) group.categories.push(category);
    }
  }
  return blocks;
}
export function processLabel(group: ProcessGroup): string {
  const tools = group.tools ? `${group.tools} 次工具调用${group.categories.length ? `（${group.categories.join('、')}）` : ''}` : '';
  return ['处理过程', tools, group.agents ? `${group.agents} 个 Agent 任务` : ''].filter(Boolean).join(' · ');
}

/** Whole-turn hiding must never span a consumed user input or conceal unresolved work. */
export function turnFoldable(messages: PublicMessage[], groups: ProcessGroup[]): boolean {
  if (!groups.length || groups.some(group => !group.collapsible)) return false;
  let processStarted = false;
  for (const message of messages) {
    if (message.role === 'user' && processStarted) return false;
    if ((message.isError && message.toolName !== 'ui_render') || message.resultMissing) return false;
    if (message.role === 'tool' || message.content?.some(block => block.type === 'thinking' && block.text.trim())) processStarted = true;
  }
  return true;
}
export function turnDuration(startedAt?: string, completedAt?: string): string | undefined {
  const start = Date.parse(startedAt || ''), end = Date.parse(completedAt || '');
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return undefined;
  const seconds = Math.max(1, Math.round((end - start) / 1000));
  return seconds < 60 ? `${seconds} 秒` : `${Math.floor(seconds / 60)} 分 ${seconds % 60} 秒`;
}
