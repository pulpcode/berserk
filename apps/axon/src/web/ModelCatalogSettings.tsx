import { useEffect, useMemo, useRef, useState } from 'react';
import { Activity, CheckCircle2, CircleAlert, Cpu, Download, Pencil, Plus, Star, Trash2, X } from 'lucide-react';
import type { ModelCatalog, ModelPlatform, ModelProfile, PlatformConnectionTestResult, SpeechConnectionTestResult, SpeechSettingsView } from '../contracts/index';
import { builtinModel } from '../contracts/model-presets';
import { ApiFailure, useApi } from './api';
import { ModelSettings } from './ModelSettings';
import { ModelSubpage } from './ModelSubpage';
import { PlatformModelDiscovery } from './PlatformModelDiscovery';
import { PlatformSettings } from './PlatformSettings';
import { SpeechDetailPane, speechNavMeta, SpeechSettingsForm } from './SpeechSettings';
import './model-settings.css';

type SubviewState =
  | { kind: 'add-platform' }
  | { kind: 'edit-platform'; platformId: string }
  | { kind: 'add-model'; platformId: string }
  | { kind: 'edit-model'; platformId: string; modelId: string; focusHint?: 'capacity' | 'enable' }
  | { kind: 'import-models'; platformId: string; source: 'preset' | 'directory' }
  | { kind: 'edit-speech' }
  | null;

type StatusTone = 'ready' | 'warn' | 'muted';

function modelStatus(model: ModelProfile, platform: ModelPlatform): { text: string; tone: StatusTone } {
  if (model.available) return { text: '可用', tone: 'ready' };
  if (model.enabled === false) return { text: '已停用', tone: 'muted' };
  if (!platform.enabled) return { text: '平台已停用', tone: 'muted' };
  if (!platform.configured) return { text: '缺 API Key', tone: 'warn' };
  if (!model.contextReady) return { text: '待补容量', tone: 'warn' };
  if (!model.usageConfirmed) return { text: '待确认', tone: 'warn' };
  return { text: '暂不可用', tone: 'muted' };
}

function formatTokenCount(value: number | null) {
  if (value === null) return '';
  if (value >= 1_000_000 && value % 1_000_000 === 0) return `${value / 1_000_000}M`;
  if (value >= 1024 && value % 1024 === 0) return `${value / 1024}K`;
  if (value >= 1000 && value % 1000 === 0) return `${value / 1000}K`;
  return String(value);
}

function formatCapacity(model: ModelProfile) {
  const ctx = formatTokenCount(model.contextWindow);
  const out = formatTokenCount(model.maxOutputTokens);
  if (ctx && out) return `${ctx} / ${out}`;
  if (ctx) return `${ctx} / 输出未填`;
  if (out) return `容量未填 / ${out}`;
  return '容量未填';
}

