import { useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type KeyboardEvent, type Ref, type RefObject } from 'react';
import { ArrowLeft, BookOpen, Bot, Check, ChevronRight, FileText, Folder, Globe2, Link, Upload, X } from 'lucide-react';
import type { DelegatableAgent, LoadedComposerSelection, SkillFile, SkillInfo, WorkspaceResources } from '../contracts/index';
import { useChatFiles } from './ChatFiles';
import type { FileEntry, FileList, FileRef } from '../contracts/files';
import { isManagementSkill, maxComposerAgents, type DraftAgent, type DraftSelection } from './useComposerSelections';
import type { useDelegatableAgents } from './useDelegatableAgents';
import './composer-experts.css';
import { useApi } from './api';
import { Panel } from './Resources';
import type { ConnectorReference, ConnectorSummary } from '../contracts/connectors';
import { connectorReady } from './ConnectorLibrary';

type Mode = 'files' | 'skills' | 'agents' | 'menu' | 'connectors';
type Picker = { scope: string; mode: Mode; query: string; directory: string; offset: number; index: number; fragment?: { start: number; end: number; text: string } };
type Option = { kind: 'file'; file: FileEntry & Partial<FileRef> } | { kind: 'skill'; skill: SkillInfo } | { kind: 'agent'; expert: DelegatableAgent };
export interface ComposerReferenceHandle {
  open: (mode?: Mode) => void;
  input: (text: string, caret: number, allowTrigger: boolean) => void;
  keyDown: (event: KeyboardEvent<HTMLTextAreaElement>) => boolean;
  close: () => void;
  caret: (start: number, end: number) => void;
}
export function composerTrigger(text: string, caret: number, hasAgents: boolean) {
  const match = /(?:^|\s)([@/])([^\s@]*)$/.exec(text.slice(0, caret));
  if (!match || (match[1] === '@' && !hasAgents)) return;
  const start = caret - match[2]!.length - 1;
  return { mode: match[1] === '@' ? 'agents' as const : 'skills' as const, query: match[2]!, fragment: { start, end: caret, text: text.slice(start, caret) } };
}
export function filterDelegatableAgents(agents: DelegatableAgent[], query: string) {
  const needle = query.trim().toLocaleLowerCase();
  return agents.filter(item => [item.name, item.description, item.expertId, item.agent.name].some(field => field.toLocaleLowerCase().includes(needle)));
}
function splitPath(query: string, directory: string) {
  const slash = query.lastIndexOf('/');
  return slash < 0 ? { path: directory, search: query } : { path: query.slice(0, slash), search: query.slice(slash + 1) };
}
const failure = (error: unknown) => error instanceof Error ? error.message : '列表读取失败，请重试。';

export function SelectionHistory({ selections, connectorRefs, experts = [] }: { selections?: LoadedComposerSelection; connectorRefs?: ConnectorReference[]; experts?: DelegatableAgent[] }) {
  const [open, setOpen] = useState(false);
  const agents = selections?.agents ?? (selections?.agent ? [selections.agent] : []);
  if (!selections?.skill && !agents.length && !connectorRefs?.length) return null;
  return <><div className="selection-chips" aria-label="本条消息使用的能力">
    {selections?.skill && <button type="button" className="selection-chip" aria-label={`Skill · ${selections.skill.name}`} onClick={() => setOpen(true)}><BookOpen size={15} aria-hidden="true" />{selections.skill.name}</button>}
    {agents.map(agent => {
      const label = experts.find(item => item.agent.name === agent.name && item.agent.hash === agent.hash)?.name ?? agent.name;
      return <span key={agent.name} className="selection-chip" title={agent.description} aria-label={`子专家：${label}`}><Bot size={15} aria-hidden="true" />{label}</span>;
    })}
    {!!connectorRefs?.length && <div className="connector-reference-history" role="group" aria-label="本条消息引用的连接器">
      {connectorRefs.map(ref => <span key={ref.connectorId} className="selection-chip connector-selection-chip"><Link size={15} aria-hidden="true" /><span>{ref.name}</span></span>)}
    </div>}
  </div>{open && selections?.skill && <Panel title={`本次使用的 Skill · ${selections.skill.name}`} close={() => setOpen(false)}><p>{selections.skill.description}</p><pre className="skill-content">{selections.skill.content}</pre></Panel>}</>;
}

