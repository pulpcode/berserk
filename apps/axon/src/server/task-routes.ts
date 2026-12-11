import type { FastifyInstance } from 'fastify';
import type { SessionService } from '../session/session-service.js';
import type { TaskInput, TaskUpdateInput, TaskSpace } from '../contracts/access.js';
import { taskContextSchema } from '../access/context.js';
import { workspaceIdentityOf } from './auth.js';
const text={type:'string',maxLength:8000};
const params={type:'object',additionalProperties:false,required:['id'],properties:{id:{type:'string',format:'uuid'}}};
export async function taskRoutes(app:FastifyInstance,lab:SessionService, backgroundBusy: (taskId:string)=>boolean = ()=>false) {
  const access=lab.access; if(!access) return;
  const project=(task:TaskSpace)=>{const {scenarioInstanceId,...business}=task;return {...business,...(scenarioInstanceId!==undefined&&!access.scenario?.isWritable(scenarioInstanceId)?{readOnly:true}:{})};};
  app.get<{Querystring:{clientActionId?:string}}>('/api/tasks',{schema:{querystring:{type:'object',additionalProperties:false,properties:{clientActionId:{type:'string',format:'uuid'}}}}},async request=>request.query.clientActionId ? access.findCreation(workspaceIdentityOf(request),request.query.clientActionId).map(project) : access.list(workspaceIdentityOf(request).seatId).map(project));
  app.post<{Body:TaskInput}>('/api/tasks',{schema:{body:{type:'object',additionalProperties:false,required:['title','goal','visibility','clientActionId'],properties:{title:{...text,minLength:1,maxLength:60},goal:text,visibility:{enum:['public','private']},clientActionId:{type:'string',format:'uuid'},context:taskContextSchema}}}},request=>project(access.create(workspaceIdentityOf(request),request.body)));
  app.get<{Params:{id:string}}>('/api/tasks/:id',{schema:{params}},request=>project(access.get(request.params.id,workspaceIdentityOf(request).seatId)));
  app.put<{Params:{id:string};Body:TaskUpdateInput}>('/api/tasks/:id',{schema:{params,body:{type:'object',additionalProperties:false,required:['title','goal','revision'],properties:{title:{...text,minLength:1,maxLength:60},goal:text,revision:{type:'integer',minimum:1},context:{anyOf:[taskContextSchema,{type:'null'}]}}}}},request=>project(access.update(workspaceIdentityOf(request),request.params.id,request.body.revision,{title:request.body.title,goal:request.body.goal,context:request.body.context})));
  for(const action of ['archive','reopen'] as const) app.post<{Params:{id:string};Body:{revision:number}}>(`/api/tasks/:id/${action}`,{schema:{params,body:{type:'object',additionalProperties:false,required:['revision'],properties:{revision:{type:'integer',minimum:1}}}}},request=>project(access.update(workspaceIdentityOf(request),request.params.id,request.body.revision,{state:action==='archive'?'archived':'active'},()=>(lab.collaboration?.hasUnfinishedTask(request.params.id) ?? false) || backgroundBusy(request.params.id))));
  app.post<{Params:{id:string}}>('/api/tasks/:id/workspace',{schema:{params,body:{type:'object',additionalProperties:false}},preValidation:async request=>{request.body??={};}},async request=>{
    const actor=workspaceIdentityOf(request),task=access.get(request.params.id,actor.seatId,true);
    return lab.workspaces.ensureWorkspace(task.id,actor.seatId,task.title);
  });
}
