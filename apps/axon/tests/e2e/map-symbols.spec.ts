import { test, expect, type Page } from '@playwright/test';
import type { Map, GeoJSONSource } from 'maplibre-gl';
import type { AnnotationFeature } from '../../src/contracts/annotations';
import type { SituationGeometry } from '../../src/contracts/context';
import type { AnnotationMapState, AnnotationMapPick } from '../../src/web/annotations/map-runtime';
declare global { interface Window { rendererTest: {
  map: Map; state: AnnotationMapState; runtime: {update: () => void};
  errors: string[]; picked: AnnotationMapPick[]; finished: SituationGeometry[];
}; symbolFailure: {failed:string[];registered:boolean} } }

async function openRenderer(page: Page, features: AnnotationFeature[]) {
  await page.route('http://127.0.0.1:*/', route => route.fulfill({contentType:'text/html',body:'<!doctype html><html><head></head><body><div id="map" style="width:1000px;height:700px"></div></body></html>'}));
  await page.goto('/');
  await page.addStyleTag({url:'/node_modules/maplibre-gl/dist/maplibre-gl.css'});
  await page.addScriptTag({type:'module',content:`
    import * as maplibregl from '/node_modules/maplibre-gl/dist/maplibre-gl.mjs';
    import { createAnnotationRuntime } from '/src/web/annotations/map-runtime.ts';
    import { ensureMapSymbols } from '/src/web/map-symbols/index.ts';
    const map = new maplibregl.Map({container:'map',center:[116.4,39.9],zoom:13,bearing:35,attributionControl:false,style:{version:8,sources:{},layers:[{id:'background',type:'background',paint:{'background-color':'#e2e8e5'}},{id:'business:anchor',type:'background',paint:{'background-opacity':0}}]}});
    const features = ${JSON.stringify(features)};
    const errors=[],finished=[]; let picked=[];
    const state={groups:[{key:'own',visibleLayers:['deployment'],version:{ref:{setId:'doc',revision:1},title:'部署',hash:'test',createdAt:'2026-10-25T00:00:00Z',document:{schemaVersion:1,title:'部署',layers:[{layerId:'deployment',name:'部署',order:0,defaultVisible:true,features}]}}}],pick:keys=>picked=keys,finish:geometry=>finished.push(geometry),error:message=>errors.push(message)};
    map.once('load',async()=>{await ensureMapSymbols(map);const runtime=createAnnotationRuntime(map,()=>state);runtime.update();window.rendererTest={map,runtime,state,errors,finished,get picked(){return picked;}};});
  `});
  await expect.poll(()=>page.evaluate(()=>Boolean(window.rendererTest))).toBe(true);
}

test('professional renderer keeps 500 overlapping objects selectable and heading stable on camera rotation', async ({page}) => {
  await openRenderer(page, Array.from({length:500},(_,i)=>({
    objectId:'resource-'+i,kind:'point',name:'部署 '+i,informationRole:'plan',
    geometry:{type:'Point',coordinates:i<2?[116.4,39.9]:[116.388+(i%20)*0.0012,39.892+Math.floor(i/20)*0.00064]},
    style:{symbolId:i%2?'app.rescue-inflatable-boat':'xf3013-2020.6.2.1',iconSize:32,heading:0},
  })));
  await expect.poll(()=>page.evaluate(()=>{
    const {map}=window.rendererTest;
    const features=map.queryRenderedFeatures({layers:['annotation:own:deployment:symbols:heading']});
    return new Set(features.map(feature=>feature.properties.objectId)).size;
  })).toBe(499);
  const badge=page.getByRole('button',{name:'此处有 2 个标注，选择对象'});
  await badge.focus();await page.keyboard.press('Enter');
  await expect.poll(()=>page.evaluate(()=>window.rendererTest.picked)).toEqual([
    {group:'own',layerId:'deployment',objectId:'resource-1'}, {group:'own',layerId:'deployment',objectId:'resource-0'},
  ]);
  const center=await page.evaluate(()=>{const p=window.rendererTest.map.project([116.4,39.9]); const box=window.rendererTest.map.getContainer().getBoundingClientRect();return {x:p.x+box.left,y:p.y+box.top};});
  await page.mouse.click(center.x,center.y);
  const snapshot=await page.evaluate(()=>{
    const state=window.rendererTest;
    const source=state.map.getSource('annotation:own:deployment') as GeoJSONSource;
    return {count:(source.serialize().data as {features:unknown[]}).features.length, picked:state.picked.map(item=>item.objectId),errors:state.errors};
  });
  expect(snapshot.count).toBe(500);
  expect(snapshot.picked).toEqual(expect.arrayContaining(['resource-0','resource-1']));
  expect(snapshot.errors).toEqual([]);
  await page.evaluate(()=>{
    const {map}=window.rendererTest;
    map.setBearing(115);
  });
  const orientation=await page.evaluate(()=>{
    const {map}=window.rendererTest;
    const feature=map.queryRenderedFeatures({layers:['annotation:own:deployment:symbols:heading']})[0];
    return {rotation:feature?.properties.rotation,alignment:map.getLayoutProperty('annotation:own:deployment:symbols:heading','icon-rotation-alignment'),bearing:map.getBearing()};
  });
  expect(orientation).toMatchObject({rotation:270,alignment:'map'});
  expect(orientation.bearing).toBeCloseTo(115,8);
  await page.screenshot({path:test.info().outputPath('professional-500.png')});
});

