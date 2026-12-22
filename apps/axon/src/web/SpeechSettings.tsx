import { useState } from 'react';
import { Activity, CheckCircle2, CircleAlert, Mic, Pencil, Plus, Trash2, X } from 'lucide-react';
import type {
  SpeechAuthMode,
  SpeechConnectionTestResult,
  SpeechProtocol,
  SpeechSettingsUpdate,
  SpeechSettingsView,
} from '../contracts/speech';
import { ApiFailure, useApi } from './api';

type StatusTone = 'ready' | 'warn' | 'muted';

export function speechNavMeta(settings: SpeechSettingsView): {
  dot: 'ready' | 'warn' | 'muted';
  primaryText: string;
  secondaryText?: string;
} {
  if (settings.error) return { dot: 'warn', primaryText: '配置异常' };
  if (!settings.configured) return { dot: 'muted', primaryText: '未配置' };
  if (settings.available) return { dot: 'ready', primaryText: settings.model, secondaryText: '可用' };
  if (!settings.enabled) return { dot: 'muted', primaryText: settings.model, secondaryText: '已停用' };
  if (settings.authMode === 'apiKey' && !settings.hasApiKey) return { dot: 'warn', primaryText: settings.model, secondaryText: '缺 Key' };
  return { dot: 'muted', primaryText: settings.model, secondaryText: '暂不可用' };
}

function speechStatus(settings: SpeechSettingsView): { text: string; tone: StatusTone } {
  if (settings.error) return { text: '配置异常', tone: 'warn' };
  if (!settings.configured) return { text: '未配置', tone: 'muted' };
  if (settings.available) return { text: '可用', tone: 'ready' };
  if (!settings.enabled) return { text: '已停用', tone: 'muted' };
  if (settings.authMode === 'apiKey' && !settings.hasApiKey) return { text: '缺 API Key', tone: 'warn' };
  return { text: '暂不可用', tone: 'muted' };
}

function parseEndpoint(value: string) {
  try { return new URL(value.trim()); } catch { return undefined; }
}

function defaultPathHint(baseUrl: string): string {
  const endpoint = parseEndpoint(baseUrl);
  if (!endpoint) return '/v1/audio/transcriptions';
  const basePath = endpoint.pathname.replace(/\/+$/, '');
  return !basePath || basePath === '/' ? '/v1/audio/transcriptions' : `${basePath}/audio/transcriptions`;
}

type Draft = {
  protocol: SpeechProtocol;
  enabled: boolean;
  baseUrl: string;
  transcriptionPath: string;
  model: string;
  authMode: SpeechAuthMode;
  httpConfirmed: boolean;
  apiKey: string;
  language: string;
  prompt: string;
};

function toDraft(settings: SpeechSettingsView): Draft {
  return {
    protocol: settings.protocol ?? 'openai-audio',
    enabled: settings.configured ? settings.enabled : true,
    baseUrl: settings.baseUrl ?? '',
    transcriptionPath: settings.transcriptionPath ?? '',
    model: settings.model ?? '',
    authMode: settings.configured ? settings.authMode : 'none',
    httpConfirmed: Boolean(settings.httpConfirmed),
    apiKey: '',
    language: settings.language ?? '',
    prompt: settings.prompt ?? '',
  };
}

function destinationChanged(before: Pick<SpeechSettingsView, 'protocol' | 'baseUrl' | 'transcriptionPath'>, after: Draft) {
  const normalize = (url: string) => (parseEndpoint(url)?.href ?? url.trim()).replace(/\/+$/, '');
  return normalize(before.baseUrl) !== normalize(after.baseUrl)
    || before.protocol !== after.protocol
    || (before.transcriptionPath ?? '').trim() !== after.transcriptionPath.trim();
}

