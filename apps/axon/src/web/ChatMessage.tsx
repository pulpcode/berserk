import { quoteSource, QuoteHistory, QuoteMessageButton } from './QuoteReferences';
import { copyTextToClipboard } from './clipboard';
import { messageAuthoringReceipt } from './authoring-receipt';
import type { AuthoringReceipt } from '../contracts/authoring';
import { createContext, memo, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Check, ChevronDown, CircleAlert, Copy, Terminal, PencilLine, Wrench } from 'lucide-react';
import Markdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import type { DelegatableAgent, PublicMessage } from '../contracts/index';
import { HistoricalFile } from './Files';
import { MessageAttachments } from './Attachments';
import { useChatItemFocus, type ChatFocusTransfer } from './useChatItemFocus';
import { AnnotationHistoryLinks, MapLink, EvidenceMapLinks } from './situation/MapContext';
import { requestMapEvidence } from './situation/evidence';
import { evidenceMessages, type EvidencePrefix } from './chat-evidence';
import { SelectionHistory } from './ComposerReferences';
import { ResourceResultCard } from './ResourceResultCard';
import { toolActionLabel } from './processGroups';
import { resourceResultValid } from '../contracts/resource-results';
const MarkdownContext = createContext<EvidencePrefix | undefined>(undefined);

function EvidenceLink({href,children}:{href?:string;children?:ReactNode}) {
  const evidence = useContext(MarkdownContext);
  const messages = useMemo(() => evidenceMessages(evidence), [evidence]);
  return <MapLink href={href} messages={messages} external>{children}</MapLink>;
}
const markdownComponents: Components = {
  a: EvidenceLink,
  table: ({ children }) => <div className="markdown-table" role="region" aria-label="回复表格，可横向滚动" tabIndex={0}><table>{children}</table></div>,
};
// Changes to tool evidence should update links without parsing identical text.
const ReplyMarkdown = memo(function ReplyMarkdown({ text }: { text: string }) {
  return <Markdown remarkPlugins={[remarkGfm]} components={markdownComponents}>{text}</Markdown>;
});

const FinalMapLinks = memo(function FinalMapLinks({ evidence, message }: { evidence: EvidencePrefix; message: PublicMessage }) {
  const messages = useMemo(() => requestMapEvidence(message, evidenceMessages(evidence)), [evidence, message]);
  return messages.length > 0 ? <EvidenceMapLinks messages={messages} /> : null;
});

/** Extract raw Markdown text for an assistant reply, excluding thinking blocks. */
export function assistantReplyMarkdown(message: PublicMessage, fallbackText = message.text): string {
  if (message.content?.length) {
    const blocks = message.content
      .filter(block => block.type === 'text' && block.text.trim())
      .map(block => block.text);
    if (blocks.length) return blocks.join('\n');
  }
  return fallbackText;
}

function CopyMessageButton({ text }: { text: string }) {
  const [feedback, setFeedback] = useState<{ status: 'copied' | 'failed'; text: string } | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const requestId = useRef(0);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      window.clearTimeout(timer.current);
    };
  }, []);

  const status = feedback?.text === text ? feedback.status : 'idle';
  const label = status === 'copied' ? '已复制回复' : status === 'failed' ? '复制失败，请手动复制' : '复制回复';
  const title = status === 'copied' ? '已复制' : status === 'failed' ? '复制失败，请手动复制' : '复制';

  const handleCopy = async () => {
    const token = ++requestId.current;
    window.clearTimeout(timer.current);
    const ok = await copyTextToClipboard(text);
    if (!mounted.current || requestId.current !== token) return;
    setFeedback({ status: ok ? 'copied' : 'failed', text });
    timer.current = window.setTimeout(() => {
      if (mounted.current && requestId.current === token) setFeedback(null);
    }, ok ? 1800 : 2500);
  };

  return (
    <button
      type="button"
      className={`copy-message-button${status === 'copied' ? ' is-copied' : status === 'failed' ? ' is-failed' : ''}`}
      data-copy-state={status}
      aria-label={label}
      title={title}
      onClick={() => void handleCopy()}
    >
      {status === 'copied' ? <Check size={14} aria-hidden="true" /> : status === 'failed' ? <CircleAlert size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
      {status === 'failed' && <span>复制失败</span>}
    </button>
  );
}

