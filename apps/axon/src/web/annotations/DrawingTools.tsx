import { useEffect, useRef, useState, type ReactNode, type Ref } from 'react';
import { Check, Crosshair, Ellipsis, Eye, Layers, MapPin, Pentagon, Route, Shapes, SquarePen, Type, X } from 'lucide-react';
import type { AnnotationFeature, AnnotationLayer } from '../../contracts/annotations';
import { getMapSymbol } from '../../contracts/map-symbols';
import { symbolAssetUrl } from '../map-symbols';
import type { AnnotationMapEdit } from './map-runtime';
import { SymbolPicker } from './SymbolPicker';

type DrawingMode = Exclude<AnnotationMapEdit['mode'], 'select'>;

const drawingTools = [
  { mode: 'point', name: '绘制点', label: '点', Icon: MapPin },
  { mode: 'line', name: '绘制线', label: '线', Icon: Route },
  { mode: 'polygon', name: '绘制面', label: '面', Icon: Pentagon },
  { mode: 'text', name: '放置文字', label: '文字', Icon: Type },
] as const;

export interface DrawingToolsProps {
  id: string;
  open: boolean;
  canWrite: boolean;
  layers: readonly AnnotationLayer[];
  targetId: string;
  targetHidden: boolean;
  busy: boolean;
  mode?: AnnotationMapEdit['mode'];
  selectKind?: AnnotationFeature['kind'];
  editPaused: boolean;
  symbolId: string;
  hasForm: boolean;
  formDirty: boolean;
  editorOpen: boolean;
  editorButtonRef: Ref<HTMLButtonElement>;
  layerName: string;
  creatingLayer: boolean;
  catalogCollapsedSignal?: number;
  onLayerNameChange: (name: string) => void;
  onStartLayer: () => void;
  onCancelLayer: () => void;
  onCreateLayer: () => void;
  onTargetChange: (id: string) => void;
  onShowTarget: () => void;
  onDraw: (mode: DrawingMode) => void;
  onCoordinateAdd: () => void;
  onPickSymbol: (id: string) => void;
  onFinishSelect?: () => void;
  onExitDraw: () => void;
  onResumeDraw: () => void;
  onResumeEditor: () => void;
  onOpenCatalogNotify?: () => void;
  onOpenTask?: () => void;
  onCollapse: () => void;
  children: ReactNode;
}

