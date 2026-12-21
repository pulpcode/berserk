import { ResourceReadProvider } from './ResourceResultCard';
import { UiRenderCard } from './result-ui/UiRenderCard';
import type { AuthoringReceipt } from '../contracts/authoring';
import { memo, useLayoutEffect, useMemo, useRef, useState, type ComponentProps, type ReactNode } from 'react';
import { AxonThinkingMark } from './AxonThinkingMark';
import { ChevronDown, ListChecks } from 'lucide-react';
import type { ConversationTurn, DelegatableAgent, Interaction, PublicMessage, RequestState, SessionSnapshot, SubagentSummary } from '../contracts/index';
import { indexEvidence, type EvidencePrefix } from './chat-evidence';
import type { ChatFocusTransfer } from './useChatItemFocus';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { useChatItemFocus } from './useChatItemFocus';
import { Message } from './ChatMessage';
import { SubagentCard, SubagentProgress, subagentStatus } from './SubagentCard';
import { FileOutputCard, FileOutputGroup } from './Files';
import { InteractionCard } from './InteractionCard';
import { chatBlocks, processLabel, requestOf, toolActionLabel, turnFoldable, turnDuration, type ChatBlock, type DisplayItem, type ProcessGroup } from './processGroups';

export type ProcessChoices = Map<string, { open: boolean; manual: boolean; settled: boolean }>;
/** Running groups show only evidenced activity: stopping wins, then compaction, then the current tool. */
function activityLabel(group: ProcessGroup, active: RequestState): string {
  if (active.status === 'stopping') return '正在停止';
  if (active.phase === 'compacting') return '正在压缩上下文';
  if (active.phase === 'tool' && active.toolName) return `正在${toolActionLabel(active.toolName)}`;
  const last = group.items.at(-1);
  if (last?.kind === 'subagent' && (last.child.status === 'running' || last.child.status === 'stopping')) return subagentStatus(last.child);
  return '处理中';
}
function Process({ group, choiceKey, choices, canAutoCollapse, active, children }: { group: ProcessGroup; choiceKey: string; choices: ProcessChoices; canAutoCollapse: () => boolean; active?: RequestState | null; children: ReactNode }) {
  const element = useRef<HTMLDetailsElement>(null);
  useLayoutEffect(() => {
    const node = element.current;
    if (!node) return;
    const saved = choices.get(choiceKey) || { open: true, manual: false, settled: false };
    if (group.collapsible && !saved.settled) {
      if (!saved.manual && canAutoCollapse() && !node.contains(document.activeElement)) saved.open = false;
      saved.settled = true;
    }
    if (!group.collapsible && !saved.manual) saved.open = true;
    if (node.querySelector(':scope > .process-content')?.contains(document.activeElement)) saved.open = true;
    choices.set(choiceKey, saved);
    node.open = saved.open;
  }, [choices, choiceKey, group.collapsible, canAutoCollapse]);
  const current = active && active.requestId === group.requestId ? active : undefined;
  const running = Boolean(current);
  return <details ref={element} className={`process-group${running ? ' running' : ''}`} data-process-id={group.key}>
    <summary onClick={event => {
      event.preventDefault();
      const node = element.current;
      if (!node) return;
      const open = !node.open;
      choices.set(choiceKey, { open, manual: true, settled: group.collapsible });
      node.open = open;
      event.currentTarget.focus();
    }}><ListChecks size={15} aria-hidden="true" />{current && <span className="status-dot" aria-hidden="true" />}<span>{current ? activityLabel(group, current) : processLabel(group)}</span><ChevronDown size={14} aria-hidden="true" /></summary>
    <div className="process-content">{children}</div>
  </details>;
}
const Thinking = memo(function Thinking({ text, running, focusKey, focusTransfers }: { text: string; running: boolean; focusKey: string; focusTransfers: ChatFocusTransfer }) {
  const [open, setOpen] = useState(false);
  const ref = useChatItemFocus<HTMLDetailsElement>(focusKey, focusTransfers, open, setOpen);
  const lines = text.trim().split(/\n\s*\n/);
  const preview = (running ? lines.at(-1) : lines[0])?.split('\n')[0].replaceAll('**', '') || '';
  return <details ref={ref} onToggle={event => { if (event.target === event.currentTarget) setOpen(event.currentTarget.open); }} className={`tool-result thinking-result${running ? ' is-running' : ''}`}><summary><AxonThinkingMark running={running} /><span>{running ? '正在思考' : '思考'}</span>{preview && <span className="thinking-preview">{preview}</span>}<ChevronDown size={14} aria-hidden="true" /></summary>{open && <div className="message-content thinking-body"><Markdown remarkPlugins={[remarkGfm]} skipHtml>{text}</Markdown></div>}</details>;
});
interface TurnDisplay {
  turn?: ConversationTurn;
  groups: ProcessGroup[];
  foldable: boolean;
}
function indexTurns(snapshot: SessionSnapshot, blocks: ChatBlock[]) {
  const turns = new Map<string, TurnDisplay>();
  for (const turn of snapshot.turns ?? []) turns.set(turn.requestId, { turn, groups: [], foldable: false });
  const messages = new Map<string, PublicMessage[]>();
  for (const block of blocks) {
    if (block.kind !== 'process') continue;
    const display = turns.get(block.requestId);
    if (display) display.groups.push(block);
    else turns.set(block.requestId, { groups: [block], foldable: false });
  }
  for (const message of snapshot.messages) {
    const display = message.requestId ? turns.get(message.requestId) : undefined;
    if (!message.requestId || !display?.turn || !display.groups.length) continue;
    const entries = messages.get(message.requestId);
    if (entries) entries.push(message);
    else messages.set(message.requestId, [message]);
  }
  for (const [id, display] of turns) if (display.turn) display.foldable = turnFoldable(messages.get(id) ?? [], display.groups);
  return turns;
}
function showTurnProcess(root: HTMLDivElement | null, requestId: string, open: boolean, closeDetails = false) {
  const id = CSS.escape(requestId);
  for (const node of root?.querySelectorAll<HTMLElement>(`[data-turn-process-request="${id}"]`) ?? []) {
    node.hidden = !open;
    if (closeDetails) for (const detail of node.querySelectorAll('details')) detail.open = false;
  }
  const button = root?.querySelector<HTMLButtonElement>(`[data-turn-control="${id}"]`);
  if (button?.hasAttribute('aria-expanded')) button.setAttribute('aria-expanded', String(open));
  button?.querySelector('svg')?.classList.toggle('expanded', open);
}
/** True when the owning tool call is the single unresolved approved call currently executing. */
export function isInteractionExecuting(snapshot: SessionSnapshot, active: RequestState | null | undefined, item: Interaction): boolean {
  if (item.kind !== 'confirmation' || item.status !== 'approved' || item.execution !== undefined) return false;
  if (!active || active.requestId !== item.requestId || active.status === 'stopping' || active.phase !== 'tool' || active.toolName !== item.toolName) return false;
  const activeCalls = new Set((snapshot.interactions ?? [])
    .filter(entry => entry.kind === 'confirmation' && entry.status === 'approved' && entry.execution === undefined && entry.requestId === item.requestId && entry.toolName === item.toolName)
    .map(entry => entry.toolCallId));
  return activeCalls.size === 1;
}
type InteractionProps = ComponentProps<typeof InteractionCard>;
export const ChatPresentation = memo(function ChatPresentation({ snapshot, active, busy, choices, canAutoCollapse, submissions, respond, query, openAuthoring, experts, artifactSessionId, onReadSubagent }: {
  experts?: DelegatableAgent[]; artifactSessionId?: string; onReadSubagent?: () => void;
  openAuthoring?: (receipt: AuthoringReceipt) => void; snapshot: SessionSnapshot; active?: RequestState | null; busy: boolean; choices: ProcessChoices; canAutoCollapse: () => boolean;
  submissions: Record<string, InteractionProps['submission']>; respond: InteractionProps['respond']; query: InteractionProps['query'];
}) {
  const [focusTransfers] = useState<ChatFocusTransfer>(() => new Map());
  const [expandedChildren] = useState(() => new Set<string>());
  const blocks = useMemo(() => chatBlocks(snapshot), [snapshot]);
  const turns = useMemo(() => indexTurns(snapshot, blocks), [snapshot, blocks]);
  const [evidenceCache] = useState(() => new WeakMap<PublicMessage, EvidencePrefix>());
  const evidence = useMemo(() => indexEvidence(snapshot.messages, evidenceCache), [snapshot.messages, evidenceCache]);
  const root = useRef<HTMLDivElement>(null);
  const turnKey = (requestId: string) => `${snapshot.id}:turn:${requestId}`;
  useLayoutEffect(() => {
    const focused = document.activeElement?.closest<HTMLElement>('[data-turn-process-request]');
    for (const [requestId, { foldable }] of turns) {
      const key = `${snapshot.id}:turn:${requestId}`;
      const previous = choices.get(key);
      if (foldable ? previous?.settled : previous?.open !== false) continue;
      const saved = previous || { open: true, manual: false, settled: false };
      const previousOpen = saved.open;
      if (foldable) {
        const hasFocus = root.current?.contains(focused ?? null) && focused?.dataset.turnProcessRequest === requestId;
        if (!saved.manual && canAutoCollapse() && !hasFocus) saved.open = false;
        saved.settled = true;
      } else saved.open = true;
      choices.set(key, saved);
      // A corrected or missing turn can immediately follow an imperative auto-collapse.
      if (saved.open === previousOpen) continue;
      showTurnProcess(root.current, requestId, saved.open);
    }
  }, [snapshot.id, turns, choices, canAutoCollapse]);
  const renderChild = (child: SubagentSummary) => {
    const known = experts?.find(expert => expert.expertId === child.expertId && expert.revisionId === child.revisionId);
    return <SubagentCard key={child.subagentId} focusKey={`${snapshot.id}:child:${child.subagentId}`} focusTransfers={focusTransfers}
      child={child} displayName={known?.name ?? child.role} expanded={expandedChildren} onRead={onReadSubagent}
      duration={turnDuration(child.startedAt, child.completedAt)} artifactSessionId={artifactSessionId}
      parentStopping={active?.requestId === child.parentRequestId && active.status === 'stopping'} />;
  };
  const render = (item: DisplayItem) => {
    if (item.kind === 'thinking') return <Thinking key={item.key} text={item.text} running={item.running} focusKey={`${snapshot.id}:${item.key}`} focusTransfers={focusTransfers} />;
    if (item.kind === 'file') return <FileOutputCard key={item.key} file={item.file} />;
    if (item.kind === 'interaction') return <div key={item.key} data-work-message-id={item.result?.id}><InteractionCard openAuthoring={openAuthoring} key={item.key} interaction={item.interaction} result={item.result} canRespond={item.interaction.status === 'pending' && active?.requestId === item.interaction.requestId && active.status !== 'stopping'} executing={isInteractionExecuting(snapshot, active, item.interaction)} submission={submissions[item.interaction.interactionId]} respond={respond} query={query} /></div>;
    if (item.kind === 'subagent') return renderChild(item.child);
    if (item.kind === 'subagent-group') return <section key={item.key} className={item.children.length > 1 ? 'subagent-group' : undefined} aria-label={item.children.length > 1 ? '并行子任务组' : undefined}>
      {item.children.length > 1 && <SubagentProgress>{item.children}</SubagentProgress>}{item.children.map(renderChild)}</section>;
    const { message } = item;
    const turn = message.requestId ? turns.get(message.requestId)?.turn : undefined;
    return <Message quoteBlock={item.blockText !== undefined ? item.key : undefined} experts={experts} openAuthoring={openAuthoring} key={item.key} focusKey={`${snapshot.id}:${item.key}`} focusTransfers={focusTransfers}
      message={message} text={item.blockText} lastTextBlock={item.lastTextBlock} finalAnswer={turn?.finalMessageId === message.id && (item.lastTextBlock ?? !message.content)}
      evidence={message.role === 'assistant' ? evidence.get(message) : undefined}
      workspaceId={snapshot.workspaceId} active={busy && message.requestId === active?.requestId} />;
  };
  const seen = new Set<string>();
  return <ResourceReadProvider key={snapshot.id} sessionId={snapshot.id}><div className="chat-presentation" ref={root}>{blocks.map(block => {
    const requestId = requestOf(block);
    const display = requestId ? turns.get(requestId) : undefined;
    const turn = display?.turn;
    const groups = display?.groups ?? [];
    const foldable = display?.foldable ?? false;
    const open = !foldable || choices.get(turnKey(requestId!))?.open !== false;
    const duration = turnDuration(turn?.startedAt, turn?.completedAt);
    const controlHere = turn && !seen.has(turn.requestId) && (block.kind === 'process' || (!groups.length && block.kind === 'message' && block.message.id === turn.finalMessageId));
    if (controlHere) seen.add(turn.requestId);
    const status = turn?.status === 'succeeded' ? duration ? `已完成，用时 ${duration}` : '已完成' : turn?.status === 'failed' ? '执行失败' : '已停止';
    const control = controlHere ? <button type="button" className="turn-process-control" data-turn-control={turn?.requestId} aria-expanded={groups.length ? open : undefined} disabled={!foldable} onClick={() => {
      const key = turnKey(turn.requestId);
      const currentOpen = choices.get(key)?.open !== false;
      choices.set(key, { open: !currentOpen, manual: true, settled: true });
      if (currentOpen) {
        for (const group of groups) choices.set(`${snapshot.id}:${group.key}`, { open: false, manual: false, settled: true });
      }
      // Auto-collapse may have changed the DOM since React last rendered this turn.
      showTurnProcess(root.current, turn.requestId, !currentOpen, currentOpen);
    }}>{foldable && <ChevronDown size={14} className={open ? 'expanded' : ''} aria-hidden="true" />}{status}</button> : null;
    return <div className="chat-block" data-request-id={requestId} key={block.key}>{control}{block.kind === 'process' ? <div hidden={!open} data-turn-process-request={block.requestId} onClickCapture={event => {
      if ((event.target as HTMLElement).closest('summary')) {
        choices.set(`${snapshot.id}:${block.key}`, { open: true, manual: true, settled: block.collapsible });
        const key = turnKey(block.requestId);
        choices.set(key, { open: true, manual: true, settled: choices.get(key)?.settled || false });
      }
    }}><Process group={block} choiceKey={`${snapshot.id}:${block.key}`} choices={choices} canAutoCollapse={canAutoCollapse} active={active}>{block.items.map(render)}</Process></div> : block.kind === 'ui-render' ? <UiRenderCard artifact={block.artifact} sessionId={snapshot.id}
      requestId={block.requestId} evidence={evidence.get(block.message)} preview={block.message.toolStatus === 'running'} /> : block.kind === 'files' ? <FileOutputGroup files={block.files} /> : render(block)}</div>;
  })}</div></ResourceReadProvider>;
});
