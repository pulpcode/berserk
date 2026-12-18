import { useState } from 'react';
import { Cpu, SlidersHorizontal } from 'lucide-react';
import type { ModelApi, ModelCatalog, ModelCompatibility, ModelPlatform, ModelPlatformUpdate } from '../contracts/index';
import { modelPlatformPresets } from '../contracts/model-presets';
import { ApiFailure, useApi } from './api';

type Draft = {
  name: string; provider: string; baseUrl: string; api: ModelApi;
  authMode: 'apiKey' | 'none'; httpConfirmed: boolean;
  modelsPath: string; apiKey: string; enabled: boolean; compat: string;
};
const empty = (): Draft => ({
  name: '', provider: '', baseUrl: '', api: 'openai-completions',
  authMode: 'apiKey', httpConfirmed: false,
  modelsPath: '', apiKey: '', enabled: true, compat: '{}',
});
const fromPlatform = (platform: ModelPlatform): Draft => ({
  ...empty(), ...platform, modelsPath: platform.modelsPath ?? '', apiKey: '',
  authMode: platform.authMode ?? 'apiKey', httpConfirmed: platform.httpConfirmed ?? false,
  compat: JSON.stringify(platform.compat ?? {}, null, 2),
});

function parseEndpoint(value: string) {
  try { return new URL(value.trim()); } catch { return undefined; }
}

function destinationChanged(before: Pick<Draft, 'api' | 'baseUrl' | 'provider'>, after: Draft) {
  const normalize = (url: string) => (parseEndpoint(url)?.href ?? url.trim()).replace(/\/+$/, '');
  return normalize(before.baseUrl) !== normalize(after.baseUrl)
    || before.provider.trim() !== after.provider.trim() || before.api !== after.api;
}