export function DrawingTools({
  id, open, canWrite, layers, targetId, targetHidden, busy, mode, selectKind, editPaused, symbolId,
  hasForm, formDirty, editorOpen, editorButtonRef, layerName, creatingLayer, catalogCollapsedSignal,
  onLayerNameChange, onStartLayer, onCancelLayer, onCreateLayer, onTargetChange, onShowTarget,
  onDraw, onCoordinateAdd, onPickSymbol, onFinishSelect, onExitDraw, onResumeDraw, onResumeEditor,
  onOpenCatalogNotify, onOpenTask, onCollapse, children,
}: DrawingToolsProps) {
  const [catalogOpen, setCatalogOpen] = useState(false);
  const [seenSignal, setSeenSignal] = useState(catalogCollapsedSignal);
  if (catalogCollapsedSignal !== undefined && catalogCollapsedSignal !== seenSignal) {
    setSeenSignal(catalogCollapsedSignal);
    if (catalogOpen) setCatalogOpen(false);
  }
  const catalogButton = useRef<HTMLButtonElement>(null);
  const catalogSearch = useRef<HTMLInputElement>(null);
  const targetSelect = useRef<HTMLSelectElement>(null);
  const nameInput = useRef<HTMLInputElement>(null);
  const submittedLayer = useRef(false);
  const more = useRef<HTMLDetailsElement>(null);

  const editing = hasForm && editorOpen;
  const showCreate = canWrite && (layers.length === 0 || creatingLayer);
  const showCatalog = open && canWrite && catalogOpen && !showCreate && !hasForm;
  const placingSymbol = mode === 'point' ? getMapSymbol(symbolId) : undefined;
  const multiVertexSelect = mode === 'select' && (selectKind === 'line' || selectKind === 'polygon');
  const geometryInProgress = !!mode && !placingSymbol;
  const writingBlocked = busy || formDirty || geometryInProgress;
  const toolsDisabled = !targetId || targetHidden || hasForm || writingBlocked;
  const targetName = layers.find(layer => layer.layerId === targetId)?.name || '选择图层';
  const resumeEditorLabel = formDirty ? '继续对象编辑 · 未保存' : '继续对象编辑';

  useEffect(() => {
    if (!open) submittedLayer.current = false;
    if (submittedLayer.current && !showCreate && targetId && canWrite) {
      submittedLayer.current = false;
      targetSelect.current?.focus();
    }
  }, [open, showCreate, targetId, canWrite]);

  function closeCatalog() {
    setCatalogOpen(false);
    catalogButton.current?.focus();
  }

  function changeTarget(select: HTMLSelectElement) {
    // The final option starts a form. All preceding options carry real layer IDs.
    if (select.selectedOptions[0]?.hasAttribute('data-create-layer')) {
      onStartLayer();
      requestAnimationFrame(() => nameInput.current?.focus());
    } else {
      onTargetChange(select.value);
    }
  }

  let hint = '点击地图放置。';
  if (placingSymbol) hint = `点击地图放置「${placingSymbol.name}」。`;
  if (mode === 'line' || mode === 'polygon') hint = '单击添加顶点，双击完成。';
  if (mode === 'select') {
    hint = multiVertexSelect
      ? '拖动顶点或中点调整形状，完成后点「完成几何调整」。'
      : '在地图上拖动对象调整位置。';
  }
  const exitLabel = placingSymbol ? '结束放置' : mode === 'select' ? '取消位置调整' : '退出绘制';

  return <>
    {open && mode && (
      <div className="annotation-draw-hud" role="region" aria-label="当前绘制状态">
        {editPaused && <button type="button" disabled={!canWrite || busy || targetHidden} onClick={onResumeDraw}>{placingSymbol ? '继续放置' : mode === 'select' ? '继续调整' : '继续未完成绘制'}</button>}
        {!editPaused && !targetHidden && canWrite && <span className="annotation-draw-hint" role="status">{hint}</span>}
        {multiVertexSelect && !editPaused && !targetHidden && canWrite && onFinishSelect && (
          <button type="button" className="primary-action" onClick={onFinishSelect}>
            <Check size={14} aria-hidden="true" />完成几何调整
          </button>
        )}
        <button type="button" onClick={onExitDraw}>{exitLabel}</button>
      </div>
    )}
    <aside id={id} className={`annotation-tools-dock${editing ? ' has-object-editor' : ''}`} hidden={!open} aria-label="标绘工具面板">
      <div className="annotation-editor-toolbar" hidden={editing} role="group" aria-label="标注绘制工具">
        {!canWrite && <>
          <p className="annotation-readonly-hint">当前地图只读。请进入任务中的可编辑会话进行标绘。</p>
          {onOpenTask && <button type="button" onClick={onOpenTask}>选择可编辑会话</button>}
        </>}
        {showCreate && <form className="annotation-toolbar-create" onSubmit={event => {
          event.preventDefault();
          if (writingBlocked || !layerName.trim()) return;
          submittedLayer.current = true;
          onCreateLayer();
        }}>
          <label>标绘图层名称<input ref={nameInput} value={layerName} maxLength={200} onChange={event => onLayerNameChange(event.target.value)} /></label>
          <button type="submit" disabled={writingBlocked || !layerName.trim()}>创建标绘图层</button>
          {layers.length > 0 && <button type="button" disabled={busy} onClick={() => {
            submittedLayer.current = false;
            onCancelLayer();
            requestAnimationFrame(() => targetSelect.current?.focus());
          }}>取消</button>}
        </form>}
        {canWrite && !showCreate && <>
          <label className="annotation-toolbar-target" title={`当前绘制图层：${targetName}${targetHidden ? ' · 已隐藏，绘制暂停' : ''}`}>
            绘制到
            <span><Layers size={15} aria-hidden="true" /><select ref={targetSelect} value={targetId} disabled={busy} onChange={event => changeTarget(event.currentTarget)}>
              {!targetId && <option value="" disabled>选择图层</option>}
              {layers.map(layer => <option key={layer.layerId} value={layer.layerId}>{layer.name}</option>)}
              <option data-create-layer value={`${id}-new-layer`} disabled={writingBlocked}>新建图层</option>
            </select></span>
          </label>
          {targetHidden && <button type="button" disabled={busy} title="显示隐藏的目标图层并继续" onClick={onShowTarget}><Eye size={15} aria-hidden="true" />显示并继续</button>}
          <div className="annotation-geometry-tools">
            {drawingTools.map(({ mode: toolMode, name, label, Icon }) =>
              <button key={toolMode} type="button" aria-label={name} title={name} aria-pressed={mode === toolMode && !editPaused && !placingSymbol} disabled={toolsDisabled} onClick={() => onDraw(toolMode)}>
                <Icon size={16} strokeWidth={1.75} aria-hidden="true" />{label}
              </button>)}
          </div>
          <button
            type="button"
            ref={catalogButton}
            className={`annotation-catalog-toggle${placingSymbol ? ' is-armed' : ''}`}
            aria-label="标号库"
            title={placingSymbol ? `标号库（当前放置：${placingSymbol.name}）` : '打开专业标号库'}
            aria-expanded={showCatalog}
            aria-controls={`${id}-catalog`}
            disabled={hasForm}
            onClick={() => {
              if (showCatalog) closeCatalog();
              else {
                setCatalogOpen(true);
                onOpenCatalogNotify?.();
                requestAnimationFrame(() => catalogSearch.current?.focus());
              }
            }}
          >
            {placingSymbol
              ? <img src={symbolAssetUrl(placingSymbol.id)} alt="" width="18" height="18" className="annotation-armed-thumb" />
              : <Shapes size={16} aria-hidden="true" />}
            <span>{placingSymbol ? `标号库 · ${placingSymbol.name}` : '标号库'}</span>
          </button>
          <details className="annotation-tools-more" ref={more} onBlur={event => {
            if (!event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false;
          }}>
            <summary role="button" title="更多标绘工具"><Ellipsis size={16} aria-hidden="true" />更多</summary>
            <div><button type="button" title="坐标新增" disabled={toolsDisabled} onClick={() => {
              if (more.current) more.current.open = false;
              onCoordinateAdd();
            }}><Crosshair size={16} aria-hidden="true" />坐标新增</button></div>
          </details>
        </>}
        {hasForm && !editorOpen && <button type="button" ref={editorButtonRef} aria-label={resumeEditorLabel} onClick={onResumeEditor}>
          <SquarePen size={16} aria-hidden="true" />{resumeEditorLabel}
        </button>}
        <button type="button" className="icon-button annotation-tools-collapse" aria-label="收起标绘工具" title="收起标绘工具" onClick={onCollapse}><X size={16} aria-hidden="true" /></button>
      </div>
      {children}
    </aside>
    <section id={`${id}-catalog`} className="annotation-tool-catalog" aria-label="专业标号库" hidden={!showCatalog} onKeyDown={event => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        closeCatalog();
      }
    }}>
      <header className="annotation-panel-heading"><strong>专业标号</strong>
        <button type="button" className="icon-button" aria-label="收起标号库" title="收起标号库" onClick={closeCatalog}><X size={16} aria-hidden="true" /></button>
      </header>
      <SymbolPicker value={symbolId} select={onPickSymbol} disabled={toolsDisabled} searchRef={catalogSearch} />
    </section>
  </>;
}