export function ComposerReferences({ openBrowser, control, scope, workspaceId, enabled, fileEnabled, text, textarea, selection, setText, delegatable, selectSkill, selectAgents, reference, upload, selectConnectors, managementSkills = [], allowManagement = false, onOpenChange }: {
  openBrowser?:()=>void; onOpenChange?: (open: boolean) => void; managementSkills?: SkillInfo[]; allowManagement?: boolean; control: Ref<ComposerReferenceHandle>; scope: string; workspaceId: string; enabled: boolean; fileEnabled: boolean;
  text: string; textarea: RefObject<HTMLTextAreaElement | null>; selection: DraftSelection;
  setText: (value: string) => void; delegatable: ReturnType<typeof useDelegatableAgents>;
  selectSkill: (skill?: SkillInfo) => void; selectAgents: (agents: DraftAgent[]) => void;
  selectConnectors: (refs: ConnectorReference[]) => void;
  reference: (file: FileEntry) => boolean; upload: () => void;
}) {
  const { api, domId } = useApi();
  const [state, setState] = useState<Picker>();
  const agents = selection.agents ?? [];
  const picker = enabled && state?.scope === scope && (state.mode !== 'agents' || delegatable.agents.length > 0 || delegatable.loading) ? state : undefined;
  const pickerOpen = Boolean(picker);
  useLayoutEffect(() => { onOpenChange?.(pickerOpen); return () => onOpenChange?.(false); }, [onOpenChange, pickerOpen]);
  const root = useRef<HTMLDivElement>(null);
  const pendingCaret = useRef<{ scope: string; text: string; position: number } | undefined>(undefined);
  // Restore once with the controlled-text commit, before another keystroke can arrive.
  useLayoutEffect(() => {
    const pending = pendingCaret.current; pendingCaret.current = undefined;
    const input = textarea.current;
    if (pending && enabled && pending.scope === scope && input?.isConnected && input.value === pending.text) {
      input.focus({ preventScroll: true }); input.setSelectionRange(pending.position, pending.position);
    }
  });
  const [result, setResult] = useState<{ key: string; options: Option[]; files?: FileList; error?: string }>();
  const [retry, setRetry] = useState(0);
  const [detail, setDetail] = useState<{ scope: string; file: SkillFile }>();
  const [detailError, setDetailError] = useState<{ scope: string; message: string }>();
  const detailRequest = useRef({ value: 0 });
  useEffect(() => { const request = detailRequest.current; request.value++; return () => { request.value++; }; }, [scope, enabled]);
  const pathQuery = splitPath(picker?.query || '', picker?.directory || '');
  const queryKey = picker && (picker.mode === 'files' || picker.mode === 'skills') ? JSON.stringify([scope, workspaceId, picker.mode, pathQuery.path, pathQuery.search, picker.query, picker.offset, retry, allowManagement]) : '';
  const chat = useChatFiles();
  const recent: Option[] = picker?.mode === 'files' && !picker.offset && !pathQuery.path
    ? (chat?.files || []).filter(file => file.inputId && file.name.toLocaleLowerCase().includes(pathQuery.search.toLocaleLowerCase()))
      .map(file => ({ kind: 'file', file: { ...file, kind: 'file' } })) : [];
  const options: Option[] = picker?.mode === 'agents'
    ? filterDelegatableAgents(delegatable.agents, picker.query).map(expert => ({ kind: 'agent', expert }))
    : result?.key === queryKey ? [...recent, ...result.options] : [];
  const loading = picker?.mode === 'agents' ? delegatable.loading : Boolean(queryKey && result?.key !== queryKey);
  const index = Math.min(picker?.index || 0, Math.max(0, options.length - 1));
  const listId = domId('composer-references');
  useEffect(() => {
    if (!queryKey) return;
    const [, , mode, path, search, rawQuery, offset] = JSON.parse(queryKey) as [string, string, Mode, string, string, string, number, number];
    let live = true;
    const base = `/api/workspaces/${encodeURIComponent(workspaceId)}`;
    const query = rawQuery.toLocaleLowerCase();
    const files = fileEnabled && mode === 'files';
    void Promise.all([
      files ? api<FileList>(`${base}/files?${new URLSearchParams({ path, search, offset: String(offset), limit: '20' })}`) : undefined,
      mode === 'skills' && workspaceId ? api<WorkspaceResources>(`${base}/resources`) : undefined,
    ]).then(([fileList, resources]) => {
      if (!live) return;
      const items: Option[] = [
        ...(fileList?.entries || []).map(file => ({ kind: 'file' as const, file })),
        ...(mode === 'skills' ? [...new Map([...(resources?.skills || []).filter(skill => allowManagement || !isManagementSkill(skill.id)), ...(allowManagement ? managementSkills : [])].map(skill => [skill.id, skill])).values()] : []).filter(skill => `${skill.id} ${skill.name} ${skill.description}`.toLocaleLowerCase().includes(query)).map(skill => ({ kind: 'skill' as const, skill })),
      ];
      setResult({ key: queryKey, options: items, files: fileList });
    }).catch((error: unknown) => { if (live) setResult({ key: queryKey, options: [], error: failure(error) }); });
    return () => { live = false; };
  }, [api, fileEnabled, managementSkills, allowManagement, queryKey, workspaceId]);
  // Close on outside pointer/focus without changing the unselected trigger text.
  useEffect(() => {
    if (!picker) return;
    const outside = (event: Event) => { if (event.target !== textarea.current && !root.current?.contains(event.target as Node)) setState(undefined); };
    document.addEventListener('pointerdown', outside); document.addEventListener('focusin', outside);
    return () => { document.removeEventListener('pointerdown', outside); document.removeEventListener('focusin', outside); };
  }, [picker, textarea]);
  useLayoutEffect(() => {
    const list = root.current?.querySelector<HTMLElement>('.reference-options');
    const row = list?.querySelector<HTMLElement>(`[id="${listId}-${index}"]`);
    if (!list || !row) return;
    const bounds = list.getBoundingClientRect(), active = row.getBoundingClientRect();
    if (active.top < bounds.top) list.scrollTop -= bounds.top - active.top;
    else if (active.bottom > bounds.bottom) list.scrollTop += active.bottom - bounds.bottom;
  }, [index, listId, options.length, picker]);
  useEffect(() => {
    const input = textarea.current;
    if (!input) return;
    if (picker && picker.mode !== 'menu' && picker.mode !== 'connectors') {
      input.setAttribute('aria-controls', listId); input.setAttribute('aria-expanded', 'true'); input.setAttribute('aria-haspopup', 'listbox');
      if (options.length) input.setAttribute('aria-activedescendant', `${listId}-${index}`); else input.removeAttribute('aria-activedescendant');
    } else for (const attr of ['aria-controls', 'aria-expanded', 'aria-haspopup', 'aria-activedescendant']) input.removeAttribute(attr);
  }, [picker, textarea, listId, index, options.length]);
  function finish() {
    const fragment = picker?.fragment;
    let caret = textarea.current?.selectionStart ?? text.length;
    let nextText = text;
    if (fragment && text.slice(fragment.start, fragment.end) === fragment.text) {
      nextText = text.slice(0, fragment.start) + text.slice(fragment.end); caret = fragment.start;
      setText(nextText);
    }
    pendingCaret.current = { scope, text: nextText, position: caret };
    setState(undefined);
  }
  function navigate(directory: string) {
    if (!picker) return;
    if (picker.fragment) {
      const fragmentText = `@${directory ? `${directory}/` : ''}`;
      const start = picker.fragment.start, end = start + fragmentText.length;
      const nextText = text.slice(0, start) + fragmentText + text.slice(picker.fragment.end);
      pendingCaret.current = { scope, text: nextText, position: end };
      setText(nextText);
      setState({ ...picker, directory: '', query: fragmentText.slice(1), offset: 0, index: 0, fragment: { start, end, text: fragmentText } });
    } else setState({ ...picker, directory, query: '', offset: 0, index: 0 });
  }
  function choose(option: Option) {
    if (!picker || loading) return;
    if (option.kind === 'agent' && isManagementSkill(selection.skill?.id) || option.kind === 'skill' && isManagementSkill(option.skill.id) && agents.length) {
      setDetailError({ scope, message: '本条消息不能同时指定管理 Skill 和子专家。请先移除已有选择。' });
      return;
    }
    setDetailError(undefined);
    if (option.kind === 'agent') {
      const { agent, name } = option.expert;
      const existing = agents.find(item => item.name === agent.name);
      const checked = existing?.hash === agent.hash;
      if (checked && !picker.fragment) selectAgents(agents.filter(item => item.name !== agent.name));
      else if (!checked) {
        if (!existing && agents.length >= maxComposerAgents) return;
        const next = { ...agent, displayName: name };
        selectAgents(existing ? agents.map(item => item === existing ? next : item) : [...agents, next]);
      }
      if (picker.fragment) finish();
      return;
    }
    if (option.kind === 'file') {
      if (option.file.kind === 'directory') { navigate(option.file.path); return; }
      if (!reference(option.file)) return;
    } else selectSkill(option.skill);
    finish();
  }
  function open(mode: Mode = 'menu') { if (mode === 'menu') delegatable.retry(); setState({ scope, mode, query: '', directory: '', offset: 0, index: 0 }); }
  useImperativeHandle(control, () => ({
    open,
    close: () => setState(undefined),
    caret: (start, end) => { if (picker?.fragment && (start !== end || start !== picker.fragment.end)) setState(undefined); },
    input: (value, caret, allowed) => {
      const candidate = allowed ? composerTrigger(value, caret, delegatable.agents.length > 0) : undefined;
      const found = candidate && (candidate.fragment.text.length === 1 || picker?.fragment?.start === candidate.fragment.start) ? candidate : undefined;
      setState(found ? { scope, ...found, mode: found.mode === 'agents' && picker?.fragment?.start === found.fragment.start && picker.mode === 'files' ? picker.mode : found.mode, directory: picker?.fragment?.start === found.fragment.start ? picker.directory : '', offset: 0, index: 0 } : undefined);
    },
    keyDown: event => {
      if (!picker) return false;
      if (picker.mode === 'connectors') { if (event.key === 'Escape') { event.preventDefault(); setState(undefined); return true; } return false; }
      if (picker.fragment && (['Home', 'End', 'ArrowLeft', 'ArrowRight'].includes(event.key) || ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'a'))) { setState(undefined); return false; }
      if (event.key === 'Escape') { event.preventDefault(); setState(undefined); return true; }
      if (event.key === 'Enter') { event.preventDefault(); if (options[index]) choose(options[index]); return true; }
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault(); setState({ ...picker, index: options.length ? (index + (event.key === 'ArrowDown' ? 1 : options.length - 1)) % options.length : 0 }); return true;
      }
      return false;
    },
  }));
  async function viewSkill(skill: SkillInfo) {
    const token = ++detailRequest.current.value;
    try {
      const path = managementSkills.some(item => item.id === skill.id) ? `/api/admin/capabilities/authoring-skills/${encodeURIComponent(skill.id)}` : `/api/workspaces/${encodeURIComponent(workspaceId)}/skills/${encodeURIComponent(skill.id)}`;
      const file = await api<SkillFile>(path);
      if (token !== detailRequest.current.value) return;
      if (file.hash !== skill.hash || skill.packageDigest && file.packageDigest !== skill.packageDigest || skill.revisionId && file.revisionId !== skill.revisionId) throw new Error('Skill 已更新，请重新选择后查看。');
      setDetail({ scope, file }); setDetailError(undefined);
    } catch (error) { if (token === detailRequest.current.value) setDetailError({ scope, message: failure(error) }); }
  }
  return <div ref={root} className="composer-references">
    {Boolean(selection.skill || agents.length) && <div className={agents.length ? 'selection-chips expert-selections' : 'selection-chips'} aria-label="本轮选择">
      {selection.skill && <span className="selection-chip"><button type="button" title="查看 Skill 内容" aria-label={`查看 Skill：${selection.skill.name}`} onClick={() => void viewSkill(selection.skill!)}><BookOpen size={15} aria-hidden="true" />{selection.skill.name}</button><button type="button" aria-label="移除 Skill" disabled={!enabled} onClick={() => selectSkill()}><X size={14} /></button></span>}
      {agents.map(agent => {
        const label = delegatable.agents.find(item => item.agent.name === agent.name && item.agent.hash === agent.hash)?.name ?? agent.displayName ?? agent.name;
        return <span key={agent.name} className="selection-chip expert-chip" title={agent.description}><Bot size={15} aria-hidden="true" /><span>{label}</span><button type="button" aria-label={`移除子专家：${label}`} disabled={!enabled}
          onPointerDown={event => event.preventDefault()} onClick={event => {
            selectAgents(agents.filter(item => item.name !== agent.name));
            if (event.currentTarget === document.activeElement) textarea.current?.focus({ preventScroll: true });
          }}><X size={14} /></button></span>;
      })}
    </div>}
    {!!selection.connectorRefs?.length && <ConnectorChips refs={selection.connectorRefs} enabled={enabled} change={selectConnectors} />}
    {detailError?.scope === scope && <p className="attachment-notice" role="alert">{detailError.message}</p>}
    {picker && <div className="reference-popover" aria-label="选择引用" onKeyDown={event => { if (event.key === 'Escape') { event.preventDefault(); setState(undefined); textarea.current?.focus({ preventScroll: true }); } }}>
      {picker.mode === 'menu' ? <div className="reference-menu">
        {openBrowser && <button type="button" onClick={()=>{setState(undefined);openBrowser();}}><Globe2 size={16} aria-hidden="true"/>引用网页</button>}
        {fileEnabled && <><button type="button" onClick={() => { setState(undefined); upload(); }}><Upload size={16} aria-hidden="true" />添加附件</button><button type="button" onClick={() => open('files')}><Folder size={16} aria-hidden="true" />引用文件</button></>}
        <button type="button" disabled={!workspaceId} onClick={() => open('connectors')}><Link size={16} aria-hidden="true" />使用连接器</button>
        <button type="button" onClick={() => open('skills')}><BookOpen size={16} aria-hidden="true" />使用 Skill</button>{delegatable.agents.length > 0 && <button type="button" onClick={() => open('agents')}><Bot size={16} aria-hidden="true" />选择子专家</button>}
        {delegatable.error && <p role="alert">{delegatable.error} <button type="button" onClick={delegatable.retry}>重读子专家目录</button></p>}
      </div> : picker.mode === 'connectors' ? <ConnectorPicker workspaceId={workspaceId} refs={selection.connectorRefs || []} change={selectConnectors} close={() => { setState(undefined); textarea.current?.focus({ preventScroll: true }); }} /> : <>
        <div className="reference-heading"><strong>{picker.mode === 'skills' ? 'Skill' : picker.mode === 'agents' ? '选择子专家' : '引用文件'}</strong>
          <button type="button" className="icon-button" aria-label="关闭选择" onClick={() => { setState(undefined); textarea.current?.focus({ preventScroll: true }); }}><X size={16} /></button>
        </div>
        {!picker.fragment && <input autoFocus aria-label="筛选引用" value={picker.query} placeholder={picker.mode === 'files' ? '文件名或目录/文件名' : '按名称或说明筛选'} onChange={event => setState({ ...picker, query: event.target.value, offset: 0, index: 0 })} onKeyDown={event => { if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return; if (event.key === 'Enter') { event.preventDefault(); if (options[index]) choose(options[index]); } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); setState({ ...picker, index: options.length ? (index + (event.key === 'ArrowDown' ? 1 : options.length - 1)) % options.length : 0 }); } }} />}
        {picker.mode === 'files' && <div className="reference-directory"><button type="button" disabled={!pathQuery.path} onClick={() => navigate(pathQuery.path.split('/').slice(0, -1).join('/'))}><ArrowLeft size={14} />上一级</button><span title={pathQuery.path || '项目根目录'}>{pathQuery.path ? `/ ${pathQuery.path}` : '根目录'}</span></div>}
        {loading ? <p role="status">正在读取…</p> : result?.key === queryKey && result.error ? <p role="alert">{result.error}<button type="button" onClick={() => setRetry(value => value + 1)}>重试</button></p> : <div role="listbox" id={listId} aria-label={picker.mode === 'agents' ? '可选子专家' : '可选引用'} aria-multiselectable={picker.mode === 'agents' || undefined} className="reference-options">
          {options.map((option, position) => {
            const name = option.kind === 'file' ? option.file.name : option.kind === 'skill' ? option.skill.name : option.expert.name;
            const description = option.kind === 'file' ? (option.file.inputId ? '当前对话' : '项目 · ' + option.file.path) : option.kind === 'skill' ? option.skill.description : option.expert.description;
            const key = option.kind === 'file' ? option.file.inputId || option.file.path : option.kind === 'skill' ? option.skill.id : option.expert.expertId;
            const selected = option.kind === 'agent' && agents.find(item => item.name === option.expert.agent.name);
            const checked = Boolean(selected && option.kind === 'agent' && selected.hash === option.expert.agent.hash);
            return <div key={key}><button type="button" role="option" title={description} id={`${listId}-${position}`}
              aria-selected={option.kind === 'agent' ? checked : position === index} data-highlighted={position === index}
              disabled={option.kind === 'agent' && !selected && agents.length >= maxComposerAgents}
              onPointerDown={event => event.preventDefault()} onClick={() => choose(option)}>
              {option.kind === 'file' ? option.file.kind === 'directory' ? <Folder size={17} /> : <FileText size={17} /> : option.kind === 'skill' ? <BookOpen size={17} /> : <Bot size={17} />}
              <span><strong>{name} {option.kind === 'skill' && isManagementSkill(option.skill.id) && <small className="management-skill-label">管理</small>}</strong><small>{description}</small></span>
              {selected && !checked && <small>版本已更新</small>}
              {checked && <Check size={16} className="reference-next" aria-hidden="true" />}
              {option.kind === 'file' && option.file.kind === 'directory' && <ChevronRight className="reference-next" size={15} aria-hidden="true" />}
            </button></div>;
          })}
          {!options.length && <p>没有匹配项</p>}
        </div>}
        {picker.mode === 'agents' && <div className="expert-picker-footer">
          {agents.length >= maxComposerAgents && <span role="status">最多选择 {maxComposerAgents} 位子专家</span>}
          {picker.fragment && fileEnabled && <button type="button" onPointerDown={event => event.preventDefault()} onClick={() => setState({ ...picker, mode: 'files', index: 0 })}><Folder size={15} />项目文件或文件夹</button>}
          {!picker.fragment && <button type="button" onClick={() => { setState(undefined); textarea.current?.focus({ preventScroll: true }); }}>完成选择</button>}
        </div>}
        {result?.key === queryKey && result.files && result.files.total > result.files.limit && <div className="reference-pagination"><button type="button" disabled={!picker.offset} onClick={() => setState({ ...picker, offset: Math.max(0, picker.offset - 20), index: 0 })}>上一页</button><span>{picker.offset + 1}–{Math.min(picker.offset + 20, result.files.total)} / {result.files.total}</span><button type="button" disabled={picker.offset + 20 >= result.files.total} onClick={() => setState({ ...picker, offset: picker.offset + 20, index: 0 })}>下一页</button></div>}
      </>}
    </div>}
    {detail?.scope === scope && enabled && <Panel title={`Skill · ${detail.file.name}`} close={() => setDetail(undefined)}><p>{detail.file.description}</p><pre className="skill-content">{detail.file.content}</pre></Panel>}
  </div>;
}

