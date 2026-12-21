import { ensureSourceSymbols, sourcePointSymbols } from './source-symbols';
import { businessColors } from './business-colors';
import { MapLegend } from './MapLegend';
import { LoadingIndicator } from '../LoadingIndicator';
import { MapTransferContext } from './map-transfer';
import { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AlertCircle, Info } from 'lucide-react';
import { Map, NavigationControl, GeoJSONSource, LngLatBounds, setWorkerUrl } from 'maplibre-gl';
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url';
import 'maplibre-gl/dist/maplibre-gl.css';
import type { MapConfig, SituationObject } from '../../contracts/context';
import { refKey } from './evidence';
import { useApi } from '../api';
import { basemapViews, isBasemapView, normalizeMapConfig, type BasemapView } from '../../contracts/map';
import { BUSINESS_ANCHOR } from './basemap-style';
import { activeBasemapKinds, createBasemapRuntime, type BasemapStatus } from './basemap-runtime';
import { createAnalysisRuntime, analysisLayerIds, analysisGeometries, geometryPositions, type AnalysisMapState } from './analysis-runtime';
import { createAnnotationRuntime, type AnnotationMapState } from '../annotations/map-runtime';
import { createSourceLabels } from './source-labels';
import { getMapDeclutter } from './label-declutter';
import { executionTrailFeatures, positionNote, sourceCategory } from './map-data';
function rememberedView(key: string, fallback: BasemapView): BasemapView {
  try {const value=localStorage.getItem(key);return isBasemapView(value)?value:fallback;} catch {return fallback;}
}
setWorkerUrl(workerUrl);
export default function MapCanvas({ analysis, analysisPanel, analysisPanelOpen, closeAnalysisPanel, objects, sourceTimes, selected, config, select, annotations, unavailable, focusRequest, deferFocus }: { analysis?:AnalysisMapState; analysisPanel?: HTMLElement | null; analysisPanelOpen?: boolean; closeAnalysisPanel?: () => void; deferFocus?:boolean; focusRequest?: number | string; unavailable?: () => void; annotations?: AnnotationMapState; objects: SituationObject[]; sourceTimes:Record<string,string>; selected?: string; config: MapConfig; select: (key: string) => void }) {
  const transfer = useContext(MapTransferContext);
  const [attempt, setAttempt] = useState(0);
  const [initial] = useState(transfer?.initial);
  const transferRef = useRef(transfer);
  useLayoutEffect(() => { transferRef.current = transfer; }, [transfer]);
  const {storageKey}=useApi(), preferenceKey=storageKey('berserk.basemap-view','user-preference');
  const basemapConfig=useMemo(()=>normalizeMapConfig(config),[config]);
  const [preference,setPreference]=useState(()=>({key:preferenceKey,view:initial?.basemap ?? rememberedView(preferenceKey,basemapConfig.defaultView)}));
  if(preference.key!==preferenceKey)setPreference({key:preferenceKey,view:rememberedView(preferenceKey,basemapConfig.defaultView)});
  const view=preference.view;
  const updateSnapshot = transfer?.update;
  useLayoutEffect(() => { updateSnapshot?.({ basemap: view }); }, [updateSnapshot, view]);
  useEffect(() => {
    if (!updateSnapshot) return;
    const syncView = (event: StorageEvent) => {
      if (event.key === preferenceKey && isBasemapView(event.newValue)) {
        setPreference({ key: preferenceKey, view: event.newValue });
      }
    };
    window.addEventListener('storage', syncView);
    return () => window.removeEventListener('storage', syncView);
  }, [preferenceKey, updateSnapshot]);
  const [status,setStatus]=useState<BasemapStatus>({loading:true,errors:[],notices:[]});
  const basemap=useRef<ReturnType<typeof createBasemapRuntime> | undefined>(undefined);
  const chooseView=(view:BasemapView)=>{setPreference({key:preferenceKey,view});try{localStorage.setItem(preferenceKey,view);}catch{/* Retain the choice in memory when storage is unavailable. */}};
  const container = useRef<HTMLDivElement>(null); const map = useRef<Map | undefined>(undefined);
  const latest = useRef({ analysis, analysisPanel, analysisPanelOpen, closeAnalysisPanel, objects, sourceTimes, selected, select, annotations, unavailable, focusRequest, deferFocus, basemapConfig, view }); useLayoutEffect(()=>{latest.current = { analysis, analysisPanel, analysisPanelOpen, closeAnalysisPanel, objects, sourceTimes, selected, select, annotations, unavailable, focusRequest, deferFocus, basemapConfig, view };},[analysis, analysisPanel, analysisPanelOpen, closeAnalysisPanel, objects, sourceTimes, selected, select, annotations, unavailable, focusRequest, deferFocus, basemapConfig, view]);
  const updater=useRef<()=>void>(()=>{}); const fitted=useRef('');
  const [error, setError] = useState('');
  const [symbolError,setSymbolError]=useState('');
  useEffect(() => {
    if (!container.current) return;
    let instance: Map;let disposed=false;let symbolsReady=false;
    try {
      const probe=document.createElement('canvas').getContext('webgl2');
      if(!probe)throw new Error('WebGL unavailable');
      probe.getExtension('WEBGL_lose_context')?.loseContext();
      instance = new Map({ container: container.current, style: { version: 8, sources: {}, layers: [{ id: 'basemap:background', type: 'background', paint: { 'background-color': '#eef1f4' } }, { id: BUSINESS_ANCHOR, type: 'background', paint: { 'background-opacity': 0 } }] }, ...(initial?.camera ?? { center: [0,0] as [number, number], zoom: 1 }), attributionControl: false });
    } catch { let alive=true;queueMicrotask(()=>{if(alive){setError('地图暂不可用，请通过图层与对象查看与引用。');latest.current.unavailable?.();}});return()=>{alive=false;}; }
    map.current = instance;
    const reportCamera = () => {
      if (disposed || !transferRef.current) return;
      const { lng, lat } = instance.getCenter();
      const zoom = instance.getZoom();
      if (!lng && !lat && zoom <= 2) return;
      transferRef.current.update({ camera: {
        center: [lng, lat], zoom, bearing: instance.getBearing(), pitch: instance.getPitch(),
      } });
    };
    instance.on('moveend', reportCamera);
    // Initial data may arrive after style.load. Only consume the original focus requests.
    const restored = !!initial?.camera;
    const first = latest.current;
    fitted.current = restored ? JSON.stringify([first.selected || 'all', first.focusRequest || 0]) : '';
    const analysisRuntime=createAnalysisRuntime(instance,()=>latest.current.analysis);
    let analysisFocus = restored && first.analysis ? JSON.stringify([first.analysis.result.resultRef, first.analysis.focusRequest]) : '';
    let dismissedAnalysisPanelFocus="";
    let analysisSelection = restored ? first.analysis?.selected : undefined;
    const sourceHitLayers=['business:symbols','business:point-halo','business:resources','business:roads','business:areas','business:execution-tracks'];
    const querySourceHits=(point:{x:number;y:number})=>{
      const available=sourceHitLayers.filter(id=>instance.getLayer(id));
      if(!available.length)return [];
      const pad=6;
      const hits=instance.queryRenderedFeatures([[point.x-pad,point.y-pad],[point.x+pad,point.y+pad]],{layers:available});
      const keys=new Set<string>();
      for(const hit of hits){
        const hitKey=hit.properties?.key?String(hit.properties.key):'';
        if(!hitKey)continue;
        keys.add(hitKey);
        const target=latest.current.objects.find(item=>refKey(item.ref)===hitKey);
        if(target?.geometry?.type==='Point'){
          const coord=JSON.stringify(target.geometry.coordinates);
          for(const other of latest.current.objects){
            if(other.geometry?.type==='Point' && JSON.stringify(other.geometry.coordinates)===coord)keys.add(refKey(other.ref));
          }
        }
      }
      return [...keys];
    };
    const annotationRuntime=createAnnotationRuntime(instance,()=>latest.current.annotations,querySourceHits);
    const sourceLabels=createSourceLabels(instance,(key,event)=>{if(annotationRuntime.ownsDrawingClick(event))return;latest.current.annotations?.pick([]);latest.current.select(key);});
    const basemapRuntime=createBasemapRuntime(instance,setStatus);basemap.current=basemapRuntime;
    instance.addControl(new NavigationControl(), 'bottom-right');
    const update = () => {
      annotationRuntime.update();
      analysisRuntime.update();
      const pointSymbols=symbolsReady?sourcePointSymbols(latest.current.objects,latest.current.selected):undefined;
      const features = latest.current.objects.filter(item => item.geometry).map(item => ({ type: 'Feature' as const, geometry: item.geometry!, properties: { key: refKey(item.ref), selected: refKey(item.ref) === latest.current.selected, typed:['vehicle','facility','hydrant'].includes(sourceCategory(item)),...(pointSymbols?.get(refKey(item.ref))??{}), positionUnconfirmed:Boolean(positionNote(item,latest.current.sourceTimes[item.ref.systemId])), passability: 'passability' in item.properties ? item.properties.passability : 'unknown' } }));
      (instance.getSource('business:objects') as GeoJSONSource | undefined)?.setData({ type:'FeatureCollection', features });
      (instance.getSource('business:execution-tracks') as GeoJSONSource | undefined)?.setData({ type: 'FeatureCollection', features: executionTrailFeatures(latest.current.objects, latest.current.selected) });
      sourceLabels.update(latest.current.objects,latest.current.selected,latest.current.sourceTimes,!latest.current.annotations?.edit || latest.current.annotations.edit.paused);
      const analysis=latest.current.analysis;
      const nextAnalysisFocus=analysis?JSON.stringify([analysis.result.resultRef,analysis.focusRequest]):'';
      if (!analysis) {
        analysisFocus = '';
        dismissedAnalysisPanelFocus = '';
      }
      if(analysis && nextAnalysisFocus!==analysisFocus){
        // Wait for the existing object panel to open before measuring its occupied map area.
        if(!latest.current.annotations?.edit && latest.current.analysisPanelOpen===false && dismissedAnalysisPanelFocus!==nextAnalysisFocus)return;
        const canvas=instance.getContainer().getBoundingClientRect();const panel=latest.current.analysisPanel?.getBoundingClientRect();
        if(!latest.current.annotations?.edit && panel?.width && canvas.right-panel.right<180 && latest.current.closeAnalysisPanel){
          dismissedAnalysisPanelFocus=nextAnalysisFocus;latest.current.closeAnalysisPanel();return;
        }
        // Explicit requests during drawing are consumed without moving or resetting the editor.
        analysisFocus=nextAnalysisFocus;analysisSelection=analysis.selected;
        if(!latest.current.annotations?.edit){
          const geometries=analysisGeometries(analysis);
          const points=geometries.flatMap(geometryPositions);
          if(points.length){
            const bounds=new LngLatBounds(points[0],points[0]);points.forEach(point=>bounds.extend(point));
            const left=panel?.width?Math.max(45,Math.min(canvas.width-90,panel.right-canvas.left+24)):45;
            instance.fitBounds(bounds,{padding:{left,right:45,top:45,bottom:45},maxZoom:15,duration:0});
          }
        }
        fitted.current=JSON.stringify([latest.current.selected || 'all',latest.current.focusRequest || 0]);
        return;
      }
      if(analysis?.selected!==analysisSelection){analysisSelection=analysis?.selected;fitted.current=JSON.stringify([latest.current.selected || 'all',latest.current.focusRequest || 0]);}
      const fitKey=JSON.stringify([latest.current.selected || 'all',latest.current.focusRequest || 0]);
      if(latest.current.annotations?.fit && (!latest.current.selected || fitted.current===fitKey))return;
      if(fitted.current===fitKey)return;
      if(latest.current.deferFocus){fitted.current=fitKey;return;}
      const choices=latest.current.selected?latest.current.objects.filter(item=>refKey(item.ref)===latest.current.selected):latest.current.objects;
      const points=choices.flatMap(item=>!item.geometry?[]:item.geometry.type==='Point'?[item.geometry.coordinates]:item.geometry.type==='LineString'?item.geometry.coordinates:item.geometry.coordinates.flat());
      if(points.length){fitted.current=fitKey;const bounds=new LngLatBounds(points[0],points[0]);points.forEach(point=>bounds.extend(point));instance.fitBounds(bounds,{padding:40,maxZoom:15,duration:0});}
    };
    updater.current=update;
    instance.on('style.load', () => {
      instance.addSource('business:objects', { type: 'geojson', data: { type:'FeatureCollection', features:[] } });
      instance.addLayer({ id: 'business:areas', type:'fill', source:'business:objects', filter:['==',['geometry-type'],'Polygon'], paint:{ 'fill-color':businessColors.area,'fill-opacity':0.16 } });
      instance.addLayer({id:'business:area-outline',type:'line',source:'business:objects',filter:['==',['geometry-type'],'Polygon'],paint:{'line-color':'#ffffff','line-width':4}});
      instance.addLayer({id:'business:area-border',type:'line',source:'business:objects',filter:['==',['geometry-type'],'Polygon'],paint:{'line-color':businessColors.area,'line-width':2}});
      instance.addLayer({id:'business:road-halo',type:'line',source:'business:objects',filter:['==',['geometry-type'],'LineString'],paint:{'line-color':'#ffffff','line-width':['case',['get','selected'],11,8]}});
      instance.addLayer({ id:'business:roads', type:'line', source:'business:objects', filter:['==',['geometry-type'],'LineString'], paint:{ 'line-width':['case',['get','selected'],8,5], 'line-color':['match',['get','passability'],'open',businessColors.roadOpen,'restricted',businessColors.roadRestricted,'closed',businessColors.roadClosed,businessColors.neutral] } });
      instance.addLayer({ id:'business:restricted-roads', type:'line', source:'business:objects', filter:['all',['==',['geometry-type'],'LineString'],['!=',['get','passability'],'open']], paint:{ 'line-width':2,'line-color':'#ffffff','line-dasharray':[2,3] } });
      instance.addSource('business:execution-tracks', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
      instance.addLayer({ id: 'business:execution-tracks', type: 'line', source: 'business:execution-tracks', paint: {
        'line-color': ['match', ['get', 'state'], 'blocked', businessColors.roadRestricted, 'cancelled', businessColors.neutral, businessColors.roadOpen],
        'line-width': ['case', ['get', 'selected'], 4, 2], 'line-opacity': ['case', ['get', 'selected'], 0.95, 0.6],
      } });
      instance.addLayer({ id:'business:resources', type:'circle', source:'business:objects', filter:['all',['==',['geometry-type'],'Point'],['!', ['has','image']]], paint:{ 'circle-radius':['case',['get','selected'],11,7], 'circle-color':['case',['get','positionUnconfirmed'],businessColors.unconfirmed,['get','typed'],businessColors.pointTyped,businessColors.pointDefault],'circle-stroke-color':'white','circle-stroke-width':2 } });
      instance.addLayer({id:'business:point-halo',type:'circle',source:'business:objects',filter:['all',['==',['geometry-type'],'Point'],['any',['get','selected'],['get','positionUnconfirmed']]],paint:{'circle-radius':21,'circle-color':'#ffffff','circle-opacity':0.75,'circle-stroke-color':['case',['get','positionUnconfirmed'],businessColors.unconfirmed,businessColors.pointDefault],'circle-stroke-width':2}});
      instance.addLayer({id:'business:symbols',type:'symbol',source:'business:objects',filter:['all',['has','image'],['==',['get','symbolVisible'],true]],layout:{'icon-image':['get','image'],'icon-size':1,'icon-rotation-alignment':'viewport','icon-pitch-alignment':'viewport','icon-allow-overlap':true,'icon-ignore-placement':true}});
      void ensureSourceSymbols(instance).then(failed=>{if(disposed)return;symbolsReady=true;setSymbolError(failed.length?'部分图标不可用，已用问号代替。':'');update();}).catch(()=>{if(!disposed)setSymbolError('图标加载失败，暂用圆点显示。');});
      basemapRuntime.update(latest.current.basemapConfig,latest.current.view);
      annotationRuntime.restore();
      update();
      reportCamera();
      transferRef.current?.ready?.();
    });
    instance.on('load',update);
    instance.on('zoomend',()=>sourceLabels.update(latest.current.objects,latest.current.selected,latest.current.sourceTimes,!latest.current.annotations?.edit || latest.current.annotations.edit.paused));
    instance.on('click', event => {
      if(annotationRuntime.ownsDrawingClick(event.originalEvent))return;
      const hits=instance.queryRenderedFeatures(event.point);
      if(hits.some(feature=>feature.properties?.group && feature.properties?.objectId)){latest.current.select('');return;}
      const feature=hits.find(feature=>['business:symbols','business:point-halo','business:resources','business:roads','business:areas','business:execution-tracks'].includes(feature.layer.id) && feature.properties?.key);
      if(!feature){
        const analysisHit=hits.find(hit=>analysisLayerIds.some(id=>id===hit.layer.id));
        if(analysisHit){latest.current.analysis?.pick(String(analysisHit.properties?.analysisId || '') || undefined);return;}
      }
      latest.current.annotations?.pick([]);
      latest.current.select(feature?.properties?.key?String(feature.properties.key):'');
    });
    const resize = new ResizeObserver(() => instance.resize()); resize.observe(container.current);
    return () => { disposed=true;updater.current=()=>{}; resize.disconnect(); sourceLabels.destroy(); analysisRuntime.destroy(); annotationRuntime.destroy(); basemapRuntime.destroy(); getMapDeclutter(instance).destroy(); basemap.current=undefined; instance.remove(); map.current=undefined; };
  }, [initial, attempt]);
  useEffect(()=>{basemap.current?.update(basemapConfig,view);},[basemapConfig,view]);
  useEffect(()=>{updater.current();},[analysis,analysisPanel,analysisPanelOpen,closeAnalysisPanel,objects,sourceTimes,selected,annotations,focusRequest,deferFocus]);
  const attributions=useMemo(()=>{
    const seen=new Set<string>();
    return activeBasemapKinds(view).flatMap(kind=>basemapConfig[kind].attributions).filter(item=>{
      const key=`${item.text}\0${item.url}`;
      if(seen.has(key))return false;
      seen.add(key);
      return true;
    });
  },[basemapConfig,view]);
  return <div className="situation-canvas-wrap"><div ref={container} className="situation-canvas" aria-label="态势地图画布"/>
    <MapLegend />
    <div className="situation-basemap-switch" role="group" aria-label="底图视图">{basemapViews.map(option=><button key={option.id} type="button" aria-pressed={view===option.id} onClick={()=>chooseView(option.id)}>{option.label}</button>)}</div>
    <div className="situation-attribution" aria-label="底图署名">{attributions.map((item,index)=><a key={`${index}:${item.url}`} href={item.url} target="_blank" rel="noreferrer">{item.text}</a>)}</div>
    {(error || symbolError || status.errors.length>0 || status.notices.length>0) && <div className="situation-map-feedback map-toast-stack" role="status">
      {error ? (
        <div className="map-toast is-error">
          <AlertCircle size={15} className="map-toast-icon" aria-hidden="true" />
          <div className="map-toast-body"><p>{error}</p></div>
          {initial && (
            <div className="map-toast-actions">
              <button type="button" onClick={() => {
                setError('');
                setAttempt(value => value + 1);
              }}>重试加载地图</button>
            </div>
          )}
        </div>
      ) : <>
        {symbolError && (
          <div className="map-toast is-warning">
            <AlertCircle size={15} className="map-toast-icon" aria-hidden="true" />
            <div className="map-toast-body"><p>{symbolError}</p></div>
          </div>
        )}
        {status.errors.length > 0 && (
          <div className="map-toast is-error">
            <AlertCircle size={15} className="map-toast-icon" aria-hidden="true" />
            <div className="map-toast-body">{status.errors.map(message => <p key={message}>{message}</p>)}</div>
            <div className="map-toast-actions">
              <button type="button" onClick={() => basemap.current?.retry()}>重试底图</button>
            </div>
          </div>
        )}
        {status.notices.map(message => (
          <div key={message} className="map-toast is-info">
            <Info size={15} className="map-toast-icon" aria-hidden="true" />
            <div className="map-toast-body"><p>{message}</p></div>
          </div>
        ))}
      </>}
    </div>}
    {status.loading && !error && !symbolError && !status.errors.length && !status.notices.length && (
      <div className="situation-map-feedback map-toast-stack">
        <div className="map-toast is-info"><LoadingIndicator label="正在加载底图…" /></div>
      </div>
    )}
  </div>;
}
