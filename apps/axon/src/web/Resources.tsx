import { useEffect, useLayoutEffect, type RefObject, useRef, useState, type ReactNode } from 'react';
import { ArrowLeft, Copy, Maximize2, Minimize2, X } from 'lucide-react';
import type { CompactionDetail, InstructionFile, SkillFile, WorkspaceResources } from '../contracts/index';
import { useApi } from './api';
import type { useInstructions } from './useInstructions';

export function Panel({ title, subtitle, children, close, className = '', dismissOnBackdrop = false, autoFocusClose = true }: { title: string; subtitle?: ReactNode; children: ReactNode; close: () => void; className?: string; dismissOnBackdrop?: boolean; autoFocusClose?: boolean }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const previous = document.activeElement;
    const element = dialog.current;
    element?.showModal();
    return () => { element?.close(); if (previous instanceof HTMLElement && previous.isConnected) previous.focus(); };
  }, []);
  return <dialog ref={dialog} className={`resource-panel ${className}`} aria-label={title} onClick={event => { if (!dismissOnBackdrop || event.target !== event.currentTarget) return; const rect = event.currentTarget.getBoundingClientRect(); if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) close(); }} onCancel={event => { event.preventDefault(); event.stopPropagation(); close(); }}>
    <header className={`panel-header${subtitle ? ' has-subtitle' : ''}`}>
      <div className="panel-heading">
        <h2>{title}</h2>
        {subtitle && <p className="panel-subtitle">{subtitle}</p>}
      </div>
      <button type="button" className="icon-button panel-close" aria-label="关闭面板" onClick={close} autoFocus={autoFocusClose}><X size={18} /></button>
    </header>
    <div className="panel-body">{children}</div>
  </dialog>;
}

const resourceTabs = ['指令', '资料', 'Skill'] as const;
export type ResourceTab = typeof resourceTabs[number];
export type EditorPosition = { start: number; end: number; scroll: number };