export function ModelCatalogSettings({ saved, domId = id => id, registerLeaveGuard }: {
  saved: () => Promise<void>;
  domId?: (id: string) => string;
  registerLeaveGuard?: (guard: (() => boolean) | undefined) => void;
}) {
  const { api } = useApi();
  const [catalog, setCatalog] = useState<ModelCatalog>();
  const [speech, setSpeech] = useState<SpeechSettingsView>();
  const [speechTesting, setSpeechTesting] = useState(false);
  const [speechTestResult, setSpeechTestResult] = useState<SpeechConnectionTestResult>();
  const [selectedNav, setSelectedNav] = useState<{ kind: 'platform'; id: string } | { kind: 'speech' }>();
  const [subview, setSubview] = useState<SubviewState>(null);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [testingPlatformId, setTestingPlatformId] = useState('');
  const [testResults, setTestResults] = useState<Record<string, PlatformConnectionTestResult>>({});
  const [loadError, setLoadError] = useState('');
  const [actionError, setActionError] = useState('');
  const [notice, setNotice] = useState<{ text: string; action?: { label: string; subview: NonNullable<SubviewState> } }>();
  const [reload, setReload] = useState(0);
  const pageRef = useRef<HTMLElement>(null);
  const savedScrollTop = useRef(0);
  const heading = useRef<HTMLHeadingElement>(null);
  const dirtyRef = useRef(false);
  useEffect(() => { dirtyRef.current = dirty; }, [dirty]);

  useEffect(() => {
    if (!registerLeaveGuard) return;
    registerLeaveGuard(() => !dirtyRef.current || window.confirm('当前有未保存的配置，离开将放弃这些修改。是否继续？'));
    return () => { registerLeaveGuard(undefined); };
  }, [registerLeaveGuard]);

  useEffect(() => {
    if (!dirty) return;
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [dirty]);

  useEffect(() => {
    let current = true;
    api<ModelCatalog>('/api/settings/models').then(result => {
      if (!current) return;
      setCatalog(result);
      setLoadError('');
    }).catch((reason: unknown) => {
      if (current) setLoadError(reason instanceof Error ? reason.message : '平台列表读取失败。');
    });
    api<SpeechSettingsView>('/api/settings/speech').then(result => {
      if (current) setSpeech(result);
    }).catch(() => { /* Keep speech card hidden only if endpoint is unreachable; model management stays usable. */ });
    return () => { current = false; };
  }, [api, reload]);

  const platforms = useMemo(() => catalog?.platforms ?? [], [catalog]);
  const defaultModel = useMemo(
    () => catalog?.models.find(model => model.id === catalog.defaultModelId),
    [catalog],
  );
  const defaultPlatform = useMemo(
    () => platforms.find(item => item.id === defaultModel?.platformId),
    [platforms, defaultModel],
  );
  const activeNav = useMemo<{ kind: 'platform'; id: string } | { kind: 'speech' } | undefined>(() => {
    if (selectedNav?.kind === 'speech' && speech) return selectedNav;
    if (selectedNav?.kind === 'platform' && platforms.some(item => item.id === selectedNav.id)) return selectedNav;
    if (defaultModel?.platformId && platforms.some(item => item.id === defaultModel.platformId)) {
      return { kind: 'platform', id: defaultModel.platformId };
    }
    if (platforms[0]) return { kind: 'platform', id: platforms[0].id };
    return undefined;
  }, [selectedNav, speech, platforms, defaultModel]);
  const activePlatformId = activeNav?.kind === 'platform' ? activeNav.id : undefined;
  const platform = platforms.find(item => item.id === activePlatformId);
  const platformModels = useMemo(
    () => catalog?.models.filter(model => model.platformId === activePlatformId) ?? [],
    [catalog, activePlatformId],
  );
  const availableModels = useMemo(
    () => catalog?.models.filter(model => model.available) ?? [],
    [catalog],
  );
  const includesDefault = platformModels.some(model => model.id === catalog?.defaultModelId);

  function confirmDiscard() {
    return !dirty || window.confirm('当前有未保存的配置，离开将放弃这些修改。是否继续？');
  }
  function closeSubview() {
    if (busy || !confirmDiscard()) return;
    setDirty(false);
    setSubview(null);
    requestAnimationFrame(() => {
      if (pageRef.current) pageRef.current.scrollTop = savedScrollTop.current;
      heading.current?.focus();
    });
  }
  function openSubview(next: NonNullable<SubviewState>) {
    if (busy || !confirmDiscard()) return;
    if (!subview && pageRef.current) savedScrollTop.current = pageRef.current.scrollTop;
    setDirty(false);
    setActionError('');
    setNotice(undefined);
    setSubview(next);
  }
  function selectPlatform(id: string) {
    if (busy || (activeNav?.kind === 'platform' && activeNav.id === id) || !confirmDiscard()) return;
    setDirty(false);
    setSubview(null);
    setActionError('');
    setNotice(undefined);
    setSelectedNav({ kind: 'platform', id });
  }
  function selectSpeech() {
    if (busy || activeNav?.kind === 'speech' || !confirmDiscard()) return;
    setDirty(false);
    setSubview(null);
    setActionError('');
    setNotice(undefined);
    setSelectedNav({ kind: 'speech' });
  }
  function edited(value: boolean) {
    setDirty(value);
    if (value) setNotice(undefined);
  }

  async function refresh() {
    const latest = await api<ModelCatalog>('/api/settings/models');
    setCatalog(latest);
    return latest;
  }
  async function syncFrontends(text: string, action?: { label: string; subview: NonNullable<SubviewState> }) {
    const results = await Promise.allSettled([refresh(), saved()]);
    setNotice({
      text: results.some(result => result.status === 'rejected') ? `${text}（列表刷新未完全同步，可稍后重试。）` : text,
      ...(action ? { action } : {}),
    });
  }

  async function savedPlatform(result: ModelPlatform, created: boolean) {
    setCatalog(previous => previous && {
      ...previous,
      version: result.version,
      platforms: previous.platforms?.some(item => item.id === result.id)
        ? previous.platforms.map(item => item.id === result.id ? result : item)
        : [...(previous.platforms ?? []), result],
    });
    setTestResults(previous => {
      if (!previous[result.id]) return previous;
      const next = { ...previous };
      delete next[result.id];
      return next;
    });
    setSelectedNav({ kind: 'platform', id: result.id });
    setDirty(false);
    setSubview(null);
    const hasPreset = Boolean(builtinModel(result));
    const canDiscover = result.configured;
    const followUp = created && (canDiscover || hasPreset)
      ? {
        label: canDiscover ? '立即获取模型' : '选择内置模型',
        subview: { kind: 'import-models' as const, platformId: result.id, source: canDiscover ? 'directory' as const : 'preset' as const },
      }
      : undefined;
    await syncFrontends(created ? `平台「${result.name}」已添加。` : '平台连接配置已保存。', followUp);
  }

  async function savedProfile(profile: ModelProfile) {
    setCatalog(previous => previous && {
      ...previous,
      version: profile.version,
      models: previous.models.some(item => item.id === profile.id)
        ? previous.models.map(item => item.id === profile.id ? profile : item)
        : [...previous.models, profile],
    });
    if (profile.platformId) setSelectedNav({ kind: 'platform', id: profile.platformId });
    setDirty(false);
    setSubview(null);
    await syncFrontends('模型配置已保存，下次发送消息时生效。');
  }

  function imported(result: ModelCatalog, enabled: boolean) {
    setCatalog(result);
    setDirty(false);
    setSubview(null);
    setNotice({ text: enabled ? '所选模型已添加并启用。' : '所选模型已添加，可在下方随时调整容量或启用。' });
    void saved().catch(() => setNotice({ text: '所选模型已添加，重新进入对话可刷新模型列表。' }));
  }

  async function setSystemDefault(modelId: string) {
    if (!catalog || busy || !modelId || modelId === catalog.defaultModelId) return;
    setBusy(true);
    setActionError('');
    setNotice(undefined);
    try {
      setCatalog(await api<ModelCatalog>('/api/settings/default-model', { expectedVersion: catalog.version, modelId }, 'PUT'));
      try {
        await saved();
        setNotice({ text: '系统默认模型已更新。' });
      } catch {
        setNotice({ text: '系统默认模型已更新，对话模型列表暂未刷新。' });
      }
    } catch (error) {
      setActionError(error instanceof Error ? error.message : '系统默认模型更新结果未确认，请刷新核对。');
      if (!(error instanceof ApiFailure) || error.code === 'MODEL_SETTINGS_CONFLICT' || error.code === 'MODEL_SETTINGS_SAVE_FAILED') {
        await Promise.allSettled([refresh(), saved()]);
      }
    } finally { setBusy(false); }
  }

  async function togglePlatformEnabled(target: ModelPlatform) {
    if (!catalog || busy) return;
    setBusy(true);
    setActionError('');
    setNotice(undefined);
    try {
      const result = await api<ModelPlatform>(`/api/settings/platforms/${encodeURIComponent(target.id)}`, {
        name: target.name,
        provider: target.provider,
        baseUrl: target.baseUrl,
        api: target.api,
        authMode: target.authMode,
        httpConfirmed: target.httpConfirmed,
        modelsPath: target.modelsPath ?? '',
        compat: target.compat ?? {},
        enabled: !target.enabled,
        expectedVersion: catalog.version,
      }, 'PUT');
      setCatalog(previous => previous && {
        ...previous,
        version: result.version,
        platforms: previous.platforms?.map(item => item.id === result.id ? result : item),
      });
      await syncFrontends(result.enabled ? `平台「${result.name}」已启用。` : `平台「${result.name}」已停用。`);
    } catch (error) {
      setActionError(error instanceof Error ? error.message : '平台状态更新未确认，请刷新核对。');
      if (!(error instanceof ApiFailure) || error.code === 'MODEL_SETTINGS_CONFLICT' || error.code === 'MODEL_SETTINGS_SAVE_FAILED') {
        await Promise.allSettled([refresh(), saved()]);
      }
    } finally { setBusy(false); }
  }

  async function toggleModelEnabled(model: ModelProfile, owner: ModelPlatform) {
    if (!catalog || busy) return;
    const enabling = model.enabled === false;
    if (enabling && !model.contextReady) {
      openSubview({ kind: 'edit-model', platformId: owner.id, modelId: model.id, focusHint: 'capacity' });
      return;
    }
    setBusy(true);
    setActionError('');
    setNotice(undefined);
    try {
      const result = await api<ModelProfile>(`/api/settings/models/${encodeURIComponent(model.id)}`, {
        platformId: model.platformId ?? owner.id,
        model: model.model,
        enabled: enabling,
        usageConfirmed: true,
        expectedVersion: catalog.version,
      }, 'PUT');
      setCatalog(previous => previous && {
        ...previous,
        version: result.version,
        models: previous.models.map(item => item.id === result.id ? result : item),
      });
      await syncFrontends(enabling ? `模型「${result.displayName || result.model}」已启用。` : `模型「${result.displayName || result.model}」已停用。`);
    } catch (error) {
      setActionError(error instanceof Error ? error.message : '模型状态更新未确认，请刷新核对。');
      if (!(error instanceof ApiFailure) || error.code === 'MODEL_SETTINGS_CONFLICT' || error.code === 'MODEL_SETTINGS_SAVE_FAILED') {
        await Promise.allSettled([refresh(), saved()]);
      }
    } finally { setBusy(false); }
  }

  async function deleteModel(model: ModelProfile) {
    if (!catalog || busy || model.id === catalog.defaultModelId) return;
    if (!window.confirm(`删除模型「${model.displayName || model.model}」？已有对话历史会保留，但继续发送前需要改选其他可用模型。`)) return;
    setBusy(true);
    setActionError('');
    setNotice(undefined);
    try {
      const result = await api<ModelCatalog>('/api/settings/models/' + encodeURIComponent(model.id), { expectedVersion: catalog.version }, 'DELETE');
      setCatalog(result);
      if (subview?.kind === 'edit-model' && subview.modelId === model.id) setSubview(null);
      setNotice({ text: `模型「${model.displayName || model.model}」已删除。` });
      void saved().catch(() => setNotice({ text: '模型已删除，重新进入对话可刷新模型列表。' }));
    } catch (error) {
      setActionError(error instanceof Error ? error.message : '删除结果未确认，请核对模型列表。');
      if (!(error instanceof ApiFailure) || ['MODEL_SETTINGS_CONFLICT', 'MODEL_SETTINGS_SAVE_FAILED', 'MODEL_NOT_FOUND', 'DEFAULT_MODEL_DELETE_FORBIDDEN'].includes(error.code)) {
        await Promise.allSettled([refresh(), saved()]);
      }
    } finally { setBusy(false); }
  }

  async function deletePlatform(target: ModelPlatform) {
    if (!catalog || busy || includesDefault) return;
    const related = platformModels.length ? `及其下的 ${platformModels.length} 个模型` : '';
    const history = platformModels.length ? ' 已有对话会保留，使用这些模型的对话需要改选。' : '';
    if (!window.confirm(`删除「${target.name}」的配置${related}？${target.authMode !== 'none' && target.configured ? '已保存的 API Key 也会删除。' : ''}${history}`)) return;
    setBusy(true);
    setActionError('');
    setNotice(undefined);
    try {
      const result = await api<ModelCatalog>('/api/settings/platforms/' + encodeURIComponent(target.id), { expectedVersion: catalog.version }, 'DELETE');
      setCatalog(result);
      setSubview(null);
      setDirty(false);
      setSelectedNav(undefined);
      setNotice({ text: '平台配置已删除。' });
      void saved().catch(() => setNotice({ text: '平台配置已删除，重新进入对话可刷新模型列表。' }));
    } catch (reason) {
      setActionError(reason instanceof Error ? reason.message : '删除结果未确认，请核对平台列表。');
      if (!(reason instanceof ApiFailure) || ['MODEL_SETTINGS_CONFLICT', 'MODEL_SETTINGS_SAVE_FAILED', 'MODEL_PLATFORM_NOT_FOUND', 'DEFAULT_MODEL_PLATFORM'].includes(reason.code)) {
        await Promise.allSettled([refresh(), saved()]);
      }
    } finally { setBusy(false); }
  }

  async function testConnection(target: ModelPlatform) {
    if (busy || testingPlatformId) return;
    setTestingPlatformId(target.id);
    setActionError('');
    try {
      const result = await api<PlatformConnectionTestResult>(`/api/settings/platforms/${encodeURIComponent(target.id)}/test`, {});
      setTestResults(previous => ({ ...previous, [target.id]: result }));
    } catch (error) {
      setTestResults(previous => ({
        ...previous,
        [target.id]: {
          ok: false,
          latencyMs: 0,
          category: 'network',
          message: error instanceof Error ? error.message : '连接测试未能完成，请重试。',
        },
      }));
    } finally {
      setTestingPlatformId('');
    }
  }

  async function refreshSpeech() {
    const latest = await api<SpeechSettingsView>('/api/settings/speech');
    setSpeech(latest);
    return latest;
  }

  async function savedSpeech(next: SpeechSettingsView) {
    setSpeech(next);
    setSpeechTestResult(undefined);
    setSelectedNav({ kind: 'speech' });
    setDirty(false);
    setSubview(null);
    setActionError('');
    setNotice({
      text: next.available
        ? `已保存语音识别配置「${next.model}」。`
        : next.enabled && next.authMode === 'apiKey' && !next.hasApiKey
          ? `已保存语音识别配置「${next.model}」，请补齐 API Key。`
          : `已保存语音识别配置「${next.model}」（当前已停用）。`,
    });
    await saved();
  }

  async function clearedSpeech(next: SpeechSettingsView) {
    setSpeech(next);
    setSpeechTestResult(undefined);
    setSelectedNav({ kind: 'speech' });
    setDirty(false);
    setSubview(null);
    setActionError('');
    setNotice({ text: '已清除语音识别配置。' });
    await saved();
  }

  async function clearSpeechFromDetail() {
    if (!speech || !speech.configured || busy) return;
    if (!window.confirm('确认清除语音识别配置？已保存的密钥将同步删除。')) return;
    setBusy(true);
    setActionError('');
    setNotice(undefined);
    try {
      const next = await api<SpeechSettingsView>('/api/settings/speech', { expectedVersion: speech.version }, 'DELETE');
      await clearedSpeech(next);
    } catch (error) {
      setActionError(error instanceof Error ? error.message : '清除语音识别配置失败，请重试。');
      if (error instanceof ApiFailure && error.code === 'SPEECH_SETTINGS_CONFLICT') {
        await Promise.allSettled([refreshSpeech(), saved()]);
      }
    } finally {
      setBusy(false);
    }
  }

  async function toggleSpeechEnabled() {
    if (!speech || !speech.configured || busy) return;
    if (!speech.enabled && speech.authMode === 'apiKey' && !speech.hasApiKey) {
      openSubview({ kind: 'edit-speech' });
      return;
    }
    setBusy(true);
    setActionError('');
    setNotice(undefined);
    try {
      const next = await api<SpeechSettingsView>('/api/settings/speech', {
        expectedVersion: speech.version,
        protocol: speech.protocol,
        enabled: !speech.enabled,
        baseUrl: speech.baseUrl,
        ...(speech.transcriptionPath ? { transcriptionPath: speech.transcriptionPath } : {}),
        model: speech.model,
        authMode: speech.authMode,
        ...(speech.baseUrl.startsWith('http:') ? { httpConfirmed: Boolean(speech.httpConfirmed) } : {}),
        ...(speech.language ? { language: speech.language } : {}),
        ...(speech.prompt ? { prompt: speech.prompt } : {}),
      }, 'PUT');
      setSpeech(next);
      setNotice({ text: next.available ? '已启用语音识别。' : '已停用语音识别。' });
      await saved();
    } catch (error) {
      setActionError(error instanceof Error ? error.message : '语音识别状态更新失败，请重试。');
      if (error instanceof ApiFailure && error.code === 'SPEECH_SETTINGS_CONFLICT') {
        await Promise.allSettled([refreshSpeech(), saved()]);
      }
    } finally {
      setBusy(false);
    }
  }

  async function testSpeechConnection() {
    if (!speech || !speech.configured || busy || speechTesting) return;
    setSpeechTesting(true);
    setActionError('');
    try {
      const result = await api<SpeechConnectionTestResult>('/api/settings/speech/test', {});
      setSpeechTestResult(result);
    } catch (error) {
      setSpeechTestResult({
        ok: false,
        latencyMs: 0,
        resolvedPath: speech.transcriptionPath || '/v1/audio/transcriptions',
        category: 'network',
        message: error instanceof Error ? error.message : '语音连接测试未能完成，请重试。',
      });
    } finally {
      setSpeechTesting(false);
    }
  }

  const subviewPlatform = subview && 'platformId' in subview ? platforms.find(item => item.id === subview.platformId) : undefined;
  const subviewPlatformModels = useMemo(
    () => (subviewPlatform && catalog ? catalog.models.filter(model => model.platformId === subviewPlatform.id) : []),
    [catalog, subviewPlatform],
  );
  const currentTest = platform ? testResults[platform.id] : undefined;
  const platformPreset = platform ? builtinModel(platform) : undefined;
  const defaultStatus = defaultModel && defaultPlatform ? modelStatus(defaultModel, defaultPlatform) : undefined;

  function switchEditedModel(nextModelId: string) {
    if (!subview || subview.kind !== 'edit-model' || nextModelId === subview.modelId) return;
    if (busy || !confirmDiscard()) return;
    setDirty(false);
    setActionError('');
    setNotice(undefined);
    setSubview({ kind: 'edit-model', platformId: subview.platformId, modelId: nextModelId });
  }

  return <section ref={pageRef} id={domId('model-management')} tabIndex={-1} className="model-management-page" aria-labelledby={subview ? undefined : 'model-management-title'} aria-label={subview ? '模型管理' : undefined}>
    {subview && (catalog || (subview.kind === 'edit-speech' && speech)) ? <ModelSubpage
      title={subview.kind === 'add-platform' ? '添加平台'
        : subview.kind === 'edit-platform' ? `编辑连接 · ${subviewPlatform?.name ?? ''}`
        : subview.kind === 'add-model' ? `手动添加模型 · ${subviewPlatform?.name ?? ''}`
        : subview.kind === 'edit-model' ? '编辑模型'
        : subview.kind === 'edit-speech' ? '配置语音识别（ASR）'
        : `导入模型 · ${subviewPlatform?.name ?? ''}`}
      subtitle={subview.kind === 'add-model' && subviewPlatform ? `${subviewPlatform.api === 'anthropic-messages' ? 'Anthropic Messages' : 'OpenAI Completions'} · ${subviewPlatform.baseUrl}`
        : subview.kind === 'edit-speech' ? 'OpenAI 兼容语音识别服务配置。' : undefined}
      backLabel={subviewPlatform ? subviewPlatform.name : '模型管理'}
      headerExtra={subview.kind === 'edit-model' && catalog && subviewPlatformModels.length > 1 ? <label className="model-subpage-switcher">
        <span>切换模型</span>
        <select aria-label="切换编辑模型" value={subview.modelId} disabled={busy} onChange={event => switchEditedModel(event.target.value)}>
          {subviewPlatformModels.map(item => <option key={item.id} value={item.id}>
            {item.displayName || item.model}{item.id === catalog.defaultModelId ? '（系统默认）' : ''}
          </option>)}
        </select>
      </label> : undefined}
      disabled={busy}
      back={closeSubview}
    >
      {subview.kind === 'add-platform' && catalog && <PlatformSettings key="new" catalogVersion={catalog.version} saved={savedPlatform} edited={edited} busy={setBusy} cancel={closeSubview} />}
      {subview.kind === 'edit-platform' && catalog && subviewPlatform && <PlatformSettings key={subviewPlatform.id} platform={subviewPlatform} catalogVersion={catalog.version} saved={savedPlatform} edited={edited} busy={setBusy} cancel={closeSubview} />}
      {subview.kind === 'add-model' && subviewPlatform && <ModelSettings key={`new:${subviewPlatform.id}`} profileId="new" creating platforms={platforms} initialPlatformId={subviewPlatform.id} saved={savedProfile} edited={edited} busy={setBusy} cancel={closeSubview} />}
      {subview.kind === 'edit-model' && subviewPlatform && <ModelSettings key={subview.modelId} profileId={subview.modelId} creating={false} platforms={platforms} initialPlatformId={subviewPlatform.id} focusHint={subview.focusHint} saved={savedProfile} edited={edited} busy={setBusy} cancel={closeSubview} />}
      {subview.kind === 'import-models' && catalog && subviewPlatform && <PlatformModelDiscovery key={`${subviewPlatform.id}:${subview.source}`} platform={subviewPlatform} version={catalog.version}
        existing={new Set(catalog.models.filter(item => item.platformId === subviewPlatform.id).map(item => item.model))}
        initialSource={subview.source} imported={imported} busy={setBusy} blocked={busy}
        manual={() => { setDirty(false); setSubview({ kind: 'add-model', platformId: subviewPlatform.id }); }}
        refresh={async () => { await refresh(); }}
        cancel={closeSubview} />}
      {subview.kind === 'edit-speech' && speech && <SpeechSettingsForm key={speech.version} settings={speech} saved={savedSpeech} cleared={clearedSpeech} edited={edited} busy={setBusy} cancel={closeSubview} />}
    </ModelSubpage> : <div className="model-management-inner">
      <header className="model-page-header">
        <div className="model-page-title">
          <h1 ref={heading} tabIndex={-1} id="model-management-title">模型管理</h1>
          {catalog && <p className="model-page-summary">
            {platforms.length} 个对话平台 · {availableModels.length} 个可用模型{speech?.available ? ' · 语音识别已启用' : ''}
          </p>}
        </div>
      </header>

      {catalog && <section className="model-overview-bar" aria-label="系统默认模型">
        <div className="model-overview-inline" title="新对话默认（用户未设个人默认时）与后台作业使用此模型；切换后不影响已有历史对话。">
          <span className="model-overview-eyebrow"><Star size={14} aria-hidden="true" />系统默认</span>
          <strong>{defaultModel ? `${defaultPlatform?.name ?? defaultModel.platformName ?? defaultModel.provider} · ${defaultModel.displayName || defaultModel.model}` : '未配置'}</strong>
          {defaultModel && defaultStatus && <span className={`model-status model-status-${defaultStatus.tone}`}>
            {defaultStatus.text}
          </span>}
        </div>
        {defaultModel && !defaultModel.available && defaultPlatform && <button type="button" className="text-action model-inline-btn" disabled={busy}
          onClick={() => openSubview(!defaultPlatform.configured
            ? { kind: 'edit-platform', platformId: defaultPlatform.id }
            : { kind: 'edit-model', platformId: defaultPlatform.id, modelId: defaultModel.id, focusHint: !defaultModel.contextReady ? 'capacity' : undefined })}>
          去配置
        </button>}
      </section>}

      {notice && <div className="model-banner-row is-success model-pane-notice" role="status">
        <div className="model-banner-content">
          <CheckCircle2 size={15} aria-hidden="true" />
          <span>{notice.text}</span>
        </div>
        <div className="model-pane-actions">
          {notice.action && <button type="button" className="text-action model-inline-btn" disabled={busy} onClick={() => openSubview(notice.action!.subview)}>{notice.action.label}</button>}
          <button type="button" className="icon-button model-banner-close" aria-label="关闭提示" onClick={() => setNotice(undefined)}><X size={14} aria-hidden="true" /></button>
        </div>
      </div>}
      {actionError && <div className="model-banner-row is-error model-pane-notice" role="alert">
        <div className="model-banner-content">
          <CircleAlert size={15} aria-hidden="true" />
          <span>{actionError}</span>
        </div>
        <button type="button" className="icon-button model-banner-close" aria-label="关闭错误提示" onClick={() => setActionError('')}><X size={14} aria-hidden="true" /></button>
      </div>}

      {!catalog ? loadError ? <div className="model-empty-card">
        <p className="resource-error" role="alert">{loadError}</p>
        <button type="button" className="text-action" onClick={() => { setLoadError(''); setReload(value => value + 1); }}>重试</button>
      </div> : <p className="resource-help" role="status">正在读取平台与模型目录…</p> : <div className="model-workspace-grid">
        <aside className="model-platform-rail" aria-label="模型分类导航">
          <div className="model-rail-group">
            <div className="model-rail-header">
              <div className="model-rail-header-title">
                <h2>对话模型</h2>
              </div>
              {platforms.length > 0 && <button type="button" className="text-action model-inline-btn model-rail-add-btn" disabled={busy} onClick={() => openSubview({ kind: 'add-platform' })}>
                <Plus size={14} aria-hidden="true" />添加平台
              </button>}
            </div>
            {platforms.length > 0 ? <ul className="model-rail-list" aria-label="平台列表">
              {platforms.map(item => {
                const related = catalog.models.filter(model => model.platformId === item.id);
                const readyCount = related.filter(model => model.available).length;
                const hasDefault = related.some(model => model.id === catalog.defaultModelId);
                const selected = activeNav?.kind === 'platform' && item.id === activeNav.id;
                return <li key={item.id}>
                  <button type="button" className={`model-rail-item${selected ? ' is-selected' : ''}`} aria-current={selected ? 'true' : undefined} onClick={() => selectPlatform(item.id)}>
                    <div className="model-rail-item-top">
                      <span className={item.enabled && item.configured ? 'model-rail-dot is-ready' : !item.configured && item.enabled ? 'model-rail-dot is-warn' : 'model-rail-dot'} aria-hidden="true" />
                      <strong>{item.name}</strong>
                      {hasDefault && <span className="model-default-label">默认</span>}
                    </div>
                    <div className="model-rail-item-meta">
                      <span>{related.length} 个模型 · {readyCount} 可用</span>
                      <span className={!item.configured && item.enabled ? 'model-fact-warn' : undefined}>{!item.enabled ? '已停用' : !item.configured ? '缺 Key' : '已启用'}</span>
                    </div>
                  </button>
                </li>;
              })}
            </ul> : <p className="model-rail-empty">暂无平台</p>}
          </div>

          {speech && (() => {
            const meta = speechNavMeta(speech);
            const selected = activeNav?.kind === 'speech';
            return <div className="model-rail-group">
              <div className="model-rail-header">
                <div className="model-rail-header-title">
                  <h2>辅助能力</h2>
                </div>
              </div>
              <ul className="model-rail-list" aria-label="辅助能力列表">
                <li>
                  <button type="button" className={`model-rail-item${selected ? ' is-selected' : ''}`} aria-current={selected ? 'true' : undefined} onClick={selectSpeech}>
                    <div className="model-rail-item-top">
                      <span className={meta.dot === 'ready' ? 'model-rail-dot is-ready' : meta.dot === 'warn' ? 'model-rail-dot is-warn' : 'model-rail-dot'} aria-hidden="true" />
                      <strong>语音识别</strong>
                    </div>
                    <div className="model-rail-item-meta">
                      <span className="model-rail-ellipsis">{meta.primaryText}</span>
                      {meta.secondaryText && <span className={meta.dot === 'warn' ? 'model-fact-warn' : undefined}>{meta.secondaryText}</span>}
                    </div>
                  </button>
                </li>
              </ul>
            </div>;
          })()}
        </aside>

        <div className="model-platform-workspace">
          {activeNav?.kind === 'speech' && speech ? <SpeechDetailPane
            settings={speech}
            busy={busy}
            testing={speechTesting}
            testResult={speechTestResult}
            onClearTest={() => setSpeechTestResult(undefined)}
            onTest={() => void testSpeechConnection()}
            onToggleEnabled={() => void toggleSpeechEnabled()}
            onEdit={() => openSubview({ kind: 'edit-speech' })}
            onClear={() => void clearSpeechFromDetail()}
          /> : !platforms.length ? <div className="model-empty-card">
            <Cpu size={24} aria-hidden="true" />
            <h2>尚未配置任何模型平台</h2>
            <p>先添加平台并选择认证方式，即可获取或手动添加模型供对话使用。</p>
            <button type="button" className="primary-action" onClick={() => openSubview({ kind: 'add-platform' })}>
              <Plus size={16} aria-hidden="true" />添加平台
            </button>
          </div> : platform && <>
            <section className="model-platform-card" aria-labelledby="platform-workspace-title">
              <div className="model-platform-card-head">
                <div className="model-platform-card-title">
                  <h2 id="platform-workspace-title">{platform.name}</h2>
                  <span className="model-protocol-pill">{platform.api === 'anthropic-messages' ? 'Anthropic Messages' : 'OpenAI Completions'}</span>
                  <button type="button" role="switch" aria-checked={platform.enabled} aria-label={`启用或停用平台 ${platform.name}`}
                    className={`model-toggle${platform.enabled ? ' is-on' : ''}`} disabled={busy} onClick={() => void togglePlatformEnabled(platform)}>
                    <span className="model-toggle-track" aria-hidden="true"><span className="model-toggle-thumb" /></span>
                    <span>{platform.enabled ? '已启用' : '已停用'}</span>
                  </button>
                </div>
                <div className="model-pane-actions">
                  <button type="button" className="text-action model-inline-btn" disabled={busy || Boolean(testingPlatformId) || !platform.configured}
                    title={!platform.configured ? '请先保存 API Key 后测试连接' : '检查模型目录是否可访问，不消耗推理 Token'}
                    onClick={() => void testConnection(platform)}>
                    <Activity size={14} aria-hidden="true" />{testingPlatformId === platform.id ? '测试中…' : '测试连接'}
                  </button>
                  <button type="button" className="text-action model-inline-btn" disabled={busy} onClick={() => openSubview({ kind: 'edit-platform', platformId: platform.id })}>
                    <Pencil size={14} aria-hidden="true" />编辑连接
                  </button>
                  <span className="model-action-sep" aria-hidden="true" />
                  <button type="button" className="text-action danger-action model-inline-btn" disabled={busy || includesDefault}
                    title={includesDefault ? '此平台包含系统默认模型，将其他平台的模型设为系统默认后可删除。' : undefined}
                    onClick={() => void deletePlatform(platform)}>
                    <Trash2 size={14} aria-hidden="true" />删除平台
                  </button>
                </div>
              </div>

              <dl className={platform.modelsPath ? 'model-facts-inline has-models-path' : 'model-facts-inline'}>
                <div><dt>API 地址</dt><dd><code>{platform.baseUrl}</code></dd></div>
                {platform.authMode === 'none'
                  ? <div><dt>认证方式</dt><dd className="model-fact-ok">无需认证</dd></div>
                  : <div><dt>API Key</dt><dd className={platform.configured ? 'model-fact-ok' : 'model-fact-warn'}>{platform.configured ? '已保存' : '未配置'}</dd></div>}
                {platform.modelsPath && <div><dt>模型目录</dt><dd><code>{platform.modelsPath}</code></dd></div>}
              </dl>

              {currentTest && <div className={`model-test-result ${currentTest.ok ? 'is-ok' : 'is-fail'}`} role="status">
                {currentTest.ok ? <CheckCircle2 size={15} aria-hidden="true" /> : <CircleAlert size={15} aria-hidden="true" />}
                <span>
                  {currentTest.message}
                  {currentTest.resolvedPath && !currentTest.message.includes(currentTest.resolvedPath) && <code> {currentTest.resolvedPath}</code>}
                  （{currentTest.latencyMs}ms）
                </span>
                <button type="button" className="icon-button model-banner-close" aria-label="关闭测试结果" onClick={() => setTestResults(previous => {
                  const next = { ...previous }; delete next[platform.id]; return next;
                })}><X size={14} aria-hidden="true" /></button>
              </div>}
            </section>

            <section className="model-platform-card model-list-card" aria-label="平台模型">
              <div className="model-pane-heading">
                <div className="model-pane-title">
                  <h3>平台模型</h3>
                  <span className="model-count-pill">{platformModels.length}</span>
                </div>
                <div className="model-pane-actions">
                  <button type="button" className="text-action model-inline-btn" disabled={busy} onClick={() => openSubview({ kind: 'add-model', platformId: platform.id })}>
                    <Plus size={14} aria-hidden="true" />手动添加
                  </button>
                  {platformPreset && !platform.configured && <button type="button" className="primary-action model-inline-btn" disabled={busy}
                    onClick={() => openSubview({ kind: 'import-models', platformId: platform.id, source: 'preset' })}>
                    <Download size={14} aria-hidden="true" />选择内置模型
                  </button>}
                  {platform.configured && <button type="button" className="primary-action model-inline-btn" disabled={busy}
                    onClick={() => openSubview({ kind: 'import-models', platformId: platform.id, source: 'directory' })}>
                    <Download size={14} aria-hidden="true" />获取模型
                  </button>}
                  {!platformPreset && !platform.configured && <button type="button" className="primary-action model-inline-btn" disabled
                    title="请先保存平台 API Key 后获取模型">
                    <Download size={14} aria-hidden="true" />获取模型
                  </button>}
                </div>
              </div>
              {platformModels.length > 0 ? <ul className="model-item-list" aria-label="已添加模型">
                {platformModels.map(model => {
                  const isDefault = model.id === catalog.defaultModelId;
                  const display = model.displayName || model.model || '未配置模型';
                  const status = modelStatus(model, platform);
                  return <li key={model.id} className="model-item-row">
                    <div className="model-item-main">
                      <div className="model-item-title">
                        <strong>{display}</strong>
                        {isDefault && <span className="model-default-label">系统默认</span>}
                        <span className={`model-status model-status-${status.tone}`}>{status.text}</span>
                      </div>
                      <div className="model-item-sub">
                        <code>{model.model}</code>
                        <span className="model-spec-pill">{formatCapacity(model)}</span>
                        {model.thinkingExplicit && model.thinkingMode && <span className="model-spec-pill">思考：{model.thinkingMode === 'off' ? '关' : model.thinkingMode}</span>}
                      </div>
                    </div>
                    <div className="model-item-actions">
                      <button type="button" role="switch" aria-checked={model.enabled !== false} aria-label={`启用或停用模型 ${display}`}
                        className={`model-toggle model-toggle-compact${model.enabled !== false ? ' is-on' : ''}`} disabled={busy}
                        title={model.enabled === false && !model.contextReady ? '需先补齐容量，点击前往编辑' : undefined}
                        onClick={() => void toggleModelEnabled(model, platform)}>
                        <span className="model-toggle-track" aria-hidden="true"><span className="model-toggle-thumb" /></span>
                      </button>
                      {!isDefault && model.available && <button type="button" className="text-action model-inline-btn" title="设为系统默认模型" disabled={busy} onClick={() => void setSystemDefault(model.id)}>设为默认</button>}
                      <button type="button" className="text-action model-inline-btn" aria-label={'编辑模型 ' + display} disabled={busy}
                        onClick={() => openSubview({ kind: 'edit-model', platformId: platform.id, modelId: model.id })}>编辑</button>
                      <span className="model-action-sep" aria-hidden="true" />
                      <button type="button" className="text-action danger-action model-inline-btn" aria-label={'删除模型 ' + display} disabled={busy || isDefault}
                        title={isDefault ? '当前系统默认模型不能删除，请先切换其他模型为系统默认' : undefined}
                        onClick={() => void deleteModel(model)}>删除</button>
                    </div>
                  </li>;
                })}
              </ul> : <div className="model-list-empty">
                <p>{platform.configured ? '暂无模型，可通过上方「获取模型」或「手动添加」配置。' : '暂无模型，保存 API Key 后可自动获取，或先手动添加。'}</p>
              </div>}
            </section>
          </>}
        </div>
      </div>}
    </div>}
  </section>;
}

export { ModelCatalogSettings as ModelManagementPage };
