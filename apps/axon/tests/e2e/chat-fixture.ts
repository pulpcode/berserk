import { createServer, type ServerResponse } from 'node:http';
import { once } from 'node:events';
import type { Page } from '@playwright/test';
import type { SessionSnapshot, StreamEvent, InstructionFile, Workspace, ActivityOverview, ModelSettings, ModelSettingsUpdate, CompactionDetail, SubagentSummary } from '../../src/contracts/index';

const tableReply = `| 工作项 | 负责角色 | 交付内容 | 验收条件 |
| --- | --- | --- | --- |
| 信息梳理 | 信息席 | 汇总资料与来源 | 依据可回查 |
| 方案修订 | 分析席 | 按补充条件修订 | 保留最新约束 |`;

// This is an intentionally deterministic HTTP test double. It never calls an LLM
// and does not constitute the real Pi / provider evidence required by C01–C05.
export async function mockApi(page: Page, frontendOrigin?: string) {
  const artifactFiles = new Map<string, { name: string; body: string }>();
  const sessions = new Map<string, SessionSnapshot>(['A', 'B', 'C', 'D'].map(id => [id, {
    approvalMode: 'auto', id, workspaceId: ['A', 'B'].includes(id) ? 'w1' : 'w2', title: `会话 ${id}`, updatedAt: '2026-09-16T08:00:00Z', messages: [], active: null, lastResult: null,
  }]));
  const workspaces: Workspace[] = [{ id: 'w1', name: '默认工作区', createdAt: '2026-09-16' }, { id: 'w2', name: '另一工作区', createdAt: '2026-09-16' }];
  const instructions = new Map<string, InstructionFile>(workspaces.map(item => [item.id, { fileId: 'workspace', name: 'AGENTS.md', content: `${item.name}：使用中文回答`, hash: `hash-${item.id}-1`, editable: true }]));
  const common: InstructionFile = { fileId: 'common', name: '通用 AGENTS.md', content: '尊重事实，说明来源。', hash: 'common-hash', editable: false };
  const skills = [{ id: 'synthesis', name: '资料综合写作', description: '综合资料并注明来源', version: '1.0', hash: 'skill-hash' }];
  let modelSettings: ModelSettings = { platformId: 'default', provider: 'deepseek', model: 'deepseek-flash', baseUrl: 'https://api.deepseek.com', configured: true, source: 'environment', version: 'model-v1', contextWindow: 1000000, maxOutputTokens: 393216, compactionReserveTokens: 16384, compactionKeepRecentTokens: 20000, contextSource: 'preset', outputSource: 'preset', contextReady: true };
  const compactions = new Map<string, CompactionDetail>();
  const modelFaults = { read: false, write: false, conflict: false, busy: false };
  const modelWrites: ModelSettingsUpdate[] = [];
  const faults = { create: false, holdSessionRead: false, releaseSessionRead: undefined as (() => void) | undefined, holdWorkspaceCreate: false, releaseWorkspaceCreate: undefined as (() => void) | undefined, activity: false, holdActivity: false, releaseActivity: undefined as (() => void) | undefined, reads: false, puts: false, sessionReads: false, holdRead: false, releaseRead: undefined as (() => void) | undefined, holdCreate: false, releaseCreate: undefined as (() => void) | undefined };
  const responses = new Map<string, ServerResponse>();
  const counts = { compactionReads: [] as string[], activityReads: 0, sessionReads: [] as string[], sends: 0, creates: 0, cancels: [] as string[], puts: [] as { workspaceId: string; content: string; expectedHash: string | null }[], instructionReads: 0, workspaces: 0 };
  const event = (id: string, data: StreamEvent) => responses.get(id)?.write(`data: ${JSON.stringify(data)}\n\n`);
  const finish = (id: string, status: 'succeeded' | 'cancelled' | 'failed' = 'succeeded') => {
    const session = sessions.get(id)!;
    const requestId = session.active!.requestId;
    session.active = null;
    session.lastResult = { requestId, status, compactions: [...compactions.values()].filter(item => item.sessionId === id && item.requestId === requestId) };
    session.updatedAt = new Date().toISOString();
    event(id, { type: status === 'succeeded' ? 'response.completed' : status === 'failed' ? 'response.failed' : 'response.cancelled', sessionId: id, requestId, snapshot: session });
    if (session.subagents?.[0]) event(id, { type: 'subagent.updated', sessionId: id, requestId, subagent: { ...session.subagents[0], parentRequestId: requestId, role: '迟到角色', status: 'running' } });
    event(id, { type: 'context.compaction_started', sessionId: id, requestId, reason: 'threshold' });
    event(id, { type: 'text.delta', sessionId: id, requestId, delta: '终态之后的迟到内容不得展示' });
    responses.get(id)?.end();
    responses.delete(id);
  };
  const updateChild = (id: string, child: SubagentSummary) => {
    const session = sessions.get(id)!;
    const fresh = !session.subagents?.some(item => item.subagentId === child.subagentId);
    session.subagents = [...(session.subagents || []).filter(item => item.subagentId !== child.subagentId), child];
    if (session.active && session.active.status !== 'stopping') session.active.phase = ['running', 'stopping'].includes(child.status) ? 'subagent' : 'preparing';
    if (fresh) {
      session.messages.push({ id: `native-${child.toolCallId}`, toolCallId: child.toolCallId, requestId: child.parentRequestId, role: 'tool', toolName: 'subagent', text: '' });
      event(id, { type: 'tool.started', sessionId: id, requestId: child.parentRequestId, toolCallId: child.toolCallId, toolName: 'subagent' });
    }
    event(id, { type: 'subagent.updated', sessionId: id, requestId: child.parentRequestId, subagent: child });
    if (!['running', 'stopping'].includes(child.status)) {
      const text = JSON.stringify({ diagnostic: '不可展示的内部子任务 JSON', result: child.result });
      const message = session.messages.find(item => item.toolCallId === child.toolCallId)!;
      message.text = text; message.isError = child.status !== 'succeeded';
      event(id, { type: 'tool.completed', sessionId: id, requestId: child.parentRequestId, toolCallId: child.toolCallId, toolName: 'subagent', text, isError: child.status !== 'succeeded' });
    }
  };
  const server = createServer(async (request, response) => {
    const url = new URL(request.url!, 'http://localhost');
    const path = url.pathname;
    if (frontendOrigin && !path.startsWith('/api/')) {
      // Serve the desktop on the fixture origin so browser-managed link downloads
      // use the same session URL, including requests outside Playwright routing.
      const asset = await fetch(new URL(path + url.search, frontendOrigin));
      response.writeHead(asset.status, { 'Content-Type': asset.headers.get('content-type') || 'application/octet-stream' });
      response.end(Buffer.from(await asset.arrayBuffer())); return;
    }
    const artifact = artifactFiles.get(path);
    if (request.method === 'GET' && artifact) {
      response.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Content-Disposition': url.searchParams.get('preview') === '1' ? 'inline' : `attachment; filename="${artifact.name}"` });
      response.end(artifact.body); return;
    }
    if (request.method === 'OPTIONS') { response.writeHead(204, { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET, POST, PUT, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type, X-Axon-Chat-Stream' }); response.end(); return; }
    const json = (value: unknown, status = 200) => {
      response.writeHead(status, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
      response.end(JSON.stringify(value));
    };
    if (path.endsWith('/delegatable-agents')) return json([]);
    if (path === '/api/auth/session') return json({mode:'test'});
    if (path === '/api/context/catalog') return json({systems:[]});
    if (path === '/api/context/map-config') return json({error:{code:'NOT_FOUND',message:'此测试未配置地图'}},404);
    if (path === '/api/info') return json({ model: modelSettings.model, configured: modelSettings.configured, contextReady: modelSettings.contextReady, sources: [
      { id: 'brief', title: '项目讨论纪要', description: '目标、约束与待明确事项' },
      { id: 'plan', title: '协作方案参考', description: '方案结构与编制要点' },
    ], limits: { agentRunTimeoutMs: null, httpIdleTimeoutMs: 300000, llmRequestTimeoutMs: null, maxOutputTokens: modelSettings.maxOutputTokens } });
    if (path === '/api/models') return json({ defaultModelId: 'default', models: [{ id: 'default', provider: modelSettings.provider, model: modelSettings.model, configured: modelSettings.configured, contextReady: modelSettings.contextReady, contextWindow: modelSettings.contextWindow, maxOutputTokens: modelSettings.maxOutputTokens }] });
    if (path === '/api/settings/models' && request.method === 'GET' && modelFaults.read) {
      return json({ error: { code: 'SERVER_ERROR', message: '暂时无法读取模型配置' } }, 503);
    }
    if (path === '/api/settings/models' && request.method === 'GET') return json({ version: modelSettings.version, defaultModelId: 'default', models: [{ ...modelSettings, id: 'default' }], platforms: [{ id: 'default', name: 'DeepSeek', provider: modelSettings.provider, baseUrl: modelSettings.baseUrl, api: 'openai-completions', configured: modelSettings.configured, enabled: true, version: modelSettings.version }] });
    let body = '';
    if (request.method !== 'GET') for await (const chunk of request) body += chunk;
    if (path === '/api/settings/model' || path === '/api/settings/models/default') {
      if (request.method === 'GET') return modelFaults.read ? json({ error: { code: 'SERVER_ERROR', message: '暂时无法读取模型配置' } }, 503) : json(modelSettings);
      const update = JSON.parse(body) as ModelSettingsUpdate;
      modelWrites.push(update);
      if (modelFaults.write) return json({ error: { code: 'MODEL_SETTINGS_SAVE_FAILED', message: '模型配置保存失败' } }, 503);
      if (modelFaults.busy) return json({ error: { code: 'MODEL_SETTINGS_BUSY', message: '仍有会话正在回复，请结束后再保存。' } }, 409);
      if (modelFaults.conflict || update.expectedVersion !== modelSettings.version) return json({ error: { code: 'MODEL_SETTINGS_CONFLICT', message: '模型配置已被更新，请读取最新配置后再保存。' } }, 409);
      if (update.platformId !== 'default') return json({ error: { code: 'MODEL_PLATFORM_NOT_FOUND', message: '平台不存在。' } }, 404);
      const changed = update.model !== modelSettings.model;
      const contextWindow = update.contextWindow ?? (changed ? null : modelSettings.contextWindow);
      const maxOutputTokens = update.maxOutputTokens ?? (changed ? null : modelSettings.maxOutputTokens);
      const compactionReserveTokens = update.compactionReserveTokens ?? (changed ? null : modelSettings.compactionReserveTokens) ?? (contextWindow ? Math.min(16384, Math.floor(contextWindow / 4)) : null);
      const compactionKeepRecentTokens = update.compactionKeepRecentTokens ?? (changed ? null : modelSettings.compactionKeepRecentTokens) ?? (contextWindow && compactionReserveTokens ? Math.min(20000, Math.floor((contextWindow - compactionReserveTokens) / 2)) : null);
      if (contextWindow && maxOutputTokens && (maxOutputTokens > contextWindow || (compactionReserveTokens! + compactionKeepRecentTokens!) >= contextWindow)) return json({ error: { code: 'INVALID_MODEL_PARAMETERS', message: '输出能力不能超过上下文容量，压缩预留量与保留量之和须小于上下文容量。' } }, 400);
      modelSettings = { ...modelSettings, contextWindow, maxOutputTokens, compactionReserveTokens, compactionKeepRecentTokens, contextReady: Boolean(contextWindow && maxOutputTokens && compactionReserveTokens && compactionKeepRecentTokens), contextSource: update.contextWindow ? 'explicit' : changed ? 'unknown' : modelSettings.contextSource, outputSource: update.maxOutputTokens ? 'explicit' : changed ? 'unknown' : modelSettings.outputSource, model: update.model, version: `model-v${modelWrites.length + 1}`, source: 'local' };
      return json(modelSettings);
    }
    const input = JSON.parse(body || '{}') as { text?: string; requestId?: string; workspaceId?: string; modelId?: string; name?: string; content?: string; expectedHash?: string | null };
    if (path === '/api/activity') {
      counts.activityReads++;
      if (faults.activity) return json({ error: { code: 'SERVER_ERROR', message: '动态暂时不可用' } }, 503);
      const overview: ActivityOverview = { defaultWorkspaceId: 'w1', workspaces, sessions: [...sessions.values()].map(({ id, workspaceId, title, updatedAt, active, lastResult, recoveryWarning, backgroundJob }) => ({
        id, workspaceId, title, updatedAt, active, lastResult: lastResult ? { requestId: lastResult.requestId, status: lastResult.status } : null, recoveryWarning, backgroundJob, statusUpdatedAt: updatedAt,
      })) };
      if (faults.holdActivity) { faults.holdActivity = false; const captured = JSON.parse(JSON.stringify(overview)) as ActivityOverview; faults.releaseActivity = () => json(captured); return; }
      return json(overview);
    }
    if (path === '/api/workspaces' && request.method === 'GET') return json({ defaultWorkspaceId: 'w1', workspaces });
    if (path === '/api/workspaces' && request.method === 'POST') {
      const workspace = { id: `w${workspaces.length + 1}`, name: input.name!, createdAt: new Date().toISOString() };
      workspaces.push(workspace); counts.workspaces++;
      instructions.set(workspace.id, { ...common, fileId: 'workspace', content: '', hash: `empty-${workspace.id}`, editable: true });
      if (faults.holdWorkspaceCreate) { faults.holdWorkspaceCreate = false; faults.releaseWorkspaceCreate = () => json(workspace, 201); return; }
      return json(workspace, 201);
    }
    if (path.startsWith('/api/workspaces/')) {
      const workspaceId = path.split('/')[3];
      if (path.endsWith('/resources')) return json({ workspaceId, instructions: [common, instructions.get(workspaceId)], sources: [{ id: 'brief', title: '项目讨论纪要', description: `${workspaceId} 的资料`, hash: 'source-hash' }], skills });
      if (path.includes('/skills/')) return json({ ...skills[0], content: '综合多个来源，区分事实和建议。' });
      if (request.method === 'GET') {
        if (path.endsWith('/common')) return json(common);
        counts.instructionReads++;
        if (faults.reads) return json({ error: { code: 'RESOURCE_LOAD_FAILED', message: '指令暂时无法读取' } }, 503);
        const captured = { ...instructions.get(workspaceId)! };
        if (faults.holdRead) { faults.holdRead = false; faults.releaseRead = () => json(captured); return; }
        return json(captured);
      }
      counts.puts.push({ workspaceId, content: input.content!, expectedHash: input.expectedHash! });
      if (faults.puts) return json({ error: { code: 'RESOURCE_LOAD_FAILED', message: '保存失败' } }, 503);
      const current = instructions.get(workspaceId)!;
      if (current.content !== input.content && current.hash !== input.expectedHash) return json({ error: { code: 'INSTRUCTION_CONFLICT', message: '版本冲突' } }, 409);
      const hash = `hash-${workspaceId}-${counts.puts.length + 1}`;
      instructions.set(workspaceId, { ...current, content: input.content!, hash });
      return json({ fileId: 'workspace', status: current.content === input.content ? 'unchanged' : 'updated', previousHash: current.hash, hash, effectiveFrom: 'next_request' });
    }
    if (path === '/api/sessions' && request.method === 'GET') return json([...sessions.values()].filter(item => item.workspaceId === (url.searchParams.get('workspaceId') || 'w1')));
    if (path === '/api/sessions' && request.method === 'POST') {
      if (faults.create) return json({ error: { code: 'SERVER_ERROR', message: '会话创建失败' } }, 503);
      const id = `new-${++counts.creates}`;
      const session: SessionSnapshot = { approvalMode: 'auto', id, workspaceId: input.workspaceId || 'w1', title: '新对话', updatedAt: new Date().toISOString(), messages: [], active: null, lastResult: null };
      sessions.set(id, session);
      if (faults.holdCreate) { faults.holdCreate = false; faults.releaseCreate = () => json(session); return; }
      return json(session);
    }
    const id = path.split('/')[3];
    const session = sessions.get(id)!;
    if (path.includes('/compactions/')) { const entryId = path.split('/')[5]; counts.compactionReads.push(`${id}:${entryId}`); const detail = compactions.get(entryId); return detail?.sessionId === id ? json(detail) : json({ error: { code: 'NOT_FOUND', message: '未找到当前会话的摘要。' } }, 404); }
    if (path.endsWith('/resources')) return json({ compactions: [...compactions.values()].filter(item => item.sessionId === id && item.requestId === path.split('/')[5]), status: 'available', workspaceId: session.workspaceId, requestId: path.split('/')[5], instructions: [common, { ...instructions.get(session.workspaceId)!, content: '本轮发送时的指令' }], skills, readSkills: [{ ...skills[0], content: '本轮读取的方法正文' }], editableFileIds: ['workspace'] });
    if (request.method === 'GET') { counts.sessionReads.push(id); if (faults.holdSessionRead) { const captured = JSON.parse(JSON.stringify(session)) as SessionSnapshot; faults.releaseSessionRead = () => json(captured); return; } return faults.sessionReads ? json({ error: { code: 'SERVER_ERROR', message: '会话查询暂时失败' } }, 503) : json(session); }
    if (path.endsWith('/cancel')) {
      counts.cancels.push(input.requestId!);
      session.active!.status = 'stopping';
      return json(session);
    }
    const requestId = `request-${++counts.sends}`;
    if (input.text === '模拟错误') return json({ error: { code: 'PROVIDER_ERROR', message: '模型服务暂时不可用' } }, 503);
    if (input.text === '准备阶段失败' || input.text === '准备阶段取消' || input.text === '首个模型调用失败') {
      if (input.text === '首个模型调用失败') session.messages.push({ id: `user-${requestId}`, role: 'user', requestId, text: input.text });
      session.active = null;
      const status = input.text === '准备阶段取消' ? 'cancelled' : 'failed';
      session.lastResult = { requestId, status, message: '本次回复未完成，请核对资源。' };
      response.writeHead(200, { 'Content-Type': 'text/event-stream', 'Access-Control-Allow-Origin': '*' });
      responses.set(id, response);
      event(id, { type: 'response.started', sessionId: id, requestId });
      event(id, { type: status === 'cancelled' ? 'response.cancelled' : 'response.failed', sessionId: id, requestId, snapshot: session });
      response.end(); responses.delete(id); return;
    }
    const reply = input.text === '生成表格' ? tableReply : `${id} 的回复`;
    session.messages.push({ id: `user-${requestId}`, role: 'user', requestId, text: input.text! });
    session.messages.push({ id: `assistant-${requestId}`, role: 'assistant', requestId, text: reply });
    session.active = { requestId, status: 'responding', phase: 'generating' };
    session.lastResult = null;
    response.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', 'Access-Control-Allow-Origin': '*' });
    responses.set(id, response);
    if (input.text === '等待第一个推送事件') { response.flushHeaders(); return; }
    event(id, { type: 'response.started', sessionId: id, requestId });
    event(id, { type: 'text.delta', sessionId: id, requestId: 'old-request', delta: '其他请求的迟到消息' });
    event(id, { type: 'text.delta', sessionId: 'other-session', requestId, delta: '其他会话的迟到消息' });
    event(id, { type: 'text.delta', sessionId: id, requestId, delta: reply });
    if (input.text === '读取资料') {
      event(id, { type: 'tool.started', sessionId: id, requestId, toolCallId: 'tool-1', toolName: 'source.read' });
      event(id, { type: 'tool.completed', sessionId: id, requestId, toolCallId: 'tool-1', toolName: 'source.read', text: '来源：项目讨论纪要\n固定资料正文。', isError: false });
      session.messages.push({ id: 'tool-1', role: 'tool', toolName: 'source.read', text: '来源：项目讨论纪要\n固定资料正文。' });
    }
    if (input.text === '记住引用来源') {
      const previous = instructions.get(session.workspaceId)!;
      const change = { fileId: 'workspace' as const, status: 'updated' as const, previousHash: previous.hash, hash: 'agent-hash', effectiveFrom: 'next_request' as const };
      instructions.set(session.workspaceId, { ...previous, content: `${previous.content}\n引用资料时注明来源`, hash: change.hash });
      event(id, { type: 'instructions.updated', sessionId: id, requestId, change });
    }
    if (input.text !== '慢速回复') finish(id);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Missing test server address');
  await page.route('**/api/**', route => route.continue({ url: `http://127.0.0.1:${address.port}${new URL(route.request().url()).pathname}${new URL(route.request().url()).search}` }));
  const keepalive = (id: string) => responses.get(id)?.write(': keepalive\n\n');
  return { keepalive, origin: `http://127.0.0.1:${address.port}`, artifactFiles, sessions, workspaces, instructions, faults, counts, finish, event, updateChild, disconnect: (id: string) => { responses.get(id)?.end(); responses.delete(id); }, compactions, modelFaults, modelWrites, setModel: (settings: Partial<ModelSettings>) => { modelSettings = { ...modelSettings, ...settings }; }, close: async () => { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); } };
}
