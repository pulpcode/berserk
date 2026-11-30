import { useEffect, useState } from 'react';
import { RefreshCw, Search } from 'lucide-react';
import type { DiscoveredModel, ModelCatalog, ModelPlatform, PlatformModelImport } from '../contracts/index';
import { builtinModel } from '../contracts/model-presets';
import { ApiFailure, checkResponse, useApi } from './api';
import { contextPresets, outputPresets } from './ModelSettings';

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
  const canDirectory = Boolean(platform.modelsPath);
  const [source, setSource] = useState<'preset' | 'directory'>(initialSource === 'directory' && canDirectory ? 'directory' : preset ? 'preset' : 'directory');
  const [fetchTick, setFetchTick] = useState(0);
  const [listing, setListing] = useState<{ tick: number; version: string; models: DiscoveredModel[] }>();
  const [fetchError, setFetchError] = useState<{ tick: number; message: string }>();
  const [selected, setSelected] = useState<string[]>([]);
  const [query, setQuery] = useState('');
  const [saveError, setSaveError] = useState('');
  const [saving, setSaving] = useState(false);
  const [usageConfirmed, setUsageConfirmed] = useState(false);
  const [enableOnImport, setEnableOnImport] = useState(false);
  const [contextWindow, setContextWindow] = useState('');
  const [maxOutputTokens, setMaxOutputTokens] = useState('');

  const shouldFetchDirectory = source === 'directory' && platform.configured && Boolean(platform.modelsPath);
  const currentListing = listing?.tick === fetchTick ? listing : undefined;
  const currentFetchError = fetchError?.tick === fetchTick ? fetchError.message : '';
  const loading = shouldFetchDirectory && !currentListing && !currentFetchError;
  const error = saveError || (source === 'directory' ? currentFetchError : '');

  useEffect(() => {
    if (!shouldFetchDirectory) return;
    const controller = new AbortController();
    void client.request(client.url(path), { signal: controller.signal, cache: 'no-store' })
      .then(checkResponse)
      .then(response => response.json() as Promise<{ version: string; models: DiscoveredModel[] }>)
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

  const models = source === 'preset' && preset ? [{ id: preset.model, name: preset.displayName }] : currentListing?.models ?? [];
  const filter = query.trim().toLowerCase();
  const matches = models.filter(({ id, name }) => id.toLowerCase().includes(filter) || name?.toLowerCase().includes(filter));
  const selectableMatches = matches.filter(item => !existing.has(item.id));
  const candidates = selected.filter(id => !existing.has(id));
  const listingVersion = source === 'preset' ? version : currentListing?.version;

  function switchSource(next: 'preset' | 'directory') {
    if (next === source || saving) return;
    setSource(next);
    setSelected([]);
    setQuery('');
    setSaveError('');
    if (next === 'directory') setFetchTick(value => value + 1);
  }

  function reloadDirectory() {
    if (blocked || loading || !platform.configured || !platform.modelsPath) return;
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
    if (ctx !== undefined && out !== undefined && out > ctx) {
      setSaveError('最大输出能力不能超过上下文容量。');
      return;
    }
    const payload: PlatformModelImport = {
      expectedVersion: listingVersion,
      modelIds: candidates,
      ...(usageConfirmed ? { usageConfirmed: true } : {}),
      ...(enableOnImport && usageConfirmed ? { enabled: true } : {}),
      ...(ctx !== undefined ? { contextWindow: ctx } : {}),
      ...(out !== undefined ? { maxOutputTokens: out } : {}),
    };
    setSaving(true); busy(true); setSaveError('');
    try {
      const result = await client.api<ModelCatalog>(path, payload);
      imported(result, Boolean(enableOnImport && usageConfirmed));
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
    {preset && canDirectory && <div className="model-import-tabs" role="tablist" aria-label="模型来源">
      <button type="button" role="tab" aria-selected={source === 'directory'} onClick={() => switchSource('directory')}>平台目录</button>
      <button type="button" role="tab" aria-selected={source === 'preset'} onClick={() => switchSource('preset')}>内置候选</button>
    </div>}
    <div className="model-pane-heading">
      <h5>{source === 'preset' ? '内置候选' : '平台目录'}</h5>
      <div className="model-pane-actions">
        {source === 'directory' && <button type="button" className="text-action" disabled={blocked || loading || !platform.configured} onClick={reloadDirectory}>
          <RefreshCw size={13} aria-hidden="true" />重新获取
        </button>}
        <button type="button" className="text-action" disabled={blocked || saving} onClick={manual}>改为手动填写</button>
      </div>
    </div>
    {source === 'directory' && !platform.configured && <p className="resource-help">请先保存该平台的 API Key 后再拉取模型目录。</p>}
    {loading && <p className="resource-help" role="status">正在读取平台目录…</p>}
    {source === 'directory' && currentListing && !models.length && <p role="status">目录未返回模型，可以改为手动填写模型 ID。</p>}
    {models.length > 5 && <div className="model-picker-search-wrap model-candidate-search">
      <Search size={14} aria-hidden="true" />
      <input id="platform-model-search" className="model-picker-search" type="search" aria-label="搜索模型" placeholder="搜索模型 ID 或名称" value={query} onChange={event => setQuery(event.target.value)} />
    </div>}
    {selectableMatches.length > 1 && <div className="model-discovery-bulk">
      <span>已选 {candidates.length} 个</span>
      <div className="model-pane-actions">
        <button type="button" className="text-action" disabled={saving} onClick={() => setSelected(previous => [...new Set([...previous, ...selectableMatches.map(item => item.id)])])}>全选当前结果</button>
        {candidates.length > 0 && <button type="button" className="text-action" disabled={saving} onClick={() => setSelected([])}>清空</button>}
      </div>
    </div>}
    {!!models.length && (matches.length ? <div className="model-discovery-list" role="group" aria-label="模型候选">
      {matches.map(({ id, name }) => <label key={id} className="model-check">
        <input type="checkbox" checked={existing.has(id) || selected.includes(id)} disabled={blocked || saving || existing.has(id)}
          onChange={event => setSelected(previous => event.target.checked ? [...previous, id] : previous.filter(value => value !== id))} />
        <span>{name && name !== id ? name : id}{existing.has(id) ? '（已添加）' : ''}{name && name !== id && <code>{id}</code>}</span>
        {source === 'preset' && preset?.defaultThinkingLevel && <span className="model-detail-muted">默认思考档位 {preset.defaultThinkingLevel}</span>}
      </label>)}
    </div> : <p role="status">没有匹配的模型。</p>)}

    {candidates.length > 0 && <details className="model-advanced model-import-options" open={usageConfirmed || Boolean(contextWindow || maxOutputTokens)}>
      <summary>导入时同时配置（可选，一步可用）</summary>
      <label className="model-check">
        <input type="checkbox" checked={usageConfirmed} disabled={saving} onChange={event => {
          setUsageConfirmed(event.target.checked);
          if (!event.target.checked) setEnableOnImport(false);
        }} />已确认该平台凭证可用于本系统的使用方式
      </label>
      <div className="settings-field-grid">
        <div className="settings-field">
          <label htmlFor="import-context">统一上下文容量（token）</label>
          <input id="import-context" type="number" min={8192} max={2000000} step={1} value={contextWindow} disabled={saving} onChange={event => setContextWindow(event.target.value)} placeholder="留空稍后单配" />
          <div className="model-preset-chips">
            {contextPresets.slice(0, 4).map(item => <button key={item.value} type="button" className={contextWindow === String(item.value) ? 'model-preset-chip is-selected' : 'model-preset-chip'} onClick={() => setContextWindow(String(item.value))}>{item.label}</button>)}
          </div>
        </div>
        <div className="settings-field">
          <label htmlFor="import-output">统一最大输出（token）</label>
          <input id="import-output" type="number" min={1} max={2000000} step={1} value={maxOutputTokens} disabled={saving} onChange={event => setMaxOutputTokens(event.target.value)} placeholder="留空稍后单配" />
          <div className="model-preset-chips">
            {outputPresets.slice(0, 4).map(item => <button key={item.value} type="button" className={maxOutputTokens === String(item.value) ? 'model-preset-chip is-selected' : 'model-preset-chip'} onClick={() => setMaxOutputTokens(String(item.value))}>{item.label}</button>)}
          </div>
        </div>
      </div>
      <label className="model-check">
        <input type="checkbox" checked={enableOnImport} disabled={saving || !usageConfirmed} onChange={event => setEnableOnImport(event.target.checked)} />导入后立即启用所选模型（需先确认使用方式）
      </label>
    </details>}

    {error && <p className="resource-error" role="alert">{error}</p>}
    {candidates.length > 100 && <p role="status">每次最多添加 100 个模型。</p>}
    <div className="settings-form-footer">
      <button type="button" className="text-action" disabled={blocked || saving} onClick={cancel}>取消</button>
      <button type="button" className="primary-action" disabled={blocked || saving || loading || !candidates.length || candidates.length > 100}
        onClick={() => void save()}>{saving ? '添加中…' : `添加所选模型${candidates.length ? ` (${candidates.length})` : ''}`}</button>
    </div>
  </div>;
}
