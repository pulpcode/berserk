import { useState } from 'react';
import { ArrowLeft, Cpu, SlidersHorizontal } from 'lucide-react';
import type { ModelApi, ModelCatalog, ModelCompatibility, ModelPlatform, ModelPlatformUpdate } from '../contracts/index';
import { modelPlatformPresets } from '../contracts/model-presets';
import { ApiFailure, useApi } from './api';

type Draft = {
  name: string; provider: string; baseUrl: string; api: ModelApi;
  modelsPath: string; apiKey: string; enabled: boolean; compat: string;
};
const empty = (): Draft => ({
  name: '', provider: '', baseUrl: '', api: 'openai-completions',
  modelsPath: '', apiKey: '', enabled: true, compat: '{}',
});
const fromPlatform = (platform: ModelPlatform): Draft => ({
  ...empty(), ...platform, modelsPath: platform.modelsPath ?? '', apiKey: '',
  compat: JSON.stringify(platform.compat ?? {}, null, 2),
});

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

  function change(field: keyof Draft, value: string | boolean) {
    setDraft(previous => ({ ...previous, [field]: value }));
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
    if (dirty && !window.confirm('返回选择平台将放弃当前未保存的内容。是否继续？')) return;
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
      setReviewed(true);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '平台配置读取失败。');
    }
  }
  async function save() {
    if ((!platform && !presetId) || saving || (conflict && !reviewed)) return;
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
      ...(draft.apiKey.trim() ? { apiKey: draft.apiKey.trim() } : {}),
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
      <p className="resource-help">选择预设平台会自动填入接口地址与协议，只需填写 API Key 即可使用；也可选择自定义配置接入其他兼容端点。</p>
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
          <p>手动填写任意 HTTPS 接口地址、协议类型和可选的模型目录路径。</p>
        </button>
      </div>
      <div className="settings-form-footer">
        <span />
        <button type="button" className="text-action" onClick={cancel}>取消</button>
      </div>
    </div>;
  }

  return <form className="model-settings-form" onSubmit={event => { event.preventDefault(); void save(); }}>
    <fieldset disabled={saving}>
      {!platform && <button type="button" className="text-action model-pane-back" onClick={backToPresets}>
        <ArrowLeft size={14} aria-hidden="true" />更换平台类型
      </button>}
      {selectedPreset && <div className="platform-preset-summary">
        <div><strong>{selectedPreset.name}</strong><span className="model-protocol-pill">{selectedPreset.api === 'anthropic-messages' ? 'Anthropic Messages' : 'OpenAI Chat Completions'}</span></div>
        <code>{draft.baseUrl}</code>
      </div>}
      <div className="settings-field">
        <label htmlFor="platform-name">平台名称</label>
        <input id="platform-name" required maxLength={100} value={draft.name} onChange={event => change('name', event.target.value)} placeholder="例如：DeepSeek 官方" />
      </div>
      <div className="settings-field">
        <label htmlFor="platform-key">API Key</label>
        <input id="platform-key" type="password" value={draft.apiKey} onChange={event => change('apiKey', event.target.value)} maxLength={4096} autoComplete="new-password" spellCheck={false} aria-invalid={Boolean(keyError)} aria-describedby={keyError ? 'platform-key-error' : 'platform-key-status'} placeholder={platform?.configured ? '留空保留当前密钥' : '输入平台提供的密钥'} />
        <p id="platform-key-status">{platform?.configured ? '已保存。填写新值可更新密钥。' : '未配置。可先保存平台，稍后填写密钥。'}</p>
        {keyError && <p id="platform-key-error" className="resource-error" role="alert">{keyError}</p>}
      </div>
      {(platform || isCustomCreate) && <>
        <div className="settings-field">
          <label htmlFor="platform-url">API 地址</label>
          <input id="platform-url" type="url" required maxLength={2048} value={draft.baseUrl} onChange={event => change('baseUrl', event.target.value)} autoComplete="off" spellCheck={false} placeholder="https://api.example.com/v1" />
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
      </>}
      <label className="model-check"><input type="checkbox" checked={draft.enabled} onChange={event => change('enabled', event.target.checked)} />启用平台</label>
      <details className="model-advanced" open={isCustomCreate ? undefined : false}>
        <summary>高级连接设置</summary>
        {selectedPreset && <>
          <div className="settings-field">
            <label htmlFor="platform-url">API 地址</label>
            <input id="platform-url" type="url" required maxLength={2048} value={draft.baseUrl} onChange={event => change('baseUrl', event.target.value)} autoComplete="off" spellCheck={false} />
          </div>
          <div className="settings-field-grid">
            <div className="settings-field">
              <label htmlFor="platform-provider">服务商标识</label>
              <input id="platform-provider" required maxLength={80} value={draft.provider} onChange={event => change('provider', event.target.value)} autoComplete="off" spellCheck={false} />
            </div>
            <div className="settings-field">
              <label htmlFor="platform-api">API 协议</label>
              <select id="platform-api" value={draft.api} onChange={event => change('api', event.target.value)}>
                <option value="openai-completions">OpenAI Chat Completions</option>
                <option value="anthropic-messages">Anthropic Messages</option>
              </select>
            </div>
          </div>
        </>}
        <div className="settings-field">
          <label htmlFor="platform-models-path">模型目录路径</label>
          <input id="platform-models-path" value={draft.modelsPath} onChange={event => change('modelsPath', event.target.value)} maxLength={301} placeholder="例如 /v1/models" spellCheck={false} />
          <p>仅填写平台已确认支持的同站点目录路径。配置后支持「获取模型」和「测试连接」。</p>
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
      {reviewed && <p role="status">最新平台：{latest ? `${latest.name} · ${latest.baseUrl}` : '当前尚无对应平台'}。再次保存将使用最新版本。</p>}
    </div>}
    <div className="settings-form-footer">
      <button type="button" className="text-action" disabled={saving} onClick={cancel}>取消</button>
      <button type="submit" className="primary-action" disabled={(!platform && !presetId) || saving || (conflict && !reviewed)}>{saving ? '保存中…' : '保存连接'}</button>
    </div>
  </form>;
}
