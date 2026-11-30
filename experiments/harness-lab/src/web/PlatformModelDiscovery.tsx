import { useEffect, useState } from 'react';
import { CircleAlert, RefreshCw, Search } from 'lucide-react';
import type { DiscoveredModel, ModelCatalog, ModelPlatform, PlatformModelImport } from '../contracts/index';
import { builtinModel } from '../contracts/model-presets';
import { ApiFailure, checkResponse, useApi } from './api';
import { contextPresets, DEFAULT_CONTEXT_WINDOW, DEFAULT_MAX_OUTPUT_TOKENS, outputPresets } from './ModelSettings';

function formatTokenCount(value: number) {
  if (value >= 1_000_000 && value % 1_000_000 === 0) return `${value / 1_000_000}M`;
  if (value >= 1024 && value % 1024 === 0) return `${value / 1024}K`;
  if (value >= 1000 && value % 1000 === 0) return `${value / 1000}K`;
  return String(value);
}

function specLabel(model: DiscoveredModel) {
  if (model.contextWindow && model.maxOutputTokens) {
    const tag = model.specSource === 'directory' ? '目录' : model.specSource === 'preset' ? '预设' : model.specSource === 'pi' ? 'Pi' : '';
    return `${formatTokenCount(model.contextWindow)} / ${formatTokenCount(model.maxOutputTokens)}${tag ? ` · ${tag}` : ''}`;
  }
  return '默认 128K / 8K';
}