test('drawing through a count badge and selecting saved geometries beneath an editor preview', async ({page}) => {
  const point: AnnotationFeature = { objectId:'a', kind:'point', name:'集合点', geometry:{type:'Point',coordinates:[116.4,39.9]} };
  await openRenderer(page, [
    point, {...point,objectId:'b'}, {...point,objectId:'caption',kind:'text'},
    {...point,objectId:'route',kind:'line',geometry:{type:'LineString',coordinates:[[116.39,39.9],[116.41,39.9]]}},
    {...point,objectId:'area',kind:'polygon',geometry:{type:'Polygon',coordinates:[[[116.39,39.89],[116.41,39.89],[116.4,39.91],[116.39,39.89]]]}},
  ]);
  await page.evaluate(feature=>{
    const {state,runtime}=window.rendererTest;
    const original=state.groups[0];
    state.groups.push({...original,key:'preview',version:{...original.version,document:{...original.version.document,layers:[
      {...original.version.document.layers[0],features:[{...feature,objectId:'edit',name:'编辑中的对象'}]},
    ]}}});
    state.previewDirty=false;
    runtime.update();
  },point);
  const preview=page.locator('.annotation-label').filter({hasText:'编辑中的对象'});
  await expect(preview).toHaveText('编辑中的对象');
  await expect.poll(()=>page.evaluate(()=>window.rendererTest.map.isSourceLoaded('annotation:preview:deployment'))).toBe(true);
  const center=await page.evaluate(()=>{
    const map=window.rendererTest.map,box=map.getCanvas().getBoundingClientRect(),p=map.project([116.4,39.9]);
    return {x:box.left+p.x,y:box.top+p.y};
  });
  await page.mouse.click(center.x,center.y);
  await expect.poll(()=>page.evaluate(()=>window.rendererTest.picked.map(item=>item.objectId).sort())).toEqual(['a','area','b','caption','route']);
  const badge=page.getByRole('button',{name:'此处有 2 个标注，选择对象'});
  await badge.click();
  await expect.poll(()=>page.evaluate(()=>window.rendererTest.picked.map(item=>item.objectId))).toEqual(['b','a']);

  await page.evaluate(()=>{
    const {state,runtime}=window.rendererTest;
    state.previewDirty=true;
    state.edit={mode:'point'};
    runtime.update();
  });
  await expect(preview).toHaveText('未保存 · 编辑中的对象');
  await expect(badge).toBeDisabled();
  const button=await badge.boundingBox();
  await page.mouse.click(button!.x+button!.width/2,button!.y+button!.height/2);
  await expect.poll(()=>page.evaluate(()=>window.rendererTest.finished.map(geometry=>geometry.type))).toEqual(['Point']);
  await page.evaluate(()=>{
    const {state,runtime}=window.rendererTest;
    state.edit!.paused=true;
    runtime.update();
  });
  await expect(badge).toBeEnabled();
  expect(await page.evaluate(()=>window.rendererTest.errors)).toEqual([]);
});