/** Count only unified-patch hunks; +++ inside a hunk can be real added content. */
export function patchLineCounts(patch?: string): { added: number; removed: number } | undefined {
  const lines = patch?.split('\n');
  const firstHunk = lines?.findIndex(line => /^@@ /.test(line));
  if (!lines || firstHunk === undefined || firstHunk < 0) return undefined;
  return lines.slice(firstHunk + 1).reduce((count, line) => ({ added: count.added + Number(line.startsWith('+')), removed: count.removed + Number(line.startsWith('-')) }), { added: 0, removed: 0 });
}
function webReadSubject(text: string) {
  try {
    const { source, coverage } = JSON.parse(text);
    if (typeof source?.host !== 'string' || typeof source.title !== 'string' ||
        typeof source.capturedAt !== 'string' || !Number.isFinite(Date.parse(source.capturedAt))) return;
    const partial = coverage?.partial ? ' · 部分内容' + (typeof coverage.reason === 'string' ? '（' + coverage.reason + '）' : '') : '';
    return source.title + ' · ' + source.host + ' · ' + new Date(source.capturedAt).toLocaleTimeString() + partial;
  } catch { return undefined; }
}

export const Message = memo(function Message({ quoteBlock, message, text = message.text, lastTextBlock = true, active, workspaceId, focusKey, focusTransfers, evidence, finalAnswer = false, openAuthoring, experts }: { quoteBlock?: string; lastTextBlock?: boolean; experts?: DelegatableAgent[]; openAuthoring?: (receipt: AuthoringReceipt) => void; finalAnswer?: boolean; evidence?: EvidencePrefix; message: PublicMessage; text?: string; active: boolean; workspaceId: string; focusKey: string; focusTransfers: ChatFocusTransfer }) {
  const focusRef = useChatItemFocus<HTMLElement>(focusKey, focusTransfers);
  const [open, setOpen] = useState(false);
  if (message.role === 'tool' && message.toolName === 'subagent') return <p className="subagent-placeholder">{message.isError ? 'Agent 任务未完成，请查看回复中的说明。' : message.text || !active ? '未记录可展示的 Agent 任务详情。' : '正在准备 Agent 任务…'}</p>;
  const action = toolActionLabel(message.toolName);
  // Match the executor's exact cancellation response, including old history and optional archived log.
  // A nonzero exit, timeout or cleanup failure must keep its failure label even in a cancelled request.
  const cancelled = message.toolName === 'bash' && message.isError && /^命令已取消(?:。|；已保存文件不会回滚。)(?:\n已保留命令日志：\/logs\/[0-9a-f-]{36}\/[0-9a-f]{64}\.log)?$/.test(message.text);
  const toolRunning = message.toolStatus === 'running' || (!message.toolStatus && !message.text && active);
  const input = message.toolInput;
  const mcp = message.toolDetails?.mcp;
  const subject = message.toolName === 'browser_read' && !message.isError ? webReadSubject(message.text) : mcp ? `${mcp.connectionName} · ${mcp.toolName}` : input?.command || input?.path || input?.pattern;
  const receipt = messageAuthoringReceipt(message);
  const changes = open ? patchLineCounts(message.toolDetails?.patch) : undefined;
  const ToolIcon = message.isError && !cancelled ? CircleAlert : message.toolName === 'bash' ? Terminal : message.toolName === 'write' || message.toolName === 'edit' ? PencilLine : Wrench;
  if (message.role === 'tool') return <details onToggle={event => { if (event.target === event.currentTarget) setOpen(event.currentTarget.open); }} data-work-message-id={message.id} ref={focusRef as React.RefObject<HTMLDetailsElement>} className={`tool-result${message.isError && !cancelled ? ' failed' : ''}${toolRunning ? ' is-running' : ''}`}>
    <summary><ToolIcon size={15} aria-hidden="true" /><span>{message.resultMissing ? '未收到执行结果' : cancelled ? '命令已停止' : toolRunning ? `正在${action}` : mcp ? ({ success: '已调用工具', remote_error: '远端返回错误', input_required: '需要额外输入', unknown: '执行结果待核对', not_sent: '调用未发出' }[mcp.status]) : message.toolStatus === 'completed' || message.text ? (message.isError ? `${action}失败` : `已${action}`) : active ? `正在${action}` : `${action}未完成`}</span>{subject && <span className="tool-subject" title={subject}>{subject}</span>}<ChevronDown size={14} aria-hidden="true" /></summary>
    {!message.isError&&!message.resultMissing&&message.toolName==='task_resource_query'&&resourceResultValid(message.resourceResult)&&<ResourceResultCard key={message.resourceResult.resultRef} result={message.resourceResult}/>}<EvidenceMapLinks messages={[message]}/><div className="tool-body">
      {mcp && <div className="mcp-tool-evidence"><dl className="confirmation-metadata"><dt>连接</dt><dd>{mcp.connectionName}</dd><dt>账号</dt><dd>{mcp.accountLabel}</dd><dt>工具</dt><dd>{mcp.toolName}</dd></dl><p>{{ success: '调用已完成。', remote_error: '远端返回错误。', input_required: '远端要求额外输入，本次未自动续发。', unknown: '执行结果待核对。', not_sent: '调用未发出。' }[mcp.status]}</p></div>}
      {input?.command && (message.toolName !== 'bash' || open) && <><h4>命令</h4><pre>{input.command}</pre></>}
      {input?.path && <><h4>路径</h4><pre>{input.path}</pre></>}
      {(input?.offset !== undefined || input?.limit !== undefined || input?.pattern) && <p className="tool-input-range">{[input.pattern && `查找：${input.pattern}`, input.offset !== undefined && `起始行：${input.offset}`, input.limit !== undefined && `行数：${input.limit}`].filter(Boolean).join(' · ')}</p>}
      {receipt && openAuthoring && <button type="button" onClick={() => openAuthoring(receipt)}>查看{receipt.kind === 'expert' ? '专家' : '技能'}详情</button>}
      {(open || message.toolName !== 'bash') && <><h4>{message.toolName === 'bash' ? '输出' : '结果'}</h4><pre {...(message.text ? quoteSource({ type: 'tool', title: action }) : {})}>{message.text || (toolRunning ? '等待输出…' : '没有可用的返回内容。')}</pre></>}
      {open && !message.isError && (message.toolDetails?.patch || message.toolDetails?.diff) && <><h4>修改差异{changes && ` · 新增 ${changes.added} 行 · 删除 ${changes.removed} 行`}</h4><pre className="tool-diff" {...quoteSource({ type: 'tool', title: '修改差异' })}>{(message.toolDetails.patch || message.toolDetails.diff || '').split('\n').map((line, index) => <span key={index} className={line.startsWith('+') ? 'diff-add' : line.startsWith('-') ? 'diff-remove' : undefined}>{line}{'\n'}</span>)}</pre></>}
      {message.toolDetails?.truncated && <p className="tool-output-notice">输出已截断{message.toolDetails.fullOutputPath ? `，完整日志：${message.toolDetails.fullOutputPath}` : ''}。</p>}
    </div>
  </details>;
  const source = { type: 'message', role: message.role, messageId: message.id } as const;
  const copyText = message.role === 'assistant' ? assistantReplyMarkdown(message, text) : '';
  const legacy = message.attachments?.some(file => file.source) ? undefined : message.attachments;
  const resourceCount = (message.selections?.context?.refs.length ?? 0)
    + (message.selections?.annotationRefs?.length ?? 0) + (legacy?.length ?? 0);
  return <article data-work-message-id={message.id} ref={focusRef} className={`message ${message.role}`} aria-label={message.role === 'user' ? '你的消息' : 'Axon 的回复'}>
    <div className="message-content">{message.role === 'user' ? <>
      {!legacy && <MessageAttachments message={message} />}
      <div className="message-references">
        <QuoteHistory anchors={message.selections?.quoteAnchors} quotes={message.selections?.quotes} resourceCount={resourceCount}>
          {message.selections?.context?.queries?.length ? <EvidenceMapLinks messages={[message]} /> : null}
          {message.selections?.annotationRefs?.length ? <AnnotationHistoryLinks message={message} /> : null}
          {!!legacy?.length && <ul className="message-attachments" aria-label="本条消息引用的文件">
            {legacy.map((file, index) => <HistoricalFile key={`${workspaceId}:${file.path}:${file.hash}:${index}`} file={file} workspaceId={workspaceId} />)}
          </ul>}
        </QuoteHistory>
        <SelectionHistory experts={experts} selections={message.selections} connectorRefs={message.connectorRefs} />
      </div>
      {message.text && <p {...quoteSource(source)}>{message.text}</p>}
    </> : <MarkdownContext.Provider value={evidence}>
      <div {...quoteSource(source)} data-presentation-id={message.presentationId} data-quote-block={quoteBlock}><ReplyMarkdown text={text} /></div>
      {finalAnswer && evidence && message.requestId && <FinalMapLinks evidence={evidence} message={message} />}
    </MarkdownContext.Provider>}</div>
    {lastTextBlock && text.trim() && (message.role === 'user' || !active) && <div className="message-actions">
      {message.role === 'assistant' && copyText.trim() && <CopyMessageButton text={copyText} />}
      <QuoteMessageButton source={source} />
    </div>}
  </article>;
});
