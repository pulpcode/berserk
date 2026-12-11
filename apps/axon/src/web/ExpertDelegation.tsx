import type { CapabilityMode, ExpertSummary } from '../contracts/capabilities';
import type { CapabilityToolOption, ExpertDraftContent } from '../contracts/capability-management';

export function ExpertModeBadge({ modes = ['interactive'] }: { modes?: CapabilityMode[] }) {
  const label = modes.includes('delegated') ? modes.includes('interactive') ? '主/子通用' : '子专家' : '主专家';
  return <span className="expert-mode-badge">{label}</span>;
}

type DraftControls = { content: ExpertDraftContent; edit: (value: ExpertDraftContent) => void };

export function ExpertModeFields({ content, edit }: DraftControls) {
  const modes = content.modes ?? ['interactive'];
  return <fieldset><legend>运行模式</legend><div className="expert-mode-options">
    {(['interactive', 'delegated'] as const).map(mode => <label className="management-check" key={mode}>
      <input type="checkbox" checked={modes.includes(mode)} disabled={modes.length === 1 && modes.includes(mode)}
        onChange={event => edit({ ...content, modes: event.target.checked ? [...modes, mode] : modes.filter(item => item !== mode) })} />
      <span>{mode === 'interactive' ? '交互主专家' : '可委派子专家'}</span>
    </label>)}
  </div>{modes.includes('delegated') && <label className="expert-turn-limit">子专家最大轮数
    <input type="number" aria-label="子专家最大轮数" min={1} max={50} step={1} placeholder="使用系统默认值" value={content.maxTurns ?? ''}
      onChange={event => edit({ ...content, maxTurns: event.target.value === '' ? undefined : event.target.valueAsNumber })} />
    <small>可选，1 至 50 轮。</small>
  </label>}</fieldset>;
}

const tierNames = { 1: '基础只读', 2: '业务只读', 3: '隔离文件作业', 4: '委派禁区' } as const;

export function ToolTier({ tier, dual, id }: { tier?: CapabilityToolOption['subagentTier']; dual: boolean; id?: string }) {
  if (!tier) return null;
  const restriction = id === 'subagent' ? '单层委派时仅主专家可用' : dual ? '委派时自动裁剪' : '子专家不可用';
  return <small className={tier === 4 ? 'expert-tool-restricted' : undefined}>Tier {tier} · {tierNames[tier]}{tier === 4 && ` · ${restriction}`}</small>;
}

function revisionLabel(id: string) { return id.replace(/^rev-/, '').slice(0, 12); }

export function DelegationSummary({ content, candidates }: { content: ExpertDraftContent; candidates: ExpertSummary[] }) {
  const modes = content.modes ?? ['interactive'];
  return <div className="expert-delegation-summary">
    <ExpertModeBadge modes={modes} />
    {modes.includes('delegated') && <p>子专家最大轮数 · {content.maxTurns ?? '系统默认'}</p>}
    {modes.includes('interactive') && content.allowedTools.includes('subagent') && <>
      <p>{content.delegateExperts === undefined ? '默认内置角色' : content.delegateExperts.length ? '固定专家团成员' : '显式绑定空专家团'}</p>
      {!!content.delegateExperts?.length && <ul>{content.delegateExperts.map(ref => <li key={ref.expertId}>
        {candidates.find(expert => expert.expertId === ref.expertId)?.name ?? ref.expertId} · <span title={ref.revisionId}>{ref.revisionId ? revisionLabel(ref.revisionId) : '发布时固化'}</span>
      </li>)}</ul>}
    </>}
  </div>;
}

export function ExpertTeamFields({ content, edit, candidates, expertId }: DraftControls & { candidates: ExpertSummary[]; expertId: string }) {
  const members = content.delegateExperts;
  const canBind = (content.modes ?? ['interactive']).includes('interactive') && content.allowedTools.includes('subagent');
  if (!canBind && !members?.length) return null;
  const available = candidates.filter(option => option.expertId !== expertId);
  function remove(id: string) { edit({ ...content, delegateExperts: members?.filter(ref => ref.expertId !== id) }); }

  return <fieldset className="expert-team"><legend>可委派子专家（专家团成员）</legend>
    <label>专家团绑定方式<select value={members === undefined ? 'default' : 'fixed'}
      onChange={event => edit({ ...content, delegateExperts: event.target.value === 'fixed' ? [] : undefined })}>
      <option value="default">未配置（默认内置角色）</option><option value="fixed">固定专家团成员</option>
    </select></label>
    {members === undefined ? <p className="resource-help">仅委派席位获准的内置 analyst、reviewer。</p> : <>
      {!canBind && <p role="alert" className="resource-error">已绑定的成员需要交互主专家模式和专家委派工具。可恢复配置，或移除绑定。</p>}
      <p className="resource-help">{members.length ? `已绑定 ${members.length}/32 位，使用勾选时的修订。` : '已显式绑定空专家团，此专家无法委派任何成员。'}</p>
      {available.map(option => {
        const member = members.find(ref => ref.expertId === option.expertId);
        const revision = member?.revisionId ?? option.revisionId;
        const current = revision === option.revisionId;
        return <div className="expert-team-member" key={option.expertId}>
          <label className="management-check"><input type="checkbox" checked={!!member} disabled={!member && (!canBind || members.length >= 32)}
            onChange={event => event.target.checked ? edit({ ...content, delegateExperts: [...members, { expertId: option.expertId, revisionId: option.revisionId }] }) : remove(option.expertId)} />
            <span><strong>{option.name}</strong><small title={revision}>{member && !member.revisionId ? '发布时固化' : current ? `版本 ${option.releaseVersion}` : '已锁定历史版本'} · 修订 {revisionLabel(revision)}</small></span>
          </label>
          {member && !current && canBind && <button type="button" onClick={() => edit({ ...content, delegateExperts: members.map(ref => ref.expertId === option.expertId ? { expertId: ref.expertId, revisionId: option.revisionId } : ref) })}>改用版本 {option.releaseVersion}</button>}
        </div>;
      })}
      {members.filter(ref => !available.some(option => option.expertId === ref.expertId)).map(ref => <div key={ref.expertId} className="expert-team-member">
        <label className="management-check"><input type="checkbox" checked onChange={() => remove(ref.expertId)} />
          <span><strong>{ref.expertId}</strong><small title={ref.revisionId}>当前不在可选目录 · {ref.revisionId ? `已锁定修订 ${revisionLabel(ref.revisionId)}` : '待固定版本'}</small></span>
        </label></div>)}
    </>}
  </fieldset>;
}
