import { useEffect, useRef, useState } from 'react';
import type { ModelSettings as Settings, ModelSettingsUpdate, ModelCatalog, ModelProfile, ModelPlatform, ModelThinkingMode, ModelCompatibility } from '../contracts/index';
import { useApi, ApiFailure } from './api';
import {
  applyThinkingCapabilityMode,
  deriveThinkingCapability,
  openAiThinkingFormatOptions,
  readThinkingFormat,
  sanitizeCompatForApi,
  thinkingStrengthLevels,
  toggleThinkingStrength,
  writeThinkingFormat,
  type ThinkingCapabilityMode,
  type ThinkingStrengthLevel,
} from './model-thinking-form';

const parameterFields = ['contextWindow', 'maxOutputTokens', 'compactionReserveTokens', 'compactionKeepRecentTokens'] as const;
type ParameterField = typeof parameterFields[number];
export const DEFAULT_CONTEXT_WINDOW = 131072;
export const DEFAULT_MAX_OUTPUT_TOKENS = 8192;
export const contextPresets = [
  { label: '32K', value: 32768 },
  { label: '64K', value: 65536 },
  { label: '128K', value: 131072 },
  { label: '200K', value: 200000 },
  { label: '1M', value: 1000000 },
] as const;
export const outputPresets = [
  { label: '4K', value: 4096 },
  { label: '8K', value: 8192 },
  { label: '16K', value: 16384 },
  { label: '32K', value: 32768 },
  { label: '64K', value: 65536 },
] as const;

type Draft = {
  model: string; platformId: string; displayName: string; enabled: boolean;
  input: Array<'text' | 'image'>; thinkingLevels: ModelThinkingMode[]; defaultThinkingLevel: 'legacy' | ModelThinkingMode;
  thinkingLevelMap: string; compat: string; thinkingMode: 'legacy' | ModelThinkingMode;
} & Record<ParameterField, string>;

type SpecHint = { contextWindow: number; maxOutputTokens: number; source: 'preset' | 'pi' };

function toDraft(result: Settings, creating: boolean): Draft {
  return {
    platformId: result.platformId ?? '',
    displayName: result.displayName ?? '',
    enabled: result.enabled !== false,
    input: result.input ?? ['text'],
    thinkingLevels: result.thinkingLevels ?? [],
    defaultThinkingLevel: result.defaultThinkingLevel ?? 'legacy',
    thinkingLevelMap: JSON.stringify(result.thinkingLevelMap ?? {}, null, 2),
    compat: JSON.stringify(result.compat ?? {}, null, 2),
    model: result.model,
    thinkingMode: result.thinkingExplicit === false || result.thinkingMode === undefined ? 'legacy' : result.thinkingMode,
    contextWindow: result.contextWindow?.toString() ?? (creating ? String(DEFAULT_CONTEXT_WINDOW) : ''),
    maxOutputTokens: result.maxOutputTokens?.toString() ?? (creating ? String(DEFAULT_MAX_OUTPUT_TOKENS) : ''),
    compactionReserveTokens: result.compactionReserveTokens?.toString() ?? '',
    compactionKeepRecentTokens: result.compactionKeepRecentTokens?.toString() ?? '',
  };
}

function formatShortTokens(value: number) {
  if (value >= 1_000_000 && value % 1_000_000 === 0) return `${value / 1_000_000}M`;
  if (value >= 1024 && value % 1024 === 0) return `${value / 1024}K`;
  if (value >= 1000 && value % 1000 === 0) return `${value / 1000}K`;
  return String(value);
}

function emptySettings(version: string): Settings {
  return {
    provider: '', model: '', baseUrl: '', configured: false, source: 'local', version,
    contextWindow: null, maxOutputTokens: null, compactionReserveTokens: null, compactionKeepRecentTokens: null,
    contextSource: 'unknown', outputSource: 'unknown', contextReady: false,
  };
}

