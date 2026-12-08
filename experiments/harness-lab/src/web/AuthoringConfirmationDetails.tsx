import { useEffect, useMemo, useState } from 'react';
import { diffLines } from 'diff';
import { readSkillMethod } from './skill-method';
import type { AuthoringCandidate, AuthoringProposal } from '../contracts/authoring';
import { useApi } from './api';
import type { CapabilityManagementCatalog, ExpertDraftContent, ManagedExpertSummary } from '../contracts/capability-management';
import { ExpertModeBadge } from './ExpertDelegation';

const fieldLabels: Record<keyof ExpertDraftContent, string> = {
  name: '名称', description: '简介', instructions: '专业指令', skillIds: '技能引用', skillRefs: '固定技能引用',
  allowedTools: '工具范围', modes: '运行模式', maxTurns: '子专家最大轮数', delegateExperts: '专家团成员',
  connectorRequirements: '连接器依赖', schemaVersion: '内容版本',
};

function fileText(encoded: string) {
  try { return new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(atob(encoded), ch => ch.charCodeAt(0))); }
  catch { return '文件无法显示为文本，请核对完整候选。'; }
}

function candidateName(candidate?: AuthoringCandidate) {
  if (!candidate) return;
  if (candidate.kind === 'expert') return candidate.content.name;
  const method = candidate.files.find(file => file.path === 'SKILL.md');
  return method && readSkillMethod(fileText(method.contentBase64))?.name;
}

function LineChanges({ label, oldText, newText }: { label: string; oldText: string; newText: string }) {
  const lines = useMemo(() => {
    const changes = diffLines(oldText, newText, { maxEditLength: 1024 });
    // Large rewrites remain reviewable as exact deletion/insertion blocks.
    return (changes ?? [{ removed: true, added: false, value: oldText }, { added: true, removed: false, value: newText }])
      .filter(change => change.added || change.removed).map(change => {
        const prefix = change.added ? '+' : '−';
        const text = change.value.replace(/\n$/, '').split('\n').map(line => prefix + ' ' + line).join('\n');
        return { added: change.added, text };
      });
  }, [oldText, newText]);
  return <section><h4>{label}</h4><pre className="tool-diff" tabIndex={0} aria-label={label + '行级差异'}>{lines.map((part, index) =>
    <span key={index} className={part.added ? 'diff-add' : 'diff-remove'}>{part.text}{'\n'}</span>)}</pre></section>;
}

function CandidateContents({ candidate }: { candidate: AuthoringCandidate }) {
  if (candidate.kind === 'expert') return <dl className="authoring-candidate-fields">{Object.entries(candidate.content).map(([key, value]) =>
    <div key={key}><dt>{fieldLabels[key as keyof ExpertDraftContent]}</dt><dd><pre tabIndex={0}>{typeof value === 'string' ? value : JSON.stringify(value, null, 2)}</pre></dd></div>)}</dl>;
  return <>{candidate.files.map(file => <section key={file.path}><h4>{file.path}</h4><pre tabIndex={0}>{fileText(file.contentBase64)}</pre></section>)}
    {Object.keys(candidate.requirements).length > 0 && <section><h4>已有环境声明</h4><pre>{JSON.stringify(candidate.requirements, null, 2)}</pre></section>}</>;
}

