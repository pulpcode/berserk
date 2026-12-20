import { quoteSource } from './QuoteReferences';
import { useLayoutEffect } from 'react';
import { ChevronDown, Bot, Users } from 'lucide-react';
import { useApi } from './api';
import { fileSize } from './Files';
import Markdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { useChatItemFocus, type ChatFocusTransfer } from './useChatItemFocus';
import type { Interaction, PublicMessage, SubagentSummary } from '../contracts/index';

const markdownComponents: Components = {
  table: ({ children }) => <div className="markdown-table" role="region" aria-label="Agent 结果表格，可横向滚动" tabIndex={0}><table>{children}</table></div>,
};

export function subagentStatus(child: SubagentSummary, parentStopping = false): string {
  if (child.status === 'succeeded') return '已完成';
  if (child.status === 'failed') return '执行失败';
  if (child.status === 'cancelled') return '已取消';
  if (child.status === 'interrupted') return '执行中断';
  if (parentStopping || child.status === 'stopping') return '正在停止';
  if (child.phase === 'queued') return '排队中';
  if (child.phase === 'compacting') return '正在压缩上下文';
  if (child.phase === 'retrying') return '正在重试';
  if (child.phase === 'preparing') return '正在准备';
  if (child.phase === 'tool') {
    const tool = child.toolName?.replaceAll('_', '.');
    if (tool === 'bash') return '正在执行脚本';
    if (tool === 'source.list' || tool === 'source.read') return '正在读取资料';
    if (tool === 'instructions.read') return '正在读取指令';
    if (tool === 'skill.read') return '正在读取 Skill';
    return '正在使用工具';
  }
  return '正在处理';
}

export function SubagentProgress({ children }: { children: SubagentSummary[] }) {
  const counts = { done: 0, running: 0, queued: 0, failed: 0, cancelled: 0, interrupted: 0 };
  for (const child of children) {
    if (child.status === 'succeeded') counts.done++;
    else if (child.status === 'running' && child.phase === 'queued') counts.queued++;
    else if (child.status === 'running' || child.status === 'stopping') counts.running++;
    else counts[child.status]++;
  }
  const statuses = [`已完成 ${counts.done}/${children.length}`, counts.running && `进行中 ${counts.running}`,
    counts.queued && `排队中 ${counts.queued}`, counts.failed && `失败 ${counts.failed}`,
    counts.cancelled && `已取消 ${counts.cancelled}`, counts.interrupted && `已中断 ${counts.interrupted}`].filter(Boolean);
  return <header className="subagent-group-heading" role="status" aria-atomic="true"><Users size={16} aria-hidden="true" />
    <span><strong>专家协同</strong> · {statuses.join(' · ')}</span></header>;
}

interface CardProps {
  child: SubagentSummary; parentStopping: boolean; focusKey: string; focusTransfers: ChatFocusTransfer;
  displayName?: string; duration?: string; artifactSessionId?: string; expanded?: Set<string>; onRead?: () => void;
}
export function SubagentCard({ child, parentStopping, focusKey, focusTransfers, displayName = child.role, duration,
  artifactSessionId, expanded, onRead }: CardProps) {
  const focusRef = useChatItemFocus<HTMLDetailsElement>(focusKey, focusTransfers);
  const { url } = useApi();
  useLayoutEffect(() => {
    if (expanded?.has(focusKey) && focusRef.current) focusRef.current.open = true;
  }, [expanded, focusKey, focusRef]);
  const status = subagentStatus(child, parentStopping);
  const failed = child.status === 'failed' || child.status === 'interrupted';
  const running = child.status === 'running' || child.status === 'stopping';
  return <details ref={focusRef} className={`subagent-card${failed ? ' failed' : ''}`} data-subagent-id={child.subagentId}>
    <summary aria-label={`${displayName} Agent：${status}`} onClick={() => {
      if (focusRef.current?.open) expanded?.delete(focusKey);
      else { expanded?.add(focusKey); onRead?.(); }
    }}><Bot size={16} aria-hidden="true" /><strong>{displayName}</strong><span className={`subagent-status${running ? ' running' : ''}${status === '排队中' ? ' queued' : ''}`}>{running && <span className="status-dot" />}{status}</span><ChevronDown className="subagent-chevron" size={15} aria-hidden="true" /></summary>
    <div className="subagent-body">
      <p className="subagent-description">{child.description}</p>
      <h4>本次任务</h4><p className="subagent-task">{child.task}</p>
      {duration && <p className="subagent-duration">用时 {duration}</p>}
      {running && <p className="subagent-progress">{status}。</p>}
      {child.status === 'succeeded' && <><h4>执行结果</h4><div className="message-content subagent-result" {...quoteSource({ type: 'subagent', title: displayName })}><Markdown remarkPlugins={[remarkGfm]} components={markdownComponents} skipHtml>{child.result || '未记录可展示的结果。'}</Markdown></div>
        {child.resultTruncated && <p className="subagent-output-note">完整正文已保存为候选产物。</p>}</>}
      {(failed || child.status === 'cancelled') && <p className="subagent-error" {...quoteSource({ type: 'subagent', title: displayName })}>{child.error || (child.status === 'interrupted' ? '执行中断。' : child.status === 'cancelled' ? '本次任务已取消。' : '任务未能完成，请查看回复中的说明。')}</p>}
      {!!child.artifacts?.length && <section className="subagent-artifacts" aria-label="候选产物"><h4>候选产物</h4><ul>{child.artifacts.map(artifact => {
        const href = artifactSessionId && url(`/api/sessions/${encodeURIComponent(artifactSessionId)}/subagents/${encodeURIComponent(child.subagentId)}/artifacts/${encodeURIComponent(artifact.artifactId)}`);
        return <li key={artifact.artifactId}><div className="subagent-artifact-info">
          <strong>{artifact.name}</strong><small><span className="subagent-artifact-kind">{artifact.kind === 'full_output' ? '完整正文' : '候选文件'}</span>{fileSize(artifact.size)}</small>
          {artifact.description && <p>{artifact.description}</p>}</div>
          {href && <div className="subagent-artifact-actions"><a href={href + '?preview=1'} target="_blank" rel="noopener noreferrer" aria-label={`预览 ${artifact.name}`}>预览</a>
            <a href={href} download={artifact.name} aria-label={`下载 ${artifact.name}`}>下载</a></div>}
        </li>;
      })}</ul></section>}
    </div>
  </details>;
}