function ConnectorChips({ refs, enabled, change }: { refs: ConnectorReference[]; enabled: boolean; change: (refs: ConnectorReference[]) => void }) {
  return <div className="selection-chips" aria-label="本条消息引用">{refs.map(ref => (
    <span key={ref.connectorId} className="selection-chip connector-selection-chip">
      <Link size={15} aria-hidden="true" /><span>{ref.name}</span>
      <button type="button" aria-label={`移除连接器${ref.name}`} disabled={!enabled} onClick={() => change(refs.filter(item => item.connectorId !== ref.connectorId))}><X size={14} aria-hidden="true" /></button>
    </span>
  ))}</div>;
}

function ConnectorPicker({ workspaceId, refs, change, close }: { workspaceId: string; refs: ConnectorReference[]; change: (refs: ConnectorReference[]) => void; close: () => void }) {
  const { api } = useApi();
  const [catalog, setCatalog] = useState<ConnectorSummary[]>();
  const [query, setQuery] = useState('');
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  useEffect(() => { let live = true; void api<ConnectorSummary[]>(`/api/capabilities/connectors?${new URLSearchParams({ workspaceId })}`).then(items => { if (live) { setCatalog(items.filter(item => item.kind === 'mcp')); setError(''); } }).catch(error => { if (live) setError(failure(error)); }); return () => { live = false; }; }, [api, workspaceId, retry]);
  const ids = refs.map(ref => ref.connectorId);
  const visible = catalog?.filter(item => `${item.name} ${item.description}`.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));
  return <><div className="reference-heading"><strong>本条消息引用的连接器</strong><button type="button" className="icon-button" aria-label="关闭选择" onClick={close}><X size={16} aria-hidden="true" /></button></div><input autoFocus type="search" aria-label="筛选连接器" placeholder="按名称或说明筛选" value={query} onChange={event => setQuery(event.target.value)} />{error ? <p role="alert">{error}<button type="button" onClick={() => setRetry(value => value + 1)}>重新读取</button></p> : !catalog ? <p role="status">正在读取…</p> : <div className="connector-picker-options" role="group" aria-label="可选连接器">{visible?.map(item => <label key={item.connectorId}><input type="checkbox" checked={ids.includes(item.connectorId)} disabled={!ids.includes(item.connectorId) && (!connectorReady(item) || ids.length >= 8)} onChange={event => change(event.target.checked ? [...refs, item] : refs.filter(ref => ref.connectorId !== item.connectorId))} /><span><strong>{item.name}</strong><small>{!connectorReady(item) ? item.auth.credentialSource === 'personal' && !item.credential.configured ? '请在能力中心配置本人凭证' : '当前不可用' : item.description}</small></span></label>)}{!visible?.length && <p>没有匹配的连接器</p>}</div>}<div className="connector-picker-footer"><button type="button" onClick={close}>完成选择</button></div></>;
}