function ExpertSummary({ content, pending }: { content: ExpertDraftContent; pending: boolean }) {
  const { api } = useApi();
  const [catalog, setCatalog] = useState<CapabilityManagementCatalog>();
  const [members, setMembers] = useState<ManagedExpertSummary[]>([]);
  const needsCatalog = pending && Boolean(content.allowedTools.length || content.connectorRequirements?.length);
  const needsMembers = pending && Boolean(content.delegateExperts?.length);
  useEffect(() => {
    let live = true;
    if (needsCatalog) void api<CapabilityManagementCatalog>('/api/admin/capabilities/catalog').then(value => { if (live) setCatalog(value); }).catch(() => {});
    if (needsMembers) void api<ManagedExpertSummary[]>('/api/admin/capabilities/experts').then(value => { if (live) setMembers(value); }).catch(() => {});
    return () => { live = false; };
  }, [api, needsCatalog, needsMembers]);
  // Names describe current directory entries; the proposal owns the exact IDs and revision pins.
  return <dl className="confirmation-metadata">
    <dt>运行模式</dt><dd><ExpertModeBadge modes={content.modes} /></dd>
    <dt>子专家最大轮数</dt><dd>{content.maxTurns ?? '系统默认'}</dd>
    <dt>专家团成员</dt><dd>{content.delegateExperts?.map(member => <div key={member.expertId} title={member.expertId}>{members.find(entry => entry.expertId === member.expertId)?.name || member.expertId} · {member.revisionId || '发布时固定修订'}</div>) ?? '默认内置角色'}{content.delegateExperts?.length === 0 && '无成员'}</dd>
    <dt>工具范围</dt><dd>{content.allowedTools.map(id => catalog?.tools.find(tool => tool.id === id)?.name || id).join('、') || '无'}</dd>
    <dt>连接器依赖</dt><dd>{content.connectorRequirements?.map(ref => (catalog?.connectors?.find(connector => connector.connectorId === ref.connectorId)?.name || ref.connectorId) + '（' + ref.actions.map(action => action.name).join('、') + '）').join('；') || '无'}</dd>
  </dl>;
}

function CandidateChanges({ candidate, before, pending }: { candidate: AuthoringCandidate; before?: AuthoringCandidate; pending: boolean }) {
  if (candidate.kind === 'expert') {
    const previous = before?.kind === 'expert' ? before.content : undefined;
    const changed = (Object.keys(fieldLabels) as Array<keyof ExpertDraftContent>).filter(key => JSON.stringify(previous?.[key]) !== JSON.stringify(candidate.content[key]));
    return <><p>本次变更：{changed.map(key => fieldLabels[key]).join('、') || '内容未变化'}</p>
      <ExpertSummary content={candidate.content} pending={pending} />
      {previous && changed.filter(key => key !== 'schemaVersion').map(key => <LineChanges key={key} label={fieldLabels[key]} oldText={reviewText(previous[key])} newText={reviewText(candidate.content[key])} />)}
    </>;
  }
  const previous = new Map(before?.kind === 'skill' ? before.files.map(file => [file.path, file.contentBase64]) : []);
  const current = new Map(candidate.files.map(file => [file.path, file.contentBase64]));
  const changes = [...new Set([...current.keys(), ...previous.keys()])].filter(path => previous.get(path) !== current.get(path));
  return <>{changes.map(path => {
    const label = (current.has(path) ? previous.has(path) ? '修改' : '新增' : '删除') + '：' + path;
    return before ? <LineChanges key={path} label={label} oldText={fileText(previous.get(path) ?? '')} newText={fileText(current.get(path) ?? '')} /> : <p key={path}>{label}</p>;
  })}</>;
}

function reviewText(value: ExpertDraftContent[keyof ExpertDraftContent]) {
  return value === undefined ? '' : typeof value === 'string' ? value : JSON.stringify(value, null, 2);
}

export function AuthoringConfirmationDetails({ proposal, pending = false }: { proposal: AuthoringProposal; pending?: boolean }) {
  const name = candidateName(proposal.candidate) || candidateName(proposal.before) || (proposal.candidate.kind === 'expert' ? '专家草稿' : '技能草稿');
  return <div className="authoring-confirmation">
    <dl className="confirmation-metadata"><dt>保存目标</dt><dd><strong>{name}</strong>{proposal.targetId && <small className="authoring-target-id">{proposal.targetId}</small>}</dd>
      <dt>当前基线</dt><dd>{proposal.baseline ? `草稿 ${proposal.baseline.draftRevision} · ${proposal.baseline.digest}` : '新建草稿'}</dd></dl>
    <CandidateChanges candidate={proposal.candidate} before={proposal.before} pending={pending} />
    {proposal.before && <details><summary>保存前的完整内容</summary><CandidateContents candidate={proposal.before} /></details>}
    <details><summary>查看完整候选</summary><CandidateContents candidate={proposal.candidate} /></details>
  </div>;
}
