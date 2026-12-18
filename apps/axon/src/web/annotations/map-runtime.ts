import { LngLatBounds, Marker, MercatorCoordinate, type Map as LibreMap } from 'maplibre-gl';
import { TerraDraw, TerraDrawLineStringMode, TerraDrawPointMode, TerraDrawPolygonMode, TerraDrawSelectMode } from 'terra-draw';
import { PausableAnnotationAdapter } from './pausable-adapter';
import { ensureMapSymbols, resolveMapSymbol } from '../map-symbols';
import type { AnnotationFeature, AnnotationVersion } from '../../contracts/annotations';
import type { SituationGeometry } from '../../contracts/context';
import { createRotationHandle, type AnnotationRotation } from './rotation-handle';
import { BUSINESS_ANCHOR } from '../situation/basemap-style';
import { getMapDeclutter, type ManagedLabelEntry } from '../situation/label-declutter';
import { randomUUID } from '../random-uuid';
import { annotationPickKey, coincidentAnnotationPoints, visibleAnnotationLayers } from './point-groups';
import './overlap.css';

export interface AnnotationMapGroup { key: string; version: AnnotationVersion; visibleLayers: string[]; unsavedObjectId?: string }
export interface AnnotationMapPick { group: string; layerId: string; objectId: string }
export interface AnnotationMapEdit { mode: 'point' | 'line' | 'polygon' | 'text' | 'select'; feature?: AnnotationFeature; paused?: boolean }
export interface AnnotationMapState {
  groups: AnnotationMapGroup[]; selected?: {group:string;objectId:string;layerId?:string}; fit?: { key: string; geometry: SituationGeometry[] };
  rotation?: AnnotationRotation; edit?: AnnotationMapEdit; previewDirty?: boolean;
  pick: (keys: AnnotationMapPick[], sourceKeys?: string[]) => void;
  finish: (geometry: SituationGeometry, objectId?: string) => void;
  changeGeometry?: (geometry: SituationGeometry, objectId?: string) => void;
  reportCenter?: (center: [number, number]) => void;
  error: (message: string) => void;
}
export function createAnnotationRuntime(
  map: LibreMap,
  read: () => AnnotationMapState | undefined,
  querySourceHits?: (point: { x: number; y: number }) => string[],
) {
  let layers: string[] = []; let sources: string[] = []; let markers: Marker[] = []; let fitKey = ''; let editorKey = ''; let editor: TerraDraw | undefined; let adapter: PausableAnnotationAdapter | undefined; let rendered = ''; let disposed = false; let symbolsStarted = false;
  let pointGroups: ReturnType<typeof coincidentAnnotationPoints> = new Map();
  let countButtons: HTMLButtonElement[] = [];
  let labelElements: HTMLSpanElement[] = [];
  const declutterCtrl = getMapDeclutter(map);
  const canvasContainer = map.getCanvasContainer();
  const drawingClicks = new WeakSet<Event>();
  let drawingPointer: number | undefined;
  function drawingActive() {
    const edit = read()?.edit;
    return Boolean(edit && !edit.paused);
  }
  // TerraDraw can finish on pointerup. The following native click still belongs to that placement.
  function startGesture(event: PointerEvent) {
    if (event.isPrimary && event.button === 0) drawingPointer = drawingActive() ? event.pointerId : undefined;
  }
  function cancelGesture(event: PointerEvent) {
    if (event.pointerId === drawingPointer) drawingPointer = undefined;
  }
  function captureClick(event: MouseEvent) {
    if (drawingPointer !== undefined && event.detail > 0 && (!('pointerId' in event) || event.pointerId === drawingPointer)) {
      drawingClicks.add(event);
    }
    drawingPointer = undefined;
  }
  function ownsDrawingClick(event: Event) { return drawingClicks.has(event) || drawingActive(); }
  canvasContainer.addEventListener('pointerdown', startGesture, true);
  canvasContainer.addEventListener('pointercancel', cancelGesture, true);
  canvasContainer.addEventListener('click', captureClick, true);
  const rotation = createRotationHandle(map, () => read()?.rotation);
  const cleanupLayers = () => { markers.forEach(marker => marker.remove()); markers = []; countButtons = []; labelElements = []; declutterCtrl.clearNamespace('annotation'); for (const id of [...layers].reverse()) if (map.getLayer(id)) map.removeLayer(id); for (const id of sources) if (map.getSource(id)) map.removeSource(id); layers = []; sources = []; };
  const clearEditor = () => { if (editor?.enabled) editor.stop(); editor = undefined; adapter = undefined; editorKey = '';  };
  const syncCenter = () => {
    const center = map.getCenter();
    // Skip MapCanvas's synthetic unframed initial camera ([0, 0], zoom <= 2) so coordinate-add falls back to [116.4, 39.9].
    if (Math.abs(center.lng) < 1e-6 && Math.abs(center.lat) < 1e-6 && map.getZoom() <= 2) return;
    read()?.reportCenter?.([Math.round(center.lng * 1e6) / 1e6, Math.round(center.lat * 1e6) / 1e6]);
  };
  map.on('moveend', syncCenter);
  const click = (event: {point: {x: number; y: number}; originalEvent: MouseEvent}) => {
    const state = read();
    if (!state || ownsDrawingClick(event.originalEvent)) return;
    const available = layers.filter(id => map.getLayer(id)); if (!available.length) return;
    const found = map.queryRenderedFeatures([event.point.x,event.point.y], { layers: available });
    const keys = new Map<string, AnnotationMapPick>();
    for (const item of found) {
      if (!item.properties?.objectId) continue;
      const { group, layerId, objectId } = item.properties;
      const hit = { group, layerId, objectId };
      const key = annotationPickKey(hit);
      if (keys.has(key)) continue;
      for (const member of pointGroups.get(key)?.members ?? [hit]) keys.set(annotationPickKey(member), member);
    }
    const hits = [...keys.values()];
    // A preview has its own editor. It must not intercept the saved objects under it.
    const saved = hits.filter(hit => hit.group !== 'preview'
      && !state.groups.some(group => group.key === hit.group && group.unsavedObjectId === hit.objectId));
    if (hits.length) {
      const sourceHits = saved.length && querySourceHits ? querySourceHits(event.point) : undefined;
      if (sourceHits?.length) state.pick(saved, sourceHits);
      else state.pick(saved.length ? saved : hits);
    }
  };
  map.on('click', click);
  function update() {
    // GeoJSON sources can still be loading after the style is ready.
    if (!map.getLayer(BUSINESS_ANCHOR)) return;
    const state = read();
    if (!symbolsStarted) { symbolsStarted = true; void ensureMapSymbols(map).then(failed => { if (disposed) return; if (failed.length) read()?.error('部分标号素材不可用，地图以问号显示，请刷新后重试。'); rendered=''; update(); }).catch(() => { if (!disposed) read()?.error('标号素材加载失败，请刷新后重试。'); }); }
    const renderKey=JSON.stringify([state?.groups || [],state?.selected,state?.previewDirty]);
    if (rendered !== renderKey) { cleanupLayers(); rendered=renderKey;
    const visibleLayers = visibleAnnotationLayers(state?.groups ?? []);
    pointGroups = coincidentAnnotationPoints(visibleLayers, state?.selected);
    const labelEntries: ManagedLabelEntry[] = [];
    for (const { group, layer } of visibleLayers) {
      const id = `annotation:${encodeURIComponent(group.key)}:${encodeURIComponent(layer.layerId)}`;
      const objects = layer.features.map(feature => {
        const pick = { group: group.key, layerId: layer.layerId, objectId: feature.objectId };
        const overlap = pointGroups.get(annotationPickKey(pick));
        return { feature, pick, overlap };
      });
      const features = objects.map(({ feature, pick, overlap }) => {
        const symbol = resolveMapSymbol(feature.style);
        const selected = state?.selected;
        return { type: 'Feature' as const, geometry: feature.geometry, properties: {
          ...pick,
          selected: selected?.group === pick.group && selected.objectId === pick.objectId && (!selected.layerId || selected.layerId === pick.layerId),
          pointVisible: !overlap || overlap.representative,
          hitSize: feature.style?.symbolId ? (feature.style.iconSize || 32) / 2 : feature.style?.size || 7,
          color: feature.style?.color || '#416858', fill: feature.style?.fillColor || feature.style?.color || '#416858',
          opacity: feature.style?.opacity ?? 0.35, width: feature.style?.width ?? 3, size: feature.style?.size ?? 7, lineStyle: feature.style?.lineStyle || 'solid',
          ...(symbol ? { image: symbol.imageId, iconSize: symbol.iconSize / 32, rotation: symbol.rotation, upright: symbol.definition.orientation === 'upright' } : {}),
        } };
      });
      map.addSource(id, {type: 'geojson', data: {type: 'FeatureCollection', features}}); sources.push(id);
      map.addLayer({id: `${id}:fill`, type:'fill', source:id, filter:['==',['geometry-type'],'Polygon'], paint:{'fill-color':['get','fill'],'fill-opacity':['get','opacity']}}); layers.push(`${id}:fill`);
      for (const [style,dash] of [['solid',undefined],['dashed',[3,2]],['dotted',[1,2]]] as const) {
        // A solid stroke must bypass the dash atlas; [1, 0] can disappear after other layers change.
        const dashPaint = dash ? {'line-dasharray':[...dash]} : {};
        const outline = `${id}:${style}:halo`; map.addLayer({id:outline,type:'line',source:id,filter:['all',['!=',['geometry-type'],'Point'],['==',['get','lineStyle'],style]],paint:{'line-color':'#ffffff','line-width':['+',['get','width'],3],...dashPaint}}); layers.push(outline);
        const line = `${id}:${style}`; map.addLayer({id:line,type:'line',source:id,filter:['all',['!=',['geometry-type'],'Point'],['==',['get','lineStyle'],style]],paint:{'line-color':['get','color'],'line-width':['get','width'],...dashPaint}}); layers.push(line);
      }
      map.addLayer({id:`${id}:point`,type:'circle',source:id,filter:['all',['==',['geometry-type'],'Point'],['get','pointVisible']],paint:{'circle-color':['get','color'],'circle-radius':['+',['get','hitSize'],3],'circle-opacity':0,'circle-stroke-color':'#416858','circle-stroke-width':['case',['get','selected'],2,0]}}); layers.push(`${id}:point`);
      for (const upright of [false,true]) {
        const symbolLayer=`${id}:symbols:${upright?'upright':'heading'}`;
        map.addLayer({id:symbolLayer,type:'symbol',source:id,filter:['all',['has','image'],['==',['get','upright'],upright],['get','pointVisible']],layout:{'icon-image':['get','image'],'icon-size':['get','iconSize'],'icon-rotate':['get','rotation'],'icon-rotation-alignment':upright?'viewport':'map','icon-pitch-alignment':'viewport','icon-allow-overlap':true,'icon-ignore-placement':true}}); layers.push(symbolLayer);
      }
      for (const { feature, overlap } of objects) {
        if (overlap && !overlap.representative) continue;
        const point = feature.geometry.type === 'Point' ? feature.geometry.coordinates : feature.geometry.type==='LineString'?feature.geometry.coordinates[0]:feature.geometry.coordinates[0]?.[0];
        const unsaved = (group.key === 'preview' && state?.previewDirty !== false) || feature.objectId === group.unsavedObjectId;
        const label = feature.style?.label || (feature.kind === 'text' || feature.style?.symbolId || feature.informationRole || group.key==='preview' || unsaved ? feature.name : '');
        if (!point) continue;
        const element = document.createElement('div'); element.className = 'annotation-marker'; element.style.pointerEvents='none';
        if (feature.kind === 'point' && !feature.style?.symbolId) { const shape=document.createElement('span');shape.className=`annotation-symbol ${feature.style?.symbol || 'circle'}`; shape.style.background=feature.style?.color || '#416858'; const size=(feature.style?.size ?? 7)*2;shape.style.width=`${size}px`;shape.style.height=`${size}px`;element.append(shape); }
        const radius = feature.style?.symbolId ? (feature.style.iconSize || 32) / 2 : feature.style?.size || 7;
        if (overlap) {
          const count = document.createElement('button');
          count.type = 'button';
          count.className = 'annotation-point-count';
          count.textContent = String(overlap.members.length);
          count.setAttribute('aria-label', `此处有 ${overlap.members.length} 个标注，选择对象`);
          count.style.setProperty('--annotation-count-offset', `${Math.ceil(radius / 2)}px`);
          count.addEventListener('mousedown', event => event.stopPropagation());
          count.addEventListener('dblclick', event => event.stopPropagation());
          count.addEventListener('click', event => {
            event.stopPropagation();
            const current = read();
            if (current && !ownsDrawingClick(event)) current.pick(overlap.members);
          });
          countButtons.push(count);
          element.append(count);
          const groupLabel = feature.style?.label || feature.name;
          if (groupLabel) {
            const text = document.createElement('span');
            text.className = 'annotation-label annotation-group-label';
            text.textContent = `${groupLabel} 等 ${overlap.members.length} 项`;
            text.style.top = `${radius + 4}px`;
            const color = feature.style?.color || '#416858';
            text.style.color = color;
            text.style.setProperty('--label-dot-color', color);
            element.append(text);
            labelElements.push(text);
            const selected = Boolean(state?.selected && overlap.members.some(m =>
              m.group === state.selected!.group && m.objectId === state.selected!.objectId && (!state.selected!.layerId || state.selected!.layerId === m.layerId),
            ));
            const entry: ManagedLabelEntry = {
              key: `annotation:${group.key}:${layer.layerId}:${feature.objectId}`,
              element: text,
              align: 'center',
              priority: 1000 + overlap.members.length * 10,
              selected,
              pinned: group.key === 'preview' || unsaved,
            };
            text.addEventListener('mouseenter', () => { entry.hovered = true; declutterCtrl.schedule(); });
            text.addEventListener('mouseleave', () => { entry.hovered = false; declutterCtrl.schedule(); });
            text.addEventListener('focusin', () => { entry.hovered = true; declutterCtrl.schedule(); });
            text.addEventListener('focusout', () => { entry.hovered = false; declutterCtrl.schedule(); });
            labelEntries.push(entry);
          }
        } else if (label) {
          const text = document.createElement('span');
          text.className = 'annotation-label';
          const role = feature.informationRole ? { plan: '拟定 · ', assessment: '研判 · ', observation: '现场记录 · ' }[feature.informationRole] : '';
          text.textContent = `${role}${unsaved ? '未保存 · ' : ''}${label}`;
          text.style.top = `${feature.kind === 'point' ? radius + 4 : 4}px`;
          const color = feature.style?.color || '#416858';
          text.style.color = color;
          text.style.setProperty('--label-dot-color', color);
          element.append(text);
          labelElements.push(text);
          const selected = Boolean(state?.selected && state.selected.group === group.key && state.selected.objectId === feature.objectId && (!state.selected.layerId || state.selected.layerId === layer.layerId));
          const entry: ManagedLabelEntry = {
            key: `annotation:${group.key}:${layer.layerId}:${feature.objectId}`,
            element: text,
            align: 'center',
            priority: feature.kind === 'text' ? 500 : 250,
            selected,
            pinned: group.key === 'preview' || unsaved,
          };
          text.addEventListener('mouseenter', () => { entry.hovered = true; declutterCtrl.schedule(); });
          text.addEventListener('mouseleave', () => { entry.hovered = false; declutterCtrl.schedule(); });
          text.addEventListener('focusin', () => { entry.hovered = true; declutterCtrl.schedule(); });
          text.addEventListener('focusout', () => { entry.hovered = false; declutterCtrl.schedule(); });
          labelEntries.push(entry);
        }
        if (element.childNodes.length) markers.push(new Marker({element}).setLngLat(point).addTo(map));
        if (feature.kind==='line' && feature.geometry.type==='LineString' && feature.style?.lineEnd==='arrow') {
          const coords=feature.geometry.coordinates, end=coords.at(-1)!, previous=[...coords.slice(0,-1)].reverse().find(p=>p[0]!==end[0]||p[1]!==end[1]);
          if (previous) { const a=MercatorCoordinate.fromLngLat(previous),b=MercatorCoordinate.fromLngLat(end); const arrow=document.createElement('span');arrow.className='annotation-line-arrow';arrow.style.borderBottomColor=feature.style.color || '#416858';markers.push(new Marker({element:arrow,rotation:Math.atan2(b.x-a.x,a.y-b.y)*180/Math.PI,rotationAlignment:'map'}).setLngLat(end).addTo(map)); }
        }
      }
    }
    declutterCtrl.setNamespace('annotation', labelEntries);
    }
    const drawing = Boolean(state?.edit && !state.edit.paused);
    for (const count of countButtons) count.disabled = drawing;
    for (const label of labelElements) {
      if (drawing) {
        label.style.pointerEvents = 'none';
        label.tabIndex = -1;
      } else {
        label.style.removeProperty('pointer-events');
        label.tabIndex = 0;
      }
    }
    if (state?.fit && state.fit.key !== fitKey) {
      const points = state.fit.geometry.flatMap(geometry => geometry.type==='Point'?[geometry.coordinates]:geometry.type==='LineString'?geometry.coordinates:geometry.coordinates.flat());
      if (points.length) { const bounds=new LngLatBounds(points[0],points[0]);points.forEach(point=>bounds.extend(point));map.fitBounds(bounds,{padding:45,maxZoom:15,duration:0});fitKey=state.fit.key; }
    }
    syncCenter();
    rotation.update();
    const nextKey = JSON.stringify(state?.edit ? {...state.edit,paused:undefined} : null);
    if (editorKey === nextKey) { adapter?.setPaused(!!state?.edit?.paused); return; }
    clearEditor(); editorKey = nextKey;
    if (!state?.edit) return;
    try {
      adapter=new PausableAnnotationAdapter(map);
      const draw = new TerraDraw({
        adapter,
        idStrategy: {
          isValidId: (id): id is string => typeof id === 'string' && /^[A-Za-z0-9_.:-]{1,128}$/.test(id),
          getId: () => randomUUID(),
        },
        modes: [
          new TerraDrawPointMode(),
          new TerraDrawLineStringMode(),
          new TerraDrawPolygonMode(),
          new TerraDrawSelectMode({
            keyEvents: { delete: null, deselect: 'Escape', rotate: null, scale: null },
            flags: {
              point: { feature: { draggable: true } },
              linestring: { feature: { draggable: true, coordinates: { draggable: true, midpoints: true, deletable: true } } },
              polygon: { feature: { draggable: true, coordinates: { draggable: true, midpoints: true, deletable: true } } },
            },
          }),
        ],
      });
      editor=draw;draw.start();
      if (state.edit.feature) { const feature=state.edit.feature; const mode=feature.geometry.type==='Point'?'point':feature.geometry.type==='LineString'?'linestring':'polygon'; const results=draw.addFeatures([{type:'Feature',id:feature.objectId,geometry:feature.geometry,properties:{mode}}]); if (results.some(result=>!result.valid)) throw new Error('绘制器不支持此几何，请通过坐标表单编辑。');draw.setMode('select');draw.selectFeature(feature.objectId); }
      else draw.setMode(state.edit.mode==='text'?'point':state.edit.mode==='line'?'linestring':state.edit.mode);
      adapter.setPaused(!!state.edit.paused);
      draw.on('change', (ids, type) => {
        if (type === 'styling') return;
        const activeEdit = read()?.edit;
        if (activeEdit?.mode !== 'select' || !activeEdit.feature) return;
        if (activeEdit.feature.kind !== 'line' && activeEdit.feature.kind !== 'polygon') return;
        if (!ids.includes(activeEdit.feature.objectId)) return;
        const snapshot = draw.getSnapshotFeature(activeEdit.feature.objectId);
        if (snapshot) read()?.changeGeometry?.(snapshot.geometry as SituationGeometry, activeEdit.feature.objectId);
      });
      draw.on('finish', id => {
        const activeEdit = read()?.edit;
        const feature = draw.getSnapshotFeature(id);
        if (!feature) return;
        if (activeEdit?.mode === 'select' && activeEdit.feature && (activeEdit.feature.kind === 'line' || activeEdit.feature.kind === 'polygon')) {
          read()?.changeGeometry?.(feature.geometry as SituationGeometry, activeEdit.feature.objectId);
          return;
        }
        read()?.finish(feature.geometry as SituationGeometry, activeEdit?.feature?.objectId);
      });
    } catch(error) { clearEditor();read()?.error(error instanceof Error?error.message:'绘制器加载失败，请使用坐标表单。'); }
  }
  return {update,ownsDrawingClick,destroy:()=>{
    disposed=true;map.off('click',click);map.off('moveend',syncCenter);
    canvasContainer.removeEventListener('pointerdown', startGesture, true);
    canvasContainer.removeEventListener('pointercancel', cancelGesture, true);
    canvasContainer.removeEventListener('click', captureClick, true);
    rotation.destroy();clearEditor();cleanupLayers();
  },restore:()=>{clearEditor();layers=[];sources=[];rendered='';update();}};
}