export function SpeechDetailPane({
  settings,
  busy,
  testing,
  testResult,
  onClearTest,
  onTest,
  onToggleEnabled,
  onEdit,
  onClear,
}: {
  settings: SpeechSettingsView;
  busy: boolean;
  testing: boolean;
  testResult?: SpeechConnectionTestResult;
  onClearTest: () => void;
  onTest: () => void;
  onToggleEnabled: () => void;
  onEdit: () => void;
  onClear: () => void;
}) {
  if (!settings.configured) {
    return (
      <section className="model-empty-card speech-empty-pane" aria-label="语音识别模型">
        <div className="speech-empty-icon" aria-hidden="true">
          <Mic size={20} />
        </div>
        <h2>{settings.error ? '语音识别配置异常' : '尚未配置语音识别'}</h2>
        <p className={settings.error ? 'resource-error' : undefined} role={settings.error ? 'alert' : undefined}>
          {settings.error || '接入 OpenAI 兼容语音识别服务（如本地 oMLX 或私有化 vLLM）。'}
        </p>
        <button type="button" className="primary-action" disabled={busy} onClick={onEdit}>
          <Plus size={16} aria-hidden="true" />
          配置语音识别
        </button>
      </section>
    );
  }

  const status = speechStatus(settings);
  const canTest = settings.authMode === 'none' || settings.hasApiKey;
  const showMissingKey = settings.authMode === 'apiKey' && !settings.hasApiKey;
  const resolvedPath = settings.transcriptionPath || defaultPathHint(settings.baseUrl);
  const hasOptionalDetails = Boolean(settings.transcriptionPath || settings.language || settings.prompt);

  return (
    <section className="model-platform-card" aria-label="语音识别模型">
      <div className="model-platform-card-head">
        <div className="model-platform-card-title">
          <h2>语音识别（ASR）</h2>
          <span className="model-protocol-pill">OpenAI 兼容</span>
          <button
            type="button"
            role="switch"
            aria-checked={settings.enabled}
            aria-label="启用或停用语音识别"
            className={`model-toggle${settings.enabled ? ' is-on' : ''}`}
            disabled={busy}
            onClick={onToggleEnabled}
          >
            <span className="model-toggle-track" aria-hidden="true"><span className="model-toggle-thumb" /></span>
            <span>{settings.enabled ? '已启用' : '已停用'}</span>
          </button>
          {showMissingKey && <span className={`model-status model-status-${status.tone}`}>{status.text}</span>}
        </div>

        <div className="model-pane-actions">
          <button
            type="button"
            className="text-action model-inline-btn"
            disabled={busy || testing || !canTest}
            title={!canTest ? '请先保存 API Key 后测试连接' : '发送 0.5 秒静音 WAV 实测转写端点'}
            onClick={onTest}
          >
            <Activity size={14} aria-hidden="true" />
            {testing ? '测试中…' : '测试连接'}
          </button>
          <button type="button" className="text-action model-inline-btn" disabled={busy} onClick={onEdit}>
            <Pencil size={14} aria-hidden="true" />
            编辑
          </button>
          <span className="model-action-sep" aria-hidden="true" />
          <button type="button" className="text-action danger-action model-inline-btn" disabled={busy} onClick={onClear}>
            <Trash2 size={14} aria-hidden="true" />
            清除配置
          </button>
        </div>
      </div>

      <dl className="model-facts-inline speech-facts-grid">
        <div>
          <dt>服务地址</dt>
          <dd><code>{settings.baseUrl}</code></dd>
        </div>
        <div>
          <dt>模型 ID</dt>
          <dd><code>{settings.model}</code></dd>
        </div>
        {settings.authMode === 'none'
          ? <div><dt>认证方式</dt><dd className="model-fact-ok">无需认证</dd></div>
          : <div><dt>API Key</dt><dd className={settings.hasApiKey ? 'model-fact-ok' : 'model-fact-warn'}>{settings.hasApiKey ? '已保存' : '未配置'}</dd></div>}
      </dl>

      {hasOptionalDetails && (
        <dl className="model-facts-inline speech-facts-grid speech-facts-optional">
          {settings.transcriptionPath && (
            <div>
              <dt>转写路径</dt>
              <dd><code>{resolvedPath}</code></dd>
            </div>
          )}
          {settings.language && (
            <div>
              <dt>默认语言</dt>
              <dd><code>{settings.language}</code></dd>
            </div>
          )}
          {settings.prompt && (
            <div>
              <dt>识别提示词</dt>
              <dd>{settings.prompt}</dd>
            </div>
          )}
        </dl>
      )}

      {testResult && (
        <div className={`model-test-result ${testResult.ok ? 'is-ok' : 'is-fail'}`} role="status">
          {testResult.ok ? <CheckCircle2 size={15} aria-hidden="true" /> : <CircleAlert size={15} aria-hidden="true" />}
          <span>
            {testResult.message}
            {testResult.resolvedPath && !testResult.message.includes(testResult.resolvedPath) && <code> {testResult.resolvedPath}</code>}
            （{testResult.latencyMs}ms）
          </span>
          <button type="button" className="icon-button model-banner-close" aria-label="关闭语音测试结果" onClick={onClearTest}>
            <X size={14} aria-hidden="true" />
          </button>
        </div>
      )}
    </section>
  );
}

