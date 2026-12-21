import { BrowserInstall } from './BrowserInstall';
import { useId, useState } from 'react';
import { ListChecks, Monitor, Moon, Puzzle, LogOut, Sun, UserRound, SlidersHorizontal } from 'lucide-react';
import { useThemePreference, type ThemePreference } from './theme';
import { isBusinessIdentity, type AccountIdentity } from '../contracts/access';
import { productVersionLabel } from '../product-version';
import { Panel } from './Resources';
import { ExpertDefaultPreferences } from './ExpertDefaults';
import { ModelDefaultPreferences } from './ModelDefaultPreferences';
import { LoadingIndicator } from './LoadingIndicator';
import { useApi } from './api';
import { informationError, useInformationQuery } from './information-ui';
import type { BackgroundQueueStatus } from '../contracts/background';
import type { ModelChoices } from '../contracts/index';
import type { ModelPreferenceControl } from './useModelPreference';

const queuePath = '/api/information/queue';

function BackgroundQueueSettings() {
  const { api } = useApi();
  const queue = useInformationQuery<BackgroundQueueStatus | null>(queuePath, true);
  const [saved, setSaved] = useState<BackgroundQueueStatus>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const status = queue.data && saved && saved.revision > queue.data.revision ? saved : queue.data;

  async function changeQueue() {
    if (!status || busy) return;
    setBusy(true);
    setError('');
    try {
      setSaved(await api<BackgroundQueueStatus>(queuePath, { enabled: !status.enabled, revision: status.revision }, 'PUT'));
    } catch (reason) { setError(informationError(reason)); }
    finally { queue.refresh(); setBusy(false); }
  }

  return <section className="settings-content" aria-labelledby="background-queue-title">
    <div className="settings-heading"><h3 id="background-queue-title">后台作业</h3><p>暂停后，全实例停止领取新作业，正在运行的作业继续执行。</p></div>
    <div className="settings-card">
      {status && <div className="information-controls settings-queue-row">
        <span role="status">后台作业领取{status.enabled ? '已启用' : '已暂停'}</span>
        <button type="button" disabled={busy || !!queue.error} onClick={() => void changeQueue()}>{status.enabled ? '暂停领取后台作业' : '恢复领取后台作业'}</button>
      </div>}
      {status?.blockedReason && <p className="information-queue-notice" role="status">{status.blockedReason}</p>}
      {status === null && <p className="resource-help">当前服务未配置后台作业。</p>}
      {status === undefined && !queue.error && <LoadingIndicator label="正在读取队列状态…" />}
      {(queue.error || error) && <p className="resource-error" role="alert">{queue.error || error}</p>}
    </div>
  </section>;
}