test('a placement that finishes on pointerup keeps its click when drawn twice onto a saved point', async ({page}) => {
  await openRenderer(page, [{objectId:'saved',kind:'point',name:'已保存集合点',geometry:{type:'Point',coordinates:[116.4,39.9]}}]);
  await expect.poll(()=>page.evaluate(()=>window.rendererTest.map.isSourceLoaded('annotation:own:deployment'))).toBe(true);
  const center=await page.evaluate(()=>{
    const {map,state,runtime}=window.rendererTest;
    const finish=state.finish;
    state.finish=(geometry,id)=>{
      finish(geometry,id);
      state.edit=undefined;
      queueMicrotask(()=>runtime.update());
    };
    const box=map.getCanvas().getBoundingClientRect(),p=map.project([116.4,39.9]);
    return {x:box.left+p.x,y:box.top+p.y};
  });
  for (const completed of [1,2]) {
    await page.evaluate(()=>{
      const {state,runtime}=window.rendererTest;
      state.edit={mode:'point'};
      runtime.update();
    });
    await page.mouse.click(center.x,center.y);
    await expect.poll(()=>page.evaluate(()=>window.rendererTest.finished.length)).toBe(completed);
    expect(await page.evaluate(()=>window.rendererTest.picked)).toEqual([]);
  }
  await page.mouse.click(center.x,center.y);
  await expect.poll(()=>page.evaluate(()=>window.rendererTest.picked)).toEqual([{group:'own',layerId:'deployment',objectId:'saved'}]);
});

test('a missing controlled asset registers a neutral image and reports the failed catalog ID', async ({page}) => {
  await page.route('http://127.0.0.1:*/',route=>route.fulfill({contentType:'text/html',body:'<!doctype html><div id="map" style="width:700px;height:500px"></div>'}));
  await page.route('**/assets/xf3013-2020.6.2.1.svg?import&url',route=>route.fulfill({contentType:'application/javascript',body:'export default "/missing-controlled-symbol.svg"'}));
  await page.route('**/missing-controlled-symbol.svg',route=>route.abort());
  await page.goto('/');
  await page.addScriptTag({type:'module',content:`
    import * as maplibregl from '/node_modules/maplibre-gl/dist/maplibre-gl.mjs';
    import {ensureMapSymbols,symbolImageId} from '/src/web/map-symbols/index.ts';
    const map=new maplibregl.Map({container:'map',attributionControl:false,style:{version:8,sources:{},layers:[]}});
    map.once('load',async()=>{const failed=await ensureMapSymbols(map);window.symbolFailure={failed,registered:map.hasImage(symbolImageId('xf3013-2020.6.2.1'))};});
  `});
  await expect.poll(()=>page.evaluate(()=>window.symbolFailure)).toEqual({failed:['xf3013-2020.6.2.1'],registered:true});
});

declare global { interface Window { sourceIconFailure?:{failed:string[];registered:boolean} } }
test('source category asset failure retains a neutral registered glyph',async({page})=>{
  await page.route('http://127.0.0.1:*/',route=>route.fulfill({contentType:'text/html',body:'<div id="map" style="width:800px;height:600px"></div>'}));
  await page.route('**/src/web/situation/source-symbols.ts',async route=>{
    const response=await route.fetch(),source=await response.text();
    const body=source.replace('const registrations =',"assets.hydrant='/missing-source-hydrant.svg'; const registrations =");
    if(body===source)throw new Error('source asset capture point not found');
    await route.fulfill({response,body});
  });
  await page.route('**/missing-source-hydrant.svg',route=>route.abort());
  await page.goto('/');
  await page.addScriptTag({type:'module',content:`
    import * as maplibregl from '/node_modules/maplibre-gl/dist/maplibre-gl.mjs';
    import {ensureSourceSymbols} from '/src/web/situation/source-symbols.ts';
    const map=new maplibregl.Map({container:'map',style:{version:8,sources:{},layers:[]},center:[121,31],zoom:10});
    map.once('load',async()=>{const failed=await ensureSourceSymbols(map);window.sourceIconFailure={failed,registered:map.hasImage('source-symbol:hydrant')};});
  `});
  await expect.poll(()=>page.evaluate(()=>window.sourceIconFailure)).toEqual({failed:['hydrant'],registered:true});
});