export type ConversationItem = { kind: 'interaction'; key: string; interaction: Interaction; result?: PublicMessage } | { kind: 'message'; key: string; message: PublicMessage } | { kind: 'subagent'; key: string; child: SubagentSummary };
/** Keep child evidence at its owning tool position, including native histories after reload. */
export function conversationItems(messages: PublicMessage[], subagents: SubagentSummary[], activeRequestId?: string, interactions: Interaction[] = []): ConversationItem[] {
  const children = [...new Map(subagents.map(child => [child.subagentId, child])).values()];
  const byRequest = new Map<string, SubagentSummary[]>();
  for (const child of children) byRequest.set(child.parentRequestId, [...(byRequest.get(child.parentRequestId) || []), child]);
  const childForMessage = (message: PublicMessage) => {
    if (message.role !== 'tool' || message.toolName !== 'subagent') return undefined;
    return children.find(child => child.toolCallId === (message.toolCallId || message.id)
      && (!message.requestId || message.requestId === child.parentRequestId));
  };
  const anchored = new Set<string>();
  const lastRequestIndex = new Map<string, number>();
  messages.forEach((message, index) => {
    if (message.requestId) lastRequestIndex.set(message.requestId, index);
    const child = childForMessage(message);
    if (child) anchored.add(child.subagentId);
  });
  const rendered = new Set<string>();
  const items: ConversationItem[] = [];
  const add = (child: SubagentSummary) => { if (!rendered.has(child.subagentId)) { rendered.add(child.subagentId); items.push({ kind: 'subagent', key: `child:${child.subagentId}`, child }); } };
  messages.forEach((message, index) => {
    const child = childForMessage(message);
    if (child) add(child);
    else items.push({ kind: 'message', key: message.role === 'tool' && message.toolStatus && message.toolCallId ? `message:${message.requestId}:tool:${message.toolCallId}` : `message:${message.id}`, message });
    // A start/interruption record can precede the native tool-result message.
    if (message.requestId && lastRequestIndex.get(message.requestId) === index) {
      (byRequest.get(message.requestId) || []).filter(child => !anchored.has(child.subagentId)).forEach(add);
    }
  });
  // During preparation a stream can have a child update before its first projected message.
  if (activeRequestId) (byRequest.get(activeRequestId) || []).filter(child => !anchored.has(child.subagentId)).forEach(add);
  // Interaction evidence remains attached to its exact tool call, with a request-boundary fallback.
  const output: ConversationItem[] = [];
  const added = new Set<string>();
  const append = (interaction: Interaction, result?: PublicMessage) => {
    if (added.has(interaction.interactionId)) return;
    added.add(interaction.interactionId);
    output.push({ kind: 'interaction', key: `interaction:${interaction.interactionId}`, interaction, result });
  };
  const isNetworkConfirmation = (entry: Interaction) => entry.kind === 'confirmation' && entry.action.payload.type === 'network';
  const itemRequest = (item: ConversationItem) => item.kind === 'message' ? item.message.requestId : item.kind === 'subagent' ? item.child.parentRequestId : item.interaction.requestId;
  const lastItemForRequest = new Map<string, number>();
  items.forEach((item, index) => {
    const req = itemRequest(item);
    if (req) lastItemForRequest.set(req, index);
  });
  items.forEach((item, index) => {
    const message = item.kind === 'message' ? item.message : undefined;
    const matched = message?.role === 'tool'
      ? interactions.filter(entry => entry.toolCallId === (message.toolCallId || message.id) && (!message.requestId || message.requestId === entry.requestId))
      : [];
    const primary = matched.find(entry => !isNetworkConfirmation(entry));
    const secondary = matched.filter(entry => entry !== primary);
    if (primary) append(primary, message);
    else output.push(item);
    secondary.forEach(entry => append(entry));
    const req = itemRequest(item);
    if (req && lastItemForRequest.get(req) === index) {
      interactions.filter(entry => entry.requestId === req && !added.has(entry.interactionId)).forEach(entry => append(entry));
    }
  });
  interactions.filter(entry => !added.has(entry.interactionId)).forEach(entry => append(entry));
  return output;
}