export function SettingsPanel({ identity, logout, logoutError, close, suggestions, workActivity, models, modelPreference }: {
  workActivity?: { enabled: boolean; change: (enabled: boolean) => void };
  suggestions?: { enabled: boolean; change: (enabled: boolean) => void };
  models?: ModelChoices; modelPreference?: ModelPreferenceControl;
  identity?: AccountIdentity; logout?: () => void; logoutError?: string; close: () => void;
}) {
  const administrator = identity?.role === 'administrator';
  const [section, setSection] = useState<'account' | 'preferences' | 'browser' | 'background'>(identity ? 'account' : 'preferences');
  const suggestionToggleId = useId();
  const workActivityToggleId = useId();
  const theme = useThemePreference();
  const themeOptions: { value: ThemePreference; label: string; icon: typeof Monitor }[] = [
    { value: 'system', label: '跟随系统', icon: Monitor },
    { value: 'light', label: '浅色', icon: Sun },
    { value: 'dark', label: '深色', icon: Moon },
  ];
  const hasPreferences = true;
  const hasAssistToggles = Boolean(suggestions || workActivity);
  return <Panel title="设置" className="settings-panel" close={close}>
    <div className="settings-layout">
      <nav className="settings-nav" aria-label="设置分类">
        {identity && <button type="button" aria-current={section === 'account' ? 'page' : undefined} onClick={() => setSection('account')}><UserRound size={17} aria-hidden="true" />账户</button>}
        {hasPreferences && <button type="button" aria-current={section === 'preferences' ? 'page' : undefined} onClick={() => setSection('preferences')}><SlidersHorizontal size={17} aria-hidden="true" />个人偏好</button>}
        {identity && ['http:', 'https:'].includes(location.protocol) && parent===window && <button type="button" aria-current={section==='browser'?'page':undefined} onClick={()=>setSection('browser')}><Puzzle size={17} aria-hidden="true"/>浏览器扩展</button>}
        {administrator && <button type="button" aria-current={section === 'background' ? 'page' : undefined} onClick={() => setSection('background')}><ListChecks size={17} aria-hidden="true" />后台作业</button>}
        <small className="settings-product-version">{productVersionLabel}</small>
      </nav>
      {section==='browser' && <BrowserInstall/>}
      {administrator && section === 'background' && <BackgroundQueueSettings />}
      {section === 'preferences' && <section className="settings-content settings-preferences-content">
        <div className="settings-group">
          <div className="settings-group-label">外观</div>
          <div className="settings-card settings-toggle-group">
            <div className="settings-toggle-row settings-theme-row">
              <div className="settings-toggle-copy">
                <label id="theme-preference-label">界面外观</label>
                <p>默认跟随系统自动切换浅色或深色，也可手动固定当前浏览器的显示外观。</p>
              </div>
              <div className="theme-segmented" role="radiogroup" aria-labelledby="theme-preference-label">
                {themeOptions.map(option => {
                  const Icon = option.icon;
                  const checked = theme.preference === option.value;
                  return <button key={option.value} type="button" role="radio" aria-checked={checked} onClick={() => theme.setPreference(option.value)}>
                    <Icon size={14} aria-hidden="true" /><span>{option.label}</span>
                  </button>;
                })}
              </div>
            </div>
          </div>
        </div>
        {modelPreference && <div className="settings-group">
          <div className="settings-group-label">模型与默认配置</div>
          <ModelDefaultPreferences models={models} control={modelPreference} />
        </div>}
        {hasAssistToggles && <div className="settings-group">
          <div className="settings-group-label">智能辅助</div>
          <div className="settings-card settings-toggle-group">
            {suggestions && <div className="prompt-suggestion-preference settings-toggle-row">
              <div className="settings-toggle-copy">
                <label htmlFor={suggestionToggleId}>显示下一步输入建议</label>
                <p>回复结束后，在空输入框中提供建议，按 Tab 采纳后自行发送。会产生额外模型用量；开关仅保留在本次登录的当前标签页。</p>
              </div>
              <input id={suggestionToggleId} type="checkbox" className="apple-toggle" checked={suggestions.enabled} onChange={event => suggestions.change(event.target.checked)} />
            </div>}
            {workActivity && <div className="prompt-suggestion-preference settings-toggle-row">
              <div className="settings-toggle-copy">
                <label htmlFor={workActivityToggleId}>识别本对话工作</label>
                <p>打开工作面板后，根据最近对话识别正在处理的工作。会产生额外模型用量；识别结果仅保留在当前标签页内存中。</p>
              </div>
              <input id={workActivityToggleId} type="checkbox" className="apple-toggle" checked={workActivity.enabled} onChange={event => workActivity.change(event.target.checked)} />
            </div>}
          </div>
        </div>}
        {identity && identity.canCollaborate !== false && <div className="settings-group">
          <div className="settings-group-label">协作助手</div>
          <ExpertDefaultPreferences />
        </div>}
      </section>}
      {identity && section === 'account' && <section className="settings-content account-settings-content" aria-labelledby="account-settings-title">
        <div className="settings-heading"><h3 id="account-settings-title">账户</h3><p>当前登录的账户信息。</p></div>
        <div className="settings-card settings-account-card">
          <dl className="settings-account-details">
            <div><dt>显示名称</dt><dd>{identity.displayName}</dd></div>
            <div><dt>用户名</dt><dd>{identity.username}</dd></div>
            <div><dt>席位</dt><dd>{isBusinessIdentity(identity) ? identity.seatName : '管理员席'}</dd></div>
          </dl>
        </div>
        {logoutError && <p className="resource-error" role="alert">{logoutError}</p>}
        {logout && <div className="settings-account-actions"><button type="button" className="danger-action settings-logout" onClick={logout}><LogOut size={16} aria-hidden="true" />退出登录</button></div>}
      </section>}
    </div>
  </Panel>;
}
