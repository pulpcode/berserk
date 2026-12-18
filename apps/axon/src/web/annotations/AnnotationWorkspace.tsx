import { LoadingIndicator } from '../LoadingIndicator';
import { MapTransferContext } from '../situation/map-transfer';
import { lazy, Suspense, useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { AlertCircle, ChevronDown, Crosshair, GitCompareArrows, Info, Layers, Move, Plus, RefreshCw, Search, SquarePen, X } from 'lucide-react';
import '../situation/map-chrome.css';
import type { AnalysisMapState } from '../situation/analysis-runtime';
import { refKey, type MapReference } from '../situation/evidence';
import type { TaskContext } from '../../contracts/access';
import type { ContextCatalog, SituationObject, SituationGeometry } from '../../contracts/context';
import type { AnnotationComparison, AnnotationCurrent, AnnotationFeature, AnnotationOperation, AnnotationPage, AnnotationPublication, AnnotationRef, AnnotationSelection, AnnotationVersion } from '../../contracts/annotations';
import { randomUUID } from '../random-uuid';
import { annotationKey, annotationLabel, annotationPath } from './helpers';
import { useAnnotations, annotationError, type AnnotationEditStart } from './useAnnotations';
import { AnnotationLayerGroup, annotationFeatureIcon } from './LayerTree';
import { getMapSymbol } from '../../contracts/map-symbols';
import { DrawingTools } from './DrawingTools';
import { OverlapPicker } from './OverlapPicker';
import { EditComparison } from './EditComparison';
import { ConfirmDialog, type ConfirmRequest } from './ConfirmDialog';
import { VersionDiffList } from './VersionDiffList';
import { compareFeatureEdits, featureUpdate, mergeFeatureEdits, type EditChoices, type FeatureLocation } from './edit-changes';
import { ResourceFacts } from './ResourceFacts';
import { SourceImport } from './SourceImport';
import { FeatureEditor, type FeatureHeadingEditor } from './FeatureEditor';
import type { AnnotationMapEdit, AnnotationMapGroup, AnnotationMapState } from './map-runtime';
import './annotations.css';

const SituationView = lazy(() => import('../situation/SituationView'));
type Pick = { group: string; layerId: string; objectId: string };

function formatTimestamp(value?: string): string {
  if (!value) return '';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString('zh-CN');
}

export interface AnnotationWorkspaceProps {
  analysis?: AnalysisMapState; workspaceControls?: ReactNode; taskId: string; taskTitle?: string; openTask?: () => void; sessionId?: string; taskContext?: TaskContext; compact?: boolean; archived?: boolean; refreshKey?: string;
  sourceFocusRequest?: number; focusRequest?: number; sourceInitial?: MapReference; initial?: AnnotationSelection; reference: (ref: AnnotationSelection) => void; sourceReference: (item: SituationObject) => void;
  openSession: (id: string) => void; derive: (taskId: string, ref: AnnotationRef) => Promise<void>; onDirtyChange?: (dirty: boolean) => void;
}

export default function AnnotationWorkspace({
  analysis, workspaceControls, taskId, taskTitle, openTask, sessionId, taskContext,
  compact = false, archived = false, refreshKey, initial, sourceInitial,
  sourceFocusRequest, focusRequest, reference, sourceReference, openSession, derive, onDirtyChange,
}: AnnotationWorkspaceProps) {
  const transfer = useContext(MapTransferContext);
  const [initialSnapshot] = useState(transfer?.initial);
  const restored = initialSnapshot?.annotations;
  const [restoringRefs, setRestoringRefs] = useState(!!restored?.referenceRefs.length);
  const [canvasReady, setCanvasReady] = useState(false);
  const canvasTransfer = useMemo(() => transfer && ({
    ...transfer, ready: () => setCanvasReady(true),
  }), [transfer]);
  const state = useAnnotations(taskId, sessionId, refreshKey);
  const alive = useRef(true);
  useEffect(() => () => { alive.current = false; }, []);

  const headingEditor = useRef<FeatureHeadingEditor>(null);
  const annotationTreeSelection = useRef(false);
  const annotationDetailClose = useRef<HTMLButtonElement>(null);
  const layoutRef = useRef<HTMLDivElement>(null);
  const currentConfirmRef = useRef<HTMLElement>(null);
  const viewportCenter = useRef<[number, number] | undefined>(undefined);
  const reportCenter = useCallback((center: [number, number]) => { viewportCenter.current = center; }, []);

  const [layoutWidth, setLayoutWidth] = useState(0);
  useEffect(() => {
    const el = layoutRef.current;
    if (!el) return;
    setLayoutWidth(el.clientWidth);
    const observer = new ResizeObserver(() => setLayoutWidth(el.clientWidth));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  const isNarrowPane = layoutWidth > 0 && layoutWidth < 860;

  const toolsId = useId();
  const [toolsOpen, setToolsOpen] = useState(restored?.toolsOpen ?? false);
  const toolsButton = useRef<HTMLButtonElement>(null);
  const [editPaused, setEditPaused] = useState(false);
  const [catalogCollapseSignal, setCatalogCollapseSignal] = useState(0);
  const [placement, setPlacement] = useState<{ symbolId: string; layerId: string; start?: AnnotationEditStart }>();
  const [previewVisible, setPreviewVisible] = useState(true);
  const [preview, setPreview] = useState<{ feature: AnnotationFeature; layerId: string }>();
  const previewChanged = useCallback((feature: AnnotationFeature | undefined, layerId: string) => setPreview(feature ? { feature, layerId } : undefined), []);

  const [sourcePanelTarget, setSourcePanelTarget] = useState<HTMLDivElement | null>(null);
  const [sourceRefreshToken, setSourceRefreshToken] = useState(0);
  const [sourceObjects, setSourceObjects] = useState<SituationObject[]>([]);
  const [sourceSystems, setSourceSystems] = useState<Record<string, string>>({});
  const [externalSourceSelect, setExternalSourceSelect] = useState<{ key: string; token: number }>();
  const handleSourceSnapshot = useCallback((items: SituationObject[], catalog?: ContextCatalog) => {
    setSourceObjects(items);
    if (catalog) {
      setSourceSystems(Object.fromEntries(catalog.systems.map(sys => [sys.id, sys.name])));
    }
  }, []);

  const [panel, setPanel] = useState<'layers' | 'management' | undefined>(restored?.panel);
  const [treeFilter, setTreeFilter] = useState(restored?.treeFilter ?? '');
  const layersButton = useRef<HTMLButtonElement>(null);
  const managementButton = useRef<HTMLButtonElement>(null);
  const editorButton = useRef<HTMLButtonElement>(null);
  const [editorOpen, setEditorOpen] = useState(true);
  const managementClose = useRef<HTMLButtonElement>(null);
  const editorPanel = useRef<HTMLElement>(null);
  const editorFocus = useRef<HTMLElement | null>(null);

  const [references, setReferences] = useState<AnnotationVersion[]>([]);
  const [expandedRefKeys, setExpandedRefKeys] = useState<Set<string>>(() => new Set());
  const [versionCache, setVersionCache] = useState<Record<string, AnnotationVersion>>({});
  const [visible, setVisible] = useState<Record<string, string[]>>(restored?.visible ?? {});
  const [sourceVisible, setSourceVisible] = useState(initialSnapshot?.situation?.sourceVisible ?? true);
  const [isolateSnapshot, setIsolateSnapshot] = useState<{ label: string; visible: Record<string, string[]>; sourceVisible: boolean } | undefined>(restored?.isolateSnapshot);
  const [target, setTarget] = useState(restored?.target ?? '');

  const [picked, setPicked] = useState<Pick | undefined>(restored?.picked);
  const [overlap, setOverlap] = useState<Pick[]>([]);
  const [overlapSourceKeys, setOverlapSourceKeys] = useState<string[]>([]);
  const [edit, setEdit] = useState<AnnotationMapEdit & { start: AnnotationEditStart }>();
  const [pendingSelectGeometry, setPendingSelectGeometry] = useState<SituationGeometry>();
  const [externalGeometry, setExternalGeometry] = useState<{ geometry: SituationGeometry; token: number }>();
  const geoTokenRef = useRef(0);
  const [form, setForm] = useState<{ editorId: string; feature?: AnnotationFeature; defaultCenter?: [number, number]; layerId: string; existing?: boolean; base?: FeatureLocation; start: AnnotationEditStart }>();
  const [formDirty, setFormDirty] = useState(false);

  const [confirmRequest, setConfirmRequest] = useState<ConfirmRequest>();
  const [referenceBlockedNotice, setReferenceBlockedNotice] = useState('');
  const [renamingSet, setRenamingSet] = useState(false);
  const [justPublishedId, setJustPublishedId] = useState('');
  const { notice: statusNotice, clearNotice } = state;

  useEffect(() => {
    if (!statusNotice) return;
    const timer = window.setTimeout(() => {
      if (alive.current) clearNotice();
    }, 4500);
    return () => window.clearTimeout(timer);
  }, [statusNotice, clearNotice]);

  useEffect(() => {
    if (!picked || !annotationTreeSelection.current) return;
    const frame = requestAnimationFrame(() => annotationDetailClose.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [picked]);

  const [review, setReview] = useState<FeatureLocation>();
  const [buffer, setBuffer] = useState<{ operations: AnnotationOperation[]; feature?: AnnotationFeature; layerId?: string; revision: number }>();
  const [fit, setFit] = useState<AnnotationMapState['fit']>();
  const [layerName, setLayerName] = useState('');
  const [title, setTitle] = useState('');
  const [publicationTitle, setPublicationTitle] = useState('');
  const [note, setNote] = useState('');
  const [localError, setLocalError] = useState('');
  const [comparison, setComparison] = useState<{ data: AnnotationComparison; leftDoc?: AnnotationVersion['document']; rightDoc?: AnnotationVersion['document'] }>();
  const [compareLeft, setCompareLeft] = useState('');
  const [compareRight, setCompareRight] = useState('');
  const [history, setHistory] = useState<AnnotationPage<AnnotationCurrent>>();
  const [historyOffset, setHistoryOffset] = useState(0);
  const [candidate, setCandidate] = useState<{ publication: AnnotationPublication; sequence: number; comparison?: AnnotationComparison; leftDoc?: AnnotationVersion['document']; rightDoc?: AnnotationVersion['document'] }>();
  const [addingLayer, setAddingLayer] = useState<'tools' | 'tree'>();
  const [layerNotice, setLayerNotice] = useState('');
  const layerNameRevision = useRef(0);
  const pendingLayer = useRef<{ id: string; nameRevision: number } | undefined>(undefined);
  const [historicalRevision, setHistoricalRevision] = useState('');
  const [loadingRef, setLoadingRef] = useState(false);

  const referenceGeneration = useRef(0);
  const initialKey = JSON.stringify(initial || null);
  const stableInitial = useMemo(() => JSON.parse(initialKey) as AnnotationSelection | null, [initialKey]);
  const sourceKey = JSON.stringify(sourceInitial || null);

  useEffect(() => {
    if (sourceKey === 'null') return;
    referenceGeneration.current++;
    let active = true;
    queueMicrotask(() => {
      if (active) {
        setLoadingRef(false); setPicked(undefined); setOverlap([]); setOverlapSourceKeys([]);
        setEditorOpen(false); setEditPaused(true); setSourceVisible(true);
      }
    });
    return () => { active = false; };
  }, [sourceKey, sourceFocusRequest]);

  const loaded = useRef(new Set<string>());
  const version = state.version;
  const ownKey = version ? 'own' : '';
  const editStart = (): AnnotationEditStart => ({ revision: state.binding?.draft?.headRevision || 0, baseRef: state.binding?.baseRef || null, setId: state.binding?.draft?.setId });
  const initialOwnFit = useRef(!!initialSnapshot?.camera);
  const updateSnapshot = transfer?.update;
  const reportEdit = transfer?.edit;
  const reportReady = transfer?.ready;
  const readySent = useRef(false);
  useLayoutEffect(() => {
    if (restoringRefs || !updateSnapshot) return;
    updateSnapshot({ annotations: {
      referenceRefs: references.map(item => item.ref), visible, isolateSnapshot, target,
      picked, toolsOpen, panel, treeFilter,
    } });
  }, [restoringRefs, updateSnapshot, references, visible, isolateSnapshot, target, picked, toolsOpen, panel, treeFilter]);
  useEffect(() => {
    if (!reportReady || readySent.current || !canvasReady || restoringRefs || !state.ready) return;
    readySent.current = true;
    reportReady();
  }, [reportReady, canvasReady, restoringRefs, state.ready]);
  const changeSourceVisibility = useCallback((next: boolean) => {
    setIsolateSnapshot(undefined);
    setSourceVisible(next);
  }, []);

  useEffect(() => {
    if (!version || initialOwnFit.current || initial || sourceInitial || analysis) return;
    initialOwnFit.current = true;
    let active = true;
    queueMicrotask(() => {
      if (active) setFit({ key: randomUUID(), geometry: version.document.layers.flatMap(layer => layer.features.map(feature => feature.geometry)) });
    });
    return () => { active = false; };
  }, [version, initial, sourceInitial, analysis]);

  const canWrite = !!sessionId && !!state.binding?.writable && state.ready && state.binding.sessionId === sessionId && state.binding.taskId === taskId && !archived;
  const dirty = !!buffer || formDirty || !!edit;
  const pendingSave = state.busy || !!state.pending;
  useLayoutEffect(() => {
    reportEdit?.(dirty, pendingSave);
  }, [reportEdit, dirty, pendingSave, edit, buffer, pendingSelectGeometry]);
  if (!dirty && referenceBlockedNotice) setReferenceBlockedNotice('');

  useEffect(() => {
    onDirtyChange?.(dirty);
    return () => onDirtyChange?.(false);
  }, [dirty, onDirtyChange]);

  useEffect(() => {
    const unload = (event: BeforeUnloadEvent) => { if (dirty) { event.preventDefault(); event.returnValue = ''; } };
    window.addEventListener('beforeunload', unload);
    return () => window.removeEventListener('beforeunload', unload);
  }, [dirty]);

  // Intercept App navigation outside the map workspace before it can discard an unsaved local form or geometry.
  useEffect(() => {
    if (!dirty) return;
    const leave = (event: MouseEvent) => {
      const node = event.target as HTMLElement;
      if (!node.closest('[data-leaves-chat],.work-activity-link') && node.closest('.annotation-workspace,[data-map-layout-control],[data-chat-drawer-control],.chat-right-drawer,.work-activity-panel,.file-preview-modal,.sidebar-toggle,.group-toggle,.catalog-toggle,.composer,.composer-dock,.map-layout-controls,.evidence-map-links,.map-object-link,[aria-label="打开会话列表"],[aria-label="关闭会话列表"]')) return;
      if (node.closest('button,a') && !window.confirm('地图仍有未保存输入。放弃这些输入并离开？')) {
        event.preventDefault(); event.stopPropagation();
      }
    };
    document.addEventListener('click', leave, true);
    return () => document.removeEventListener('click', leave, true);
  }, [dirty]);

  useEffect(() => {
    if (!dirty) return;
    const origin = location.pathname + location.search;
    const originState = window.history.state;
    const traverse = (event: Event) => {
      if (location.pathname + location.search === origin) return;
      if (!window.confirm('地图仍有未保存输入。放弃这些输入并离开？')) {
        event.preventDefault();
        window.history.pushState(originState, '', origin);
      }
    };
    window.addEventListener('axon:before-route-pop', traverse);
    return () => window.removeEventListener('axon:before-route-pop', traverse);
  }, [dirty]);

  const layers = version?.document.layers || [];
  const activeTarget = target ? (layers.some(layer => layer.layerId === target) ? target : '') : layers[0]?.layerId || '';
  const visibleFor = (item: AnnotationVersion) => visible[item === version ? 'own' : annotationKey(item.ref)] || (item === version ? item.document.layers.filter(layer => layer.defaultVisible).map(layer => layer.layerId) : []);
  const ownVisible = version ? visibleFor(version) : [];
  const editorVisible = !!form && toolsOpen && editorOpen && panel !== 'management';
  const armedPlacement = placement?.layerId === activeTarget && !form && !edit ? placement : undefined;
  const mapEdit: AnnotationMapEdit | undefined = edit || (armedPlacement ? { mode: 'point' } : undefined);
  const drawingPaused = !!activeTarget && !ownVisible.includes(activeTarget);
  const mapEditPaused = !canWrite || !toolsOpen || editPaused || drawingPaused || state.busy || !!state.pending || panel === 'management';

  useEffect(() => {
    if (!placement || !state.ready || (canWrite && placement.layerId === activeTarget)) return;
    let active = true;
    queueMicrotask(() => { if (active) setPlacement(undefined); });
    return () => { active = false; };
  }, [placement, state.ready, canWrite, activeTarget]);

  const formLatestLayer = form?.base ? layers.find(layer => layer.features.some(feature => feature.objectId === form.base!.feature.objectId)) : undefined;
  const formLatest = formLatestLayer && form?.base ? { layerId: formLatestLayer.layerId, feature: formLatestLayer.features.find(feature => feature.objectId === form.base!.feature.objectId)! } : undefined;
  const versionChanged = !!form && (form.start.revision !== (state.binding?.draft?.headRevision || 0) || annotationKey(form.start.baseRef || { setId: '', revision: 0 }) !== annotationKey(state.binding?.baseRef || { setId: '', revision: 0 }));
  const formBlocked = form && state.ready
    ? (form.start.setId && form.start.setId !== state.binding?.draft?.setId || !form.start.setId && annotationKey(form.start.baseRef || { setId: '', revision: 0 }) !== annotationKey(state.binding?.baseRef || { setId: '', revision: 0 }))
      ? '草稿身份已变化，请保留或复制本地输入后取消旧编辑。'
      : form.base && !formLatest
        ? '此对象已被删除，本地输入仍保留；不能重新创建原对象。'
        : form.base && formLatest?.feature.kind !== form.base.feature.kind
          ? '对象类型已变化，请取消旧编辑后重新打开。'
          : !layers.some(layer => layer.layerId === form.layerId)
            ? '原目标图层已删除，本地输入仍保留。'
            : ''
    : '';
  const reviewActive = !!review && review.feature.objectId === (form?.feature?.objectId || preview?.feature.objectId) && versionChanged;
  const differences = reviewActive && form?.base && formLatest ? compareFeatureEdits(form.base, review!, formLatest) : [];

  function localChanged(value: boolean) {
    // The editor reports each field change, including edits made while a confirmation is open.
    if (value) reportEdit?.(true, pendingSave);
    setFormDirty(value);
    setReview(undefined);
  }
  function safeReference(ref: AnnotationSelection) {
    if (dirty || state.pending) {
      const msg = '请先保存或取消本地修改，再引用已保存内容。';
      if (panel === 'layers' || picked) {
        setLocalError('');
        setReferenceBlockedNotice(msg);
      } else {
        setReferenceBlockedNotice('');
        setLocalError(msg);
      }
      return;
    }
    setReferenceBlockedNotice('');
    reference(ref);
  }

  const groups: AnnotationMapGroup[] = useMemo(() => {
    const bufferedFeature = !form && previewVisible ? buffer?.feature : undefined;
    const own: AnnotationMapGroup[] = version ? [{ key: 'own', version, unsavedObjectId: bufferedFeature?.objectId, visibleLayers: visible.own || version.document.layers.filter(layer => layer.defaultVisible).map(layer => layer.layerId) }] : [];
    const refs = references.map(item => ({ key: annotationKey(item.ref), version: item, visibleLayers: visible[annotationKey(item.ref)] || [] }));
    if (bufferedFeature && own[0]) {
      own[0] = { ...own[0], version: { ...own[0].version, document: { ...own[0].version.document, layers: own[0].version.document.layers.map(layer => ({ ...layer, features: [...layer.features.filter(item => item.objectId !== bufferedFeature.objectId), ...(layer.layerId === buffer?.layerId ? [bufferedFeature] : [])] })) } } };
    }
    const previewTitle = formDirty ? '未保存对象' : '对象编辑预览';
    const overlay = form && preview?.feature && previewVisible && !!version && (visible.own || version.document.layers.filter(layer => layer.defaultVisible).map(layer => layer.layerId)).includes(preview.layerId)
      ? [{ key: 'preview', version: { ref: version.ref, title: previewTitle, hash: 'local-preview', createdAt: version.createdAt, document: { schemaVersion: 1 as const, title: previewTitle, layers: [{ layerId: 'preview', name: previewTitle, order: 0, defaultVisible: true, features: [preview.feature] }] } }, visibleLayers: ['preview'] }]
      : [];
    if (overlay.length && own[0]) {
      own[0] = { ...own[0], version: { ...own[0].version, document: { ...own[0].version.document, layers: own[0].version.document.layers.map(layer => ({ ...layer, features: layer.features.filter(feature => feature.objectId !== preview!.feature.objectId) })) } } };
    }
    return [...own, ...refs, ...overlay];
  }, [version, references, visible, buffer, form, formDirty, previewVisible, preview]);

  async function readCachedVersion(ref: AnnotationRef): Promise<AnnotationVersion | undefined> {
    const key = annotationKey(ref);
    if (version && annotationKey(version.ref) === key) return version;
    const fromRefs = references.find(item => annotationKey(item.ref) === key);
    if (fromRefs) return fromRefs;
    if (versionCache[key]) return versionCache[key];
    try {
      const loadedVer = await state.api<AnnotationVersion>(annotationPath(ref));
      if (alive.current) setVersionCache(old => ({ ...old, [key]: loadedVer }));
      return loadedVer;
    } catch {
      return undefined;
    }
  }

  async function loadReference(ref: AnnotationSelection, show = false, isActive: () => boolean = () => true) {
    const key = annotationKey(ref);
    const generation = show ? ++referenceGeneration.current : referenceGeneration.current;
    setLoadingRef(true); setLocalError('');
    try {
      const value = await state.api<AnnotationVersion>(annotationPath(ref));
      if (!alive.current || !isActive()) return;
      setVersionCache(old => ({ ...old, [key]: value }));
      setReferences(old => old.some(item => annotationKey(item.ref) === key) ? old : [...old, value]);
      if (show && generation === referenceGeneration.current && isActive()) {
        const groupKey = key;
        annotationTreeSelection.current = false;
        setExpandedRefKeys(old => new Set([...old, groupKey]));
        setPicked(undefined); setOverlap([]); setOverlapSourceKeys([]);
        setEditorOpen(false); setEditPaused(true);
        const selectedLayers = value.document.layers.filter(layer => ref.layerIds ? ref.layerIds.includes(layer.layerId) : ref.objectIds ? layer.features.some(feature => ref.objectIds!.includes(feature.objectId)) : layer.defaultVisible);
        setVisible(old => ({ ...old, [groupKey]: selectedLayers.map(layer => layer.layerId) }));
        setFit({ key: randomUUID(), geometry: selectedLayers.flatMap(layer => layer.features.filter(feature => !ref.objectIds || ref.objectIds.includes(feature.objectId)).map(feature => feature.geometry)) });
        if (ref.objectIds?.length === 1) {
          const layer = selectedLayers.find(layer => layer.features.some(feature => feature.objectId === ref.objectIds![0]));
          if (layer) setPicked({ group: groupKey, layerId: layer.layerId, objectId: ref.objectIds[0]! });
        }
      }
    } catch (error) {
      if (alive.current && isActive() && (!show || generation === referenceGeneration.current)) setLocalError(annotationError(error));
    } finally {
      if (alive.current && isActive() && (!show || generation === referenceGeneration.current)) setLoadingRef(false);
    }
  }

  useEffect(() => {
    if (!restored?.referenceRefs.length) return;
    let active = true;
    // Loading references for display must not select their default layers or move the camera.
    void Promise.all(restored.referenceRefs.map(ref => loadReference(ref, false, () => active)))
      .then(() => { if (active) setRestoringRefs(false); });
    return () => { active = false; };
    // Initial version references belong to this keyed workspace only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [restored]);

  function removeReference(ref: AnnotationRef) {
    const key = annotationKey(ref);
    setReferences(old => old.filter(item => annotationKey(item.ref) !== key));
    setVisible(old => {
      const next = { ...old };
      delete next[key];
      return next;
    });
    if (picked?.group === key) setPicked(undefined);
    if (compareLeft === key) setCompareLeft('');
    if (compareRight === key) setCompareRight('');
  }

  function isReferenceLoaded(ref: AnnotationRef) {
    const key = annotationKey(ref);
    return references.some(item => annotationKey(item.ref) === key);
  }

  useEffect(() => {
    if (!stableInitial) return;
    let active = true;
    queueMicrotask(() => { if (active) void loadReference(stableInitial, true, () => active); });
    return () => { active = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stableInitial, focusRequest]);

  const currentPublicationId = state.current?.publication?.publicationId;
  useEffect(() => {
    if (!currentPublicationId) return;
    let active = true;
    const ref = { publicationId: currentPublicationId };
    const key = annotationKey(ref);
    void state.api<AnnotationVersion>(annotationPath(ref)).then(value => {
      if (!active) return;
      setVersionCache(old => ({ ...old, [key]: value }));
      setReferences(old => [...old.filter(item => annotationKey(item.ref) !== key), value]);
      if (!sessionId && !initial && !sourceInitial && !analysis && !initialOwnFit.current) {
        initialOwnFit.current = true;
        setFit({ key: randomUUID(), geometry: value.document.layers.flatMap(layer => layer.features.map(feature => feature.geometry)) });
      }
      const previous = loaded.current.values().next().value as string | undefined;
      setVisible(old => ({ ...old, ...(previous && previous !== key ? { [previous]: [] } : {}), [key]: old[key] || value.document.layers.filter(layer => layer.defaultVisible).map(layer => layer.layerId) }));
      loaded.current = new Set([key]);
    }).catch(error => { if (active) setLocalError(annotationError(error)); });
    return () => { active = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentPublicationId]);

  const chosenGroup = groups.find(group => group.key === picked?.group);
  const chosenLayer = chosenGroup?.version.document.layers.find(layer => layer.layerId === picked?.layerId);
  const chosen = chosenLayer?.features.find(feature => feature.objectId === picked?.objectId);

  async function apply(operations: AnnotationOperation[], feature?: AnnotationFeature, layerId?: string, start?: AnnotationEditStart, reconciled = false) {
    const saved = await state.apply(operations, start, reconciled);
    if (!alive.current) return saved;
    if (saved) { setBuffer(undefined); setLocalError(''); }
    else setBuffer({ operations, feature, layerId, revision: start?.revision ?? state.binding?.draft?.headRevision ?? 0 });
    return saved;
  }

  async function saveFeature(feature: AnnotationFeature, layerId: string) {
    if (!canWrite || formBlocked || state.pending?.uncertain) return false;
    if (!layers.some(layer => layer.layerId === layerId)) { setLocalError('目标图层已删除，请取消旧编辑后重新操作。'); return false; }
    const local = { feature, layerId };
    if (versionChanged) { setReview(local); setLocalError(''); return false; }
    const operation = form?.base ? featureUpdate(form.base, local) : { op: 'add_object' as const, layerId, feature };
    if (!operation) { state.discardPending(); setBuffer(undefined); return true; }
    const saved = await apply([operation], feature, layerId, form?.start, !!state.pending && !state.pending.uncertain);
    if (!saved) setReview(local);
    return saved;
  }

  async function confirmMerge(choices: EditChoices) {
    if (!review || !form || !reviewActive || !canWrite || formBlocked || state.pending?.uncertain) return;
    const merged = form.base && formLatest ? mergeFeatureEdits(formLatest, differences, choices) : review;
    if (!merged) return;
    if (!layers.some(layer => layer.layerId === merged.layerId)) { setLocalError('目标图层已删除，请保留输入并取消旧编辑。'); return; }
    if (!form.base && layers.some(layer => layer.features.some(feature => feature.objectId === merged.feature.objectId))) { setLocalError('新对象的身份已被使用，请先核对原操作回执。'); return; }
    const operation = formLatest ? featureUpdate(formLatest, merged) : { op: 'add_object' as const, layerId: merged.layerId, feature: merged.feature };
    const saved = !operation || await apply([operation], merged.feature, merged.layerId, editStart(), true);
    if (saved && alive.current) { state.discardPending(); setForm(undefined); setFormDirty(false); setReview(undefined); setBuffer(undefined); setLocalError(''); }
  }

  function restoreEditorFocus() {
    requestAnimationFrame(() => {
      const field = editorFocus.current;
      if (field && editorPanel.current?.contains(field) && field.getClientRects().length) field.focus();
      else editorPanel.current?.querySelector<HTMLElement>('.annotation-feature-form input:not([disabled]),button')?.focus();
    });
  }

  function finish(geometry: SituationGeometry, objectId?: string) {
    if (mapEditPaused || !mapEdit || !activeTarget || (form && !objectId)) return;
    setPendingSelectGeometry(undefined);
    if (form && objectId && (form.feature?.objectId === objectId || preview?.feature.objectId === objectId)) {
      setExternalGeometry({ geometry, token: ++geoTokenRef.current });
      setEdit(undefined);
      setEditPaused(false);
      setEditorOpen(true);
      if (isNarrowPane) setPanel(undefined);
      restoreEditorFocus();
      return;
    }
    const previous = objectId ? edit?.feature : undefined;
    const symbolId = armedPlacement?.symbolId;
    const feature: AnnotationFeature = previous
      ? { ...previous, geometry }
      : {
          objectId: randomUUID(),
          kind: edit?.mode === 'text' ? 'text' : geometry.type === 'Point' ? 'point' : geometry.type === 'LineString' ? 'line' : 'polygon',
          name: edit?.mode === 'text' ? '新文字注记' : geometry.type === 'Point' && getMapSymbol(symbolId) ? getMapSymbol(symbolId)!.name : '新标注',
          geometry,
          informationRole: 'plan',
          ...(geometry.type === 'Point' && edit?.mode !== 'text' && symbolId ? { style: { symbolId, iconSize: 32 } } : {}),
        };
    const layerId = activeTarget;
    setReview(undefined); setPreview(undefined); setExternalGeometry(undefined);
    setForm({ editorId: randomUUID(), feature, layerId, existing: !!previous, base: previous ? { feature: previous, layerId } : undefined, start: edit?.start || armedPlacement?.start || editStart() });
    setFormDirty(true); setEditorOpen(true); setEdit(undefined); setEditPaused(false);
    if (isNarrowPane) setPanel(undefined);
    if (armedPlacement) setPlacement({ symbolId: armedPlacement.symbolId, layerId });
  }

  function finishSelectEdit() {
    if (edit?.mode !== 'select' || !edit.feature) return;
    finish(pendingSelectGeometry ?? edit.feature.geometry, edit.feature.objectId);
  }

  function adjustFromEditor(currentFeature: AnnotationFeature, currentLayerId: string) {
    if (!canWrite || !ownVisible.includes(currentLayerId) || state.busy || !!state.pending) return;
    setTarget(currentLayerId);
    setPendingSelectGeometry(undefined);
    setEditorOpen(false);
    if (isNarrowPane) setPanel(undefined);
    setEditPaused(false);
    setEdit({ mode: 'select', feature: currentFeature, start: form?.start || editStart() });
  }

  const layerWriteDisabled = state.busy || !!state.pending || formDirty || !!edit;
  function clearMapSelection() {
    if (isNarrowPane) setPanel(undefined);
    else if (panel === 'management') setPanel(undefined);
    setPicked(undefined); setOverlap([]); setOverlapSourceKeys([]);
  }

  function placeSymbol(id: string) {
    if (!canWrite || !activeTarget || !ownVisible.includes(activeTarget) || layerWriteDisabled || form) return;
    clearMapSelection(); setEditPaused(false); setPlacement({ symbolId: id, layerId: activeTarget, start: editStart() });
  }

  function draw(mode: Exclude<AnnotationMapEdit['mode'], 'select'>) {
    if (!canWrite || !activeTarget || drawingPaused || layerWriteDisabled || form) return;
    clearMapSelection(); setPlacement(undefined); setPendingSelectGeometry(undefined); setEditPaused(false); setEdit({ mode, start: editStart() });
  }

  function addByCoordinates() {
    if (!canWrite || !activeTarget || drawingPaused || layerWriteDisabled || form) return;
    clearMapSelection(); setPlacement(undefined); setPendingSelectGeometry(undefined); setExternalGeometry(undefined);
    setReview(undefined); setPreview(undefined); setFormDirty(false); setEditorOpen(true);
    setForm({ editorId: randomUUID(), defaultCenter: viewportCenter.current, layerId: activeTarget, start: editStart() });
  }

  function exitDraw() {
    const performExit = () => {
      const returningToForm = edit?.mode === 'select' && !!form;
      setEdit(undefined); setPendingSelectGeometry(undefined); setPlacement(undefined); setEditPaused(false);
      if (returningToForm) {
        setEditorOpen(true);
        restoreEditorFocus();
      }
    };
    if (edit) {
      const isSelect = edit.mode === 'select';
      setConfirmRequest({
        title: isSelect ? '取消位置与几何调整' : '退出当前绘制',
        message: isSelect ? '放弃本次在地图上拖动的位置或顶点调整？' : '结束当前绘制并放弃尚未完成的几何图形？',
        confirmLabel: isSelect ? '放弃调整' : '退出绘制',
        cancelLabel: '继续操作',
        danger: true,
        onConfirm: performExit,
      });
      return;
    }
    performExit();
  }

  function closeObject(saved = false) {
    const performClose = () => {
      if (!saved) setPlacement(undefined);
      setForm(undefined); setPreview(undefined); setExternalGeometry(undefined); setPendingSelectGeometry(undefined);
      setFormDirty(false); setReview(undefined); setReferenceBlockedNotice('');
    };
    if (!saved && formDirty) {
      setConfirmRequest({
        title: '放弃未保存的对象修改',
        message: '当前对象的属性或位置修改尚未保存到会话草稿，确定放弃这些输入吗？',
        confirmLabel: '放弃修改',
        cancelLabel: '继续编辑',
        danger: true,
        onConfirm: performClose,
      });
      return;
    }
    performClose();
  }

  function changeVisibility(item: AnnotationVersion, next: string[]) {
    const key = item === version ? 'own' : annotationKey(item.ref);
    const hidingTarget = key === 'own' && activeTarget && !next.includes(activeTarget);
    setIsolateSnapshot(undefined);
    setVisible(old => ({ ...old, [key]: next }));
    if (hidingTarget) setEditPaused(true);
    if (key === 'own') setLayerNotice('');
  }

  function toggle(item: AnnotationVersion, layerId: string) {
    const shown = visibleFor(item);
    changeVisibility(item, shown.includes(layerId) ? shown.filter(id => id !== layerId) : [...shown, layerId]);
  }

  function applySelectTarget(layerId: string) {
    if (layerId !== activeTarget) { setEdit(undefined); setPendingSelectGeometry(undefined); setPlacement(undefined); }
    else if (!ownVisible.includes(layerId)) setEditPaused(false);
    setTarget(layerId);
    setVisible(old => ({ ...old, own: [...new Set([...(old.own || ownVisible), layerId])] }));
    setLayerNotice(`新标注将添加到：${layers.find(layer => layer.layerId === layerId)?.name || '所选图层'}${ownVisible.includes(layerId) ? '' : '，已显示该图层'}。`);
  }

  function selectTarget(layerId: string) {
    if (edit && layerId !== activeTarget) {
      setConfirmRequest({
        title: '切换绘制目标图层',
        message: '切换绘制目标将结束当前未完成的几何绘制，是否继续？',
        confirmLabel: '切换图层',
        cancelLabel: '留在当前层',
        onConfirm: () => applySelectTarget(layerId),
      });
      return;
    }
    applySelectTarget(layerId);
  }

  function finishLayerCreation(id: string) {
    setTarget(id);
    setVisible(old => ({ ...old, own: [...new Set([...(old.own || ownVisible), id])] }));
    if (pendingLayer.current?.id === id) {
      if (layerNameRevision.current === pendingLayer.current.nameRevision) { setLayerName(''); setAddingLayer(undefined); }
      pendingLayer.current = undefined;
    }
    setPlacement(undefined);
    setLayerNotice('新图层已创建并设为绘制目标。');
  }

  async function createLayer() {
    if (!canWrite || !layerName.trim() || layerWriteDisabled || pendingLayer.current) return;
    const id = randomUUID();
    pendingLayer.current = { id, nameRevision: layerNameRevision.current };
    const saved = await apply([{ op: 'add_layer', layer: { layerId: id, name: layerName.trim(), order: layers.length, defaultVisible: true, features: [] } }]);
    if (saved && alive.current) finishLayerCreation(id);
  }

  function changeLayerName(name: string) { layerNameRevision.current++; setLayerName(name); }
  function cancelLayer() { changeLayerName(''); setAddingLayer(undefined); }

  function isolate(item: AnnotationVersion, layerId?: string) {
    const label = layerId
      ? `${item.document.layers.find(l => l.layerId === layerId)?.name || '所选图层'}`
      : `${item === version ? '本会话标注' : item.title}`;
    setIsolateSnapshot(prev => ({
      label,
      visible: prev?.visible ?? visible,
      sourceVisible: prev?.sourceVisible ?? sourceVisible,
    }));
    setSourceVisible(false);
    setEditPaused(true);
    setVisible(Object.fromEntries(groups.filter(g => g.key !== 'preview').map(group => [
      group.key,
      group.key === (item === version ? 'own' : annotationKey(item.ref))
        ? layerId ? [layerId] : item.document.layers.map(layer => layer.layerId)
        : [],
    ])));
  }

  function restoreIsolate() {
    if (!isolateSnapshot) return;
    setVisible(isolateSnapshot.visible);
    setSourceVisible(isolateSnapshot.sourceVisible);
    setIsolateSnapshot(undefined);
  }

  function locate(item: AnnotationVersion, layerId?: string, objectId?: string) {
    setFit({ key: randomUUID(), geometry: item.document.layers.filter(layer => !layerId || layer.layerId === layerId).flatMap(layer => layer.features.filter(feature => !objectId || feature.objectId === objectId).map(feature => feature.geometry)) });
  }

  async function runCompare(left: AnnotationRef, right: AnnotationRef, offset = 0) {
    const [diff, leftVer, rightVer] = await Promise.all([
      state.api<AnnotationComparison>(`/api/tasks/${encodeURIComponent(taskId)}/annotations/compare`, { left, right, offset, limit: 50 }),
      readCachedVersion(left),
      readCachedVersion(right),
    ]);
    return { data: diff, leftDoc: leftVer?.document, rightDoc: rightVer?.document };
  }

  async function prepareCurrent(publication: AnnotationPublication) {
    if (!state.current) return;
    setPanel('management'); setLocalError('');
    try {
      const rightRef = { publicationId: publication.publicationId };
      if (state.current.publication) {
        const leftRef = { publicationId: state.current.publication.publicationId };
        const result = await runCompare(leftRef, rightRef);
        if (alive.current) {
          setCandidate({ publication, sequence: state.current.sequence, comparison: result.data, leftDoc: result.leftDoc, rightDoc: result.rightDoc });
          requestAnimationFrame(() => currentConfirmRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' }));
        }
      } else {
        const rightVer = await readCachedVersion(rightRef);
        if (alive.current) {
          setCandidate({ publication, sequence: state.current.sequence, rightDoc: rightVer?.document });
          requestAnimationFrame(() => currentConfirmRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' }));
        }
      }
    } catch (error) {
      if (alive.current) setLocalError(annotationError(error));
    }
  }

  async function publish() {
    if (!sessionId || !state.binding?.draft || dirty) return;
    const revision = state.binding.draft.headRevision;
    setLocalError('');
    const ok = await state.send(`/api/sessions/${encodeURIComponent(sessionId)}/annotation/actions`, { action: 'publish', clientActionId: randomUUID(), revision, title: publicationTitle || version?.title || '地图标注', note });
    if (ok && alive.current) setJustPublishedId('latest');
  }

  function guardedNavigate(actionLabel: string, action: () => void) {
    if (!dirty) { action(); return; }
    setConfirmRequest({
      title: '尚有未保存的地图修改',
      message: `地图仍有未保存的本地输入。确定放弃这些输入并${actionLabel}吗？`,
      confirmLabel: `放弃并${actionLabel}`,
      cancelLabel: '留在当前地图',
      danger: true,
      onConfirm: action,
    });
  }

  function openLayersPanel() {
    if (isNarrowPane) {
      setPicked(undefined); setOverlap([]); setOverlapSourceKeys([]);
      setCatalogCollapseSignal(v => v + 1);
      if (form && editorOpen) setEditorOpen(false);
    }
    setPanel('layers');
  }

  function renderGroup(item?: AnnotationVersion, own = false) {
    const key = own ? 'own' : item ? annotationKey(item.ref) : 'empty';
    const shown = own ? ownVisible : visible[key] || [];
    return (
      <AnnotationLayerGroup
        key={key}
        item={item}
        own={own}
        writable={own && canWrite}
        disabled={state.busy || !!state.pending}
        shown={shown}
        target={own ? activeTarget : ''}
        filter={treeFilter}
        defaultExpanded={!own && expandedRefKeys.has(key) ? true : undefined}
        emptyReady={!!state.binding && !state.binding.baseRef && !state.binding.draft}
        add={own && canWrite ? <button type="button" className="icon-button" aria-label="新建图层" title="新建图层" disabled={layerWriteDisabled} onClick={() => { setPlacement(undefined); setAddingLayer('tree'); }}><Plus size={18} aria-hidden="true" /></button> : undefined}
        footer={own && canWrite && (
          <div className="annotation-drawing-target">
            <p>新标注将添加到：{layers.find(layer => layer.layerId === activeTarget)?.name || (layers.length ? '请选择绘制目标' : '请添加图层')}</p>
            {activeTarget && !ownVisible.includes(activeTarget) && <>
              <p>当前目标已隐藏，绘制已暂停。</p>
              <button type="button" onClick={() => selectTarget(activeTarget)}>显示并继续</button>
            </>}
            {layerNotice && <p role="status">{layerNotice}</p>}
          </div>
        )}
        form={own && addingLayer === 'tree' && canWrite ? (
          <form className="annotation-layer-create" onSubmit={event => { event.preventDefault(); void createLayer(); }}>
            <label>新图层名称<input autoFocus value={layerName} onChange={e => changeLayerName(e.target.value)} maxLength={200} /></label>
            <div className="annotation-actions">
              <button type="submit" className="primary-action" disabled={layerWriteDisabled || !layerName.trim()}>添加图层</button>
              <button type="button" disabled={state.busy || !!state.pending} onClick={cancelLayer}>取消新建图层</button>
            </div>
          </form>
        ) : own && renamingSet && canWrite && version ? (
          <form className="annotation-layer-create" onSubmit={event => {
            event.preventDefault();
            const nextTitle = (title || version.title).trim();
            if (!nextTitle) return;
            void apply([{ op: 'rename_set', title: nextTitle }]).then(ok => { if (ok && alive.current) setRenamingSet(false); });
          }}>
            <label>标注集名称<input autoFocus value={title || version.title} maxLength={200} onChange={e => setTitle(e.target.value)} /></label>
            <div className="annotation-actions">
              <button type="submit" className="primary-action" disabled={state.busy || !!state.pending}>保存名称</button>
              <button type="button" onClick={() => setRenamingSet(false)}>取消</button>
            </div>
          </form>
        ) : undefined}
        toggleGroup={() => { if (item) changeVisibility(item, item.document.layers.every(layer => shown.includes(layer.layerId)) ? [] : item.document.layers.map(layer => layer.layerId)); }}
        toggleLayer={id => { if (item) toggle(item, id); }}
        selectTarget={selectTarget}
        onRenameLayer={own && canWrite ? (layerId, nextName) => { void apply([{ op: 'update_layer', layerId, changes: { name: nextName } }]); } : undefined}
        picked={picked?.group === key ? picked.objectId : undefined}
        pick={(layerId, objectId) => {
          if (item) {
            annotationTreeSelection.current = true;
            setEditPaused(true);
            setOverlap([]); setOverlapSourceKeys([]);
            setPanel(undefined);
            setEditorOpen(false);
            setPicked({ group: key, layerId, objectId });
            locate(item, layerId, objectId);
          }
        }}
        groupMenu={item ? <>
          <p>{item.title} · {annotationLabel(item.ref)}{'publicationId' in item.ref && item.ref.publicationId === state.current?.publication?.publicationId ? ' · 任务当前' : ''}</p>
          <button type="button" onClick={() => isolate(item)}>独显此组</button>
          <button type="button" onClick={() => locate(item)}>定位此组</button>
          <button type="button" onClick={() => safeReference(item.ref)}>引用此版本</button>
          {own && canWrite && <>
            <button type="button" disabled={state.busy || !!state.pending} onClick={() => { setTitle(version?.title || ''); setRenamingSet(true); }}>重命名标注集</button>
            <button type="button" disabled={state.busy || !!state.pending} onClick={() => void apply(layers.map(layer => ({ op: 'update_layer', layerId: layer.layerId, changes: { defaultVisible: ownVisible.includes(layer.layerId) } })))}>保存图层默认显隐</button>
          </>}
          {!own && canWrite && !state.binding?.draft && <button type="button" disabled={layerWriteDisabled} onClick={() => void state.setBase(item.ref)}>作为本会话基线</button>}
          {!own && <button type="button" disabled={loadingRef || archived} onClick={() => guardedNavigate('新建会话继续标注', () => { void derive(taskId, item.ref).catch(error => setLocalError(annotationError(error))); })}>新会话继续标注</button>}
          {!own && <button type="button" className="danger-menu-item" onClick={() => removeReference(item.ref)}>移除此参考</button>}
        </> : own && canWrite ? <>
          <p>首次修改会创建独立草稿。</p>
          <button type="button" disabled={layerWriteDisabled} onClick={() => void state.setBase(null)}>选择空白基线</button>
        </> : undefined}
        layerMenu={(layer, actions) => item ? <>
          <button type="button" onClick={() => isolate(item, layer.layerId)}>独显图层</button>
          <button type="button" onClick={() => locate(item, layer.layerId)}>定位图层</button>
          <button type="button" onClick={() => safeReference({ ...item.ref, layerIds: [layer.layerId] })}>引用图层</button>
          {own && canWrite && <>
            <button type="button" disabled={layerWriteDisabled} onClick={actions.startRename}>重命名</button>
            {(['上移', '下移'] as const).map((label, direction) => {
              const ordered = [...layers].sort((a, b) => a.order - b.order);
              const index = ordered.findIndex(row => row.layerId === layer.layerId);
              const neighbor = ordered[index + (direction ? 1 : -1)];
              return (
                <button
                  key={label}
                  type="button"
                  disabled={layerWriteDisabled || !neighbor}
                  onClick={() => {
                    if (neighbor) void apply([
                      { op: 'update_layer', layerId: layer.layerId, changes: { order: index + (direction ? 1 : -1) } },
                      { op: 'update_layer', layerId: neighbor.layerId, changes: { order: index } },
                    ]);
                  }}
                >
                  {label}
                </button>
              );
            })}
            <button
              type="button"
              className="danger-menu-item"
              disabled={layerWriteDisabled}
              onClick={() => setConfirmRequest({
                title: `删除图层「${layer.name}」`,
                message: `确定删除图层「${layer.name}」及其中的 ${layer.features.length} 个对象吗？`,
                confirmLabel: '删除图层',
                cancelLabel: '取消',
                danger: true,
                onConfirm: () => { void apply([{ op: 'delete_layer', layerId: layer.layerId }]); },
              })}
            >
              删除图层
            </button>
          </>}
        </> : null}
      />
    );
  }

  function resumeEditor() {
    clearMapSelection();
    setToolsOpen(true);
    setEditorOpen(true);
    restoreEditorFocus();
  }

  function openManagement() {
    setPanel('management');
    requestAnimationFrame(() => managementClose.current?.focus());
  }

  function closePanel() {
    const restoreEditor = panel === 'management' && toolsOpen && form && editorOpen;
    const button = panel === 'layers' ? layersButton.current : managementButton.current;
    setPanel(undefined);
    if (restoreEditor) restoreEditorFocus(); else button?.focus();
  }

  function hideEditor() {
    setEditorOpen(false);
    requestAnimationFrame(() => editorButton.current?.focus());
  }

  function dismissPanel(event: React.KeyboardEvent<HTMLElement>) {
    if (event.key === 'Enter' && edit?.mode === 'select' && (edit.feature?.kind === 'line' || edit.feature?.kind === 'polygon')) {
      const targetEl = event.target as HTMLElement;
      if (!targetEl.closest('button,input,textarea,select,a')) {
        event.preventDefault();
        finishSelectEdit();
        return;
      }
    }
    if (event.key !== 'Escape') return;
    event.stopPropagation();
    if (panel === 'management' && toolsOpen && form && editorOpen) { closePanel(); return; }
    const disclosure = (event.target as HTMLElement).closest<HTMLDetailsElement>('details[open]');
    if (disclosure) { disclosure.open = false; disclosure.querySelector<HTMLElement>('summary')?.focus(); return; }
    if (panel) { closePanel(); return; }
    if (editorVisible) { hideEditor(); return; }
    setPicked(undefined); setOverlap([]); setOverlapSourceKeys([]);
  }

  function collapseTools() {
    setToolsOpen(false);
    setEditPaused(true);
    requestAnimationFrame(() => toolsButton.current?.focus());
  }

  const options = groups.filter(group => group.key !== 'preview').map(group => ({ key: group.key, ref: group.version.ref, title: `${group.version.title} · ${annotationLabel(group.version.ref)}` }));
  const reviewingKnownConflict = state.pending?.code === 'ANNOTATION_CONFLICT' && !state.pending.uncertain && reviewActive && state.ready && !formBlocked && editorVisible;
  const overlapSourceItems = useMemo(
    () => overlapSourceKeys.map(key => sourceObjects.find(obj => refKey(obj.ref) === key)).filter((item): item is SituationObject => !!item),
    [overlapSourceKeys, sourceObjects],
  );
  const showOverlapPicker = panel !== 'management' && !editorVisible && (overlap.length + overlapSourceItems.length > 1);
  const latestPublication = state.listing?.publications.items[0];
  const visibleNotice = statusNotice;

  return (
    <section className={`annotation-workspace${compact ? ' compact' : ''}`} aria-label="地图标注工作区" onKeyDown={dismissPanel}>
      <ConfirmDialog request={confirmRequest} onCancel={() => setConfirmRequest(undefined)} />

      {state.pending && !reviewingKnownConflict && (
        <div className="annotation-conflict" role="status">
          <strong>{state.pending.uncertain ? '保存结果待确认' : '保存未完成'}</strong>
          <p>本地输入已保留。当前保存修订：{state.binding?.draft?.headRevision || '无'}；编辑依据：{buffer?.revision ?? '见原操作'}。不会自动覆盖。</p>
          {state.pending.detail && <p>{state.pending.detail}</p>}
          <button type="button" disabled={state.busy} onClick={() => {
            const actionId = state.pending!.body.clientActionId;
            void state.queryReceipt().then(receipt => {
              if (alive.current && receipt?.clientActionId === actionId) {
                const added = buffer?.operations.length === 1 && buffer.operations[0]?.op === 'add_layer' ? buffer.operations[0].layer : undefined;
                if (added && pendingLayer.current?.id === added.layerId) finishLayerCreation(added.layerId);
                else if (buffer?.feature && form?.feature?.objectId === buffer.feature.objectId || buffer?.feature && !form?.feature && !form?.base) {
                  setForm(undefined); setFormDirty(false); setReview(undefined);
                }
                setBuffer(undefined);
              }
            });
          }}>查询保存回执</button>
          <button type="button" disabled={state.busy} onClick={() => void state.refresh()}>查看最新保存版本</button>
          {!state.pending.uncertain && <>
            <button type="button" disabled={state.busy} onClick={() => {
              pendingLayer.current = undefined; state.discardPending(); setReview(undefined); setEditorOpen(true); setBuffer(undefined); setLocalError('');
            }}>继续修改本地输入</button>
            <button type="button" disabled={state.busy} onClick={() => setConfirmRequest({
              title: '放弃待处理的本地修改',
              message: '确定放弃本次尚未完成保存的本地修改吗？',
              confirmLabel: '放弃修改',
              cancelLabel: '保留输入',
              danger: true,
              onConfirm: () => {
                pendingLayer.current = undefined; state.discardPending(); setBuffer(undefined);
                setPlacement(undefined); setForm(undefined); setFormDirty(false); setReview(undefined);
              },
            })}>放弃本地修改</button>
          </>}
        </div>
      )}

      <div ref={layoutRef} className="annotation-layout">
        {((state.error || localError) || visibleNotice || (initial && (initial.layerIds || initial.objectIds))) && (
          <div className="annotation-floating-toasts map-toast-stack">
            {(state.error || localError) && (
              <div className="resource-error map-toast is-error" role="alert">
                <AlertCircle size={15} className="map-toast-icon" aria-hidden="true" />
                <div className="map-toast-body"><p>{state.error || localError}</p></div>
              </div>
            )}
            {visibleNotice && (
              <div className="annotation-map-notice map-toast is-info" role="status">
                <Info size={15} className="map-toast-icon" aria-hidden="true" />
                <div className="map-toast-body"><p>{visibleNotice}</p></div>
                <button type="button" className="icon-button" aria-label="关闭状态提示" onClick={clearNotice}><X size={14} aria-hidden="true" /></button>
              </div>
            )}
            {initial && (initial.layerIds || initial.objectIds) && (
              <div className="resource-help map-toast is-info">
                <Info size={15} className="map-toast-icon" aria-hidden="true" />
                <div className="map-toast-body">
                  <p>
                    固定引用范围：{initial.objectIds ? `${initial.objectIds.length} 个对象（${groups.flatMap(group => group.version.document.layers.flatMap(layer => layer.features)).filter(feature => initial.objectIds!.includes(feature.objectId)).map(feature => feature.name).filter((name, index, names) => names.indexOf(name) === index).join('、') || '对象详情加载中'}）` : `${initial.layerIds!.length} 个图层（${initial.layerIds!.join('、')}）`}。地图保留版本内容，定位仅针对引用范围。
                  </p>
                </div>
              </div>
            )}
          </div>
        )}

        <header className="annotation-heading">
          <div className="annotation-heading-left">
            <button
              type="button"
              className="map-layers-trigger"
              ref={layersButton}
              aria-expanded={panel === 'layers'}
              onClick={() => { if (panel === 'layers') closePanel(); else openLayersPanel(); }}
            >
              <Layers size={16} strokeWidth={1.8} aria-hidden="true" />
              <span>图层与对象</span>
              <ChevronDown size={14} className="map-layers-chevron" aria-hidden="true" />
            </button>
            <span className="annotation-map-status" title={sessionId ? `${taskTitle ? `${taskTitle} · ` : ''}本会话地图标注` : '任务地图标注'}>
              {state.binding?.draft ? `草稿 r${state.binding.draft.headRevision}` : sessionId ? '尚未创建草稿' : '任务当前'}
              {archived ? ' · 已归档 · 只读' : !canWrite ? ' · 只读' : ''}
              {buffer || formDirty ? ' · 未保存' : edit ? ' · 绘制中' : ''}
            </span>
            {!canWrite && (
              <div
                className="map-entry-context"
                aria-label="标绘上下文"
                title={archived ? '已归档任务可查看已有标绘。' : sessionId ? '当前会话不可编辑，请返回任务选择有编辑权限的会话。' : '标绘草稿保存在会话中，请进入任务选择或新建会话后编辑。'}
              >
                <span>{archived ? '已归档 · 只读' : sessionId ? '本会话 · 只读' : '任务当前方案 · 只读'}</span>
                {!archived && openTask && (
                  <button type="button" onClick={() => guardedNavigate('进入任务选择会话', openTask)}>进入任务选择会话</button>
                )}
              </div>
            )}
            {isolateSnapshot && (
              <button type="button" className="annotation-isolate-pill" onClick={restoreIsolate}>
                正在独显：{isolateSnapshot.label} · 恢复显示
              </button>
            )}
          </div>
          <div className="annotation-heading-actions">
            <button
              type="button"
              ref={toolsButton}
              aria-expanded={toolsOpen && panel !== 'management'}
              className="annotation-tools-toggle"
              aria-controls={toolsId}
              onClick={() => {
                if (panel === 'management') { setPanel(undefined); setToolsOpen(true); }
                else if (toolsOpen) collapseTools();
                else { if (isNarrowPane && panel === 'layers') setPanel(undefined); setToolsOpen(true); }
              }}
            >
              <SquarePen size={15} aria-hidden="true" />标绘工具
            </button>
            <button type="button" className="icon-button" ref={managementButton} aria-label="版本与发布" title="版本与发布" aria-expanded={panel === 'management'} onClick={() => { if (panel === 'management') closePanel(); else openManagement(); }}>
              <GitCompareArrows size={18} strokeWidth={1.75} aria-hidden="true" />
            </button>
            <button type="button" className="icon-button" aria-label="刷新标注" title="刷新标注与来源态势" onClick={() => { setSourceRefreshToken(v => v + 1); void state.refresh(); }} disabled={state.busy}>
              <RefreshCw size={18} strokeWidth={1.75} aria-hidden="true" />
            </button>
            {workspaceControls}
          </div>
        </header>

        <aside hidden={panel !== 'layers'} className="annotation-sidebar annotation-floating-panel" aria-label="图层与对象">
          <header className="annotation-panel-heading">
            <strong>图层与对象</strong>
            <button type="button" className="icon-button" aria-label="关闭图层与对象" onClick={closePanel}><X size={16} aria-hidden="true" /></button>
          </header>
          <div className="annotation-tree-filter">
            <Search size={14} aria-hidden="true" />
            <input
              type="search"
              aria-label="筛选图层或对象"
              placeholder="筛选图层或对象名称…"
              value={treeFilter}
              onChange={event => setTreeFilter(event.target.value)}
            />
            {treeFilter && <button type="button" className="icon-button" aria-label="清空对象筛选" onClick={() => setTreeFilter('')}><X size={13} aria-hidden="true" /></button>}
          </div>
          {isolateSnapshot && panel === 'layers' && (
            <div className="annotation-isolate-banner" role="status">
              <span>独显：{isolateSnapshot.label}</span>
              <button type="button" onClick={restoreIsolate}>恢复显示</button>
            </div>
          )}
          {referenceBlockedNotice && panel === 'layers' && !chosen && (
            <div className="annotation-inline-blocked" role="status">
              <span>{referenceBlockedNotice}</span>
              {form && <button type="button" onClick={resumeEditor}>返回编辑</button>}
            </div>
          )}
          {form && preview && (
            <label className="annotation-preview-toggle">
              <input type="checkbox" checked={previewVisible} onChange={event => setPreviewVisible(event.target.checked)} />
              {formDirty ? '未保存对象预览' : '对象编辑预览'}
            </label>
          )}
          <div ref={setSourcePanelTarget} />
          {sessionId && renderGroup(version, true)}
          {references.map(item => renderGroup(item))}
          {!sessionId && !state.current?.publication && <p className="resource-help">任务尚未选定当前标注。</p>}
          {state.current?.publication && !references.some(item => 'publicationId' in item.ref && item.ref.publicationId === state.current!.publication!.publicationId) && (
            <button type="button" onClick={() => void loadReference({ publicationId: state.current!.publication!.publicationId }, true)}>
              查看任务当前 · v{state.current.sequence}
            </button>
          )}
        </aside>

        <aside hidden={panel !== 'management'} className="annotation-management annotation-floating-panel" aria-label="版本与发布">
          <header className="annotation-panel-heading">
            <strong>版本与发布</strong>
            {toolsOpen && form && editorOpen && <button type="button" onClick={closePanel}>返回对象编辑</button>}
            <button type="button" ref={managementClose} className="icon-button" aria-label="关闭版本与发布" onClick={closePanel}><X size={16} aria-hidden="true" /></button>
          </header>

          <dl className="annotation-version-overview" aria-label="版本状态概览">
            <div>
              <dt>本会话草稿</dt>
              <dd>{state.binding?.draft ? `r${state.binding.draft.headRevision}${dirty ? ' · 含未保存修改' : ''}` : sessionId ? '尚未创建' : '—'}</dd>
            </div>
            <div>
              <dt>最新已发布</dt>
              <dd>{latestPublication ? latestPublication.title : '暂无发布版'}</dd>
            </div>
            <div>
              <dt>任务当前方案</dt>
              <dd>{state.current?.publication ? `v${state.current.sequence} · ${state.current.publication.title}` : '尚未设定'}</dd>
            </div>
          </dl>

          {canWrite && version && (
            <details className="annotation-publication" open>
              <summary>标注集名称与发布</summary>
              <label>标注集名称
                <div className="annotation-inline-field-action">
                  <input value={title || version.title} onChange={e => setTitle(e.target.value)} />
                  <button type="button" disabled={state.busy || !!state.pending} onClick={() => void apply([{ op: 'rename_set', title: title || version.title }])}>保存名称</button>
                </div>
              </label>
              <p className="resource-help">发布保存修订 r{state.binding?.draft?.headRevision}。发布生成固定快照，不会自动设为任务当前。</p>
              <label>发布名称<input value={publicationTitle} placeholder={version.title} onChange={e => setPublicationTitle(e.target.value)} /></label>
              <label>发布说明<textarea rows={2} value={note} onChange={e => setNote(e.target.value)} /></label>
              <div className="annotation-actions">
                <button type="button" className="primary-action" disabled={state.busy || !!state.pending || dirty || !state.binding?.draft} onClick={() => void publish()}>发布此保存修订</button>
                {justPublishedId && latestPublication && state.listing?.canSetCurrent && !archived && (
                  <button type="button" disabled={state.busy || !!state.pending} onClick={() => void prepareCurrent(latestPublication)}>
                    将刚发布的版本设为当前
                  </button>
                )}
              </div>
              {dirty && <p className="resource-help">先保存或放弃本地对象修改，再发布草稿。</p>}
            </details>
          )}

          <details className="annotation-browser">
            <summary>我的草稿与已发布版本</summary>
            {state.listing?.drafts.items.map(draft => {
              const ref = { setId: draft.setId, revision: draft.headRevision };
              const loadedInMap = isReferenceLoaded(ref);
              return (
                <div key={draft.setId}>
                  <strong>{draft.title} · r{draft.headRevision}</strong>
                  {loadedInMap && <span className="annotation-loaded-tag">已加入图层参考</span>}
                  <div className="annotation-actions">
                    {loadedInMap
                      ? <button type="button" onClick={() => removeReference(ref)}>移除参考</button>
                      : <button type="button" disabled={loadingRef} onClick={() => void loadReference(ref)}>添加只读参考</button>}
                    <button type="button" onClick={() => guardedNavigate('切换会话', () => openSession(draft.ownerSessionId))}>返回所属会话编辑</button>
                  </div>
                </div>
              );
            })}
            {state.listing?.publications.items.map(publication => {
              const ref = { publicationId: publication.publicationId };
              const loadedInMap = isReferenceLoaded(ref);
              return (
                <div key={publication.publicationId}>
                  <strong>{publication.title}</strong>
                  <small>{formatTimestamp(publication.publishedAt)}</small>
                  {loadedInMap && <span className="annotation-loaded-tag">已加入图层参考</span>}
                  <div className="annotation-actions">
                    {loadedInMap
                      ? <button type="button" onClick={() => removeReference(ref)}>移除参考</button>
                      : <button type="button" disabled={loadingRef} onClick={() => void loadReference(ref)}>添加发布版参考</button>}
                    {state.listing?.canSetCurrent && !archived && (
                      <button type="button" disabled={state.busy || !!state.pending} onClick={() => void prepareCurrent(publication)}>比较并设为当前</button>
                    )}
                  </div>
                </div>
              );
            })}
            <div className="annotation-actions">
              <button type="button" disabled={!state.offset} onClick={() => state.setOffset(Math.max(0, state.offset - 25))}>上一页版本</button>
              <button type="button" disabled={!state.listing?.drafts.hasMore && !state.listing?.publications.hasMore} onClick={() => state.setOffset(state.offset + 25)}>下一页版本</button>
            </div>
          </details>

          {state.binding?.draft && (
            <form className="annotation-history-form" onSubmit={event => {
              event.preventDefault();
              if (Number(historicalRevision) > 0) void loadReference({ setId: state.binding!.draft!.setId, revision: Number(historicalRevision) });
            }}>
              <label>查看本草稿历史修订
                <select value={historicalRevision} onChange={e => setHistoricalRevision(e.target.value)}>
                  <option value="">选择修订号（共 {state.binding.draft.headRevision} 版）</option>
                  {Array.from({ length: state.binding.draft.headRevision }, (_, idx) => state.binding!.draft!.headRevision - idx).map(rev => (
                    <option key={rev} value={String(rev)}>修订 r{rev}{rev === state.binding!.draft!.headRevision ? '（当前最新）' : ''}</option>
                  ))}
                </select>
              </label>
              <button type="submit" disabled={loadingRef || !historicalRevision}>加载固定修订</button>
            </form>
          )}

          <details onToggle={event => {
            if (event.currentTarget.open) {
              void state.api<AnnotationPage<AnnotationCurrent>>(`/api/tasks/${encodeURIComponent(taskId)}/annotations/history?offset=${historyOffset}&limit=25`)
                .then(value => { if (alive.current) setHistory(value); })
                .catch(error => { if (alive.current) setLocalError(annotationError(error)); });
            }
          }}>
            <summary>任务当前设定历史</summary>
            {history?.items.map(item => {
              const ref = item.publication ? { publicationId: item.publication.publicationId } : undefined;
              const loadedInMap = ref ? isReferenceLoaded(ref) : false;
              return (
                <div key={item.sequence} className="annotation-history-row">
                  <span>v{item.sequence} · {item.publication?.title || '不可访问'} · {formatTimestamp(item.selectedAt)}</span>
                  {ref && (
                    loadedInMap
                      ? <button type="button" onClick={() => removeReference(ref)}>移除参考</button>
                      : <button type="button" onClick={() => void loadReference(ref)}>查看固定版本</button>
                  )}
                </div>
              );
            })}
            {history?.hasMore && (
              <button type="button" onClick={() => {
                const offset = historyOffset + 25;
                void state.api<AnnotationPage<AnnotationCurrent>>(`/api/tasks/${encodeURIComponent(taskId)}/annotations/history?offset=${offset}&limit=25`)
                  .then(value => { setHistory(value); setHistoryOffset(offset); })
                  .catch(error => setLocalError(annotationError(error)));
              }}>下一页历史</button>
            )}
          </details>

          {options.length >= 2 && (
            <details>
              <summary>比较两个固定版本</summary>
              <label>比较左侧
                <select value={compareLeft} onChange={e => setCompareLeft(e.target.value)}>
                  <option value="">选择版本</option>
                  {options.map(option => <option key={option.key} value={option.key}>{option.title}</option>)}
                </select>
              </label>
              <label>比较右侧
                <select value={compareRight} onChange={e => setCompareRight(e.target.value)}>
                  <option value="">选择版本</option>
                  {options.map(option => <option key={option.key} value={option.key}>{option.title}</option>)}
                </select>
              </label>
              <button
                type="button"
                disabled={!compareLeft || !compareRight || compareLeft === compareRight}
                onClick={() => void runCompare(options.find(item => item.key === compareLeft)!.ref, options.find(item => item.key === compareRight)!.ref)
                  .then(value => { if (alive.current) setComparison(value); })
                  .catch(error => setLocalError(annotationError(error)))}
              >
                读取差异
              </button>
              {comparison && <>
                <p className="annotation-diff-summary">新增 {comparison.data.counts.added} · 删除 {comparison.data.counts.removed} · 修改 {comparison.data.counts.changed}</p>
                <div className="annotation-actions">
                  <button type="button" onClick={() => { const group = groups.find(g => annotationKey(g.version.ref) === annotationKey(comparison.data.left)); if (group) isolate(group.version); }}>独显左侧</button>
                  <button type="button" onClick={() => { const group = groups.find(g => annotationKey(g.version.ref) === annotationKey(comparison.data.right)); if (group) isolate(group.version); }}>独显右侧</button>
                </div>
                <VersionDiffList
                  changes={comparison.data.changes.items}
                  leftDoc={comparison.leftDoc}
                  rightDoc={comparison.rightDoc}
                  onLocateFeature={feature => setFit({ key: randomUUID(), geometry: [feature.geometry] })}
                />
                {comparison.data.changes.hasMore && (
                  <button type="button" onClick={() => void runCompare(comparison.data.left, comparison.data.right, comparison.data.changes.offset + comparison.data.changes.limit).then(setComparison).catch(error => setLocalError(annotationError(error)))}>
                    下一页差异
                  </button>
                )}
              </>}
            </details>
          )}

          {candidate && (
            <section ref={currentConfirmRef} className="annotation-current-confirm" aria-label="设为任务当前">
              <h3>将「{candidate.publication.title}」完整设为任务当前</h3>
              <p className="resource-help">对照当前设定 v{candidate.sequence}。不会合并对象，不要求另一人审批。</p>
              {candidate.comparison ? (
                <>
                  <p className="annotation-diff-summary">新增 {candidate.comparison.counts.added} · 删除 {candidate.comparison.counts.removed} · 修改 {candidate.comparison.counts.changed}</p>
                  <VersionDiffList
                    changes={candidate.comparison.changes.items}
                    leftDoc={candidate.leftDoc}
                    rightDoc={candidate.rightDoc}
                    onLocateFeature={feature => setFit({ key: randomUUID(), geometry: [feature.geometry] })}
                  />
                </>
              ) : (
                <p>这是任务首次设定当前方案。</p>
              )}
              <div className="annotation-actions">
                <button
                  type="button"
                  className="primary-action"
                  disabled={state.busy || !!state.pending}
                  onClick={() => void state.send(`/api/tasks/${encodeURIComponent(taskId)}/annotations/current`, { publicationId: candidate.publication.publicationId, expectedCurrentSequence: candidate.sequence, clientActionId: randomUUID() }).then(saved => { if (saved && alive.current) { setCandidate(undefined); setJustPublishedId(''); } })}
                >
                  设为当前标注
                </button>
                <button type="button" onClick={() => setCandidate(undefined)}>取消设定</button>
              </div>
            </section>
          )}
        </aside>

        <div className={`annotation-main${toolsOpen && panel !== 'management' ? ' tools-open' : ''}${editorVisible ? ' object-editor-open' : ''}`}>
          <DrawingTools
            id={toolsId}
            open={toolsOpen && panel !== 'management'}
            canWrite={canWrite}
            layers={layers}
            targetId={activeTarget}
            targetHidden={drawingPaused}
            busy={state.busy || !!state.pending}
            mode={mapEdit?.mode}
            selectKind={edit?.feature?.kind}
            editPaused={editPaused}
            symbolId={placement?.symbolId || ''}
            hasForm={!!form}
            formDirty={formDirty}
            editorOpen={editorVisible}
            editorButtonRef={editorButton}
            layerName={layerName}
            creatingLayer={addingLayer === 'tools'}
            catalogCollapsedSignal={catalogCollapseSignal}
            onLayerNameChange={changeLayerName}
            onStartLayer={() => { clearMapSelection(); setPlacement(undefined); setAddingLayer('tools'); }}
            onCancelLayer={cancelLayer}
            onCreateLayer={() => void createLayer()}
            onTargetChange={selectTarget}
            onShowTarget={() => selectTarget(activeTarget)}
            onDraw={draw}
            onCoordinateAdd={addByCoordinates}
            onPickSymbol={placeSymbol}
            onFinishSelect={finishSelectEdit}
            onExitDraw={exitDraw}
            onResumeDraw={() => setEditPaused(false)}
            onResumeEditor={resumeEditor}
            onOpenCatalogNotify={() => { if (isNarrowPane) setPanel(undefined); }}
            onOpenTask={!canWrite && !archived && openTask ? () => guardedNavigate('进入任务选择会话', openTask) : undefined}
            onCollapse={collapseTools}
          >
            {form && (
              <section ref={editorPanel} onFocusCapture={event => { editorFocus.current = event.target; }} className="annotation-editor-panel" hidden={!editorVisible} aria-label="对象编辑面板">
                <header className="annotation-panel-heading">
                  <strong>对象编辑{formDirty ? ' · 未保存' : ''}</strong>
                  <button
                    type="button"
                    className="icon-button"
                    aria-label="收起对象编辑"
                    title="收起对象编辑（保留未保存内容）"
                    onClick={hideEditor}
                  >
                    <ChevronDown size={16} aria-hidden="true" />
                  </button>
                </header>
                <FeatureEditor
                  evidenceChoices={version ? version.document.layers.flatMap(layer => layer.features.map(feature => ({ kind: 'annotation' as const, ref: version.ref, objectId: feature.objectId }))) : []}
                  taskId={taskId}
                  headingEditor={headingEditor}
                  key={form.editorId}
                  {...form}
                  defaultPointCenter={form.defaultCenter}
                  externalGeometry={externalGeometry}
                  layers={layers}
                  busy={archived || state.binding?.writable === false || state.busy || !!state.pending?.uncertain}
                  canAdjustOnMap={canWrite && ownVisible.includes(form.layerId) && !state.busy && !state.pending}
                  onAdjustOnMap={adjustFromEditor}
                  notice={formBlocked || (versionChanged ? '已保存版本已变化，请核对后保存。' : formDirty ? '这些修改尚未保存，Agent 只能读取已保存内容。' : undefined)}
                  cancelDisabled={state.busy || !!state.pending?.uncertain}
                  saveDisabled={!canWrite || !!formBlocked || reviewActive}
                  review={reviewActive && !formBlocked && (
                    <EditComparison
                      key={`${state.binding?.draft?.headRevision}:${JSON.stringify(review)}`}
                      differences={differences}
                      layers={layers}
                      busy={!canWrite || state.busy || !!state.pending?.uncertain}
                      confirm={choices => void confirmMerge(choices)}
                      cancel={() => setReview(undefined)}
                    />
                  )}
                  save={saveFeature}
                  dirty={localChanged}
                  preview={previewChanged}
                  cancel={closeObject}
                />
              </section>
            )}
          </DrawingTools>

          <MapTransferContext.Provider value={canvasTransfer}>
          <Suspense fallback={<LoadingIndicator label="正在加载地图…" />}>
            <SituationView
              taskId={taskId}
              refreshToken={sourceRefreshToken}
              treeFilter={treeFilter}
              externalSelect={externalSourceSelect}
              onSourceSnapshot={handleSourceSnapshot}
              sourceActions={sessionId && state.binding?.writable && !archived ? item => (
                <SourceImport
                  key={JSON.stringify([item.ref, item.revision, state.binding?.draft?.setId])}
                  item={item}
                  layers={layers}
                  disabled={!canWrite || state.busy || !!state.pending || dirty || !!form}
                  save={async layerId => {
                    if (!canWrite || dirty || form || state.busy || state.pending || !state.binding?.draft) return false;
                    setLocalError('');
                    return state.send(`/api/sessions/${encodeURIComponent(sessionId!)}/annotation/from-source`, {
                      clientActionId: randomUUID(), mode: 'add', sourceRef: item.ref,
                      expectedSourceRevision: item.revision, expectedRevision: state.binding.draft.headRevision,
                      layerId, objectId: randomUUID(),
                    });
                  }}
                />
              ) : undefined}
              analysis={analysis}
              floating
              initial={sourceInitial}
              focusRequest={sourceFocusRequest}
              contentPanelTarget={sourcePanelTarget}
              contentPanelOpen={panel === 'layers'}
              openContentPanel={openLayersPanel}
              closeContentPanel={() => setPanel(undefined)}
              sourceVisibility={changeSourceVisibility}
              taskMode
              taskContext={taskContext}
              sourceVisible={sourceVisible}
              selectSource={() => {
                setEditPaused(true); setPanel(undefined); setEditorOpen(false);
                setPicked(undefined); setOverlap([]); setOverlapSourceKeys([]);
              }}
              reference={item => {
                if (dirty || state.pending) {
                  const msg = '请先保存或取消本地修改，再引用已保存内容。';
                  setReferenceBlockedNotice('');
                  setLocalError(msg);
                  return;
                }
                sourceReference(item);
              }}
              annotationSelected={!!picked || overlap.length > 0 || overlapSourceKeys.length > 0}
              annotations={{
                groups,
                previewDirty: formDirty,
                selected: picked,
                rotation: canWrite && !edit && !state.busy && !state.pending && editorVisible && previewVisible && preview && ownVisible.includes(preview.layerId)
                  ? { feature: preview.feature, change: (id, heading) => { if (headingEditor.current?.objectId === id) headingEditor.current.change(heading); } }
                  : undefined,
                edit: mapEdit ? { ...mapEdit, paused: mapEditPaused } : undefined,
                fit,
                reportCenter,
                changeGeometry: geometry => { setPendingSelectGeometry(geometry); setFormDirty(true); },
                pick: (keys, sourceKeys = []) => {
                  if (keys.some(key => key.group === 'preview')) { resumeEditor(); return; }
                  annotationTreeSelection.current = false;
                  const totalHits = keys.length + sourceKeys.length;
                  if (totalHits) {
                    setEditorOpen(false);
                    if (isNarrowPane) setPanel(undefined);
                  }
                  if (totalHits > 1) {
                    setOverlap(keys);
                    setOverlapSourceKeys(sourceKeys);
                    setPicked(undefined);
                  } else {
                    setOverlap([]);
                    setOverlapSourceKeys([]);
                    setPicked(keys[0]);
                  }
                },
                finish,
                error: setLocalError,
              }}
            />
          </Suspense>
          </MapTransferContext.Provider>

          {showOverlapPicker && (
            <OverlapPicker
              groups={groups}
              picks={overlap}
              sourceItems={overlapSourceItems}
              sourceSystems={sourceSystems}
              select={item => {
                setPicked(item); setOverlap([]); setOverlapSourceKeys([]);
                requestAnimationFrame(() => annotationDetailClose.current?.focus());
              }}
              selectSource={key => {
                setPicked(undefined); setOverlap([]); setOverlapSourceKeys([]);
                setEditPaused(true); setPanel(undefined); setEditorOpen(false);
                setExternalSourceSelect({ key, token: Date.now() });
              }}
              close={() => { setOverlap([]); setOverlapSourceKeys([]); }}
            />
          )}

          {panel !== 'management' && !editorVisible && chosen && chosenGroup && chosenLayer && (
            <section className="annotation-detail map-detail-card" aria-label="标注对象操作">
              <header className="map-detail-header">
                <div className="map-detail-title-group">
                  <span className="map-detail-type-icon" aria-hidden="true">{annotationFeatureIcon(chosen, 18)}</span>
                  <div className="map-detail-title-meta">
                    <div className="map-detail-title-row">
                      <h3>{chosen.name}</h3>
                      {chosen.informationRole && (
                        <span className="map-detail-status-pill tone-info">
                          {{ plan: '拟定方案', assessment: '研判', observation: '现场记录' }[chosen.informationRole]}
                        </span>
                      )}
                    </div>
                    <p className="map-detail-subtitle">
                      {chosenGroup.version.title} · {annotationLabel(chosenGroup.version.ref)} · {chosenLayer.name}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  ref={annotationDetailClose}
                  className="icon-button map-detail-close"
                  aria-label="关闭标注对象"
                  onClick={() => {
                    setPicked(undefined);
                    if (annotationTreeSelection.current) {
                      setPanel('layers');
                      requestAnimationFrame(() => layersButton.current?.focus());
                    }
                  }}
                >
                  <X size={16} aria-hidden="true" />
                </button>
              </header>

              <dl className="map-detail-facts">
                <div className="map-detail-fact">
                  <dt>所属图层</dt>
                  <dd>{chosenLayer.name}</dd>
                </div>
                <div className="map-detail-fact">
                  <dt>编辑状态</dt>
                  <dd>{picked?.group === ownKey && canWrite ? '本会话可编辑' : '只读参考'}</dd>
                </div>
                {chosen.style?.symbolId && (
                  <div className={`map-detail-fact${chosen.style.heading === undefined ? ' is-full' : ''}`}>
                    <dt>专业标号</dt>
                    <dd>
                      {getMapSymbol(chosen.style.symbolId)?.name || '素材不可用'}
                      {' · '}
                      {getMapSymbol(chosen.style.symbolId)?.sourceKind === 'standard'
                        ? `标准 ${getMapSymbol(chosen.style.symbolId)?.standardRef}`
                        : '应用扩展'}
                    </dd>
                  </div>
                )}
                {chosen.style?.symbolId && chosen.style.heading !== undefined && (
                  <div className="map-detail-fact">
                    <dt>真北方向</dt>
                    <dd>{chosen.style.heading}°</dd>
                  </div>
                )}
              </dl>

              {chosen.note && <p className="annotation-detail-note">{chosen.note}</p>}
              {chosen.resource && <ResourceFacts resource={chosen.resource} />}

              {referenceBlockedNotice && (
                <div className="annotation-inline-blocked" role="status">
                  <span>{referenceBlockedNotice}</span>
                  {form && <button type="button" onClick={resumeEditor}>返回编辑</button>}
                </div>
              )}

              <div className="annotation-actions annotation-detail-actions map-detail-actions">
                <button type="button" className="primary-action" onClick={() => safeReference({ ...chosenGroup.version.ref, objectIds: [chosen.objectId] })}>
                  引用到对话
                </button>
                <button type="button" onClick={() => locate(chosenGroup.version, chosenLayer.layerId, chosen.objectId)}>
                  <Crosshair size={14} aria-hidden="true" />定位对象
                </button>
                {picked?.group === ownKey && canWrite && <>
                  <button
                    type="button"
                    disabled={state.busy || !!state.pending || formDirty || !!edit}
                    onClick={() => {
                      setToolsOpen(true); setEditorOpen(true); setPanel(undefined);
                      setEdit(undefined); setPendingSelectGeometry(undefined); setExternalGeometry(undefined);
                      setPlacement(undefined); setPreview(undefined); setReview(undefined); setFormDirty(false);
                      setForm({ editorId: randomUUID(), feature: chosen, layerId: chosenLayer.layerId, existing: true, base: { feature: chosen, layerId: chosenLayer.layerId }, start: editStart() });
                    }}
                  >
                    编辑属性与坐标
                  </button>
                  <button
                    type="button"
                    disabled={!ownVisible.includes(chosenLayer.layerId) || state.busy || !!state.pending || formDirty || !!edit}
                    onClick={() => {
                      setToolsOpen(true); setEditPaused(false); setPanel(undefined); setPicked(undefined);
                      setTarget(chosenLayer.layerId); setPlacement(undefined); setPendingSelectGeometry(undefined);
                      setEdit({ mode: 'select', feature: chosen, start: editStart() });
                    }}
                  >
                    <Move size={14} aria-hidden="true" />拖动及顶点编辑
                  </button>
                  <button
                    type="button"
                    className="danger-action annotation-delete-btn"
                    disabled={state.busy || !!state.pending || formDirty || !!edit}
                    onClick={() => setConfirmRequest({
                      title: `删除对象「${chosen.name}」`,
                      message: `确定从当前会话草稿中删除对象「${chosen.name}」吗？`,
                      confirmLabel: '删除对象',
                      cancelLabel: '取消',
                      danger: true,
                      onConfirm: () => { void apply([{ op: 'delete_object', objectId: chosen.objectId }]); },
                    })}
                  >
                    删除对象
                  </button>
                </>}
                {picked?.group !== ownKey && canWrite && activeTarget && (
                  <button
                    type="button"
                    disabled={state.busy || !!state.pending || formDirty || !!edit}
                    onClick={() => void apply([{ op: 'copy_object', source: chosenGroup.version.ref, objectId: chosen.objectId, newObjectId: randomUUID(), layerId: activeTarget }])}
                  >
                    复制到编辑图层
                  </button>
                )}
              </div>

              <details className="annotation-object-info map-detail-meta">
                <summary>位置与扩展元数据</summary>
                <dl>
                  <dt>对象类型</dt>
                  <dd>{{ point: '点', line: '线', polygon: '面', text: '文字注记' }[chosen.kind]}</dd>
                  <dt>地理坐标</dt>
                  <dd>{chosen.geometry.type === 'Point' ? chosen.geometry.coordinates.join(', ') : `${chosen.geometry.type === 'LineString' ? chosen.geometry.coordinates.length : chosen.geometry.coordinates[0]?.length} 个坐标点`}</dd>
                  {chosen.sourceRefs?.length ? chosen.sourceRefs.map(ref => (
                    <div key={JSON.stringify([ref.systemId, ref.objectType, ref.objectId])}>
                      <dt>关联来源 · 快照，不自动跟随</dt>
                      <dd>{ref.systemId} / {ref.objectType} / {ref.objectId}{ref.revision === undefined ? '' : ` · r${ref.revision}`}</dd>
                    </div>
                  )) : null}
                  {Object.entries(chosen.attributes || {}).map(([key, value]) => (
                    <div key={key}><dt>{key}</dt><dd>{String(value ?? '—')}</dd></div>
                  ))}
                </dl>
              </details>
            </section>
          )}
        </div>
      </div>
    </section>
  );
}