export function SpeechSettingsForm({
  settings,
  saved,
  cleared,
  edited,
  busy,
  cancel,
}: {
  settings: SpeechSettingsView;
  saved: (next: SpeechSettingsView) => Promise<void>;
  cleared: (next: SpeechSettingsView) => Promise<void>;
  edited: (value: boolean) => void;
  busy: (value: boolean) => void;
  cancel: () => void;
}) {
  const { api } = useApi();
  const [draft, setDraft] = useState<Draft>(() => toDraft(settings));
  const [version, setVersion] = useState(settings.version);
  const [latest, setLatest] = useState<SpeechSettingsView>(settings);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [keyError, setKeyError] = useState('');
  const [conflict, setConflict] = useState(false);
  const [reviewed, setReviewed] = useState(false);

  const current = latest;
  const hasKey = current.configured && current.hasApiKey && current.authMode !== 'none';
  const destChanged = current.configured && destinationChanged(current, draft);
  const authChanged = current.configured && current.authMode !== draft.authMode;
  const needsNewKey = draft.authMode === 'apiKey' && hasKey && (destChanged || authChanged);
  const endpoint = parseEndpoint(draft.baseUrl);
  const isHttp = endpoint?.protocol === 'http:';
  const isLoopback = /^(?:localhost\.?|127\.\d+\.\d+\.\d+|\[::1\])$/.test(endpoint?.hostname ?? '');
  const hasOptionalValues = Boolean(draft.transcriptionPath.trim() || draft.language.trim() || draft.prompt.trim());
  const saveDisabled = saving || (conflict && !reviewed) || (isHttp && !draft.httpConfirmed);

  function change(field: keyof Draft, value: string | boolean) {
    setDraft(previous => {
      const next = { ...previous, [field]: value };
      const targetModified = destinationChanged(previous, next) || previous.authMode !== next.authMode;
      if (targetModified) next.httpConfirmed = false;
      if (next.authMode === 'none') next.apiKey = '';
      return next;
    });
    edited(true);
    setKeyError('');
    setError('');
  }

  async function readLatest() {
    try {
      const fresh = await api<SpeechSettingsView>('/api/settings/speech');
      setLatest(fresh);
      setVersion(fresh.version);
      setDraft(previous => ({ ...previous, httpConfirmed: false }));
      setReviewed(true);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '读取最新语音识别配置失败。');
    }
  }

  async function submit() {
    if (saveDisabled) return;
    const payload: SpeechSettingsUpdate = {
      expectedVersion: version,
      protocol: draft.protocol,
      enabled: draft.enabled,
      baseUrl: draft.baseUrl.trim(),
      model: draft.model.trim(),
      authMode: draft.authMode,
      ...(draft.transcriptionPath.trim() ? { transcriptionPath: draft.transcriptionPath.trim() } : {}),
      ...(isHttp ? { httpConfirmed: draft.httpConfirmed } : {}),
      ...(draft.authMode === 'apiKey' && draft.apiKey.trim() ? { apiKey: draft.apiKey.trim() } : {}),
      ...(draft.language.trim() ? { language: draft.language.trim() } : {}),
      ...(draft.prompt.trim() ? { prompt: draft.prompt.trim() } : {}),
    };
    setSaving(true);
    busy(true);
    setError('');
    setKeyError('');
    try {
      const result = await api<SpeechSettingsView>('/api/settings/speech', payload, 'PUT');
      setLatest(result);
      setVersion(result.version);
      setDraft(toDraft(result));
      edited(false);
      await saved(result);
    } catch (reason) {
      if (!(reason instanceof ApiFailure) || ['SPEECH_SETTINGS_CONFLICT', 'SPEECH_SETTINGS_SAVE_FAILED'].includes(reason.code)) {
        setConflict(true);
        setReviewed(false);
      }
      if (reason instanceof ApiFailure && ['SPEECH_API_KEY_REQUIRED', 'SPEECH_API_KEY_INVALID'].includes(reason.code)) {
        setKeyError(reason.message);
      } else {
        setError(reason instanceof Error ? reason.message : '保存结果未确认，请查看最新配置。');
      }
    } finally {
      setSaving(false);
      busy(false);
    }
  }

  async function clearConfig() {
    if (saving || !window.confirm('确认清除语音识别配置？已保存的密钥将同步删除。')) return;
    setSaving(true);
    busy(true);
    setError('');
    try {
      const result = await api<SpeechSettingsView>('/api/settings/speech', { expectedVersion: version }, 'DELETE');
      edited(false);
      await cleared(result);
    } catch (reason) {
      if (!(reason instanceof ApiFailure) || ['SPEECH_SETTINGS_CONFLICT', 'SPEECH_SETTINGS_SAVE_FAILED'].includes(reason.code)) {
        setConflict(true);
        setReviewed(false);
      }
      setError(reason instanceof Error ? reason.message : '清除语音识别配置失败，请重试。');
    } finally {
      setSaving(false);
      busy(false);
    }
  }

  return (
    <form className="model-settings-form" onSubmit={event => { event.preventDefault(); void submit(); }}>
      <fieldset disabled={saving}>
        {current.error && <p className="resource-error" role="alert">{current.error}</p>}
        <div className="settings-field">
          <label htmlFor="speech-protocol">接口协议</label>
          <select id="speech-protocol" value={draft.protocol} onChange={event => change('protocol', event.target.value as SpeechProtocol)}>
            <option value="openai-audio">OpenAI 兼容（POST /v1/audio/transcriptions）</option>
          </select>
          <p>适配本地 oMLX（如 Qwen3-ASR）、私有化 vLLM / Xinference / Faster-Whisper 及兼容网关。</p>
        </div>

        <div className="settings-field">
          <label htmlFor="speech-url">服务地址</label>
          <input
            id="speech-url"
            type="url"
            required
            maxLength={2048}
            value={draft.baseUrl}
            onChange={event => change('baseUrl', event.target.value)}
            autoComplete="off"
            spellCheck={false}
            placeholder="例如 http://127.0.0.1:8000/v1"
          />
          {isLoopback && (
            <p className="resource-help" role="status">
              localhost 指向 Axon 服务所在的环境。同一 Docker 网络可填语音服务名，访问宿主机请使用容器可达的宿主机地址。
            </p>
          )}
        </div>

        <div className="settings-field-grid">
          <div className="settings-field">
            <label htmlFor="speech-model">模型 ID</label>
            <input
              id="speech-model"
              required
              maxLength={200}
              value={draft.model}
              onChange={event => change('model', event.target.value)}
              autoComplete="off"
              spellCheck={false}
              placeholder="例如 Qwen3-ASR-1.7B-8bit"
            />
          </div>
          <div className="settings-field">
            <label htmlFor="speech-auth">认证方式</label>
            <select id="speech-auth" value={draft.authMode} onChange={event => change('authMode', event.target.value as SpeechAuthMode)}>
              <option value="none">无需认证</option>
              <option value="apiKey">API Key</option>
            </select>
            {draft.authMode === 'none' && hasKey && (
              <p className="model-form-callout model-field-callout" role="status">保存后将删除已保存的语音服务 API Key。</p>
            )}
          </div>
        </div>

        {draft.authMode === 'apiKey' && (
          <div className="settings-field">
            <label htmlFor="speech-key">API Key</label>
            <input
              id="speech-key"
              type="password"
              value={draft.apiKey}
              onChange={event => change('apiKey', event.target.value)}
              maxLength={4096}
              autoComplete="new-password"
              spellCheck={false}
              aria-invalid={Boolean(keyError)}
              aria-describedby={keyError ? 'speech-key-error' : 'speech-key-status'}
              placeholder={hasKey && !needsNewKey ? '留空保留当前密钥' : '输入语音服务 API Key'}
            />
            <p id="speech-key-status">{hasKey ? '已保存，仅服务端代理调用时使用。' : '保存密钥后语音输入即可生效。'}</p>
            {needsNewKey && !draft.apiKey.trim() && !keyError && (
              <p className="model-form-callout model-field-callout" role="status">
                服务地址、路径或认证方式已变更，保存时须重新填写对应的 API Key。
              </p>
            )}
            {keyError && <p id="speech-key-error" className="resource-error" role="alert">{keyError}</p>}
          </div>
        )}

        {isHttp && (
          <div className="model-form-callout">
            <div id="speech-http-risk">
              与语音服务之间的连接未加密，语音音频与转写文本可能被读取或篡改。{draft.authMode === 'apiKey' && 'API Key 也会通过此连接发送。'}
            </div>
            <label className="model-check">
              <input
                type="checkbox"
                required
                aria-describedby="speech-http-risk"
                checked={draft.httpConfirmed}
                onChange={event => change('httpConfirmed', event.target.checked)}
              />
              我已了解并接受此 HTTP 连接风险
            </label>
          </div>
        )}

        <label className="model-check">
          <input type="checkbox" checked={draft.enabled} onChange={event => change('enabled', event.target.checked)} />
          启用语音输入
        </label>

        <details className="model-advanced" open={hasOptionalValues}>
          <summary>路径与识别参数（选填）</summary>
          <div className="settings-field-grid">
            <div className="settings-field">
              <label htmlFor="speech-path">转写路径覆盖（可选）</label>
              <input
                id="speech-path"
                value={draft.transcriptionPath}
                onChange={event => change('transcriptionPath', event.target.value)}
                maxLength={301}
                placeholder={`默认 ${defaultPathHint(draft.baseUrl)}`}
                spellCheck={false}
              />
              <p>留空时按服务地址自动拼接 <code>{defaultPathHint(draft.baseUrl)}</code>。</p>
            </div>
            <div className="settings-field">
              <label htmlFor="speech-language">默认识别语言（可选）</label>
              <input
                id="speech-language"
                value={draft.language}
                onChange={event => change('language', event.target.value)}
                maxLength={32}
                placeholder="留空自动识别，例如 zh 或 en"
                spellCheck={false}
              />
              <p>留空不传 <code>language</code>，由模型自动判断中英文。</p>
            </div>
          </div>
          <div className="settings-field">
            <label htmlFor="speech-prompt">识别提示词 / 热词（可选）</label>
            <textarea
              id="speech-prompt"
              rows={3}
              maxLength={1000}
              value={draft.prompt}
              onChange={event => change('prompt', event.target.value)}
              placeholder="选填：常用辖区地名、队站番号、危化品或业务术语，将透传至 prompt 字段"
            />
          </div>
        </details>
      </fieldset>

      {error && <p className="resource-error" role="alert">{error}</p>}
      {conflict && (
        <div className="settings-review">
          <p>填写内容已保留。请读取最新语音识别配置核对后再保存。</p>
          <button type="button" className="text-action" disabled={saving} onClick={() => void readLatest()}>查看最新配置</button>
          {reviewed && (
            <p role="status">
              最新状态：{latest.configured ? `${latest.model} · ${latest.baseUrl} · ${latest.enabled ? '已启用' : '已停用'}` : '未配置'}。再次保存将使用最新版本。
            </p>
          )}
        </div>
      )}

      <div className="settings-form-footer">
        {(current.configured || current.error) && (
          <button type="button" className="text-action danger-action" disabled={saving} onClick={() => void clearConfig()}>
            <Trash2 size={14} aria-hidden="true" />
            清除配置
          </button>
        )}
        <div className="model-pane-actions">
          <button type="button" className="text-action" disabled={saving} onClick={cancel}>取消</button>
          <button type="submit" className="primary-action" disabled={saveDisabled}>{saving ? '保存中…' : '保存配置'}</button>
        </div>
      </div>
    </form>
  );
}
