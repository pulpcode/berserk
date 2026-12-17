import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, type Page } from '@playwright/test';
import { openDatabase } from '../../src/access/database';
import { AccessStore } from '../../src/access/store';
import { SessionService } from '../../src/session/session-service';
import { createApp } from '../../src/server/app';
import type { SpatialRequest } from '../../src/contracts/spatial';
import type { AnnotationFeature, AnnotationRef } from '../../src/contracts/annotations';
import type { Position } from '../../src/contracts/context';
import { fakeRuntime, testConfig } from '../pi/fake-runtime';
import { basemapFixture, captureMap, localVectorTiles } from './basemap-fixtures';


export async function setupSpatial(page:Page,coordinates:Position,options:{extra?:AnnotationFeature[];request?:(ref:AnnotationRef)=>SpatialRequest}={}){
  const dir=await mkdtemp(join(tmpdir(),'axon-spatial-web-'));const db=await openDatabase(dir);const access=new AccessStore(db);
  const userId=await access.saveAccount({username:'a',displayName:'空间验证',seatId:'a',seatName:'总体席',password:'test-password-123',createPublicTask:true,manageModelSettings:true});const actor=access.identity(userId)!;
  const task=access.create(actor,{title:'空间分析验证',goal:'核对固定分析结果',visibility:'public',clientActionId:randomUUID()});db.close();
  const config=testConfig(dir,{seatId:'a',auth:{secret:'spatial-browser-secret-at-least-thirty-two-characters',sessionMs:28800000}});
  let resultRef='';
  let agentCalls=0;
  const fake=await fakeRuntime(config,context=>{
    // Background input suggestions must not consume a scripted map tool turn.
    if (!context.tools?.length) return {text:''};
    const index=agentCalls++;
    for(const message of context.messages)if(message.role==='toolResult'&&message.toolName==='spatial_analyze')for(const part of message.content)if(part.type==='text'){const value=JSON.parse(part.text);if(value.format==='spatial.model-result.v1'||value.format==='spatial.model-result.v2'||value.format==='spatial.model-result.v3')resultRef=value.data.resultRef;}
    if(index===0)return {tools:[{name:'spatial_analyze',arguments:options.request?options.request(input):{operation:'buffer',input:{kind:'annotation',ref:input,objectIds:['harbor']},distanceM:500}}]};
    if(index===2)return {tools:[{name:'annotation_read',arguments:{mode:'draft'}}]};
    if(index===3)return {tools:[{name:'annotation_from_analysis',arguments:{resultRef,layerId:'harbors',objectId:'saved-buffer',name:'保存的500米范围'}}]};
    if(index===5)return {tools:[{name:'spatial_analyze',arguments:{operation:'read',resultRef}}]};
    return {text:index===4?'已保存同一范围，未发布。':options.request?'已完成空间测量，可在地图核对两个对象。':'已生成固定缓冲范围，可在地图核对。'};
  });
  const lab=await SessionService.create(config,fake.runtime);const app=await createApp(lab,false);
  const workspace=await lab.workspaces.ensureWorkspace(task.id,'a',task.title);const session=await lab.createSession(workspace.id,'a');const second=await lab.createSession(workspace.id,'a');
  const receipt=lab.annotations!.action(actor,session.id,{action:'create_draft',clientActionId:randomUUID(),baseRef:null,title:'港口验证',operations:[{op:'add_layer',layer:{layerId:'harbors',name:'港口位置',order:0,defaultVisible:true,features:[{objectId:'harbor',kind:'point',name:'港口观测点',geometry:{type:'Point',coordinates}},...(options.extra || [])]}}]});const input:AnnotationRef=receipt.ref!;
  const { vector, errors, close } = await connectMapBrowser(page, app, dir);
  await page.goto('/');await page.getByLabel('席位',{exact:true}).selectOption('a');await page.getByLabel('密码',{exact:true}).fill('test-password-123');await page.getByRole('button',{name:'登录',exact:true}).click();
  await expect(page.getByRole('button',{name:'进入项目：空间分析验证'})).toBeVisible();const loaded=page.waitForResponse(response=>new URL(response.url()).pathname===`/api/sessions/${session.id}`&&response.request().method()==='GET'&&response.status()===200);await page.goto(`/?session=${session.id}`);await loaded;await expect(page.getByRole('button',{name:'选择模型',exact:true})).toBeEnabled();
  return {lab,actor,session,second,vector,errors,close};
}

export async function setupMapSeats(page: Page) {
  const dir = await mkdtemp(join(tmpdir(), 'axon-map-seats-'));
  const config = testConfig(dir, {
    seatId: 'a', testSeats: [{id: 'a', name: '甲席'}, {id: 'b', name: '乙席'}],
  });
  const fake = await fakeRuntime(config, () => ({text:''}));
  const lab = await SessionService.create(config, fake.runtime);
  return connectMapBrowser(page, await createApp(lab), dir);
}

async function connectMapBrowser(page: Page, app: Awaited<ReturnType<typeof createApp>>, dir: string) {
  const errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));
  // Register before navigation so every child window uses the same local API and tiles.
  const context=page.context();
  context.on('page',child=>child.on('pageerror',error=>errors.push(error.message)));
  await captureMap(context);
  const vector=await localVectorTiles(context);
  await context.route('**/basemap-fonts/**',route=>route.fulfill({status:404,body:''}));
  const raster=await readFile(new URL('../fixtures/basemap-raster.png',import.meta.url));
  await context.route('**/test-tiles/**',route=>route.fulfill({contentType:'image/png',body:raster}));
  await context.route('**/api/**',async route=>{const req=route.request();const url=new URL(req.url());
    if(url.pathname.endsWith('/context/map-config'))return route.fulfill({json:basemapFixture(url.origin)});
    const response=await app.inject({method:req.method() as 'GET'|'POST'|'PUT'|'DELETE',url:url.pathname+url.search,headers:{...req.headers(),host:'127.0.0.1',origin:'http://localhost:4310'},...(req.postDataBuffer()?{payload:req.postDataBuffer()!}:{})});
    await route.fulfill({status:response.statusCode,headers:Object.fromEntries(Object.entries(response.headers).filter(([,value])=>value!==undefined).map(([key,value])=>[key,String(value)])),body:response.rawPayload});
  });
  return {vector,errors,close:async()=>{
    for (const child of context.pages()) if (child!==page) await child.close();
    if (!page.isClosed()) {
      page.on('dialog',dialog=>dialog.accept());
      await page.goto('about:blank');
    }
    await context.unrouteAll({behavior:'ignoreErrors'});
    await app.close();
    await rm(dir,{recursive:true,force:true});
  }};
}
