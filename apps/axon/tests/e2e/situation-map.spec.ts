import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, expect, type Page, type Locator } from '@playwright/test';
import { openDatabase } from '../../src/access/database';
import { AccessStore } from '../../src/access/store';
import { createMockContextServer } from '../../scripts/mock-context/server';
import { SessionService } from '../../src/session/session-service';
import { createApp } from '../../src/server/app';
import { fakeRuntime, testConfig } from '../pi/fake-runtime';
import { scenarioDefinition } from '../../scripts/mock-context/scenarios/data';
import type { SituationCurrent } from '../../src/contracts/context';
import type { ScenarioMutationResult } from '../../src/contracts/scenarios';
import { mapHref } from '../../src/web/situation/evidence';
import { basemapFixture, captureMap, localVectorTiles, mapSnapshot } from './basemap-fixtures';

async function setup(page:Page,simulation=false,missingGeometry=false,basemap?: (origin:string)=>unknown,scenario=false){
 const dir=await mkdtemp(join(tmpdir(),'axon-map-web-'));
 const source=createMockContextServer({token:'map-query-token',controlToken:'map-control-token',scenariosEnabled:scenario,databasePath:join(dir,'source.sqlite'),instanceId:'ui',day:'2026-10-11'});const base=await source.listen();
 if(scenario){
  const control=async(path:string,body:Record<string,unknown>)=>{const response=await fetch(`${base}/control/${path}`,{method:'POST',headers:{Authorization:'Bearer map-control-token','Content-Type':'application/json'},body:JSON.stringify({...body,actor:{userId:'map-ui-test-driver',seatId:'test-director'}})});expect(response.ok).toBe(true);return response.json() as Promise<ScenarioMutationResult>;};
  const created=await control('instances',{definitionId:scenarioDefinition.id,version:scenarioDefinition.version,mode:'main_story',clientActionId:randomUUID()});
  await control(`instances/${created.instance.instanceId}/activate`,{expectedRevision:created.instance.revision,expectedActiveRevision:0,clientActionId:randomUUID()});
 }
 const db=await openDatabase(dir);const access=new AccessStore(db);const userId=await access.saveAccount({username:'a',displayName:'地图验证',seatId:'a',seatName:'总体席',password:'test-password-123',createPublicTask:true,manageModelSettings:true});const actor=access.identity(userId)!;
 const road={systemId:'situation',objectType:'road',objectId:'ui-road-west-01'};
 const task=access.create(actor,{title:'地图验证任务',goal:'比较两区道路资料',visibility:'public',clientActionId:randomUUID(),context:{businessRefs:[road],focus:{areaIds:['ui-zone-east']}}});db.close();
 const config=testConfig(dir,{seatId:'a',auth:{secret:'map-browser-secret-at-least-thirty-two-characters',sessionMs:28800000}});
 const fake=await fakeRuntime(config,()=>({text:`[西区通道](${mapHref(road,1)})可供进一步分析。[无依据道路](${mapHref({...road,objectId:'missing'},1)})`}));
 const lab=await SessionService.create(config,fake.runtime);const app=await createApp(lab,false,undefined,{config:{systems:[{id:'situation',name:'模拟态势',adapter:'mock-situation-http',baseUrl:`${base}/situation`,tokenEnv:'QUERY',...(scenario?{scenarioClock:true}:{}),areas:[{id:'ui-zone-west',name:'西区'},{id:'ui-zone-east',name:'东区'}]}],scopes:[{id:'demo',name:'测试范围',systemIds:['situation'],seatIds:['a']}]},env:{QUERY:'map-query-token'}});
 const queries:Record<string,unknown>[]=[];let tiles=0;let failSource=false;let publicTiles=0;
 await page.route('https://tile.openstreetmap.org/**',route=>{publicTiles++;return route.abort();});
 await page.route('**/test-tiles/**',route=>{tiles++;return route.fulfill({contentType:'image/png',body:Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAQAAAAEACAYAAABccqhmAAADIElEQVR4nO3UMQ0AIBDAwPevlZCgAGQw9IbbO3XW2Rdomt8BwD8GAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEGAGEPFcg416T4n38AAAAASUVORK5CYII=','base64')});});
 await page.route('**/api/**',async route=>{
  const req=route.request();const url=new URL(req.url());
  if(url.pathname==='/api/context/map-config' && basemap)return route.fulfill({json:basemap(url.origin)});
  if(url.pathname==='/api/context/map-config')return route.fulfill({json:{providerId:'test',tiles:[`${url.origin}/test-tiles/{z}/{x}/{y}.png`],tileSize:256,attributionText:'© OpenStreetMap contributors',attributionUrl:'https://www.openstreetmap.org/copyright',simulationEnabled:simulation}});
  if(url.pathname==='/api/context/situation'){queries.push(req.postDataJSON());if(failSource)return route.fulfill({status:503,json:{error:{code:'SOURCE_OFFLINE',message:'模拟来源离线'}}});}
  const response=await app.inject({method:req.method() as 'GET'|'POST'|'PUT'|'DELETE',url:url.pathname+url.search,headers:{...req.headers(),host:'127.0.0.1',origin:'http://localhost:4310'},...(req.postDataBuffer()?{payload:req.postDataBuffer()!}:{})});
  if(missingGeometry&&url.pathname==='/api/context/situation'&&response.statusCode===200){const body=response.json() as {data:SituationCurrent};const item=body.data.items.find(item=>item.ref.objectId==='ui-vehicles-west-01');if(item)delete item.geometry;return route.fulfill({status:200,json:body});}
  await route.fulfill({status:response.statusCode,headers:Object.fromEntries(Object.entries(response.headers).filter(([,value])=>value!==undefined).map(([key,value])=>[key,String(value)])),body:response.rawPayload});
 });
 await page.goto('/');await page.getByLabel('席位', { exact: true }).selectOption('a');await page.getByLabel('密码',{exact:true}).fill('test-password-123');await page.getByRole('button',{name:'登录',exact:true}).click();await expect(page.getByRole('button',{name:'态势地图',exact:true})).toBeVisible();
 return {lab,fake,queries,task,road,tiles:()=>tiles,publicTiles:()=>publicTiles,offline:()=>{failSource=true;},online:()=>{failSource=false;},close:async()=>{await page.goto('about:blank');await page.unrouteAll({behavior:'wait'});await app.close();await source.close();await rm(dir,{recursive:true,force:true});}};
}
async function openContents(page:Page){const button=page.getByRole('button',{name:'图层与对象',exact:true});if(await button.getAttribute('aria-expanded')!=='true')await button.click();await expect(page.getByRole('complementary',{name:'图层与对象',exact:true})).toBeVisible();}
async function openFilters(page:Page){await openContents(page);await expandSource(page);const details=page.locator('.source-query-controls');if(await details.getAttribute('open')===null)await details.locator('summary').click();}
async function pickSource(page:Page,category:string,name:RegExp){await openContents(page);await expandSource(page);const tree=page.getByRole('region',{name:'来源态势',exact:true});const button=tree.getByRole('button',{name:new RegExp(`^(展开|收起)${category}$`)});if(await button.getAttribute('aria-expanded')==='false')await button.click();await tree.getByRole('button',{name}).click();}
function sourceObjects(root:Page|Locator){return root.locator('.situation-source-tree .source-tree-objects > li > button');}
async function expandSource(page:Page){const button=page.getByRole('button',{name:'展开来源态势',exact:true});if(await button.isVisible())await button.click();}
test('global and task maps query union, keep stale source data, use only fixture tiles and never call model when browsing',async({page})=>{
 const env=await setup(page);try{
  await page.getByRole('button',{name:'态势地图',exact:true}).click();await openContents(page);await expect(sourceObjects(page)).toHaveCount(6);
  await expect(page.locator('.situation-simulation-label')).toHaveCount(0);await expect(page.locator('.situation-canvas')).toHaveAttribute('aria-label','态势地图画布');await expect(page.locator('.situation-attribution')).toContainText('OpenStreetMap');
  await pickSource(page,'道路',/西区通道 可通行/);await expect(page.getByRole('heading',{name:'西区通道',exact:true})).toBeVisible();
  await page.screenshot({path:test.info().outputPath('global-map-floating.png')});
  await expect.poll(env.tiles).toBeGreaterThan(0);await expect(page.locator('.situation-map-error')).toHaveCount(0);expect(env.fake.calls).toHaveLength(0);expect(env.publicTiles()).toBe(0);
  await page.getByRole('button',{name:'进入项目：地图验证任务',exact:true}).click();await page.getByRole('button',{name:'态势',exact:true}).click();await openContents(page);await expect(sourceObjects(page)).toHaveCount(4);expect((await page.locator('.maplibregl-canvas').boundingBox())!.height).toBeGreaterThan(500);
  expect(env.queries.some(query=>Array.isArray(query.objectRefs)&&!query.areaIds)).toBe(true);expect(env.queries.some(query=>Array.isArray(query.areaIds)&&!query.objectRefs)).toBe(true);
  env.offline();await openFilters(page);await page.getByRole('button',{name:'刷新态势',exact:true}).click();await expect(page.locator('.source-query-error:visible')).toContainText('模拟来源离线');await openContents(page);await expect(sourceObjects(page)).toHaveCount(4);
  await page.screenshot({path:test.info().outputPath('task-map-desktop.png')});expect(env.fake.calls).toHaveLength(0);
 }finally{await env.close();}
});
test('source status stays quiet during scene polling and shows progress for explicit reads',async({page})=>{
 const env=await setup(page,false,false,undefined,true);
 let releaseRead!:()=>void;
 const holdReads=()=>new Promise<void>(resolve=>{releaseRead=resolve;});
 let gate=holdReads(),reads=0;
 try{
  await page.route(url=>url.pathname==='/api/context/situation',async route=>{
   reads++;await gate;await route.fallback();
  });
  await page.getByRole('button',{name:'态势地图',exact:true}).click();
  await openFilters(page);
  const summary=page.getByRole('region',{name:'来源态势',exact:true}).locator('.source-scope-summary');
  const refreshing=page.getByRole('button',{name:'正在刷新…',exact:true});
  await expect(summary).toContainText('正在更新');
  await expect(refreshing).toBeDisabled();
  releaseRead();
  await expect(sourceObjects(page)).toHaveCount(53);
  await expect(summary).not.toContainText('正在更新');

  gate=holdReads();
  const beforePoll=reads;
  await expect.poll(()=>reads).toBeGreaterThan(beforePoll);
  await expect(summary).not.toContainText('正在更新');
  const refresh=page.getByRole('button',{name:'刷新态势',exact:true});
  await expect(refresh).toBeEnabled();
  await refresh.click();
  await expect(summary).toContainText('正在更新');
  await expect(refreshing).toBeDisabled();
  releaseRead();
  await expect(refresh).toBeEnabled();
  await expect(summary).not.toContainText('正在更新');
 }finally{releaseRead();await env.close();}
});
test('scene map reads 53 real source objects, separates vehicles and preserves old position and business clock',async({page})=>{
 await captureMap(page);await localVectorTiles(page);const env=await setup(page,false,false,basemapFixture,true);
 try{
  await page.getByRole('button',{name:'态势地图',exact:true}).click();await openContents(page);await expandSource(page);
  const tree=page.getByRole('region',{name:'来源态势',exact:true});await expect(sourceObjects(page)).toHaveCount(53);
  await expect(tree.locator('.source-scope-summary')).toContainText('场景时间 2026-11-03T09:10:00+08:00');
  for(const [name,count] of [['车辆',24],['站点与地点',9],['水源',8]] as const){const group=tree.locator('.annotation-tree-layer').filter({has:page.getByRole('button',{name:`展开${name}`,exact:true})});await expect(group).toContainText(`${count} 个对象`);}
  await expect(tree.getByRole('button',{name:'展开资源池',exact:true})).toHaveCount(0);
  await expect(page.locator('.situation-scene-label')).toContainText('合成业务覆盖层');
  await pickSource(page,'车辆',/V24 泡沫车/);
  const detail=page.locator('.situation-detail');await expect(detail.getByRole('heading',{name:'V24 泡沫车',exact:true})).toBeVisible();
  await expect(detail).toContainText('归属站：新区消防站');await expect(detail).toContainText('最后记录08:50，当前位置待确认');await expect(detail).toContainText('来源声明：状态待确认');
  await detail.locator('.situation-object-info > summary').click();await expect(detail).toContainText('场景判断时点');await expect(detail).toContainText('2026-11-03T08:50:00+08:00');await expect(detail).toContainText('可用状态依据');
  await expect(page.locator('.source-point-label').filter({has:page.getByRole('button',{name:'V24 泡沫车',exact:true})})).toContainText('最后记录08:50，当前位置待确认');
  const canvas=await page.locator('.maplibregl-canvas').elementHandle();await page.screenshot({path:test.info().outputPath('scene-map-v24-desktop.png')});
  await page.getByRole('group',{name:'底图视图'}).getByRole('button',{name:'混合',exact:true}).click();expect(await page.locator('.maplibregl-canvas').evaluate((element,old)=>element===old,canvas)).toBe(true);
  expect(env.fake.calls).toHaveLength(0);expect(env.publicTiles()).toBe(0);
 }finally{await env.close();}
});
test('object draft loads native context on explicit send; verified answer opens nonmodal map and draft survives reload',async({page})=>{
 const env=await setup(page);try{
  await page.getByRole('button',{name:'态势地图',exact:true}).click();await pickSource(page,'道路',/西区通道 可通行/);await page.getByRole('button',{name:'引用到对话',exact:true}).click();
  await page.getByRole('dialog',{name:'引用并提问'}).getByRole('combobox').selectOption(`task:${env.task.id}`);await page.getByRole('button',{name:'创建对话草稿'}).click();
  await expect(page.getByLabel('本次引用的地图对象')).toContainText(env.road.objectId);expect(env.fake.calls).toHaveLength(0);
  await page.getByRole('button',{name:'打开态势地图',exact:true}).click();
  const panel=page.getByRole('complementary',{name:'地图工作区'});await expect(panel).toBeVisible();
  await page.getByRole('button',{name:'收起态势地图',exact:true}).click();await expect(panel).toBeHidden();
  await page.getByRole('button',{name:'打开态势地图',exact:true}).click();await expect(panel).toBeVisible();
  await openContents(page);await expect(sourceObjects(panel)).toHaveCount(4);await openFilters(page);await panel.getByRole('button',{name:'查看全部获准态势',exact:true}).click();await expect(sourceObjects(panel)).toHaveCount(6);await pickSource(page,'资源池',/西区可用车辆/);await panel.getByRole('button',{name:'引用到对话',exact:true}).click();await expect(page.getByLabel('本次引用的地图对象')).toContainText('ui-vehicles-west-01');await page.getByRole('button',{name:'关闭态势地图',exact:true}).click();expect(env.fake.calls).toHaveLength(0);
  const input=page.getByRole('textbox',{name:'发送消息'});await input.fill('这条道路当前情况如何？');await page.reload();await expect(input).toHaveValue('这条道路当前情况如何？');await expect(page.getByLabel('本次引用的地图对象')).toContainText(env.road.objectId);
  await expect(page.getByRole('button',{name:'发送消息',exact:true})).toBeEnabled();await input.press('Enter');await expect(page.getByLabel('Axon 的回复')).toContainText('可供进一步分析');expect(env.fake.calls.filter(call=>call.context.tools?.length)).toHaveLength(1);
  await expect(page.getByLabel('Axon 的回复').getByRole('button',{name:'无依据道路'})).toHaveCount(0);
  await input.fill('还需要哪些资料？');await page.getByLabel('Axon 的回复').getByRole('button',{name:'西区通道'}).click();await expect(page.getByRole('complementary',{name:'地图工作区'})).toBeVisible();await expect(input).toHaveValue('还需要哪些资料？');await expect(input).toBeEditable();await expect(page.getByRole('complementary',{name:'地图工作区'}).getByRole('heading',{name:'西区通道',exact:true})).toBeVisible();await expect(page.getByRole('complementary',{name:'地图工作区'}).locator('canvas')).toBeVisible();await page.screenshot({path:test.info().outputPath('map-sidepanel-1440.png')});await page.setViewportSize({width:1280,height:960});await page.screenshot({path:test.info().outputPath('map-sidepanel-1280.png')});expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  await openFilters(page);await panel.getByRole('button',{name:'返回范围浏览',exact:true}).click();await expect(sourceObjects(panel)).toHaveCount(4);await expect(panel.getByRole('combobox',{name:'来源',exact:true})).toBeVisible();
  await panel.getByRole('button',{name:'隐藏道路',exact:true}).click();await page.getByLabel('Axon 的回复').getByRole('button',{name:'西区通道'}).click();await openContents(page);await expect(sourceObjects(panel)).toHaveCount(1);await expect(panel.getByRole('button',{name:'隐藏道路',exact:true})).toHaveAttribute('aria-pressed','true');await panel.getByRole('button',{name:'关闭图层与对象',exact:true}).click();await expect(panel.getByRole('heading',{name:'西区通道',exact:true})).toBeVisible();await page.getByRole('button',{name:'关闭态势地图',exact:true}).click();await expect(input).toHaveValue('还需要哪些资料？');
  expect(env.publicTiles()).toBe(0);await page.screenshot({path:test.info().outputPath('map-linked-chat.png')});
 }finally{await env.close();}
});

test('removed simulation page and settings entry do not redirect or expose controls',async({page})=>{
 const env=await setup(page,true);try{
  await page.getByRole('button',{name:'设置',exact:true}).click();await expect(page.getByRole('button',{name:'模拟验证',exact:true})).toHaveCount(0);
  for(const path of ['/simulation','/scenario-director']){await page.goto(path);await expect(page.getByRole('heading',{name:'页面不存在',exact:true})).toBeVisible();expect(new URL(page.url()).pathname).toBe(path);}
  expect(env.fake.calls).toHaveLength(0);
 }finally{await env.close();}
});


test('unified source tree retains hidden objects, scope and keyboard access, including no position and no WebGL',async({page},testInfo)=>{
 const env=await setup(page,false,true);try{
  await page.setViewportSize({width:1440,height:960});await page.getByRole('button',{name:'态势地图',exact:true}).click();await openContents(page);
  const tree=page.getByRole('region',{name:'来源态势',exact:true});const panel=page.getByRole('complementary',{name:'图层与对象',exact:true});
  await expect(sourceObjects(page)).toHaveCount(6);
  await expect(tree.locator(':scope > .annotation-tree-row')).toHaveText('来源态势');
  await expect(tree.getByRole('button',{name:'展开来源态势',exact:true})).toHaveAttribute('aria-expanded','false');
  await expect(tree.locator('.annotation-tree-layer:visible')).toHaveCount(0);
  await expect(tree.locator('.source-scope-summary')).not.toBeVisible();
  await expandSource(page);
  await expect(tree.locator('.source-tree-objects > li > button:visible')).toHaveCount(0);
  for(const category of ['道路','资源池','区域']){const disclosure=tree.getByRole('button',{name:`展开${category}`,exact:true});await expect(disclosure).toHaveAttribute('aria-expanded','false');await disclosure.click();}
  await expect(tree.locator('.source-tree-objects > li > button')).toHaveCount(6);
  await tree.getByRole('button',{name:'隐藏道路',exact:true}).click();await expect(sourceObjects(page)).toHaveCount(6);
  const west=tree.getByRole('button',{name:/西区通道 可通行/});await west.press('Enter');await expect(page.getByRole('button',{name:'关闭对象详情',exact:true})).toBeFocused();await expect(panel).not.toBeVisible();
  await page.getByRole('button',{name:'显示并定位',exact:true}).click();await page.getByRole('button',{name:'关闭对象详情',exact:true}).click();await expect(west).toBeFocused();await expect(tree.getByRole('button',{name:'隐藏道路',exact:true})).toHaveAttribute('aria-pressed','true');
  await tree.getByRole('button',{name:'隐藏来源态势',exact:true}).click();await expect(tree.locator('.source-tree-objects > li > button')).toHaveCount(6);
  await tree.getByRole('button',{name:'显示来源态势',exact:true}).click();
  await openFilters(page);await page.getByRole('combobox',{name:'区域',exact:true}).selectOption(JSON.stringify(['situation','ui-zone-west']));await expect(sourceObjects(page)).toHaveCount(3);await tree.locator('.source-query-controls>summary').click();await expect(tree.locator('.source-scope-summary')).toContainText('西区');
  await openFilters(page);await page.getByRole('combobox',{name:'区域',exact:true}).selectOption('');await expect(sourceObjects(page)).toHaveCount(6);await tree.locator('.source-query-controls>summary').click();
  await expect(page.locator('.situation-object-list,.annotation-source-controls,.situation-layer-menu')).toHaveCount(0);await expect(page.getByRole('button',{name:'图层与对象',exact:true})).toHaveCount(1);
  await page.screenshot({path:testInfo.outputPath('unified-source-tree-1440.png')});await page.setViewportSize({width:350,height:900});
  const eyes=await tree.locator('.annotation-tree-eye').evaluateAll(elements=>elements.map(element=>element.getBoundingClientRect().x));expect(Math.max(...eyes)-Math.min(...eyes)).toBeLessThan(1);expect(await panel.evaluate(element=>element.scrollWidth<=element.clientWidth)).toBe(true);
  await page.screenshot({path:testInfo.outputPath('unified-source-tree-350.png')});
  env.offline();await openFilters(page);await page.getByRole('button',{name:'刷新态势',exact:true}).click();await expect(tree.getByRole('alert')).toContainText('已加载的内容可能过时');await expect(sourceObjects(page)).toHaveCount(6);await page.getByRole('combobox',{name:'来源',exact:true}).click({trial:true});
  await pickSource(page,'道路',/西区通道 可通行/);await expect(page.locator('.situation-detail').getByRole('alert')).toContainText('已加载的内容可能过时');await expect(page.locator('.situation-source-error')).toHaveCount(0);await page.getByRole('button',{name:'引用到对话',exact:true}).click({trial:true});await page.getByRole('button',{name:'关闭对象详情',exact:true}).click();
  await page.getByRole('button',{name:'关闭图层与对象',exact:true}).click();await expect(page.locator('.situation-source-error')).toContainText('模拟来源离线');await openContents(page);await expect(page.locator('.situation-source-error')).toHaveCount(0);
  env.online();await page.addInitScript(()=>{const original=HTMLCanvasElement.prototype.getContext;HTMLCanvasElement.prototype.getContext=function(this:HTMLCanvasElement,type,...args){if(String(type).includes('webgl'))return null;return original.call(this,type,...args);} as typeof original;});await page.reload();
  await expect(page.getByText('地图暂不可用，请通过图层与对象查看与引用。')).toBeVisible();await expect(panel).toBeVisible();await expect(sourceObjects(page)).toHaveCount(6);
  await pickSource(page,'资源池',/西区可用车辆/);await expect(page.getByText('暂无位置，可继续查询或引用。')).toBeVisible();await expect(page.getByRole('button',{name:/^(显示并定位|定位对象)$/})).toHaveCount(0);await page.getByRole('button',{name:'引用到对话',exact:true}).click();await expect(page.getByRole('dialog',{name:'引用并提问'})).toBeVisible();expect(env.fake.calls).toHaveLength(0);expect(env.publicTiles()).toBe(0);
 }finally{await env.close();}
});

test('basemap config refresh retains camera, business selection and hidden categories; reports regional coverage and remembers view',async({page})=>{
 await captureMap(page);await localVectorTiles(page);let regional=false;
 const env=await setup(page,false,false,origin=>{const config=basemapFixture(origin);return regional?{...config,defaultView:'road',roads:{...config.roads,bounds:[140,-40,155,-20]}}:config;});
 try{
  await page.getByRole('button',{name:'态势地图',exact:true}).click();
  await pickSource(page,'道路',/西区通道 可通行/);await expect(page.getByRole('heading',{name:'西区通道',exact:true})).toBeVisible();
  await openContents(page);await expandSource(page);await page.getByRole('button',{name:'隐藏资源池',exact:true}).click();await page.getByRole('button',{name:'关闭图层与对象',exact:true}).click();
  await expect.poll(()=>page.evaluate(()=>Boolean(window.__basemapTestMap?.loaded()))).toBe(true);
  const before=await mapSnapshot(page);const canvas=await page.locator('.maplibregl-canvas').elementHandle();
  const controls=page.getByRole('group',{name:'底图视图'});
  for(const name of ['路网','混合','影像','路网','混合'])await controls.getByRole('button',{name,exact:true}).click();
  expect(await mapSnapshot(page)).toEqual(before);await expect(page.getByRole('heading',{name:'西区通道',exact:true})).toBeVisible();
  regional=true;await openFilters(page);await page.getByRole('button',{name:'刷新态势',exact:true}).click();
  await expect(page.getByText(/超出.*覆盖范围/)).toBeVisible();
  await expect(page.getByRole('button',{name:'显示资源池',exact:true})).toHaveAttribute('aria-pressed','false');
  await expect(controls.getByRole('button',{name:'混合',exact:true})).toHaveAttribute('aria-pressed','true');
  expect(await mapSnapshot(page)).toEqual(before);
  expect(await page.locator('.maplibregl-canvas').evaluate((element,old)=>element===old,canvas)).toBe(true);
  expect(env.fake.calls).toHaveLength(0);
  await page.screenshot({path:test.info().outputPath('regional-basemap-coverage.png')});
  await page.reload();await expect(controls.getByRole('button',{name:'混合',exact:true})).toHaveAttribute('aria-pressed','true');
 }finally{await env.close();}
});

test('label declutter prevents overlap, expands on hover/selection, and detail card clears bottom controls and credits',async({page})=>{
 await captureMap(page);await localVectorTiles(page);const env=await setup(page,false,false,basemapFixture,true);
 try{
  await page.setViewportSize({width:1440,height:960});
  await page.getByRole('button',{name:'态势地图',exact:true}).click();
  await expect(page.locator('.source-point-label').first()).toBeVisible();
  // Compact single-row vehicle items (<= 36px) inside scrollable layers panel
  await openContents(page);await expandSource(page);
  await page.getByRole('button',{name:'展开车辆',exact:true}).click();
  const vehicleHeights=await page.locator('.source-tree-objects > li > button:visible').evaluateAll(els=>els.map(e=>e.getBoundingClientRect().height));
  expect(vehicleHeights.length).toBe(24);
  expect(Math.max(...vehicleHeights)).toBeLessThanOrEqual(36);
  const panelBox=(await page.locator('.situation-content-panel').boundingBox())!;
  const mapBox=(await page.locator('.situation-canvas').boundingBox())!;
  expect(panelBox.y+panelBox.height).toBeLessThanOrEqual(mapBox.y+mapBox.height);
  await page.getByRole('button',{name:'关闭图层与对象',exact:true}).click();

  // At scenario framed zoom (with gentle zoom-out if needed), nearby sites collapse and expanded labels must never overlap
  await page.evaluate(()=>{const map=window.__basemapTestMap!;map.jumpTo({center:map.getCenter(),zoom:Math.max(10.8,map.getZoom()-0.4)});});
  await expect.poll(()=>page.locator('.source-point-label.is-collapsed').count()).toBeGreaterThan(0);
  await expect.poll(()=>page.locator('.source-point-label:not(.is-collapsed)').evaluateAll(els=>{
    const rects=els.map(el=>el.getBoundingClientRect()).filter(r=>r.width>0&&r.height>0);
    for(let i=0;i<rects.length;i++)for(let j=i+1;j<rects.length;j++){
      const a=rects[i]!,b=rects[j]!;
      if(a.left<b.right&&a.right>b.left&&a.top<b.bottom&&a.bottom>b.top)return true;
    }
    return false;
  })).toBe(false);

  // Hovering a collapsed label expands it and allows selecting its member
  const topCollapsed=page.locator('.source-point-label.is-collapsed').last();
  const targetName=(await topCollapsed.locator('button').first().textContent())!;
  const targetLabel=page.locator('.source-point-label').filter({has:page.getByRole('button',{name:targetName,exact:true})}).first();
  const beforeHover=(await targetLabel.boundingBox())!;
  await targetLabel.hover();
  await expect.poll(async()=>(await targetLabel.boundingBox())!.width).toBeGreaterThan(beforeHover.width+16);
  await targetLabel.getByRole('button',{name:targetName,exact:true}).click();
  await expect(page.locator('.situation-detail')).toBeVisible();
  await expect(targetLabel).toHaveClass(/is-selected/);
  await expect(targetLabel).not.toHaveClass(/is-collapsed/);

  // Detail card sits strictly above basemap switch, navigation controls, and attribution (1440w and 1100w)
  for(const size of [{width:1440,height:960},{width:1100,height:720}]){
    await page.setViewportSize(size);
    const geometry=await page.evaluate(()=>{
      const box=(selector:string)=>document.querySelector(selector)!.getBoundingClientRect();
      const hit=(a:DOMRect,b:DOMRect)=>a.left<b.right&&a.right>b.left&&a.top<b.bottom&&a.bottom>b.top;
      const detail=box('.situation-detail'),switcher=box('.situation-basemap-switch'),nav=box('.maplibregl-ctrl-bottom-right'),credits=box('.situation-attribution');
      return {
        detailAboveSwitch:detail.bottom<switcher.top,
        detailNavOverlap:hit(detail,nav),
        detailCreditsOverlap:hit(detail,credits),
        switchNavOverlap:hit(switcher,nav),
        switchCreditsOverlap:hit(switcher,credits),
        navCreditsOverlap:hit(nav,credits),
      };
    });
    expect(geometry).toEqual({
      detailAboveSwitch:true,
      detailNavOverlap:false,
      detailCreditsOverlap:false,
      switchNavOverlap:false,
      switchCreditsOverlap:false,
      navCreditsOverlap:false,
    });
  }
 }finally{await env.close();}
});

test('business legend explains layer colours, opens upward without covering map controls, and closes with Escape',async({page})=>{
  await captureMap(page);await localVectorTiles(page);const env=await setup(page,false,false,basemapFixture,true);
  try{
   for(const size of [{width:1440,height:960},{width:1100,height:720},{width:820,height:720}]){
    await page.setViewportSize(size);
    if(!(await page.locator('.situation-canvas').isVisible()))await page.getByRole('button',{name:'态势地图',exact:true}).click();
    const toggle=page.getByRole('button',{name:'图例',exact:true});
    await expect(toggle).toHaveAttribute('aria-expanded','false');
    await toggle.click();
    const legend=page.getByRole('region',{name:'地图图例',exact:true});
    await expect(legend).toBeVisible();
    for(const label of ['可通行','受限通行','封闭','业务区域','位置待确认','受阻'])await expect(legend.getByText(label,{exact:true})).toBeVisible();
    const geometry=await page.evaluate(()=>{
      const box=(selector:string)=>document.querySelector(selector)!.getBoundingClientRect();
      const hit=(a:DOMRect,b:DOMRect)=>a.left<b.right&&a.right>b.left&&a.top<b.bottom&&a.bottom>b.top;
      const panel=box('.map-legend-panel'),button=box('.map-legend-toggle'),switcher=box('.situation-basemap-switch'),nav=box('.maplibregl-ctrl-bottom-right'),credits=box('.situation-attribution'),canvas=box('.situation-canvas');
      return {panelAbove:panel.bottom<=button.top,buttonNav:hit(button,nav),buttonSwitch:hit(button,switcher),buttonCredits:hit(button,credits),panelCredits:hit(panel,credits),insideCanvas:panel.top>=canvas.top&&panel.left>=canvas.left&&panel.right<=canvas.right};
    });
    expect(geometry).toEqual({panelAbove:true,buttonNav:false,buttonSwitch:false,buttonCredits:false,panelCredits:false,insideCanvas:true});
    await page.keyboard.press('Escape');
    await expect(legend).toHaveCount(0);
    await expect(toggle).toBeFocused();
   }
  }finally{await env.close();}
});