export function Resources({ id, tab, selectTab, positions, workspaceId, name, resources, instructions, resourceError, reloadResources, close }: {
  id: string; tab: ResourceTab; selectTab: (tab: ResourceTab) => void;
  positions: RefObject<Map<string, EditorPosition>>;
  workspaceId: string; name: string; resources?: WorkspaceResources;
  instructions: ReturnType<typeof useInstructions>; resourceError?: string; reloadResources: () => void; close: () => void;
}) {
  const { api } = useApi();
  const [common, setCommon] = useState<InstructionFile>();
  const drawer = useRef<HTMLElement>(null);
  const draft = useRef<HTMLTextAreaElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [sourceQuery, setSourceQuery] = useState('');
  const [skillQuery, setSkillQuery] = useState('');
  const [copyNotice, setCopyNotice] = useState('');
  const [skillError, setSkillError] = useState('');
  const skillBack = useRef<HTMLButtonElement>(null);
  const [skill, setSkill] = useState<SkillFile>();
  const [error, setError] = useState('');
  const [skillLoading, setSkillLoading] = useState(false);
  const skillToken = useRef({ value: 0 });
  const [commonReload, setCommonReload] = useState(0);
  const editor = instructions.editors[workspaceId];
  const saving = instructions.saving[workspaceId];
  const loading = instructions.loading[workspaceId];
  const readError = instructions.readErrors[workspaceId];
  const composing = useRef(false);
  const { read } = instructions;
  useEffect(() => {
    void read(workspaceId);
    const token = skillToken.current;
    return () => { token.value++; };
  }, [workspaceId, read]);
  useEffect(() => {
    let current = true;
    api<InstructionFile>(`/api/workspaces/${encodeURIComponent(workspaceId)}/instructions/common`).then(file => { if (current) { setCommon(file); setError(''); } }).catch((error: unknown) => { if (current) setError(error instanceof Error ? error.message : '通用指令读取失败。'); });
    return () => { current = false; };
  }, [workspaceId, commonReload, api]);
  const editorReady = Boolean(editor);
  useLayoutEffect(() => {
    if (tab !== '指令' || !editorReady) return;
    const field = draft.current;
    if (!field) return;
    const memory = positions.current;
    const saved = memory.get(workspaceId);
    if (saved) {
      field.setSelectionRange(saved.start, saved.end);
      field.scrollTop = saved.scroll;
    }
    return () => {
      memory.set(workspaceId, { start: field.selectionStart, end: field.selectionEnd, scroll: field.scrollTop });
    };
  }, [positions, workspaceId, editorReady, tab]);
  useEffect(() => { drawer.current?.focus(); }, []);
  useLayoutEffect(() => {
    if (skill && document.activeElement === drawer.current) skillBack.current?.focus();
  }, [skill]);
  const review = Boolean(editor?.review);
  const changed = editor?.draft !== editor?.base.content;
  const save = () => { if (editor && !saving && (!review || editor.canMerge)) void instructions.save(workspaceId, review); };
  async function loadSkill(id: string, trigger: HTMLButtonElement) {
    const token = ++skillToken.current.value;
    setSkillLoading(true); setSkillError(''); setSkill(undefined);
    try {
      const result = await api<SkillFile>(`/api/workspaces/${encodeURIComponent(workspaceId)}/skills/${encodeURIComponent(id)}`);
      if (token === skillToken.current.value) {
        if (document.activeElement === trigger) drawer.current?.focus();
        setSkill(result);
      }
    } catch (error) { if (token === skillToken.current.value) setSkillError(error instanceof Error ? error.message : 'Skill 读取失败。'); }
    finally { if (token === skillToken.current.value) setSkillLoading(false); }
  }
  const sources = resources?.sources.filter(item => [item.title, item.description, item.id].some(value => value.toLowerCase().includes(sourceQuery.trim().toLowerCase())));
  const skills = resources?.skills.filter(item => [item.name, item.description, item.id].some(value => value.toLowerCase().includes(skillQuery.trim().toLowerCase())));
  async function copyId(value: string) {
    try {
      await navigator.clipboard.writeText(value);
      setCopyNotice('已复制引用 ID：' + value);
    } catch {
      setCopyNotice('无法访问剪贴板，请选中引用 ID 手动复制。');
    }
  }
  const panelProps = (name: ResourceTab) => ({
    role: 'tabpanel', hidden: name !== tab, id: id + '-panel-' + name, 'aria-labelledby': id + '-tab-' + name,
    className: 'chat-drawer-body resource-section',
  });
  return <aside id={id} ref={drawer} aria-label="项目资料" tabIndex={-1} className={`chat-right-drawer resources-drawer${expanded ? ' is-expanded' : ''}`}
    onKeyDown={event => {
      if (event.key === 'Escape' && !event.nativeEvent.isComposing && !composing.current) {
        event.stopPropagation();
        close();
      }
    }}>
    <header className="chat-drawer-header">
      <div className="chat-drawer-heading"><h2>项目资料</h2><p className="chat-drawer-subtitle" title={name}>{name}</p></div>
      <button className="icon-button" aria-label={expanded ? '还原项目资料' : '展开项目资料'} aria-pressed={expanded} onClick={() => setExpanded(value => !value)}>
        {expanded ? <Minimize2 size={16} /> : <Maximize2 size={16} />}
      </button>
      <button className="icon-button" aria-label="关闭面板" onClick={close}><X size={18} /></button>
    </header>
    <div className="resource-tabs" role="tablist" aria-label="项目资料分类">
      {resourceTabs.map((name, index) => <button key={name} id={id + '-tab-' + name} role="tab" aria-selected={name === tab}
        aria-controls={id + '-panel-' + name} tabIndex={name === tab ? 0 : -1} onClick={() => selectTab(name)}
        onKeyDown={event => {
          const next = event.key === 'ArrowRight' ? index + 1 : event.key === 'ArrowLeft' ? index - 1 :
            event.key === 'Home' ? 0 : event.key === 'End' ? resourceTabs.length - 1 : undefined;
          if (next === undefined) return;
          event.preventDefault();
          const target = resourceTabs[(next + resourceTabs.length) % resourceTabs.length]!;
          selectTab(target);
          document.getElementById(id + '-tab-' + target)?.focus();
        }}>{name}{name === '指令' && changed && <span className="resource-unsaved" aria-hidden="true" />}</button>)}
    </div>
    <section {...panelProps('指令')}>
      <h3>项目指令</h3><p className="resource-help">适用于本项目的所有会话，保存后下次发送时生效。</p>
      {editor ? <>
        <div className={`instruction-comparison${editor.latest ? ' comparing' : ''}`}>
          <div><label htmlFor={id + '-draft'}>你的草稿{changed ? ' · 未保存' : ''}</label>
            <textarea ref={draft} id={id + '-draft'} value={editor.draft} spellCheck={false} onChange={event => instructions.edit(workspaceId, event.target.value)} onCompositionStart={() => { composing.current = true; }} onCompositionEnd={() => { composing.current = false; }} onKeyDown={event => {
              if ((event.metaKey || event.ctrlKey) && event.key === 's' && !composing.current && !event.nativeEvent.isComposing && event.nativeEvent.keyCode !== 229) { event.preventDefault(); save(); }
            }} />
          </div>
          {editor.latest && <div className="latest-instructions"><h4>最新内容</h4><pre aria-label="最新内容（只读）" tabIndex={0}>{editor.latest.content || '（空文件）'}</pre><small>已读取版本：{editor.latest.hash || '文件不存在'}</small></div>}
        </div>
        {editor.error && <p role="alert" className="resource-error">{editor.error}</p>}
        {editor.message && <p role="status" className="resource-success">{editor.message}</p>}
        <div className="resource-actions">
          {!review ? <button className="primary-action" disabled={saving} onClick={() => void instructions.save(workspaceId)}>{saving ? '保存中…' : '保存指令'}</button> : <button className="primary-action" disabled={saving || loading || !editor.latest || !editor.canMerge} onClick={() => void instructions.save(workspaceId, true)}>{saving ? '保存中…' : '合并后保存'}</button>}
          <button disabled={saving} aria-disabled={saving || loading} onClick={() => { if (!loading) void read(workspaceId, true); }}>{loading ? '读取中…' : '查看最新内容'}</button>
          <button className="danger-action" disabled={saving} onClick={() => instructions.edit(workspaceId, '')}>清空草稿</button>
          <button className="danger-action" disabled={saving || !editor.latest} onClick={() => instructions.discard(workspaceId)}>放弃草稿，使用最新内容</button>
        </div>
        <p className="resource-help">Ctrl / ⌘ + S 保存。查看与放弃草稿仅更新页面；请自行对照整理后保存。</p>
      </> : <p role="status">{loading ? '正在读取项目指令…' : '尚未读取项目指令。'}</p>}
      {readError && <div className="resource-error" role="alert">{readError}<button disabled={loading} onClick={() => void read(workspaceId, Boolean(editor))}>重试读取指令</button></div>}
      <details className="common-instructions"><summary>通用指令（只读）</summary>
        {common && <pre className="resource-text" tabIndex={0}>{common.content || '（空文件）'}</pre>}
        {error && <div className="resource-error" role="alert">{error}<button onClick={() => setCommonReload(value => value + 1)}>重新读取通用指令</button></div>}
        {!common && !error && <p role="status">正在读取通用指令…</p>}
      </details>
    </section>
    {resourceError && tab !== '指令' && <div className="resource-error" role="alert">{resourceError}<button onClick={reloadResources}>重新读取资料</button></div>}
    <section {...panelProps('资料')}>
      <input type="search" placeholder="搜索资料名称、描述或引用 ID" aria-label="搜索资料" value={sourceQuery} onChange={event => { setSourceQuery(event.target.value); setCopyNotice(''); }} />
      {copyNotice && <p role="status" className="resource-help">{copyNotice}</p>}
      {sources?.map(source => <article className="resource-card" key={source.id}>
        <strong>{source.title}</strong><p>{source.description}</p>
        <div><small>引用 ID：{source.id}</small><button className="icon-button" title="复制引用 ID" aria-label={'复制引用 ID ' + source.id} onClick={() => void copyId(source.id)}><Copy size={15} /></button></div>
      </article>)}
      {!resourceError && !sources?.length && <p className="resource-help">{!sources ? '正在读取资料…' : sourceQuery ? '未找到匹配的资料' : '暂无项目资料'}</p>}
    </section>
    <section {...panelProps('Skill')}>
      {skill && <div className="skill-detail">
        <button ref={skillBack} onClick={() => { setSkill(undefined); requestAnimationFrame(() => document.getElementById(id + '-skill-' + skill.id)?.focus()); }}><ArrowLeft size={15} />返回列表</button>
        <h3>{skill.name} · {skill.version}</h3><pre className="resource-text" tabIndex={0}>{skill.content}</pre>
      </div>}
      <div hidden={Boolean(skill)}>
        <input type="search" placeholder="搜索 Skill" aria-label="搜索 Skill" value={skillQuery} onChange={event => setSkillQuery(event.target.value)} />
        {skillLoading && <p role="status">正在读取 Skill…</p>}
        {skillError && <p role="alert" className="resource-error">{skillError}</p>}
        <div className="skill-list">{skills?.map(item => <button key={item.id} id={id + '-skill-' + item.id} onClick={event => void loadSkill(item.id, event.currentTarget)}><strong>{item.name}</strong><span>{item.description}</span><small>版本 {item.version}</small></button>)}</div>
        {!resourceError && !skills?.length && <p className="resource-help">{!skills ? '正在读取 Skill…' : skillQuery ? '未找到匹配的 Skill' : '暂无可用 Skill'}</p>}
      </div>
    </section>
  </aside>;
}

