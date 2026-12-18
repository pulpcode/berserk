import { randomUUID } from '../random-uuid';
import { useVehicleMotion } from './useVehicleMotion';
import { LoadingIndicator } from '../LoadingIndicator';
import { AnalysisPanel } from './AnalysisPanel';
import type { AnalysisMapState } from './analysis-runtime';
import type { AnnotationMapState } from '../annotations/map-runtime';
import { createPortal } from 'react-dom';
import './canvas-workspace.css';
import { AlertCircle, AlertTriangle, Building2, ChevronDown, Crosshair, Droplets, Hexagon, Layers, MapPin, Route, Truck, X } from 'lucide-react';
import { MapTransferContext } from './map-transfer';
import { lazy, Suspense, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { ContextCatalog, ContextQueryResult, MapConfig, SituationObject, SituationQueryParams, ContextRef, InformationDetail } from '../../contracts/context';
import type { TaskContext } from '../../contracts/access';
import { checkResponse, useApi } from '../api';
import { refKey, type MapReference } from './evidence';
import { mergeSituationParts, objectStatus, positionNote, readSituation, resourceTypeLabel, sourceCategories, sourceCategory, taskQueries, uniqueObjects, visibleSourceCategories, type SourceResult } from './map-data';
import { MapChromeRegion } from './MapChrome';
import { SourceTree } from './SourceTree';
import { SourceResourceDetails } from './SourceResourceDetails';

const Canvas = lazy(() => import('./MapCanvas'));
const categoryLabelMap = Object.fromEntries(sourceCategories);

function sourceCategoryIcon(item: SituationObject) {
  switch (sourceCategory(item)) {
    case 'vehicle': return <Truck size={16} aria-hidden="true" />;
    case 'facility': return <Building2 size={16} aria-hidden="true" />;
    case 'road': return <Route size={16} aria-hidden="true" />;
    case 'hydrant': return <Droplets size={16} aria-hidden="true" />;
    case 'area': return <Hexagon size={16} aria-hidden="true" />;
    default: return <MapPin size={16} aria-hidden="true" />;
  }
}

function detailStatusTone(item: SituationObject, status: string): string {
  if ('passability' in item.properties && item.properties.passability === 'closed') return 'tone-danger';
  if ('executionState' in item.properties && item.properties.executionState === 'blocked') return 'tone-danger';
  if (status.includes('限制') || status.includes('待确认') || status.includes('不可用')) return 'tone-warning';
  if (status.includes('可通行') || status.includes('来源声明可用') || status.includes('已到场')) return 'tone-success';
  if (status.includes('任务占用') || status.includes('可用车辆')) return 'tone-info';
  return '';
}

export interface SituationViewProps {
  taskId?: string;
  readOnly?: boolean;
  sourceActions?: (item: SituationObject) => ReactNode;
  analysis?: AnalysisMapState;
  workspaceControls?: ReactNode;
  focusRequest?: number;
  floating?: boolean;
  selectSource?: () => void;
  contentPanelTarget?: HTMLElement | null;
  contentPanelOpen?: boolean;
  openContentPanel?: () => void;
  closeContentPanel?: () => void;
  sourceVisibility?: (visible: boolean) => void;
  annotationSelected?: boolean;
  annotations?: AnnotationMapState;
  sourceVisible?: boolean;
  toolbarTarget?: HTMLElement | null;
  taskContext?: TaskContext;
  taskMode?: boolean;
  initial?: MapReference;
  compact?: boolean;
  reference: (item: SituationObject) => void;
  refreshToken?: number;
  treeFilter?: string;
  externalSelect?: { key: string; token: number };
  onSourceSnapshot?: (objects: SituationObject[], catalog?: ContextCatalog) => void;
}

export default function SituationView({
  taskId, readOnly = false, sourceActions, analysis, workspaceControls, toolbarTarget: _toolbarTarget,
  taskContext, taskMode = false, initial, compact = false, reference, annotations, annotationSelected = false,
  sourceVisible = true, contentPanelTarget, contentPanelOpen, openContentPanel, closeContentPanel,
  sourceVisibility, floating = false, selectSource, focusRequest, refreshToken, treeFilter, externalSelect, onSourceSnapshot,
}: SituationViewProps) {
  void _toolbarTarget;
  const transfer = useContext(MapTransferContext);
  const [restored] = useState(transfer?.initial?.situation);
  const updateSnapshot = transfer?.update;
  const root = useRef<HTMLElement>(null);
  const sourceTrigger = useRef<HTMLButtonElement | null>(null);
  const detailClose = useRef<HTMLButtonElement>(null);
  const [localPanel, setLocalPanel] = useState<HTMLElement | null>(null);
  const [panelOpen, setPanelOpen] = useState(restored?.panelOpen ?? false);
  const panelButton = useRef<HTMLButtonElement>(null);
  const [localSourceVisible, setLocalSourceVisible] = useState(restored?.sourceVisible ?? true);
  const [locateRequest, setLocateRequest] = useState(0);
  const visible = sourceVisibility ? sourceVisible : localSourceVisible;
  const setSourceVisible = sourceVisibility || setLocalSourceVisible;
  const openPanel = () => { if (openContentPanel) openContentPanel(); else setPanelOpen(true); };
  const [dismissedInitial, setDismissedInitial] = useState('');
  const client = useApi();
  const [catalog, setCatalog] = useState<ContextCatalog>();
  const [config, setConfig] = useState<MapConfig>();
  const [setupError, setSetupError] = useState('');
  const [source, setSource] = useState(restored?.source ?? initial?.ref.systemId ?? '');
  const [area, setArea] = useState(restored?.area ?? '');
  const [all, setAll] = useState(restored?.all ?? !taskMode);
  const [revision, setRevision] = useState(0);
  const [selected, setSelected] = useState(restored?.selected ?? (initial ? refKey(initial.ref) : ''));
  const [sourceState, setSourceState] = useState<{ key: string; values: Record<string, SourceResult> }>();
  const [errorState, setErrorState] = useState<{ key: string; values: Record<string, string> }>();
  const [busy, setBusy] = useState(false);
  const [seenRefreshToken, setSeenRefreshToken] = useState(refreshToken);
  if (refreshToken !== undefined && refreshToken !== seenRefreshToken) {
    setSeenRefreshToken(refreshToken);
    setRevision(value => value + 1);
  }
  const [seenExternalToken, setSeenExternalToken] = useState<number>();
  if (externalSelect && externalSelect.token !== seenExternalToken) {
    setSeenExternalToken(externalSelect.token);
    setSelected(externalSelect.key);
  }
  useEffect(() => {
    if (!externalSelect) return;
    const frame = requestAnimationFrame(() => detailClose.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [externalSelect]);
  useEffect(() => {
    if (!annotationSelected) return;
    let active = true;
    queueMicrotask(() => { if (active) { setSelected(''); sourceTrigger.current = null; } });
    return () => { active = false; };
  }, [annotationSelected]);

  const [layers, setLayers] = useState<string[]>(restored?.layers ?? sourceCategories.map(([kind]) => kind));
  const generation = useRef(0);
  const contextKey = JSON.stringify(taskContext || null);
  const taskQuery = taskId ? `?taskId=${encodeURIComponent(taskId)}` : '';
  const stableContext = useMemo(() => JSON.parse(contextKey) as TaskContext | undefined, [contextKey]);
  const restoringReference = !initial && !focusRequest && !!restored?.initial;
  const initialKey = JSON.stringify((restoringReference ? restored.initial : initial) || null);
  const referenceKey = JSON.stringify([initialKey, focusRequest || 0]);
  const stableInitial = useMemo(
    () => referenceKey === dismissedInitial ? undefined : JSON.parse(initialKey) as MapReference | undefined,
    [initialKey, referenceKey, dismissedInitial],
  );
  useLayoutEffect(() => {
    updateSnapshot?.({
      situation: {
        source, area, all, sourceVisible: visible, layers, selected, initial: stableInitial ?? undefined, panelOpen,
      },
    });
  }, [updateSnapshot, source, area, all, visible, layers, selected, stableInitial, panelOpen]);
  useEffect(() => {
    if (!stableInitial || restoringReference) return;
    let active = true;
    queueMicrotask(() => {
      if (active) {
        sourceTrigger.current = null;
        setLocateRequest(value => value + 1);
        setDismissedInitial('');
        setSelected(refKey(stableInitial.ref));
        setSource(stableInitial.ref.systemId);
        setSourceVisible(true);
        setLayers(old => [...new Set([...old, ...(stableInitial.ref.objectType === 'resource' ? ['resource', 'vehicle', 'facility', 'hydrant'] : [stableInitial.ref.objectType])])]);
      }
    });
    return () => { active = false; };
  }, [stableInitial, setSourceVisible, restoringReference]);

  const scopeKey = JSON.stringify({ taskId, source, area, all, contextKey, initial: stableInitial });
  const sources = useMemo(() => sourceState?.key === scopeKey ? sourceState.values : {}, [sourceState, scopeKey]);
  const errors = errorState?.key === scopeKey ? errorState.values : {};
  const setSources = useCallback((fn: (old: Record<string, SourceResult>) => Record<string, SourceResult>) => setSourceState(old => ({ key: scopeKey, values: fn(old?.key === scopeKey ? old.values : {}) })), [scopeKey]);
  const setErrors = useCallback((fn: (old: Record<string, string>) => Record<string, string>) => setErrorState(old => ({ key: scopeKey, values: fn(old?.key === scopeKey ? old.values : {}) })), [scopeKey]);

  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        const [cat, conf] = await Promise.all(['/api/context/catalog', '/api/context/map-config'].map(async path => (await checkResponse(await client.request(client.url(path), { signal: controller.signal, cache: 'no-store' }))).json()));
        if (!controller.signal.aborted) {
          setCatalog(old => JSON.stringify(old) === JSON.stringify(cat) ? old : cat);
          setConfig(old => JSON.stringify(old) === JSON.stringify(conf) ? old : conf);
          setSetupError('');
        }
      } catch (error) {
        if (!controller.signal.aborted) setSetupError(error instanceof Error ? error.message : '地图配置读取失败');
      }
    }
    void load();
    return () => controller.abort();
  }, [client, revision]);

  const systems = catalog?.systems.filter(system => system.capabilities.includes('situation_current')) || [];
  const hasRange = Boolean(taskContext?.businessRefs?.length || taskContext?.focus?.areaIds?.length);

  useEffect(() => {
    if (!catalog || (taskMode && !all && !hasRange && !area && !stableInitial)) return;
    const token = ++generation.current;
    const controller = new AbortController();
    let pending = false;
    let readId = '';
    let sceneRead = false;
    let nextReadAt = 0;
    const transport = async (params: SituationQueryParams) => (await checkResponse(await client.request(client.url(`/api/context/situation${taskQuery}`), { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-axon-read-id': readId, 'x-axon-map-display': '1' }, body: JSON.stringify(params), signal: controller.signal }))).json() as Promise<ContextQueryResult>;
    // Only the first read for this scope or explicit refresh needs visible feedback.
    let foreground = true;
    const refresh = async () => {
      if (pending || Date.now() < nextReadAt || document.visibilityState === 'hidden' || !root.current?.getClientRects().length) return;
      pending = true;
      const startedAt = Date.now();
      readId = randomUUID();
      if (foreground) setBusy(true);
      try {
        let queries: SituationQueryParams[] = stableInitial
          ? [{ systemId: stableInitial.ref.systemId, mode: 'current', objectRefs: [stableInitial.ref] }]
          : all || area
            ? catalog.systems.filter(s => s.capabilities.includes('situation_current') && (!source || s.id === source)).map(s => ({ systemId: s.id, mode: 'current', ...(area ? { areaIds: [area] } : {}) }))
            : taskQueries(catalog, stableContext);
        if (!all && !stableInitial && stableContext?.businessRefs) {
          for (const report of stableContext.businessRefs.filter(ref => ref.objectType === 'report')) {
            try {
              const response = await checkResponse(await client.request(client.url(`/api/context/reports/${encodeURIComponent(report.systemId)}/${encodeURIComponent(report.objectId)}${taskQuery}`), { signal: controller.signal, cache: 'no-store', headers: { 'x-axon-read-id': readId, 'x-axon-map-display': '1' } }));
              const envelope = await response.json() as ContextQueryResult;
              if (!controller.signal.aborted && token === generation.current) setErrors(old => ({ ...old, [report.systemId]: '' }));
              const refs = (envelope.data as InformationDetail).item.objectRefs;
              for (const systemId of new Set(refs.map(ref => ref.systemId))) queries.push({ systemId, mode: 'current', objectRefs: refs.filter(ref => ref.systemId === systemId) });
            } catch (error) {
              if (!controller.signal.aborted && token === generation.current) setErrors(old => ({ ...old, [report.systemId]: error instanceof Error ? error.message : '报告引用读取失败' }));
            }
          }
        }
        if (source && !stableInitial) queries = queries.filter(query => query.systemId === source);
        for (const id of new Set(queries.map(query => query.systemId))) {
          try {
            const parts = await Promise.all(queries.filter(query => query.systemId === id).map(query => readSituation(transport, query)));
            if (controller.signal.aborted || token !== generation.current) return;
            const merged = mergeSituationParts(parts);
            sceneRead ||= Boolean(merged.snapshotClock);
            setSources(old => old[id]?.snapshotClock && merged.snapshotClock && JSON.stringify(old[id].snapshotClock) === JSON.stringify(merged.snapshotClock) ? old : ({ ...old, [id]: merged }));
            setErrors(old => ({ ...old, [id]: '' }));
          } catch (error) {
            if (!controller.signal.aborted && token === generation.current) {
              if (error && typeof error === 'object' && 'status' in error && [401, 403, 404].includes(Number(error.status))) setSources(old => Object.fromEntries(Object.entries(old).filter(([key]) => key !== id)));
              setErrors(old => ({ ...old, [id]: error instanceof Error ? error.message : '态势更新失败' }));
            }
          }
        }
      } finally {
        pending = false;
        nextReadAt = startedAt + (sceneRead ? 1000 : 15000);
        if (foreground && !controller.signal.aborted && token === generation.current) { setBusy(false); foreground = false; }
      }
    };
    const visibleRefresh = () => { nextReadAt = 0; void refresh(); };
    void refresh();
    const timer = window.setInterval(() => void refresh(), 1000);
    document.addEventListener('visibilitychange', visibleRefresh);
    return () => {
      controller.abort();
      if (foreground && pending) setBusy(false);
      clearInterval(timer);
      document.removeEventListener('visibilitychange', visibleRefresh);
    };
  }, [client, taskQuery, catalog, revision, taskMode, hasRange, all, area, stableInitial, source, stableContext, setSources, setErrors]);

  // Query results own the tree, selection and counts; local visibility only affects map geometry.
  const objects = useMemo(() => uniqueObjects(Object.values(sources).flatMap(value => value.items)), [sources]);
  useEffect(() => { onSourceSnapshot?.(objects, catalog); }, [objects, catalog, onSourceSnapshot]);
  const displayObjects = useVehicleMotion(objects, sources, Object.values(errors).some(Boolean));
  const sourceTimes = useMemo(() => Object.fromEntries(Object.entries(sources).map(([id, result]) => [id, result.snapshotClock?.businessNow || result.queriedAt])), [sources]);
  const mapObjects = useMemo(() => visible ? displayObjects.filter(item => layers.includes(sourceCategory(item))) : [], [displayObjects, layers, visible]);
  const chosen = objects.find(item => refKey(item.ref) === selected);
  const referencesMissing = Object.values(sources).flatMap(result => result.unknownRefs);
  const sourceName = systems.find(item => item.id === source)?.name || '全部获准来源';
  const areaName = systems.find(item => item.id === source)?.areas.find(item => item.id === area)?.name;
  const scopeSummary = stableInitial ? '指定对象 · 当前态势' : `${sourceName} · ${areaName || (taskMode && !all ? '任务关注范围' : '全部区域')}`;
  const sourceError = setupError || Object.entries(errors).filter(([, error]) => error).map(([id, error]) => `${id}：更新失败，已加载的内容可能过时。${error}`).join('；') || (referencesMissing.length ? `未找到对象：${referencesMissing.map(ref => ref.objectId).join('、')}` : '');
  const errorMessage = sourceError && (
    <div className="source-query-error map-toast is-error" role="alert">
      <AlertCircle size={15} className="map-toast-icon" aria-hidden="true" />
      <div className="map-toast-body"><p>{sourceError}</p></div>
      <div className="map-toast-actions">
        <button type="button" onClick={() => setRevision(value => value + 1)} disabled={busy}>
          {setupError && transfer?.initial && !config ? '重试加载地图' : '重试来源'}
        </button>
      </div>
    </div>
  );

  const filters = <>
    {!stableInitial && (
      <div className="situation-filters">
        <label>来源
          <select value={source} onChange={e => { setSource(e.target.value); setArea(''); }}>
            <option value="">全部获准来源</option>
            {systems.map(system => <option key={system.id} value={system.id}>{system.name}</option>)}
          </select>
        </label>
        <label>区域
          <select value={area ? JSON.stringify([source, area]) : ''} onChange={e => { const [systemId, areaId] = e.target.value ? JSON.parse(e.target.value) : ['', '']; setSource(systemId); setArea(areaId); setAll(true); }}>
            <option value="">全部区域</option>
            {systems.filter(s => !source || s.id === source).flatMap(s => s.areas.map(a => <option key={`${s.id}:${a.id}`} value={JSON.stringify([s.id, a.id])}>{s.name} · {a.name}</option>))}
          </select>
        </label>
      </div>
    )}
    <div className="situation-actions">
      {stableInitial && <button type="button" onClick={() => { setDismissedInitial(referenceKey); setSelected(''); setSource(''); setArea(''); setAll(!taskMode); }}>返回范围浏览</button>}
      <button type="button" onClick={() => setRevision(value => value + 1)} disabled={busy}>{busy ? '正在刷新…' : '刷新态势'}</button>
      {taskMode && !stableInitial && <button type="button" onClick={() => setAll(value => !value)}>{all ? '查看任务关注' : '查看全部获准态势'}</button>}
    </div>
    {taskMode && <p className="resource-help">任务关注范围 · 不代表已确认的影响</p>}
    {taskMode && !all && !hasRange && !area && !stableInitial && <p className="resource-help">尚未设置态势范围，请选择区域或查看全部获准态势。</p>}
  </>;

  const sceneTimes = [...new Set(Object.values(sources).flatMap(result => result.snapshotClock ? [result.snapshotClock.businessNow] : []))];
  const sourceTree = (
    <SourceTree
      filter={treeFilter}
      objects={objects}
      sourceTimes={sourceTimes}
      visible={visible}
      layers={layers}
      selected={selected}
      busy={busy}
      summary={`${scopeSummary}${sceneTimes.length ? ` · 场景时间 ${sceneTimes.join('、')}` : ''}`}
      filters={filters}
      feedback={errorMessage}
      toggleGroup={() => {
        if (visible && visibleSourceCategories(objects).every(([kind]) => layers.includes(kind))) setSourceVisible(false);
        else { setSourceVisible(true); setLayers(sourceCategories.map(([kind]) => kind)); }
      }}
      toggleLayer={kind => {
        if (!visible) { setSourceVisible(true); setLayers([kind]); }
        else setLayers(old => old.includes(kind) ? old.filter(item => item !== kind) : [...old, kind]);
      }}
      select={(item, trigger) => {
        sourceTrigger.current = trigger;
        annotations?.pick([]);
        selectSource?.();
        setPanelOpen(false);
        setSelected(refKey(item.ref));
        requestAnimationFrame(() => detailClose.current?.focus());
      }}
    />
  );

  const analysisRef = analysis?.result.resultRef;
  const analysisFocus = analysis?.focusRequest;
  const latestOpenPanel = useRef(openPanel);
  useLayoutEffect(() => { latestOpenPanel.current = openPanel; });
  const restoringAnalysis = useRef(!!restored);
  useEffect(() => {
    // Suppress only the initial restore. Clearing and reopening the same result
    // can reuse its original focus counter and must open the panel again.
    if (restoringAnalysis.current) {
      restoringAnalysis.current = false;
      return;
    }
    if (!analysisRef) return;
    let active = true;
    queueMicrotask(() => { if (active) latestOpenPanel.current(); });
    return () => { active = false; };
  }, [analysisRef, analysisFocus]);
  const analysisState = analysis ? { ...analysis, pick: (id?: string) => { setSelected(''); annotations?.pick([]); analysis.pick(id); openPanel(); } } : undefined;
  const tree = <>{analysisState && <AnalysisPanel state={analysisState} editing={!!annotations?.edit} />}{sourceTree}</>;

  const chosenSystemName = chosen ? (catalog?.systems.find(s => s.id === chosen.ref.systemId)?.name || chosen.ref.systemId) : '';
  const chosenAt = chosen ? sourceTimes[chosen.ref.systemId] : undefined;
  const chosenStatus = chosen ? objectStatus(chosen, chosenAt) : '';
  const chosenPosNote = chosen ? positionNote(chosen, chosenAt) : '';
  const chosenHidden = chosen ? (!visible || !layers.includes(sourceCategory(chosen))) : false;
  const chosenResource = chosen?.resourceData?.resource;
  const chosenStation = chosenResource?.vehicle?.homeStationRef;
  const chosenStationName = chosenStation ? (objects.find(object => refKey(object.ref) === refKey(chosenStation))?.name || chosenStation.objectId) : '';

  return (
    <section ref={root} className={`situation-view unified-map${compact ? ' compact' : ''}${floating ? ' floating-map' : ''}`} aria-label="态势地图">
      {!annotations && (
        <MapChromeRegion slot="top-left">
          <button
            ref={panelButton}
            type="button"
            className="map-layers-trigger"
            aria-expanded={panelOpen}
            onClick={() => setPanelOpen(!panelOpen)}
          >
            <Layers size={16} strokeWidth={1.8} aria-hidden="true" />
            <span>图层与对象</span>
            <ChevronDown size={14} className="map-layers-chevron" aria-hidden="true" />
          </button>
        </MapChromeRegion>
      )}
      {!annotations && workspaceControls && (
        <MapChromeRegion slot="top-right">
          <div className="situation-toolbar">{workspaceControls}</div>
        </MapChromeRegion>
      )}

      {contentPanelTarget
        ? createPortal(tree, contentPanelTarget)
        : !annotations && (
          <aside
            ref={setLocalPanel}
            className="situation-content-panel"
            hidden={!panelOpen}
            aria-label="图层与对象"
            onKeyDown={event => { if (event.key === 'Escape') { event.stopPropagation(); setPanelOpen(false); panelButton.current?.focus(); } }}
          >
            <header className="annotation-panel-heading">
              <strong>图层与对象</strong>
              <button type="button" className="icon-button" aria-label="关闭图层与对象" onClick={() => { setPanelOpen(false); panelButton.current?.focus(); }}>
                <X size={16} aria-hidden="true" />
              </button>
            </header>
            {tree}
          </aside>
        )}

      {!!sceneTimes.length && (
        <p className="situation-scene-label">
          场景演示 · 合成业务覆盖层 · 设施与路况为模拟记录 · <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">© OpenStreetMap contributors</a>
        </p>
      )}
      {sourceError && !chosen && !(annotations ? contentPanelOpen : panelOpen) && (
        <div className="situation-source-error">{errorMessage}</div>
      )}

      <div className="situation-content">
        <div className="situation-map-and-list">
          {config ? (
            <Suspense fallback={<LoadingIndicator label="正在加载地图…" />}>
              <Canvas
                analysis={analysisState}
                analysisPanel={contentPanelTarget?.closest<HTMLElement>('aside') || localPanel}
                analysisPanelOpen={annotations ? contentPanelOpen : panelOpen}
                closeAnalysisPanel={closeContentPanel || (() => setPanelOpen(false))}
                deferFocus={Boolean(chosen && chosenHidden)}
                focusRequest={JSON.stringify([focusRequest || 0, locateRequest])}
                annotations={annotations}
                objects={mapObjects}
                sourceTimes={sourceTimes}
                selected={selected}
                config={config}
                select={key => { sourceTrigger.current = null; setSelected(key); if (key) { setPanelOpen(false); selectSource?.(); } }}
                unavailable={openPanel}
              />
            </Suspense>
          ) : !setupError && <LoadingIndicator label="正在读取底图配置…" />}
        </div>

        <div className="situation-detail map-detail-card" hidden={!chosen}>
          {chosen ? <>
            <header className="map-detail-header">
              <div className="map-detail-title-group">
                <span className="map-detail-type-icon" aria-hidden="true">{sourceCategoryIcon(chosen)}</span>
                <div className="map-detail-title-meta">
                  <div className="map-detail-title-row">
                    <h2>{chosen.name}</h2>
                    {chosenStatus && (
                      <span className={`map-detail-status-pill${detailStatusTone(chosen, chosenStatus) ? ` ${detailStatusTone(chosen, chosenStatus)}` : ''}`}>
                        {chosenStatus}
                      </span>
                    )}
                  </div>
                  <p className="map-detail-subtitle">来源资料 · 只读 · {chosenSystemName}</p>
                </div>
              </div>
              <button
                type="button"
                ref={detailClose}
                className="icon-button map-detail-close"
                aria-label="关闭对象详情"
                onClick={() => {
                  setSelected('');
                  const trigger = sourceTrigger.current;
                  if (trigger) { openPanel(); requestAnimationFrame(() => trigger.focus()); }
                }}
              >
                <X size={16} aria-hidden="true" />
              </button>
            </header>

            {!(annotations ? contentPanelOpen : panelOpen) && errorMessage}

            <dl className="map-detail-facts">
              <div className="map-detail-fact">
                <dt>对象类别</dt>
                <dd>{resourceTypeLabel(chosen) || categoryLabelMap[sourceCategory(chosen)] || chosen.ref.objectType}</dd>
              </div>
              {chosenStationName ? (
                <div className="map-detail-fact">
                  <dt>归属站点</dt>
                  <dd>归属站：{chosenStationName}</dd>
                </div>
              ) : 'availableCount' in chosen.properties ? (
                <div className="map-detail-fact">
                  <dt>可用数量</dt>
                  <dd>{chosen.properties.availableCount} 辆</dd>
                </div>
              ) : (
                <div className="map-detail-fact">
                  <dt>当前修订</dt>
                  <dd>r{chosen.revision}</dd>
                </div>
              )}
            </dl>

            {chosenPosNote && (
              <p className="map-detail-callout">
                <AlertTriangle size={14} aria-hidden="true" />
                <span>{chosenPosNote}</span>
              </p>
            )}
            {chosenHidden && (
              <p className="map-detail-callout is-muted"><span>此对象在地图中已隐藏。</span></p>
            )}
            {!chosen.geometry && (
              <p className="map-detail-callout is-muted"><span>暂无位置，可继续查询或引用。</span></p>
            )}
            {stableInitial && refKey(stableInitial.ref) === refKey(chosen.ref) && (
              <p className="map-detail-callout is-muted">
                <span>{stableInitial.revision ? `依据版本 ${stableInitial.revision}；` : '报告关联对象；'}地图显示当前态势，当前版本 {chosen.revision}。</span>
              </p>
            )}
            {chosenResource && <p className="resource-help">来源声明不表示已分配到当前任务。</p>}

            <div className="map-detail-actions">
              {!readOnly && (
                <button type="button" className="primary-action" onClick={() => reference(chosen)}>引用到对话</button>
              )}
              {chosen.geometry && (
                <button
                  type="button"
                  onClick={() => {
                    setSourceVisible(true);
                    setLayers(old => old.includes(sourceCategory(chosen)) ? old : [...old, sourceCategory(chosen)]);
                    setLocateRequest(value => value + 1);
                  }}
                >
                  <Crosshair size={14} aria-hidden="true" />
                  {chosenHidden ? '显示并定位' : '定位对象'}
                </button>
              )}
              {sourceActions?.(chosen)}
            </div>

            <details key={refKey(chosen.ref)} className="situation-object-info map-detail-meta">
              <summary>查看详情</summary>
              <dl>
                <dt>来源</dt><dd>{chosenSystemName}</dd>
                <dt>对象编号</dt><dd>{chosen.ref.objectId}</dd>
                <dt>修订</dt><dd>{chosen.revision}</dd>
                <dt>业务生效时间</dt><dd>{chosen.effectiveAt || '未提供'}</dd>
                <dt>有效时段</dt><dd>{chosen.validTime ? `${chosen.validTime.from || '未限定'} ～ ${chosen.validTime.to || '未限定'}` : '未提供'}</dd>
                <dt>{sources[chosen.ref.systemId]?.snapshotClock ? '场景判断时点' : '资源判断时点'}</dt><dd>{chosenAt}</dd>
                <dt>本次查询时间（服务器时间）</dt><dd>{sources[chosen.ref.systemId]?.queriedAt}</dd>
                <dt>来源资料截止时间</dt><dd>{sources[chosen.ref.systemId]?.asOf}</dd>
              </dl>
              <SourceResourceDetails item={chosen} />
              {'restrictionNote' in chosen.properties && <p>{chosen.properties.restrictionNote}</p>}
            </details>
          </> : <p className="resource-help">选择地图对象或列表条目查看详情。</p>}
        </div>
      </div>
    </section>
  );
}

export type { ContextRef };