export function ModelSettings({ saved, profileId, creating, edited, busy, platforms, initialPlatformId, cancel, focusHint }: {
  saved: (profile: ModelProfile) => Promise<void>;
  profileId: string;
  creating: boolean;
  edited: (value: boolean) => void;
  busy: (value: boolean) => void;
  platforms: ModelPlatform[];
  initialPlatformId: string;
  cancel?: () => void;
  focusHint?: 'capacity' | 'enable';
}) {
  const { api } = useApi();
  const [settings, setSettings] = useState<Settings>();
  const [draft, setDraft] = useState<Draft>();
  const [latest, setLatest] = useState<Settings>();
  const [latestCatalog, setLatestCatalog] = useState<ModelCatalog>();
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [needsReview, setNeedsReview] = useState(false);
  const [reload, setReload] = useState(0);
  const [specResult, setSpecResult] = useState<{ key: string; spec: SpecHint }>();
  const [specApplied, setSpecApplied] = useState<'default' | 'pi' | 'preset' | 'manual'>(creating ? 'default' : 'manual');
  const pending = useRef(false);
  const changedParameters = useRef(new Set<ParameterField>(creating ? ['contextWindow', 'maxOutputTokens'] : []));
  const userTouchedCapacity = useRef(!creating);
  const capabilitiesEdited = useRef(false);
  const compatEdited = useRef(false);
  const modeEdited = useRef(false);
  const [identityEdited, setIdentityEdited] = useState(false);
  const contextInput = useRef<HTMLInputElement>(null);
  const enabledCheckbox = useRef<HTMLInputElement>(null);
  const focused = useRef(false);

  useEffect(() => {
    let current = true;
    // Always resolve the exact profile by ID so changing defaultModelId never misroutes edits for the legacy 'default' record.
    api<ModelCatalog>('/api/settings/models').then(catalog => {
      if (creating) {
        if (current) setLatestCatalog(catalog);
        if (!catalog.platforms?.some(item => item.id === initialPlatformId)) throw new Error('平台已不存在，请返回平台列表。');
        return { ...emptySettings(catalog.version), platformId: initialPlatformId, enabled: true };
      }
      const profile = catalog.models.find(model => model.id === profileId);
      if (!profile) throw new Error('该模型已不在可用列表中，请重新打开模型管理。');
      return profile;
    }).then(result => {
      if (!current) return;
      setSettings(previous => previous || result);
      setDraft(previous => previous || toDraft(result, creating));
      setLatest(result);
      setError('');
    }).catch((reason: unknown) => {
      if (current) setError(reason instanceof Error ? reason.message : '模型配置读取失败，请重试。');
    }).finally(() => {
      if (current) setLoading(false);
    });
    return () => { current = false; };
  }, [api, reload, profileId, creating, initialPlatformId]);

  useEffect(() => {
    if (!draft || !focusHint || focused.current) return;
    focused.current = true;
    if (focusHint === 'capacity') contextInput.current?.focus();
    else if (focusHint === 'enable') enabledCheckbox.current?.focus();
  }, [draft, focusHint]);

  // Look up Pi built-in model spec suggestions on model ID changes (non-intrusive; never overwrites manual capacity edits).
  const lookupPlatformId = draft?.platformId ?? '';
  const lookupModelId = draft?.model.trim() ?? '';
  const lookupKey = lookupPlatformId && lookupModelId ? `${lookupPlatformId}:${lookupModelId}` : '';
  const specHint = lookupKey && specResult?.key === lookupKey ? specResult.spec : undefined;
  useEffect(() => {
    if (!lookupKey) return;
    let active = true;
    const timer = window.setTimeout(() => {
      void api<{ spec: SpecHint | null }>(
        `/api/settings/platforms/${encodeURIComponent(lookupPlatformId)}/model-spec?model=${encodeURIComponent(lookupModelId)}`,
      ).then(({ spec }) => {
        if (!active) return;
        setSpecResult(spec ? { key: lookupKey, spec } : undefined);
        if (spec && creating && !userTouchedCapacity.current) {
          changedParameters.current.add('contextWindow');
          changedParameters.current.add('maxOutputTokens');
          setSpecApplied(spec.source);
          setDraft(previous => previous && {
            ...previous,
            contextWindow: String(spec.contextWindow),
            maxOutputTokens: String(spec.maxOutputTokens),
          });
        }
      }).catch(() => {
        if (active) setSpecResult(undefined);
      });
    }, 220);
    return () => { active = false; window.clearTimeout(timer); };
  }, [api, lookupKey, lookupPlatformId, lookupModelId, creating]);

  function loadLatest() {
    if (pending.current) return;
    setLoading(true); setLatest(undefined); setLatestCatalog(undefined); setReload(value => value + 1);
  }
  function applySpecHint(spec: SpecHint) {
    userTouchedCapacity.current = true;
    changedParameters.current.add('contextWindow');
    changedParameters.current.add('maxOutputTokens');
    setSpecApplied(spec.source);
    edited(true);
    setDraft(previous => previous && {
      ...previous,
      contextWindow: String(spec.contextWindow),
      maxOutputTokens: String(spec.maxOutputTokens),
    });
  }
  function edit(field: keyof Draft, value: Draft[keyof Draft]) {
    edited(true);
    if (['thinkingLevels', 'thinkingLevelMap', 'defaultThinkingLevel'].includes(field)) capabilitiesEdited.current = true;
    if (field === 'compat') compatEdited.current = true;
    if (field === 'thinkingMode') modeEdited.current = true;
    if (parameterFields.includes(field as ParameterField)) {
      changedParameters.current.add(field as ParameterField);
      if (field === 'contextWindow' || field === 'maxOutputTokens') {
        userTouchedCapacity.current = true;
        setSpecApplied('manual');
      }
    }
    const identity = field === 'model' || field === 'platformId';
    if (identity) {
      setIdentityEdited(true);
      if (draft) {
        for (const param of parameterFields) {
          if (draft[param].trim()) changedParameters.current.add(param);
        }
      }
    }
    const nextPlatform = field === 'platformId' ? platforms.find(item => item.id === value) : undefined;
    setDraft(previous => {
      if (!previous) return previous;
      let nextCompat = previous.compat;
      if (nextPlatform) {
        const sanitized = sanitizeCompatForApi(previous.compat, nextPlatform.api);
        if (sanitized.changed) {
          nextCompat = sanitized.compat;
          compatEdited.current = true;
        }
      }
      return {
        ...previous,
        compat: nextCompat,
        [field]: value,
      };
    });
  }
  function setThinkingCapability(nextMode: ThinkingCapabilityMode) {
    if (!draft) return;
    const updated = applyThinkingCapabilityMode(draft, nextMode);
    capabilitiesEdited.current = true;
    if (updated.thinkingMode !== draft.thinkingMode) modeEdited.current = true;
    edited(true);
    setDraft(previous => previous && { ...previous, ...updated });
  }
  function setThinkingStrength(level: ThinkingStrengthLevel, checked: boolean) {
    if (!draft) return;
    const currentMode = deriveThinkingCapability(draft.thinkingLevels, draft.thinkingLevelMap, draft.defaultThinkingLevel);
    if (currentMode === 'default') return;
    const updated = toggleThinkingStrength(draft, currentMode, level, checked);
    capabilitiesEdited.current = true;
    if (updated.thinkingMode !== draft.thinkingMode) modeEdited.current = true;
    edited(true);
    setDraft(previous => previous && { ...previous, ...updated });
  }
  function setThinkingFormat(format: string) {
    if (!draft) return;
    compatEdited.current = true;
    edited(true);
    setDraft(previous => previous && { ...previous, compat: writeThinkingFormat(previous.compat, format) });
  }
  async function save() {
    const base = needsReview ? latest : settings;
    if (pending.current || loading || !draft || !base) return;
    if (!draft.platformId) { setError('请先选择所属平台。'); return; }
    const parameters: Partial<Record<ParameterField, number>> = {};
    for (const field of changedParameters.current) {
      if (!draft[field].trim()) continue;
      const value = Number(draft[field]);
      if (!Number.isSafeInteger(value) || value <= 0) { setError('容量和压缩参数须为正整数。'); return; }
      parameters[field] = value;
    }
    const ctxVal = draft.contextWindow.trim() ? Number(draft.contextWindow.trim()) : undefined;
    const outVal = draft.maxOutputTokens.trim() ? Number(draft.maxOutputTokens.trim()) : undefined;
    if (ctxVal !== undefined && outVal !== undefined && Number.isSafeInteger(ctxVal) && Number.isSafeInteger(outVal) && outVal >= ctxVal) {
      setError('最大输出能力必须小于上下文容量。');
      return;
    }
    let compat: ModelCompatibility, map: Settings['thinkingLevelMap'];
    try {
      const value: unknown = JSON.parse(draft.compat), mapping: unknown = JSON.parse(draft.thinkingLevelMap);
      if (!value || typeof value !== 'object' || Array.isArray(value) || !mapping || typeof mapping !== 'object' || Array.isArray(mapping)) throw new Error();
      compat = value as ModelCompatibility; map = mapping as Settings['thinkingLevelMap'];
    } catch { setError('兼容参数和思考映射须为 JSON 对象。'); return; }
    pending.current = true; setSaving(true); busy(true); setError('');
    const payload: ModelSettingsUpdate = {
      ...parameters,
      ...(draft.thinkingMode === 'legacy' ? modeEdited.current ? { thinkingMode: null } : {} : { thinkingMode: draft.thinkingMode }),
      platformId: draft.platformId,
      model: draft.model.trim(),
      ...(draft.displayName.trim() ? { displayName: draft.displayName.trim() } : {}),
      enabled: draft.enabled,
      usageConfirmed: true,
      input: draft.input,
      ...(capabilitiesEdited.current ? { thinkingLevels: draft.thinkingLevels, thinkingLevelMap: map, defaultThinkingLevel: draft.defaultThinkingLevel === 'legacy' ? null : draft.defaultThinkingLevel } : {}),
      ...(compatEdited.current ? { compat } : {}),
      expectedVersion: base.version,
    };

    try {
      const path = creating ? '/api/settings/models' : `/api/settings/models/${encodeURIComponent(profileId)}`;
      const result = await api<ModelProfile>(path, payload, creating ? 'POST' : 'PUT');
      setSettings(result); setLatest(result); setNeedsReview(false);
      setDraft(toDraft(result, false)); changedParameters.current.clear(); capabilitiesEdited.current = false; compatEdited.current = false; modeEdited.current = false; setIdentityEdited(false); edited(false);
      await saved(result);
    } catch (reason) {
      const uncertain = !(reason instanceof ApiFailure) || reason.code === 'MODEL_SETTINGS_CONFLICT' || reason.code === 'MODEL_SETTINGS_SAVE_FAILED';
      if (uncertain) { setNeedsReview(true); setLatest(undefined); }
      setError(reason instanceof ApiFailure && reason.code === 'MODEL_SETTINGS_CONFLICT'
        ? '配置已被修改，本次未保存。你填写的内容仍保留，请查看最新配置后再决定如何保存。'
        : reason instanceof Error ? reason.message : '保存结果未确认，请查看最新配置后再操作。');
    } finally { pending.current = false; setSaving(false); busy(false); }
  }

  let modes: ModelThinkingMode[] = [];
  if (draft) {
    try {
      const map = JSON.parse(draft.thinkingLevelMap) as Record<string, unknown>;
      modes = (draft.thinkingLevels.length ? draft.thinkingLevels : settings?.thinkingLevels !== undefined || map.off === null ? [] : ['off', 'high'] as ModelThinkingMode[]).filter(level => map[level] !== null);
    } catch { /* The form shows a validation error on save. */ }
  }

  const ownerPlatform = draft ? platforms.find(item => item.id === draft.platformId) : undefined;
  const thinkingCapability = draft
    ? deriveThinkingCapability(draft.thinkingLevels, draft.thinkingLevelMap, draft.defaultThinkingLevel)
    : 'default';
  const currentThinkingFormat = draft ? readThinkingFormat(draft.compat) : '';
  const thinkingFormatChoices = currentThinkingFormat && !openAiThinkingFormatOptions.some(item => item.value === currentThinkingFormat)
    ? [...openAiThinkingFormatOptions, { value: currentThinkingFormat, label: `自定义（${currentThinkingFormat}）` }]
    : openAiThinkingFormatOptions;
  const parsedCtx = draft?.contextWindow.trim() ? Number(draft.contextWindow.trim()) : NaN;
  const parsedOut = draft?.maxOutputTokens.trim() ? Number(draft.maxOutputTokens.trim()) : NaN;
  const capacityLooksValid = Number.isSafeInteger(parsedCtx) && parsedCtx >= 8192 && Number.isSafeInteger(parsedOut) && parsedOut >= 1 && parsedOut < parsedCtx;
  const readinessWarning = !draft ? ''
    : !draft.enabled ? '未启用，保存后暂不可供选择'
    : !ownerPlatform?.enabled ? '所属平台已停用，保存后暂不可供选择'
    : !ownerPlatform?.configured ? '所属平台尚未保存 API Key，保存后暂不可供选择'
    : !capacityLooksValid ? '请填写合法上下文容量与最大输出'
    : '';
  const showSpecSuggestion = Boolean(
    specHint && draft && (
      draft.contextWindow.trim() !== String(specHint.contextWindow)
      || draft.maxOutputTokens.trim() !== String(specHint.maxOutputTokens)
    ),
  );

  return <>
    {!draft ? <div className="settings-loading">{loading ? <p role="status">正在读取配置…</p> : <><p className="resource-error" role="alert">{error}</p><button type="button" className="text-action" onClick={loadLatest}>重试</button></>}</div> : <form className="model-settings-form" onSubmit={event => { event.preventDefault(); void save(); }}>
      <fieldset disabled={saving}>
        {focusHint === 'capacity' && <p className="model-form-callout" role="status">请先补齐上下文容量与最大输出能力，保存后即可启用模型。</p>}
        {!creating && platforms.length > 0 && <div className="settings-field">
          <label htmlFor="model-platform">所属平台</label>
          <select id="model-platform" required value={draft.platformId} onChange={event => edit('platformId', event.target.value)}>
            <option value="" disabled>请选择平台</option>
            {platforms.map(platform => <option key={platform.id} value={platform.id}>{platform.name}{platform.enabled ? '' : '（已停用）'}</option>)}
          </select>
        </div>}
        <div className="settings-field-grid">
          <div className="settings-field">
            <label htmlFor="model-name">显示名称</label>
            <input id="model-name" value={draft.displayName} onChange={event => edit('displayName', event.target.value)} maxLength={200} placeholder="留空使用模型 ID" />
          </div>
          <div className="settings-field">
            <label htmlFor="model-id">模型 ID</label>
            <input id="model-id" value={draft.model} onChange={event => edit('model', event.target.value)} maxLength={200} required placeholder="输入平台提供的模型 ID" autoComplete="off" spellCheck={false} />
          </div>
        </div>
        {identityEdited && !creating && <p className="model-form-callout" role="status">模型标识已变更，已保留下方填写的容量参数，请核对无误后保存。</p>}
        {showSpecSuggestion && specHint && <div className="model-spec-suggestion" role="status" title={specHint.source === 'preset' ? '来源：内置平台预设' : '来源：内置模型规格库'}>
          <span>检测到推荐容量：<strong>{formatShortTokens(specHint.contextWindow)} / {formatShortTokens(specHint.maxOutputTokens)}</strong></span>
          <button type="button" className="text-action model-inline-btn" onClick={() => applySpecHint(specHint)}>填入参考规格</button>
        </div>}
        <div className="settings-field-grid model-capacity-fields">
          <div className="settings-field">
            <label htmlFor="model-context">上下文容量（token）</label>
            <input ref={contextInput} id="model-context" type="number" min={8192} max={2000000} step={1} value={draft.contextWindow} onChange={event => edit('contextWindow', event.target.value)} placeholder="例如 131072" aria-describedby="model-context-help" />
            <div className="model-preset-chips" role="group" aria-label="上下文容量快捷档位">
              {contextPresets.map(preset => <button key={preset.value} type="button" className={draft.contextWindow === String(preset.value) ? 'model-preset-chip is-selected' : 'model-preset-chip'} onClick={() => edit('contextWindow', String(preset.value))}>{preset.label}</button>)}
            </div>
            <p id="model-context-help">{creating && (specApplied === 'preset' || specApplied === 'pi')
              ? '输入与输出合计上限，已按推荐规格预填。'
              : '输入与输出合计上限。'}</p>
          </div>
          <div className="settings-field">
            <label htmlFor="model-output">最大输出能力（token）</label>
            <input id="model-output" type="number" min={1} max={2000000} step={1} value={draft.maxOutputTokens} onChange={event => edit('maxOutputTokens', event.target.value)} placeholder="例如 8192" aria-describedby="model-output-help" />
            <div className="model-preset-chips" role="group" aria-label="最大输出快捷档位">
              {outputPresets.map(preset => <button key={preset.value} type="button" className={draft.maxOutputTokens === String(preset.value) ? 'model-preset-chip is-selected' : 'model-preset-chip'} onClick={() => edit('maxOutputTokens', String(preset.value))}>{preset.label}</button>)}
            </div>
            <p id="model-output-help">须小于上下文容量。</p>
          </div>
        </div>
        {!creating && !identityEdited && !settings?.contextReady && <p className="resource-error" role="status">模型容量或输出能力尚未完整配置，补齐后才能发送消息。已有历史和草稿会保留。</p>}
        <div className="settings-field">
          <label htmlFor="model-thinking">推理模式</label>
          <select id="model-thinking" value={draft.thinkingMode} onChange={event => edit('thinkingMode', event.target.value)}>
            <option value="legacy">使用模型默认行为</option>
            {modes.map(level => <option key={level} value={level}>{level === 'off' ? '关闭' : level}</option>)}
          </select>
        </div>
        <div className="model-check-group">
          <label className="model-check"><input ref={enabledCheckbox} type="checkbox" checked={draft.enabled} onChange={event => edit('enabled', event.target.checked)} />启用模型</label>
        </div>
        <details className="model-advanced"><summary>模型能力与兼容参数</summary>
          <div className="settings-field">
            <label>输入能力</label>
            <div className="model-capability-levels">{(['text', 'image'] as const).map(kind => <label className="model-check" key={kind}><input type="checkbox" checked={draft.input.includes(kind)} onChange={event => edit('input', event.target.checked ? [...draft.input, kind] : draft.input.filter(item => item !== kind))} />{kind === 'text' ? '文本' : '图片'}</label>)}</div>
          </div>
          <div className="settings-field">
            <label id="model-thinking-capability-label">思考能力</label>
            <div className="model-segmented" role="radiogroup" aria-labelledby="model-thinking-capability-label">
              {([
                { value: 'default', label: '跟随服务端默认' },
                { value: 'toggle', label: '支持思考（可关闭）' },
                { value: 'always', label: '始终思考' },
              ] as const).map(option => <button
                key={option.value}
                type="button"
                role="radio"
                aria-checked={thinkingCapability === option.value}
                className={thinkingCapability === option.value ? 'model-segmented-btn is-selected' : 'model-segmented-btn'}
                onClick={() => setThinkingCapability(option.value)}
              >{option.label}</button>)}
            </div>
            {thinkingCapability === 'always' && <p>始终开启思考，不可关闭。</p>}
          </div>
          {thinkingCapability !== 'default' && <>
            <div className="settings-field">
              <label>支持的思考强度</label>
              <div className="model-capability-levels">
                {thinkingStrengthLevels.map(level => <label className="model-check" key={level}>
                  <input type="checkbox" checked={draft.thinkingLevels.includes(level)} onChange={event => setThinkingStrength(level, event.target.checked)} />
                  {level}
                </label>)}
              </div>
            </div>
            <div className={ownerPlatform?.api === 'openai-completions' ? 'settings-field-grid' : undefined}>
              <div className="settings-field">
                <label htmlFor="model-default-thinking">默认思考档位</label>
                <select id="model-default-thinking" value={draft.defaultThinkingLevel} onChange={event => edit('defaultThinkingLevel', event.target.value)}>
                  <option value="legacy">服务端默认</option>
                  {draft.thinkingLevels.map(level => <option key={level} value={level}>{level === 'off' ? '关闭（off）' : level}</option>)}
                </select>
              </div>
              {ownerPlatform?.api === 'openai-completions' && <div className="settings-field">
                <label htmlFor="model-thinking-format">思考参数格式</label>
                <select id="model-thinking-format" value={currentThinkingFormat} onChange={event => setThinkingFormat(event.target.value)}>
                  {thinkingFormatChoices.map(item => <option key={item.value || 'auto'} value={item.value}>{item.label}</option>)}
                </select>
              </div>}
            </div>
          </>}
          <details className="model-advanced-nested"><summary>自定义协议参数（JSON）</summary>
            <div className="settings-field"><label htmlFor="model-thinking-map">思考档位映射（JSON）</label><textarea id="model-thinking-map" rows={4} value={draft.thinkingLevelMap} onChange={event => edit('thinkingLevelMap', event.target.value)} spellCheck={false} /></div>
            <div className="settings-field"><label htmlFor="model-compat">模型兼容参数覆盖（JSON）</label><textarea id="model-compat" rows={4} value={draft.compat} onChange={event => edit('compat', event.target.value)} spellCheck={false} /><p>按字段覆盖平台默认值；留空对象沿用平台配置。</p></div>
          </details>
        </details>
        <details className="model-advanced"><summary>高级压缩参数</summary><p className="resource-help">通常无需修改。留空使用服务端解析值；同一模型保留已有设置。</p><div className="settings-field-grid">
          <div className="settings-field"><label htmlFor="model-reserve">压缩预留量（token）</label><input id="model-reserve" type="number" min={1} step={1} max={2000000} value={draft.compactionReserveTokens} onChange={event => edit('compactionReserveTokens', event.target.value)} aria-describedby="model-compaction-help" /></div>
          <div className="settings-field"><label htmlFor="model-keep">近期原文保留量（token）</label><input id="model-keep" type="number" min={1} step={1} max={2000000} value={draft.compactionKeepRecentTokens} onChange={event => edit('compactionKeepRecentTokens', event.target.value)} aria-describedby="model-compaction-help" /></div>
        </div><p id="model-compaction-help" className="resource-help">预留量与保留量之和须小于上下文容量。近期消息按内容量保留原文，不按固定轮数。</p></details>
      </fieldset>
      {error && <p className="resource-error" role="alert">{error}</p>}
      {needsReview && <div className="settings-review"><p>你的填写内容不会被替换。查看最新配置后，调整上方内容，再手动保存。</p><button type="button" className="text-action" onClick={loadLatest} disabled={loading || saving}>{loading ? '读取中…' : '查看最新配置'}</button>{latest && (creating ? <div aria-label="最新模型列表"><p role="status">已读取最新模型列表，请检查是否已有刚才添加的模型，再决定是否保存。</p><ul>{latestCatalog?.models.map(model => <li key={model.id}>{model.provider} / {model.model}</li>)}</ul></div> : <dl aria-label="最新模型配置"><dt>服务商</dt><dd>{latest.provider}</dd><dt>模型</dt><dd>{latest.model}</dd><dt>API 地址</dt><dd>{latest.baseUrl}</dd><dt>上下文容量</dt><dd>{latest.contextWindow ?? '未知'}</dd><dt>输出能力</dt><dd>{latest.maxOutputTokens ?? '未知'}</dd><dt>压缩预留量</dt><dd>{latest.compactionReserveTokens ?? '未知'}</dd><dt>近期原文</dt><dd>{latest.compactionKeepRecentTokens ?? '未知'}</dd><dt>推理模式</dt><dd>{!latest.thinkingExplicit ? '沿用旧请求（未指定开关）' : latest.thinkingMode === 'off' ? '关闭' : latest.thinkingMode}</dd><dt>认证方式</dt><dd>{latest.authMode === 'none' ? '无需认证' : latest.configured ? 'API Key 已配置，不显示密钥' : 'API Key 未配置'}</dd></dl>)}</div>}
      <div className="settings-form-footer">
        {readinessWarning && <span className="model-footer-hint is-warn">{readinessWarning}</span>}
        <div className="model-pane-actions">
          {cancel && <button type="button" className="text-action" disabled={saving} onClick={cancel}>取消</button>}
          <button type="submit" className="primary-action" disabled={saving || loading || (needsReview && !latest)}>{saving ? '保存中…' : needsReview ? '按最新版本保存' : '保存配置'}</button>
        </div>
      </div>
    </form>}
  </>;
}