function CompactionContent({ sessionId, entryId }: { sessionId: string; entryId: string }) {
  const { api } = useApi();
  const [detail, setDetail] = useState<CompactionDetail>();
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);
  useEffect(() => {
    let current = true;
    api<CompactionDetail>(`/api/sessions/${encodeURIComponent(sessionId)}/compactions/${encodeURIComponent(entryId)}`)
      .then(result => { if (current) { setDetail(result); setError(''); } })
      .catch((reason: unknown) => { if (current) setError(reason instanceof Error ? reason.message : '摘要详情读取失败。'); });
    return () => { current = false; };
  }, [sessionId, entryId, reload, api]);
  if (error) return <p className="resource-error" role="alert">{error}<button onClick={() => setReload(value => value + 1)}>重试读取摘要</button></p>;
  if (!detail) return <p role="status">正在读取摘要…</p>;
  return <div className="compaction-detail">
    <p className="resource-help">摘要用于后续上下文，原始消息和工具结果仍保留在对话中。</p>
    <dl className="compaction-metadata">
      <dt>生成时间</dt><dd>{new Date(detail.createdAt).toLocaleString('zh-CN')}</dd>
      <dt>触发原因</dt><dd>{detail.reason === 'threshold' ? '接近上下文容量' : detail.reason === 'overflow' ? '上下文超限恢复' : '未记录'}</dd>
      <dt>模型</dt><dd>{detail.model || '未记录'}</dd>
      <dt>压缩前估算</dt><dd>{detail.tokensBefore.toLocaleString()} token</dd>
      <dt>压缩后估算</dt><dd>{detail.tokensAfter === null ? '未记录' : `${detail.tokensAfter.toLocaleString()} token`}</dd>
      <dt>摘要实际用量</dt><dd>{detail.usage ? `${detail.usage.totalTokens.toLocaleString()} token` : '未知'}</dd>
      <dt>原文保留起点</dt><dd>{detail.firstKeptEntryId}</dd>
    </dl>
    <pre className="resource-text compaction-summary" aria-label="压缩摘要正文（只读）" tabIndex={0}>{detail.summary}</pre>
  </div>;
}
export function CompactionPanel({ sessionId, entryId, close }: { sessionId: string; entryId: string; close: () => void }) {
  return <Panel title="上下文压缩摘要" close={close}><CompactionContent key={entryId} sessionId={sessionId} entryId={entryId} /></Panel>;
}