export function PlatformModelDiscovery({ platform, version, existing, initialSource, imported, busy, blocked, manual, refresh, cancel }: {
  platform: ModelPlatform;
  version: string;
  existing: ReadonlySet<string>;
  initialSource: 'preset' | 'directory';
  imported: (catalog: ModelCatalog, enabled: boolean) => void;
  busy: (value: boolean) => void;
  blocked: boolean;
  manual: () => void;
  refresh: () => Promise<void>;
  cancel: () => void;
}) {
  const client = useApi();
  const path = '/api/settings/platforms/' + encodeURIComponent(platform.id) + '/models';
  const preset = builtinModel(platform);
  const canDirectory = platform.configured;
  const [source, setSource] = useState<'preset' | 'directory'>(
    initialSource === 'directory' && canDirectory ? 'directory' : preset ? 'preset' : 'directory',
  );
  const [fetchTick, setFetchTick] = useState(0);
  const [listing, setListing] = useState<{ tick: number; version: string; models: DiscoveredModel[]; resolvedPath?: string }>();
  const [fetchError, setFetchError] = useState<{ tick: number; message: string }>();
  const [selected, setSelected] = useState<string[]>([]);
  const [query, setQuery] = useState('');
  const [saveError, setSaveError] = useState('');
  const [saving, setSaving] = useState(false);
  const [enableOnImport, setEnableOnImport] = useState(true);
  const [contextWindow, setContextWindow] = useState('');
  const [maxOutputTokens, setMaxOutputTokens] = useState('');

  const shouldFetchDirectory = source === 'directory' && platform.configured;
  const currentListing = listing?.tick === fetchTick ? listing : undefined;
  const currentFetchError = fetchError?.tick === fetchTick ? fetchError.message : '';
  const loading = shouldFetchDirectory && !currentListing && !currentFetchError;

  useEffect(() => {
    if (!shouldFetchDirectory) return;
    const controller = new AbortController();
    void client.request(client.url(path), { signal: controller.signal, cache: 'no-store' })
      .then(checkResponse)
      .then(response => response.json() as Promise<{ version: string; models: DiscoveredModel[]; resolvedPath?: string }>)
      .then(next => {
        if (!controller.signal.aborted) setListing({ tick: fetchTick, ...next });
      })
      .catch((reason: unknown) => {
        if (!controller.signal.aborted) {
          setFetchError({ tick: fetchTick, message: reason instanceof Error ? reason.message : '无法获取模型，可以手动填写模型 ID。' });
        }
      });
    return () => { controller.abort(); };
  }, [client, path, shouldFetchDirectory, fetchTick]);

  const models: DiscoveredModel[] = source === 'preset' && preset
    ? [{
      id: preset.model,
      name: preset.displayName,
      contextWindow: preset.contextWindow,
      maxOutputTokens: preset.maxOutputTokens,
      specSource: 'preset',
    }]
    : currentListing?.models ?? [];
  const filter = query.trim().toLowerCase();
  const matches = models.filter(({ id, name }) => id.toLowerCase().includes(filter) || name?.toLowerCase().includes(filter));
  const selectableMatches = matches.filter(item => !existing.has(item.id));
  const candidates = selected.filter(id => !existing.has(id));
  const listingVersion = source === 'preset' ? version : currentListing?.version;
  const showSourceTabs = Boolean(preset && canDirectory);

  function switchSource(next: 'preset' | 'directory') {
    if (next === source || saving) return;
    setSource(next);
    setSelected([]);
    setQuery('');
    setSaveError('');
    if (next === 'directory') setFetchTick(value => value + 1);
  }

  function reloadDirectory() {
    if (blocked || loading || !platform.configured) return;
    setSaveError('');
    setFetchTick(value => value + 1);
  }

  async function save() {
    if (!listingVersion || blocked || saving || loading || !candidates.length || candidates.length > 100) return;
    const ctx = contextWindow.trim() ? Number(contextWindow.trim()) : undefined;
    const out = maxOutputTokens.trim() ? Number(maxOutputTokens.trim()) : undefined;
    if (ctx !== undefined && (!Number.isSafeInteger(ctx) || ctx < 8192 || ctx > 2000000)) {
      setSaveError('上下文容量须为 8192 到 2000000 之间的整数。');
      return;
    }
    if (out !== undefined && (!Number.isSafeInteger(out) || out < 1 || out > 2000000)) {
      setSaveError('最大输出能力须为 1 到 2000000 之间的整数。');
      return;
    }
    if ((ctx !== undefined) !== (out !== undefined)) {
      setSaveError('统一覆盖容量时请同时填写上下文容量与最大输出能力，或两者都留空以使用各模型推荐值。');
      return;
    }
    if (ctx !== undefined && out !== undefined && out >= ctx) {
      setSaveError('最大输出能力必须小于上下文容量。');
      return;
    }

    const modelById = new Map(models.map(item => [item.id, item]));
    const modelSpecs: Record<string, { contextWindow: number; maxOutputTokens: number }> = {};
    if (ctx === undefined && out === undefined) {
      for (const id of candidates) {
        const entry = modelById.get(id);
        modelSpecs[id] = entry?.contextWindow && entry?.maxOutputTokens && entry.maxOutputTokens < entry.contextWindow
          ? { contextWindow: entry.contextWindow, maxOutputTokens: entry.maxOutputTokens }
          : { contextWindow: DEFAULT_CONTEXT_WINDOW, maxOutputTokens: DEFAULT_MAX_OUTPUT_TOKENS };
      }
    }

    const payload: PlatformModelImport = {
      expectedVersion: listingVersion,
      modelIds: candidates,
      usageConfirmed: true,
      enabled: enableOnImport,
      ...(ctx !== undefined && out !== undefined ? { contextWindow: ctx, maxOutputTokens: out } : { modelSpecs }),
    };
    setSaving(true); busy(true); setSaveError('');
    try {
      const result = await client.api<ModelCatalog>(path, payload);
      imported(result, enableOnImport);
    } catch (reason) {
      if (reason instanceof ApiFailure && reason.code === 'MODEL_SETTINGS_CONFLICT') {
        setSelected([]);
        setFetchTick(value => value + 1);
        setSaveError('平台或模型配置已更新，请重新核对候选后添加。');
        await refresh().catch(() => setSaveError('配置已更新，暂时无法刷新平台列表。'));
      } else {
        setSaveError(reason instanceof Error ? reason.message : '保存结果未确认，请核对当前平台的模型列表。');
      }
    } finally { setSaving(false); busy(false); }
  }

  return <div className="model-import-drawer">
    <div className="model-import-toolbar">
      {showSourceTabs ? <div className="model-import-tabs" role="tablist" aria-label="模型来源">
        <button type="button" role="tab" aria-selected={source === 'directory'} onClick={() => switchSource('directory')}>平台目录</button>
        <button type="button" role="tab" aria-selected={source === 'preset'} onClick={() => switchSource('preset')}>内置候选</button>
      </div> : <div className="model-import-meta">
        {source === 'directory' && currentListing?.resolvedPath && <span className="model-protocol-pill">目录路径：{currentListing.resolvedPath}</span>}
        {source === 'preset' && <span className="model-protocol-pill">内置推荐模型</span>}
      </div>}
      <div className="model-pane-actions">
        {source === 'directory' && <button type="button" className="text-action model-inline-btn" disabled={blocked || loading || !platform.configured} onClick={reloadDirectory}>
          <RefreshCw size={13} aria-hidden="true" />重新获取
        </button>}
        <button type="button" className="text-action model-inline-btn" disabled={blocked || saving} onClick={manual}>改为手动填写</button>
      </div>
    </div>

    {showSourceTabs && source === 'directory' && currentListing?.resolvedPath && <p className="resource-help model-import-path-note">已通过同源路径 <code>{currentListing.resolvedPath}</code> 读取目录。</p>}
    {source === 'directory' && !platform.configured && <p className="resource-help">请先保存该平台的 API Key 后再拉取模型目录。</p>}
    {loading && <p className="resource-help" role="status">正在读取平台目录…</p>}
    {source === 'directory' && currentFetchError && <div className="model-banner-row is-error" role="alert">
      <div className="model-banner-content">
        <CircleAlert size={15} aria-hidden="true" />
        <span>{currentFetchError}</span>
      </div>
      <div className="model-pane-actions">
        <button type="button" className="text-action model-inline-btn" disabled={blocked || loading} onClick={reloadDirectory}>重试</button>
        <button type="button" className="text-action model-inline-btn" disabled={blocked || saving} onClick={manual}>改为手动填写</button>
      </div>
    </div>}
    {source === 'directory' && currentListing && !models.length && <p role="status">目录未返回模型，可以改为手动填写模型 ID。</p>}
    {models.length > 5 && <div className="model-picker-search-wrap model-candidate-search">
      <Search size={14} aria-hidden="true" />
      <input id="platform-model-search" className="model-picker-search" type="search" aria-label="搜索模型" placeholder="搜索模型 ID 或名称" value={query} onChange={event => setQuery(event.target.value)} />
    </div>}
    {selectableMatches.length > 1 && <div className="model-discovery-bulk">
      <span>已选 {candidates.length} 个</span>
      <div className="model-pane-actions">
        <button type="button" className="text-action model-inline-btn" disabled={saving} onClick={() => setSelected(previous => [...new Set([...previous, ...selectableMatches.map(item => item.id)])])}>全选当前结果</button>
        {candidates.length > 0 && <button type="button" className="text-action model-inline-btn" disabled={saving} onClick={() => setSelected([])}>清空</button>}
      </div>
    </div>}
    {!!models.length && (matches.length ? <div className="model-discovery-list" role="group" aria-label="模型候选">
      {matches.map(item => <label key={item.id} className="model-check model-discovery-item">
        <input type="checkbox" checked={existing.has(item.id) || selected.includes(item.id)} disabled={blocked || saving || existing.has(item.id)}
          onChange={event => setSelected(previous => event.target.checked ? [...previous, item.id] : previous.filter(value => value !== item.id))} />
        <span className="model-discovery-name">
          <span>{item.name && item.name !== item.id ? item.name : item.id}{existing.has(item.id) ? '（已添加）' : ''}</span>
          {item.name && item.name !== item.id && <code>{item.id}</code>}
        </span>
        <span className="model-spec-pill">{specLabel(item)}</span>
        {source === 'preset' && preset?.defaultThinkingLevel && <span className="model-detail-muted">默认思考 {preset.defaultThinkingLevel}</span>}
      </label>)}
    </div> : <p role="status">没有匹配的模型。</p>)}

    {candidates.length > 0 && <section className="model-import-panel" aria-label="导入设置">
      <div className="model-import-panel-head">
        <strong>导入设置</strong>
        <span>未填写统一覆盖时，自动使用各模型推荐容量（未知模型默认 128K / 8K）</span>
      </div>
      <label className="model-check">
        <input type="checkbox" checked={enableOnImport} disabled={saving} onChange={event => setEnableOnImport(event.target.checked)} />导入后立即启用所选模型
      </label>
      <div className="settings-field-grid">
        <div className="settings-field">
          <label htmlFor="import-context">统一上下文容量（可选覆盖）</label>
          <input id="import-context" type="number" min={8192} max={2000000} step={1} value={contextWindow} disabled={saving} onChange={event => setContextWindow(event.target.value)} placeholder="留空按各模型推荐值" />
          <div className="model-preset-chips">
            {contextPresets.slice(0, 4).map(item => <button key={item.value} type="button" className={contextWindow === String(item.value) ? 'model-preset-chip is-selected' : 'model-preset-chip'} onClick={() => setContextWindow(String(item.value))}>{item.label}</button>)}
          </div>
        </div>
        <div className="settings-field">
          <label htmlFor="import-output">统一最大输出（可选覆盖）</label>
          <input id="import-output" type="number" min={1} max={2000000} step={1} value={maxOutputTokens} disabled={saving} onChange={event => setMaxOutputTokens(event.target.value)} placeholder="留空按各模型推荐值" />
          <div className="model-preset-chips">
            {outputPresets.slice(0, 4).map(item => <button key={item.value} type="button" className={maxOutputTokens === String(item.value) ? 'model-preset-chip is-selected' : 'model-preset-chip'} onClick={() => setMaxOutputTokens(String(item.value))}>{item.label}</button>)}
          </div>
        </div>
      </div>
    </section>}

    {saveError && <p className="resource-error" role="alert">{saveError}</p>}
    {candidates.length > 100 && <p role="status">每次最多添加 100 个模型。</p>}
    <div className="settings-form-footer">
      <span className="model-footer-hint">
        {candidates.length
          ? enableOnImport && platform.enabled && platform.configured
            ? `将添加 ${candidates.length} 个模型并立即可供业务席位选择`
            : `将添加 ${candidates.length} 个模型（导入后可随时在列表编辑参数或启停）`
          : '勾选候选模型后可一步导入'}
      </span>
      <div className="model-pane-actions">
        <button type="button" className="text-action" disabled={blocked || saving} onClick={cancel}>取消</button>
        <button type="button" className="primary-action" disabled={blocked || saving || loading || !candidates.length || candidates.length > 100}
          onClick={() => void save()}>{saving ? '添加中…' : `添加所选模型${candidates.length ? ` (${candidates.length})` : ''}`}</button>
      </div>
    </div>
  </div>;
}