export function PlatformSettings({ platform, catalogVersion, saved, edited, busy, cancel }: {
  platform?: ModelPlatform;
  catalogVersion: string;
  saved: (platform: ModelPlatform, created: boolean) => Promise<void>;
  edited: (value: boolean) => void;
  busy: (value: boolean) => void;
  cancel: () => void;
}) {
  const { api } = useApi();
  const [presetId, setPresetId] = useState(platform ? 'existing' : '');
  const [draft, setDraft] = useState<Draft>(() => platform ? fromPlatform(platform) : empty());
  const [version, setVersion] = useState(catalogVersion);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [keyError, setKeyError] = useState('');
  const [conflict, setConflict] = useState(false);
  const [reviewed, setReviewed] = useState(false);
  const [latest, setLatest] = useState<ModelPlatform>();

  const selectedPreset = modelPlatformPresets.find(item => item.provider === presetId);
  const isCustomCreate = !platform && presetId === 'custom';
  const current = latest ?? platform;
  const hasKey = current?.configured && current.authMode !== 'none';
  const needsNewKey = hasKey && destinationChanged(current, draft);
  const endpoint = parseEndpoint(draft.baseUrl);
  const isHttp = endpoint?.protocol === 'http:';
  const isLoopback = /^(?:localhost\.?|127\.\d+\.\d+\.\d+|\[::1\])$/.test(endpoint?.hostname ?? '');
  const saveDisabled = (!platform && !presetId) || saving || (conflict && !reviewed) || (isHttp && !draft.httpConfirmed);

  function change(field: keyof Draft, value: string | boolean) {
    setDraft(previous => {
      const next = { ...previous, [field]: value };
      if (next.authMode !== previous.authMode || destinationChanged(previous, next)) next.httpConfirmed = false;
      if (next.authMode === 'none') next.apiKey = '';
      return next;
    });
    setDirty(true);
    edited(true);
    setKeyError('');
  }
  function choosePreset(id: string) {
    if (id === presetId || (dirty && !window.confirm('切换平台类型将放弃当前未保存的内容。是否继续？'))) return;
    const preset = modelPlatformPresets.find(item => item.provider === id);
    setDraft(preset
      ? {
        ...empty(),
        name: preset.name,
        provider: preset.provider,
        baseUrl: preset.baseUrl,
        api: preset.api,
        enabled: true,
        modelsPath: 'modelsPath' in preset ? preset.modelsPath : '',
      }
      : empty());
    setPresetId(id);
    setDirty(false);
    edited(false);
    setError('');
    setKeyError('');
  }
  function backToPresets() {
    if (dirty && !window.confirm('更换平台类型将放弃当前未保存的内容。是否继续？')) return;
    setPresetId('');
    setDraft(empty());
    setDirty(false);
    edited(false);
    setError('');
    setKeyError('');
  }
  async function readLatest() {
    try {
      const result = await api<ModelCatalog>('/api/settings/models');
      setVersion(result.version);
      setLatest(result.platforms?.find(item => item.id === platform?.id));
      setDraft(previous => ({ ...previous, httpConfirmed: false }));
      setReviewed(true);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '平台配置读取失败。');
    }
  }
  async function save() {
    if (saveDisabled) return;
    let compat: ModelCompatibility;
    try {
      const value: unknown = JSON.parse(draft.compat);
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error();
      compat = value as ModelCompatibility;
    } catch {
      setError('兼容参数须为 JSON 对象。');
      return;
    }
    const payload: ModelPlatformUpdate = {
      name: draft.name.trim(),
      provider: draft.provider.trim(),
      baseUrl: draft.baseUrl.trim(),
      api: draft.api,
      modelsPath: draft.modelsPath.trim(),
      enabled: draft.enabled,
      compat,
      expectedVersion: version,
      authMode: draft.authMode,
      ...(isHttp ? { httpConfirmed: draft.httpConfirmed } : {}),
      ...(draft.authMode === 'apiKey' && draft.apiKey.trim() ? { apiKey: draft.apiKey.trim() } : {}),
    };
    setSaving(true); busy(true); setError(''); setKeyError('');
    try {
      const result = await api<ModelPlatform>(
        platform ? `/api/settings/platforms/${encodeURIComponent(platform.id)}` : '/api/settings/platforms',
        payload,
        platform ? 'PUT' : 'POST',
      );
      setDraft(fromPlatform(result));
      setDirty(false);
      edited(false);
      await saved(result, !platform);
    } catch (reason) {
      if (!(reason instanceof ApiFailure) || ['MODEL_SETTINGS_CONFLICT', 'MODEL_SETTINGS_SAVE_FAILED'].includes(reason.code)) {
        setConflict(true);
        setReviewed(false);
      }
      if (reason instanceof ApiFailure && ['MODEL_API_KEY_REQUIRED', 'MODEL_API_KEY_INVALID'].includes(reason.code)) {
        setKeyError(reason.message);
      } else {
        setError(reason instanceof Error ? reason.message : '保存结果未确认，请查看最新配置。');
      }
    } finally {
      setSaving(false);
      busy(false);
    }
  }

  if (!platform && !presetId) {
    return <div className="platform-preset-step">
      <p className="resource-help">选择预设平台自动填入地址与协议，或选择自定义配置接入兼容端点。</p>
      <div className="platform-preset-grid" role="group" aria-label="平台预设">
        {modelPlatformPresets.map(preset => <button key={preset.provider} type="button" className="platform-preset-card" onClick={() => choosePreset(preset.provider)}>
          <div className="platform-preset-card-top">
            <Cpu size={16} aria-hidden="true" />
            <strong>{preset.name}</strong>
            <span className="model-protocol-pill">{preset.api === 'anthropic-messages' ? 'Anthropic' : 'OpenAI'}</span>
          </div>
          <p>{preset.description}</p>
          <code>{preset.baseUrl}</code>
        </button>)}
        <button type="button" className="platform-preset-card platform-preset-custom" onClick={() => choosePreset('custom')}>
          <div className="platform-preset-card-top">
            <SlidersHorizontal size={16} aria-hidden="true" />
            <strong>自定义配置</strong>
            <span className="model-protocol-pill">OpenAI / Anthropic</span>
          </div>
          <p>填写 HTTP 或 HTTPS 接口地址与协议，保存后可获取模型目录。</p>
        </button>
      </div>
    </div>;
  }

  const endpointFields = <>
    <div className="settings-field">
      <label htmlFor="platform-url">API 地址</label>
      <input id="platform-url" type="url" required maxLength={2048} value={draft.baseUrl} onChange={event => change('baseUrl', event.target.value)} autoComplete="off" spellCheck={false} placeholder="https://api.example.com/v1" />
      {isLoopback && <p className="resource-help" role="status">localhost 指向 Axon 服务所在的环境。同一 Docker 网络可填模型服务名，访问宿主机请使用容器可达的宿主机地址。</p>}
    </div>
    <div className="settings-field-grid">
      <div className="settings-field">
        <label htmlFor="platform-provider">服务商标识</label>
        <input id="platform-provider" required maxLength={80} value={draft.provider} onChange={event => change('provider', event.target.value)} autoComplete="off" spellCheck={false} placeholder="例如 deepseek" />
      </div>
      <div className="settings-field">
        <label htmlFor="platform-api">API 协议</label>
        <select id="platform-api" value={draft.api} onChange={event => change('api', event.target.value)}>
          <option value="openai-completions">OpenAI Chat Completions</option>
          <option value="anthropic-messages">Anthropic Messages</option>
        </select>
      </div>
    </div>
  </>;

  return <form className="model-settings-form" onSubmit={event => { event.preventDefault(); void save(); }}>
    <fieldset disabled={saving}>
      {!platform && (selectedPreset || isCustomCreate) && <div className="platform-preset-summary">
        <div className="platform-preset-summary-main">
          <div className="platform-preset-summary-title">
            <strong>{selectedPreset ? selectedPreset.name : '自定义配置'}</strong>
            <span className="model-protocol-pill">{draft.api === 'anthropic-messages' ? 'Anthropic Messages' : 'OpenAI Chat Completions'}</span>
          </div>
          {selectedPreset && <code>{draft.baseUrl}</code>}
        </div>
        <button type="button" className="text-action model-inline-btn" onClick={backToPresets}>更换预设</button>
      </div>}
      <div className="settings-field">
        <label htmlFor="platform-name">平台名称</label>
        <input id="platform-name" required maxLength={100} value={draft.name} onChange={event => change('name', event.target.value)} placeholder="例如：DeepSeek 官方" />
      </div>
      {!selectedPreset && endpointFields}
      <div className="settings-field-grid">
        <div className="settings-field">
          <label htmlFor="platform-auth">认证方式</label>
          <select id="platform-auth" value={draft.authMode} onChange={event => change('authMode', event.target.value)}>
            <option value="apiKey">API Key</option>
            <option value="none">无需认证</option>
          </select>
          {draft.authMode === 'none' && hasKey && <p className="model-form-callout model-field-callout" role="status">保存后将删除该平台已保存的 API Key。</p>}
        </div>
        {draft.authMode === 'apiKey' && <div className="settings-field">
          <label htmlFor="platform-key">API Key</label>
          <input id="platform-key" type="password" value={draft.apiKey} onChange={event => change('apiKey', event.target.value)} maxLength={4096} autoComplete="new-password" spellCheck={false} aria-invalid={Boolean(keyError)} aria-describedby={keyError ? 'platform-key-error' : 'platform-key-status'} placeholder={hasKey && !needsNewKey ? '留空保留当前密钥' : '输入平台提供的密钥'} />
          <p id="platform-key-status">{hasKey ? '已保存，请确保凭证符合服务商使用条款。' : '可稍后填写，请确保凭证符合服务商使用条款。'}</p>
          {needsNewKey && !draft.apiKey.trim() && !keyError && <p className="model-form-callout model-field-callout" role="status">接口地址、服务商标识或协议已变更，保存时须重新填写对应的 API Key。</p>}
          {keyError && <p id="platform-key-error" className="resource-error" role="alert">{keyError}</p>}
        </div>}
      </div>
      {isHttp && <div className="model-form-callout">
        <div id="platform-http-risk">与模型服务之间的连接未加密，对话内容和工具结果可能被读取或篡改。{draft.authMode === 'apiKey' && 'API Key 也会通过此连接发送。'}</div>
        <label className="model-check"><input type="checkbox" required aria-describedby="platform-http-risk" checked={draft.httpConfirmed} onChange={event => change('httpConfirmed', event.target.checked)} />我已了解并接受此 HTTP 连接风险</label>
      </div>}
      <label className="model-check"><input type="checkbox" checked={draft.enabled} onChange={event => change('enabled', event.target.checked)} />启用平台</label>
      <details className="model-advanced" open={false}>
        <summary>高级连接设置</summary>
        {selectedPreset && endpointFields}
        <div className="settings-field">
          <label htmlFor="platform-models-path">模型目录路径（可选）</label>
          <input id="platform-models-path" value={draft.modelsPath} onChange={event => change('modelsPath', event.target.value)} maxLength={301} placeholder="留空自动探测，例如 /v1/models" spellCheck={false} />
          <p>留空时将自动探测同源标准目录路径（如 <code>/v1/models</code>）；仅在平台使用特殊目录路径时填写。</p>
        </div>
        <div className="settings-field">
          <label htmlFor="platform-compat">平台默认兼容参数（JSON）</label>
          <textarea id="platform-compat" rows={5} value={draft.compat} onChange={event => change('compat', event.target.value)} spellCheck={false} />
          <p>仅填写该端点已经核实的协议差异；模型可覆盖对应字段。</p>
        </div>
      </details>
    </fieldset>
    {error && <p className="resource-error" role="alert">{error}</p>}
    {conflict && <div className="settings-review">
      <p>填写内容已保留。读取最新配置并核对后再保存。</p>
      <button type="button" className="text-action" disabled={saving} onClick={() => void readLatest()}>查看最新配置</button>
      {reviewed && <p role="status">最新平台：{latest ? `${latest.name} · ${latest.baseUrl} · ${latest.authMode === 'none' ? '无需认证' : 'API Key'}` : '当前尚无对应平台'}。再次保存将使用最新版本。</p>}
    </div>}
    <div className="settings-form-footer">
      <div className="model-pane-actions">
        <button type="button" className="text-action" disabled={saving} onClick={cancel}>取消</button>
        <button type="submit" className="primary-action" disabled={saveDisabled}>{saving ? '保存中…' : '保存连接'}</button>
      </div>
    </div>
  </form>;
}
