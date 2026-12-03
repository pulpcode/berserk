import { createServer, type ServerResponse } from 'node:http';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { test, expect, type Page } from '@playwright/test';
import type { SessionSnapshot, StreamEvent, InstructionFile, Workspace, ActivityOverview, ModelSettings, ModelSettingsUpdate, CompactionDetail, SubagentSummary, LoadedComposerSelection } from '../../src/contracts/index';

const tableReply = `| 工作项 | 负责角色 | 交付内容 | 验收条件 |
| --- | --- | --- | --- |
| 信息梳理 | 信息席 | 汇总资料与来源 | 依据可回查 |
| 方案修订 | 分析席 | 按补充条件修订 | 保留最新约束 |`;

// This is an intentionally deterministic HTTP test double. It never calls an LLM
// and does not constitute the real Pi / provider evidence required by C01–C05.
async function mockApi(page: Page, frontendOrigin?: string) {
  const artifactFiles = new Map<string, { name: string; body: string }>();
  const sessions = new Map<string, SessionSnapshot>(['A', 'B', 'C', 'D'].map(id => [id, {
    id, workspaceId: ['A', 'B'].includes(id) ? 'w1' : 'w2', title: `会话 ${id}`, updatedAt: '2026-09-16T08:00:00Z', messages: [], active: null, lastResult: null,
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
    if (request.method === 'OPTIONS') { response.writeHead(204, { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET, POST, PUT, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type' }); response.end(); return; }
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
      const overview: ActivityOverview = { defaultWorkspaceId: 'w1', workspaces, sessions: [...sessions.values()].map(({ id, workspaceId, title, updatedAt, active, lastResult, recoveryWarning }) => ({
        id, workspaceId, title, updatedAt, active, lastResult: lastResult ? { requestId: lastResult.requestId, status: lastResult.status } : null, recoveryWarning, statusUpdatedAt: updatedAt,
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
      const session: SessionSnapshot = { id, workspaceId: input.workspaceId || 'w1', title: '新对话', updatedAt: new Date().toISOString(), messages: [], active: null, lastResult: null };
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
    session.active = { requestId, status: 'responding' };
    session.lastResult = null;
    response.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', 'Access-Control-Allow-Origin': '*' });
    responses.set(id, response);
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
  return { origin: `http://127.0.0.1:${address.port}`, artifactFiles, sessions, workspaces, instructions, faults, counts, finish, event, updateChild, disconnect: (id: string) => { responses.get(id)?.end(); responses.delete(id); }, compactions, modelFaults, modelWrites, setModel: (settings: Partial<ModelSettings>) => { modelSettings = { ...modelSettings, ...settings }; }, close: async () => { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); } };
}

test('resolved references stay visible during streaming, polling and navigation before completion', async ({ page }) => {
  const mock = await mockApi(page);
  try {
    await page.goto('/');
    await page.getByRole('textbox', { name: '发送消息' }).fill('慢速回复');
    await page.getByRole('button', { name: '发送消息', exact: true }).click();
    await expect(page.getByRole('button', { name: '停止回复' })).toBeVisible();
    const session = mock.sessions.get('A')!;
    const requestId = session.active!.requestId;
    const ref = { systemId: 'situation', objectType: 'resource', objectId: 'H05' };
    const selections: LoadedComposerSelection = {
      skill: { id: 'synthesis', name: '资料综合写作', description: '综合资料', version: '1.0', hash: 'skill-hash', content: '本轮实际加载的 Skill 正文' },
      agent: { name: 'analyst', description: '资料分析', hash: 'agent-hash' },
      context: { refs: [ref], queries: [{ systemId: 'situation', query: { systemId: 'situation', mode: 'current', objectRefs: [ref] }, queriedAt: '2026-11-13T00:00:00Z', data: {
        systemId: 'situation', asOf: '2026-11-13T00:00:00Z', items: [{ ref, name: 'H05 消火栓', revision: 1, geometry: { type: 'Point', coordinates: [116.4, 39.9] }, areaIds: [], effectiveAt: null, validTime: null, properties: {} }],
        limit: 1, nextCursor: null, hasMore: false, timeUnknownCount: 0, unknownRefs: [], changeCursor: '1',
      } }] },
    };
    const attachments = [{ path: '方案.md', name: '方案.md', size: 12, hash: 'file-hash' }];
    const loaded = { type: 'resources.loaded' as const, sessionId: 'A', requestId, resources: { workspaceId: 'w1', instructions: [], sources: [], skills: [] }, selections, attachments };
    const user = page.getByLabel('你的消息', { exact: true });
    // A foreign request/session must not attach its inputs to this bubble.
    mock.event('A', { ...loaded, requestId: 'old-request' });
    mock.event('A', { ...loaded, sessionId: 'B' });
    await expect(user.getByLabel('本条消息使用的能力')).toHaveCount(0);
    Object.assign(session.messages[0], { selections, attachments });
    mock.event('A', loaded);
    await expect(user.getByRole('button', { name: 'Skill · 资料综合写作', exact: true })).toBeVisible();
    await expect(user.getByLabel('本条消息使用的能力')).toContainText('analyst');
    await expect(user.getByRole('button', { name: '在地图查看 · H05 · 证据版本 1', exact: true })).toBeVisible();
    await expect(user.getByLabel('本条消息引用的文件')).toContainText('方案.md');
    const body = (await user.getByText('慢速回复', { exact: true }).boundingBox())!;
    for (const reference of [user.getByLabel('本条消息使用的能力'), user.getByLabel('地图操作结果'), user.getByLabel('本条消息引用的文件')]) {
      const box = (await reference.boundingBox())!;
      expect(box.y + box.height).toBeLessThan(body.y);
    }
    const file = (await user.getByLabel('本条消息引用的文件').getByRole('listitem').boundingBox())!;
    expect(file.x).toBeCloseTo(body.x, 0);
    await user.getByRole('button', { name: 'Skill · 资料综合写作', exact: true }).click();
    await expect(page.getByRole('dialog')).toContainText('本轮实际加载的 Skill 正文');
    await page.getByRole('button', { name: '关闭面板', exact: true }).click();
    // A later delta and selected-session polling must retain the loaded metadata.
    mock.event('A', { type: 'text.delta', sessionId: 'A', requestId, delta: '，继续处理' });
    await expect(page.getByLabel('Axon 的回复')).toContainText('继续处理');
    const reads = mock.counts.sessionReads.length;
    await expect.poll(() => mock.counts.sessionReads.length).toBeGreaterThan(reads);
    await expect(user.getByLabel('本条消息引用的文件')).toContainText('方案.md');
    await page.getByRole('button', { name: '会话 B', exact: true }).click();
    await expect(user).toHaveCount(0);
    await page.getByRole('button', { name: /^会话 A/ }).click();
    await expect(user.getByRole('button', { name: 'Skill · 资料综合写作', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: '停止回复' })).toBeVisible();
    await page.screenshot({ path: test.info().outputPath('streaming-input-references.png') });
    mock.finish('A');
    await expect(page.getByRole('button', { name: '停止回复' })).toHaveCount(0);
    await expect(user).toHaveCount(1);
    await expect(user.getByLabel('本条消息引用的文件')).toContainText('方案.md');
    await page.reload();
    await expect(user.getByRole('button', { name: '在地图查看 · H05 · 证据版本 1', exact: true })).toBeVisible();
    await page.getByRole('textbox', { name: '发送消息' }).fill('普通续聊');
    await page.getByRole('button', { name: '发送消息', exact: true }).click();
    await expect(user).toHaveCount(2);
    await expect(user.nth(1).getByLabel('本条消息使用的能力')).toHaveCount(0);
    expect(mock.counts.sends).toBe(2);
  } finally { await mock.close(); }
});

test('中文输入、独立草稿、多轮消息与刷新不重发', async ({ page }) => {
  const mock = await mockApi(page);
  try {
    await page.goto('/');
    const input = page.getByRole('textbox', { name: '发送消息' });
    await expect(page.getByRole('heading', { name: '今天，我们一起处理什么？' })).toBeVisible();
    await input.fill('输入法组合中');
    await input.dispatchEvent('compositionstart');
    await input.press('Enter');
    expect(mock.counts.sends).toBe(0);
    await input.dispatchEvent('compositionend');
    await input.fill('第一轮');
    for (const shortcut of ['Control+Enter', 'Meta+Enter']) {
      await input.press(shortcut);
      await expect(input).toHaveValue('第一轮');
      expect(mock.counts.sends).toBe(0);
    }
    await input.press('Shift+Enter');
    expect(mock.counts.sends).toBe(0);
    await input.fill('第一轮'); await input.press('Enter');
    await expect(page.getByText('A 的回复', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: '停止回复' })).toHaveCount(0);
    await input.fill('A 草稿');
    await page.getByRole('button', { name: '会话 B', exact: true }).click();
    await expect(input).toHaveValue('');
    await input.fill('B 草稿');
    await page.getByRole('button', { name: /^会话 A/ }).click();
    await expect(input).toHaveValue('A 草稿');
    await page.reload();
    await expect(input).toHaveValue('A 草稿');
    await expect(page.getByText('A 的回复', { exact: true })).toBeVisible();
    expect(mock.counts.sends).toBe(1);
    expect(mock.counts.creates).toBe(0);
    await input.fill('第二轮'); await input.press('Enter');
    await expect(page.getByText('A 的回复', { exact: true })).toHaveCount(2);
    await expect(page.getByText('终态之后的迟到内容不得展示')).toHaveCount(0);
    await expect(page.getByText('其他请求的迟到消息')).toHaveCount(0);
    await expect(page.getByText('其他会话的迟到消息')).toHaveCount(0);
    await page.getByRole('button', { name: '新建对话', exact: true }).click();
    await expect(page.locator('.header-title')).toHaveText('新对话');
    expect(mock.counts.creates).toBe(0);
  } finally { await mock.close(); }
});

test('切换会话时流式回复仍归原会话，取消等待收敛', async ({ page }) => {
  const mock = await mockApi(page);
  try {
    await page.goto('/');
    const input = page.getByRole('textbox', { name: '发送消息' });
    await input.fill('慢速回复'); await input.press('Enter');
    await expect(page.getByText('A 的回复', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: '会话 B', exact: true }).click();
    await expect(page.getByText('A 的回复', { exact: true })).toHaveCount(0);
    await input.fill('B 的问题'); await input.press('Enter');
    await expect(page.getByText('B 的回复', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: /^会话 A/ }).click();
    await page.getByRole('button', { name: '停止回复' }).click();
    await expect(page.getByRole('button', { name: '正在停止', exact: true })).toBeDisabled();
    await input.fill('停止时的新草稿'); await input.press('Enter');
    expect(mock.counts.sends).toBe(2);
    expect(mock.counts.cancels).toEqual(['request-1']);
    mock.finish('A', 'cancelled');
    await expect(page.getByRole('button', { name: '发送消息', exact: true })).toBeEnabled();
    await expect(input).toHaveValue('停止时的新草稿');
    await input.press('Enter');
    await expect(page.getByText('A 的回复', { exact: true })).toHaveCount(2);
    await expect(page.getByText('终态之后的迟到内容不得展示')).toHaveCount(0);
  } finally { await mock.close(); }
});

test('活动请求刷新后查询直到结束，失败保留输入', async ({ page }) => {
  const mock = await mockApi(page);
  try {
    await page.goto('/');
    const input = page.getByRole('textbox', { name: '发送消息' });
    await input.fill('慢速回复'); await input.press('Enter');
    await expect(page.getByText('A 的回复', { exact: true })).toBeVisible();
    await page.reload();
    await expect(page.getByRole('button', { name: '停止回复' })).toBeEnabled();
    expect(mock.counts.sends).toBe(1);
    mock.finish('A');
    await expect(page.getByRole('button', { name: '停止回复' })).toHaveCount(0);
    await input.fill('模拟错误');
    await expect(page.getByRole('button', { name: '发送消息', exact: true })).toBeEnabled();
    await input.press('Enter');
    await expect(page.getByText('模型服务暂时不可用')).toBeVisible();
    await expect(input).toHaveValue('模拟错误');
    await expect(page.getByRole('button', { name: '发送消息', exact: true })).toBeEnabled();
  } finally { await mock.close(); }
});

test('实际工具结果可查看，窄屏与抽屉键盘可用', async ({ page }) => {
  const mock = await mockApi(page);
  try {
    await page.goto('/');
    await page.getByRole('textbox', { name: '发送消息' }).fill('读取资料');
    await page.getByRole('button', { name: '发送消息', exact: true }).click();
    await page.getByText('已读取资料', { exact: true }).click();
    await expect(page.getByText('来源：项目讨论纪要\n固定资料正文。', { exact: true })).toBeVisible();
    await page.setViewportSize({ width: 375, height: 812 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
    const menu = page.getByRole('button', { name: '打开会话列表' });
    await menu.click();
    await expect(page.getByRole('button', { name: '会话 B', exact: true })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(menu).toBeFocused();
    await expect(menu).toHaveAttribute('aria-expanded', 'false');
    await menu.click();
    await page.setViewportSize({ width: 812, height: 375 });
    await expect(page.locator('main')).not.toHaveAttribute('inert');
    expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await expect(page.getByRole('textbox', { name: '发送消息' })).toBeVisible();
  } finally { await mock.close(); }
});

test('GFM 回复渲染语义表格，窄屏可滚动且刷新保留', async ({ page }) => {
  const mock = await mockApi(page);
  try {
    await page.goto('/');
    await page.getByRole('textbox', { name: '发送消息' }).fill('生成表格');
    await page.getByRole('button', { name: '发送消息', exact: true }).click();
    const table = page.getByRole('table');
    await expect(table).toBeVisible();
    await expect(table.getByRole('columnheader')).toHaveText(['工作项', '负责角色', '交付内容', '验收条件']);
    await expect(table.getByRole('row')).toHaveCount(3);
    await expect(table.getByRole('cell', { name: '保留最新约束', exact: true })).toBeVisible();
    await page.screenshot({ path: test.info().outputPath('chat-markdown-desktop.png'), fullPage: true });
    await page.setViewportSize({ width: 375, height: 812 });
    const region = page.getByRole('region', { name: '回复表格，可横向滚动' });
    expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
    expect(await region.evaluate(element => element.scrollWidth > element.clientWidth)).toBe(true);
    await region.focus();
    await page.keyboard.press('ArrowRight');
    await expect.poll(() => region.evaluate(element => element.scrollLeft)).toBeGreaterThan(0);
    await page.reload();
    await expect(table.getByRole('columnheader')).toHaveText(['工作项', '负责角色', '交付内容', '验收条件']);
    expect(mock.counts.sends).toBe(1);
  } finally { await mock.close(); }
});

test('工作区隔离运行中的流、会话历史、选择与草稿，新建工作区可发送', async ({ page }) => {
  const mock = await mockApi(page);
  try {
    await page.goto('/');
    const input = page.getByRole('textbox', { name: '发送消息' });
    await input.fill('慢速回复'); await input.press('Enter');
    await expect(page.getByText('A 的回复', { exact: true })).toBeVisible();
    await input.fill('A 下轮草稿');
    await page.getByRole('button', { name: '进入项目：另一工作区', exact: true }).click();
    await expect(page.getByRole('button', { name: '会话 A', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: '会话 C', exact: true })).toBeVisible();
    await expect(input).toHaveValue('');
    await input.fill('C 的消息'); await input.press('Enter');
    await expect(page.getByText('C 的回复', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: '会话 D', exact: true }).click();
    await expect(page.getByText('C 的回复', { exact: true })).toHaveCount(0);
    await input.fill('D 的草稿');
    mock.finish('A');
    await page.getByRole('button', { name: '进入项目：默认工作区', exact: true }).click();
    await expect(input).toHaveValue('A 下轮草稿');
    await expect(page.getByText('A 的回复', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: '停止回复' })).toHaveCount(0);
    await page.getByRole('button', { name: '进入项目：另一工作区', exact: true }).click();
    await expect(input).toHaveValue('D 的草稿');
    await page.reload();
    await expect(page.locator('.workspace-header .workspace-name')).toHaveText('另一工作区');
    await expect(input).toHaveValue('D 的草稿');
    expect(mock.counts.cancels).toHaveLength(0);
    await page.locator('.catalog-heading').hover();
    await page.getByRole('button', { name: '新建项目', exact: true }).click();
    await page.getByLabel('项目名称').fill('新方案');
    await page.getByRole('button', { name: '创建项目', exact: true }).click();
    await expect(page.locator('.workspace-header .workspace-name')).toHaveText('新方案');
    await expect(page).toHaveURL(/\/$/);
    await expect(page.getByRole('heading', { name: '今天，我们一起处理什么？' })).toBeVisible();
    await input.fill('新方案的消息'); await input.press('Enter');
    await expect(page.getByText('new-1 的回复', { exact: true })).toBeVisible();
    expect(mock.sessions.get('new-1')?.workspaceId).toBe('w3');
    await page.reload();
    await expect(page.locator('.workspace-header .workspace-name')).toHaveText('新方案');
    expect(mock.counts.workspaces).toBe(1);
    expect(mock.counts.sends).toBe(3);
  } finally { await mock.close(); }
});

test('Agent 更新期间保留草稿，冲突可查看、人工合并，再次冲突仍校验版本', async ({ page }) => {
  const mock = await mockApi(page);
  try {
    await page.goto('/');
    const open = page.getByRole('button', { name: '项目资料', exact: true });
    await open.click();
    const draft = page.getByLabel(/^你的草稿/);
    await expect(draft).toHaveValue('默认工作区：使用中文回答');
    await draft.fill('使用中文回答\n先给结论');
    await page.getByRole('button', { name: '关闭面板' }).click();
    await expect(open).toBeFocused();
    await page.getByRole('textbox', { name: '发送消息' }).fill('记住引用来源');
    await page.getByRole('button', { name: '发送消息', exact: true }).click();
    await expect(page.getByText('项目指令已保存，下次发送时生效。', { exact: true })).toBeVisible();
    await open.click();
    await expect(draft).toHaveValue('使用中文回答\n先给结论');
    await page.getByRole('button', { name: '保存指令', exact: true }).click();
    await expect(page.getByText('项目指令已更新，本次保存未完成，你的修改已保留。')).toBeVisible();
    await expect(page.getByRole('button', { name: '合并后保存' })).toBeDisabled();
    await page.getByRole('button', { name: '查看最新内容' }).click();
    const latest = page.getByLabel('最新内容（只读）');
    await expect(latest).toContainText('引用资料时注明来源');
    await expect(draft).toHaveValue('使用中文回答\n先给结论');
    expect(mock.counts.puts).toHaveLength(1);
    mock.faults.reads = true;
    await page.getByRole('button', { name: '查看最新内容' }).click();
    await expect(page.getByText('指令暂时无法读取')).toBeVisible();
    await expect(latest).toContainText('引用资料时注明来源');
    await expect(draft).toHaveValue('使用中文回答\n先给结论');
    mock.faults.reads = false;
    await draft.fill('使用中文回答\n先给结论\n引用资料时注明来源');
    const concurrent = { ...mock.instructions.get('w1')!, content: '再次新增约定', hash: 'second-editor' };
    mock.instructions.set('w1', concurrent);
    await page.getByRole('button', { name: '合并后保存' }).click();
    await expect(page.getByRole('button', { name: '合并后保存' })).toBeDisabled();
    await expect(draft).toHaveValue('使用中文回答\n先给结论\n引用资料时注明来源');
    expect(mock.counts.puts[1]?.expectedHash).toBe('agent-hash');
    await page.getByRole('button', { name: '查看最新内容' }).click();
    await expect(latest).toHaveText('再次新增约定');
    await draft.fill('使用中文回答\n先给结论\n引用资料时注明来源\n再次新增约定');
    await page.getByRole('button', { name: '合并后保存' }).click();
    await expect(page.getByText('已保存，下次发送时生效。', { exact: true })).toBeVisible();
    expect(mock.counts.puts[2]?.expectedHash).toBe('second-editor');
    expect(mock.instructions.get('w1')?.content).toContain('再次新增约定');
    expect(mock.counts.puts).toHaveLength(3);
  } finally { await mock.close(); }
});

test('查看、放弃与刷新不写文件，失败和工作区旧响应不覆盖草稿', async ({ page }) => {
  const mock = await mockApi(page);
  try {
    await page.goto('/');
    const open = page.getByRole('button', { name: '项目资料', exact: true });
    const draft = page.getByLabel(/^你的草稿/);
    await open.click();
    await expect(draft).toBeVisible();
    await draft.fill('我的未保存草稿');
    mock.faults.holdRead = true;
    await page.getByRole('button', { name: '查看最新内容' }).click();
    await expect.poll(() => Boolean(mock.faults.releaseRead)).toBe(true);
    await page.getByRole('button', { name: '关闭面板' }).click();
    await page.getByRole('button', { name: '进入项目：另一工作区', exact: true }).click();
    await open.click();
    await expect(draft).toHaveValue('另一工作区：使用中文回答');
    await draft.fill('另一工作区的草稿');
    mock.faults.releaseRead!();
    await expect(draft).toHaveValue('另一工作区的草稿');
    await page.getByRole('button', { name: '关闭面板' }).click();
    await page.getByRole('button', { name: '进入项目：默认工作区', exact: true }).click();
    await open.click();
    await expect(draft).toHaveValue('我的未保存草稿');
    await page.getByRole('button', { name: '查看最新内容' }).click();
    await expect(page.getByLabel('最新内容（只读）')).toHaveText('默认工作区：使用中文回答');
    await page.getByRole('button', { name: '放弃草稿，使用最新内容' }).click();
    await expect(draft).toHaveValue('默认工作区：使用中文回答');
    expect(mock.counts.puts).toHaveLength(0);
    await draft.fill('刷新仍保留');
    await page.reload();
    await open.click();
    await expect(draft).toHaveValue('刷新仍保留');
    expect(mock.counts.puts).toHaveLength(0);
    mock.faults.puts = true;
    await page.getByRole('button', { name: '保存指令', exact: true }).click();
    await expect(page.getByText('保存结果尚未确认，你的修改已保留。请查看最新内容核对后再操作。')).toBeVisible();
    await expect(draft).toHaveValue('刷新仍保留');
    await expect(page.getByRole('button', { name: '合并后保存' })).toBeDisabled();
    mock.faults.reads = true;
    await page.getByRole('button', { name: '查看最新内容' }).click();
    await expect(page.getByText('指令暂时无法读取')).toBeVisible();
    await expect(page.getByRole('button', { name: '合并后保存' })).toBeDisabled();
    mock.faults.reads = false; mock.faults.puts = false;
    await page.getByRole('button', { name: '重试读取指令' }).click();
    await expect(page.getByRole('button', { name: '合并后保存' })).toBeEnabled();
    expect(mock.counts.puts).toHaveLength(1);
    await page.getByRole('button', { name: '放弃草稿，使用最新内容' }).click();
    expect(mock.counts.puts).toHaveLength(1);
  } finally { await mock.close(); }
});

test('窄屏指令对照、键盘保存、IME 与只读 Skill', async ({ page }) => {
  const mock = await mockApi(page);
  try {
    await page.goto('/');
    await page.getByRole('textbox', { name: '发送消息' }).fill('读取资料');
    await page.getByRole('button', { name: '发送消息', exact: true }).click();
    await expect(page.getByText('A 的回复', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: '查看本轮资料' })).toHaveCount(0);
    await page.setViewportSize({ width: 375, height: 812 });
    const menu = page.getByRole('button', { name: '打开会话列表' });
    await menu.click();
    await page.keyboard.press('Escape');
    await expect(menu).toBeFocused();
    const open = page.getByRole('group', { name: '项目工具' }).getByRole('button', { name: '项目资料', exact: true });
    await open.click();
    const draft = page.getByLabel(/^你的草稿/);
    await expect(draft).toBeVisible();
    await expect(page.getByText('尊重事实，说明来源。', { exact: true })).toHaveCount(1);
    await page.getByRole('button', { name: /资料综合写作/ }).click();
    await expect(page.getByText('综合多个来源，区分事实和建议。', { exact: true })).toBeVisible();
    await draft.fill('键盘保存约定');
    await draft.dispatchEvent('compositionstart');
    await draft.press('Control+s');
    expect(mock.counts.puts).toHaveLength(0);
    await draft.dispatchEvent('compositionend');
    await draft.press('Control+s');
    await expect(page.getByText('已保存，下次发送时生效。', { exact: true })).toBeVisible();
    expect(mock.instructions.get('w1')?.content).toBe('键盘保存约定');
    await draft.fill('窄屏草稿');
    await page.getByRole('button', { name: '查看最新内容' }).click();
    await expect(page.getByLabel('最新内容（只读）')).toHaveText('键盘保存约定');
    expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
    expect(await page.getByRole('dialog').evaluate(element => element.scrollWidth > element.clientWidth)).toBe(false);
    await page.keyboard.press('Escape');
    await expect(open).toBeFocused();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page.locator('main.workspace')).not.toHaveAttribute('inert');
    expect(mock.counts.puts).toHaveLength(1);
  } finally { await mock.close(); }
});

test('指令初次读取失败可恢复，存储不可用仍能编辑并清空保存', async ({ page }) => {
  const mock = await mockApi(page);
  try {
    await page.addInitScript(() => { Storage.prototype.setItem = () => { throw new Error('storage unavailable'); }; });
    mock.faults.reads = true;
    await page.goto('/');
    await page.getByRole('button', { name: '项目资料', exact: true }).click();
    await expect(page.getByText('指令暂时无法读取')).toBeVisible();
    await expect(page.getByRole('button', { name: '保存指令', exact: true })).toHaveCount(0);
    mock.faults.reads = false;
    await page.getByRole('button', { name: '重试读取指令' }).click();
    const draft = page.getByLabel(/^你的草稿/);
    await expect(draft).toHaveValue('默认工作区：使用中文回答');
    await draft.fill('只存在内存中的编辑');
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: '项目资料', exact: true }).click();
    await expect(draft).toHaveValue('只存在内存中的编辑');
    await page.getByRole('button', { name: '清空草稿' }).click();
    await expect(draft).toHaveValue('');
    expect(mock.counts.puts).toHaveLength(0);
    await page.getByRole('button', { name: '保存指令', exact: true }).click();
    await expect(page.getByText('已保存，下次发送时生效。', { exact: true })).toBeVisible();
    expect(mock.instructions.get('w1')?.content).toBe('');
    expect(mock.counts.puts).toHaveLength(1);
  } finally { await mock.close(); }
});

test('首条消息创建会话等待期间切区，新输入和请求仍归原工作区', async ({ page }) => {
  const mock = await mockApi(page);
  try {
    await page.goto('/');
    await page.locator('.catalog-heading').hover();
    await page.getByRole('button', { name: '新建项目', exact: true }).click();
    await page.getByLabel('项目名称').fill('等待创建');
    await page.getByRole('button', { name: '创建项目', exact: true }).click();
    await expect(page.locator('.workspace-header .workspace-name')).toHaveText('等待创建');
    const input = page.getByRole('textbox', { name: '发送消息' });
    mock.faults.holdCreate = true;
    await input.fill('原始提交'); await input.press('Enter');
    await expect.poll(() => Boolean(mock.faults.releaseCreate)).toBe(true);
    // The overview may discover the new session before its POST response arrives.
    // It must not switch the composer away from the pending workspace draft.
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect(page.getByRole('region', { name: '等待创建', exact: true }).getByRole('button', { name: '新对话', exact: true })).toBeVisible();
    await expect(input).toHaveValue('原始提交');
    await input.fill('创建期间的新草稿');
    await page.getByRole('button', { name: '进入项目：默认工作区', exact: true }).click();
    await expect(input).toHaveValue('');
    await input.fill('默认区独立草稿');
    mock.faults.releaseCreate!();
    await expect.poll(() => mock.counts.sends).toBe(1);
    await expect(input).toHaveValue('默认区独立草稿');
    await expect(page.getByText('new-1 的回复', { exact: true })).toHaveCount(0);
    await page.getByRole('button', { name: '进入项目：等待创建', exact: true }).click();
    await expect(input).toHaveValue('创建期间的新草稿');
    await expect(page.getByText('new-1 的回复', { exact: true })).toBeVisible();
    expect(mock.sessions.get('new-1')?.messages[0].text).toBe('原始提交');
    expect(mock.sessions.get('new-1')?.workspaceId).toBe('w3');
  } finally { await mock.close(); }
});

test('失败请求不展示调试资料入口，准备失败恢复草稿且刷新不重发', async ({ page }) => {
  const mock = await mockApi(page);
  try {
    await page.goto('/');
    const input = page.getByRole('textbox', { name: '发送消息' });
    await input.fill('准备阶段失败'); await input.press('Enter');
    await expect(input).toHaveValue('准备阶段失败');
    await expect(page.getByRole('alert')).toBeVisible();
    await page.reload();
    await expect(input).toHaveValue('准备阶段失败');
    await expect(page.getByRole('button', { name: '查看本轮资料' })).toHaveCount(0);
    expect(mock.counts.sends).toBe(1);
    await expect(page.getByRole('button', { name: '发送消息', exact: true })).toBeEnabled();
    mock.faults.sessionReads = true;
    await input.fill('准备阶段取消'); await input.press('Enter');
    await expect(input).toHaveValue('准备阶段取消');
    await expect(page.getByText('会话查询暂时失败', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: '发送消息', exact: true })).toBeEnabled();
    mock.faults.sessionReads = false;
    await input.fill('首个模型调用失败'); await input.press('Enter');
    await expect(input).toHaveValue('首个模型调用失败');
    await expect.poll(() => mock.counts.sends).toBe(3);
    await expect(page.getByRole('button', { name: '发送消息', exact: true })).toBeEnabled();
    await expect(page.getByRole('article', { name: '你的消息' }).getByRole('button', { name: '查看本轮资料' })).toHaveCount(0);
    await input.fill('后续请求'); await input.press('Enter');
    await expect(page.getByText('A 的回复', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: '查看本轮资料' })).toHaveCount(0);
    expect(mock.counts.sends).toBe(4);
  } finally { await mock.close(); }
});

test('分组侧栏不显示汇总数字，未打开会话保留状态，未读查看后清除', async ({ page }) => {
  const mock = await mockApi(page);
  try {
    const c = mock.sessions.get('C')!;
    c.active = { requestId: 'external-c', status: 'responding', phase: 'tool', toolName: 'source.read' };
    mock.sessions.get('D')!.lastResult = { requestId: 'failed-d', status: 'failed' };
    await page.goto('/');
    const group = page.getByRole('region', { name: '另一工作区', exact: true });
    await expect(group.getByRole('button', { name: '会话 C', exact: true }).getByRole('img', { name: '读取资料' })).toBeVisible();
    await expect(page.locator('.conversation-indicator.running')).toHaveCount(1);
    await expect(page.locator('.conversation-indicator.failed')).toHaveCount(1);
    expect(mock.counts.sessionReads).not.toContain('C');
    expect(mock.counts.sessionReads).not.toContain('D');
    const originalOrder = await page.locator('.workspace-groups .session-item').allTextContents();
    await page.getByRole('button', { name: '折叠项目：另一工作区' }).click();
    await expect(group.locator('.group-count')).toHaveCount(0);
    await expect(group.getByRole('button', { name: '会话 C', exact: true })).toBeHidden();
    c.messages.push({ id: 'external-answer', role: 'assistant', requestId: 'external-c', text: '来自后台的 C 回复' });
    mock.finish('C');
    await expect(group.getByLabel('1 个处理中', { exact: true })).toHaveCount(0);
    await expect(group.locator('.group-count')).toHaveCount(0);
    await page.getByRole('button', { name: '展开项目：另一工作区' }).click();
    const cButton = group.getByRole('button', { name: '会话 C', exact: true });
    await expect(cButton.getByRole('img', { name: '有新回复未读' })).toBeVisible();
    await expect(cButton.locator('.session-title')).toHaveText('会话 C');
    await expect(page.getByRole('button', { name: '全部动态', exact: true })).toHaveCount(0);
    await page.reload();
    await expect(cButton.getByRole('img', { name: '有新回复未读' })).toBeVisible();
    await cButton.click();
    await expect(page.getByText('来自后台的 C 回复', { exact: true })).toBeVisible();
    await expect(page.locator('.conversation-indicator.unread')).toHaveCount(0);
    await expect(page.locator('.conversation-indicator.failed')).toHaveCount(1);
    // Restore C before the first overview resolves, reproducing the bootstrap race.
    const readsBeforeReload = mock.counts.sessionReads.filter(id => id === 'C').length;
    mock.faults.holdActivity = true;
    await page.reload();
    await expect.poll(() => mock.counts.sessionReads.filter(id => id === 'C').length).toBeGreaterThan(readsBeforeReload);
    await expect(page.getByRole('main').getByText('会话 C', { exact: true })).toBeVisible();
    await expect.poll(() => Boolean(mock.faults.releaseActivity)).toBe(true);
    mock.faults.releaseActivity!();
    await expect(page.locator('.conversation-indicator.unread')).toHaveCount(0);
    await expect(page.locator('.conversation-indicator.failed')).toHaveCount(1);
    const finalOrder = await page.locator('.workspace-groups .session-item').allTextContents();
    expect(originalOrder.map(text => text.slice(0, 4))).toEqual(finalOrder.map(text => text.slice(0, 4)));
    expect(mock.counts.sends).toBe(0);
    expect(mock.counts.cancels).toEqual([]);
  } finally { await mock.close(); }
});

test('DSH sidebar places one status before aligned titles, shows pending labels and delayed hover details', async ({ page }) => {
  const mock = await mockApi(page);
  try {
    mock.sessions.get('B')!.active = { requestId: 'running-b', status: 'responding', phase: 'generating' };
    const question = mock.sessions.get('C')!;
    question.title = '核实临港仓储区烟情并核对消防水源与周边道路通行条件';
    question.active = { requestId: 'question-c', status: 'responding', phase: 'waiting_answer' };
    mock.sessions.get('D')!.active = { requestId: 'approval-d', status: 'responding', phase: 'waiting_confirmation' };
    await page.goto('/');
    const idle = page.getByRole('button', { name: '会话 A', exact: true });
    const running = page.getByRole('button', { name: '会话 B', exact: true });
    const waiting = page.getByRole('button', { name: question.title, exact: true });
    const approval = page.getByRole('button', { name: '会话 D', exact: true });
    await expect(idle).toHaveAttribute('aria-current', 'page');
    await expect(page.locator('.group-count')).toHaveCount(0);
    await expect(idle.locator('.session-status-slot')).toBeVisible();
    await expect(idle.locator('.conversation-indicator')).toHaveCount(0);
    await expect(running.getByRole('img', { name: '生成回复' })).toBeVisible();
    await expect(waiting.getByRole('img', { name: '待回答' })).toBeVisible();
    await expect(waiting.locator('.session-pending-label')).toHaveText('待回答');
    await expect(approval.locator('.session-pending-label')).toHaveText('待确认');
    await expect(waiting.locator('.conversation-indicator > span')).toHaveCSS('width', '6px');
    await expect(waiting.locator('.conversation-indicator > span')).toHaveCSS('box-shadow', 'none');
    await expect(waiting.locator('time')).toHaveCount(0);
    await expect(waiting.locator('.conversation-indicator.running')).toHaveCount(0);
    await expect(idle.locator('time')).toHaveAttribute('datetime', mock.sessions.get('A')!.updatedAt);
    const positions = await Promise.all([idle, running, waiting, approval].map(row => row.locator('.session-title').boundingBox()));
    expect(new Set(positions.map(box => box!.x)).size).toBe(1);
    const statusBox = (await running.locator('.session-status-slot').boundingBox())!;
    expect(statusBox.x + statusBox.width).toBeLessThan(positions[1]!.x);
    for (const row of [running, waiting]) {
      const title = (await row.locator('.session-title').boundingBox())!;
      const marker = (await row.locator('.conversation-indicator > span, .conversation-indicator > svg').boundingBox())!;
      expect(Math.abs(marker.y + marker.height / 2 - title.y - title.height / 2)).toBeLessThanOrEqual(1);
    }

    await running.hover();
    await page.waitForTimeout(200); // The first card must not flash on incidental pointer movement.
    await expect(page.getByRole('tooltip')).toHaveCount(0);
    const tooltip = page.getByRole('tooltip');
    await expect(tooltip).toContainText('生成回复');
    await expect(tooltip).toContainText('默认工作区');
    await expect(tooltip).toContainText('更新于');
    expect(await tooltip.evaluate(node => node.parentElement === document.body)).toBe(true);
    await tooltip.hover();
    await page.waitForTimeout(200);
    await expect(tooltip).toBeVisible();
    await waiting.hover();
    await expect(tooltip).toContainText(question.title, { timeout: 700 });
    await expect(tooltip).toContainText('待回答');
    await expect(tooltip).toBeInViewport({ ratio: 1 });
    await expect(idle).toHaveAttribute('aria-current', 'page');
    await page.screenshot({ path: test.info().outputPath('sidebar-dsh-status-hover.png') });
    await page.mouse.move(900, 700);
    await expect(tooltip).toHaveCount(0);

    const completed = mock.sessions.get('D')!;
    completed.active = null;
    completed.lastResult = { requestId: 'unread-d', status: 'succeeded' };
    completed.messages = [{ id: 'answer-d', requestId: 'unread-d', role: 'assistant', text: '尚未查看的回复' }];
    await expect(approval.getByRole('img', { name: '有新回复未读' })).toBeVisible();
    await approval.hover();
    await expect(tooltip).toContainText('有新回复未读');
    await expect(idle).toHaveAttribute('aria-current', 'page');
    await expect(approval.getByRole('img', { name: '有新回复未读' })).toBeVisible();

    await page.keyboard.press('Tab');
    await waiting.focus();
    await expect(tooltip).toContainText(question.title);
    await expect(waiting).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(tooltip).toHaveCount(0);
    await expect(waiting).toBeFocused();
    await idle.focus();
    await expect(tooltip).toContainText('空闲');
    await running.focus();
    await expect(tooltip).toContainText('生成回复');
    await page.getByRole('button', { name: '折叠项目：默认工作区', exact: true }).click();
    await expect(tooltip).toHaveCount(0);
    await expect(page.locator('.group-count')).toHaveCount(0);
    expect(mock.counts.sends).toBe(0);
    expect(mock.counts.cancels).toHaveLength(0);
    expect(mock.counts.creates).toBe(0);
  } finally { await mock.close(); }
});

test('DSH sidebar hover stays inside a short desktop viewport and closes on scroll, blur or hidden rows', async ({ page }) => {
  const mock = await mockApi(page);
  try {
    const original = mock.sessions.get('D')!;
    for (let index = 0; index < 12; index++) {
      const id = `extra-${index}`;
      mock.sessions.set(id, { ...original, id, title: `待核对的历史会话 ${index}` });
    }
    const last = { ...original, id: 'last', title: '核对最后一条长标题会话及恢复原因，确保窄桌面窗口也能完整阅读', recoveryWarning: '执行环境尚未恢复，请稍后检查。' };
    mock.sessions.set(last.id, last);
    await page.setViewportSize({ width: 960, height: 600 });
    await page.goto('/');
    const row = page.getByRole('button', { name: last.title, exact: true });
    await row.hover();
    const tooltip = page.getByRole('tooltip');
    await expect(tooltip).toContainText(last.recoveryWarning);
    await expect(tooltip).toBeInViewport({ ratio: 1 });
    const box = (await tooltip.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(8);
    expect(box.y).toBeGreaterThanOrEqual(8);
    expect(box.x + box.width).toBeLessThanOrEqual(952);
    expect(box.y + box.height).toBeLessThanOrEqual(592);
    await page.screenshot({ path: test.info().outputPath('sidebar-dsh-narrow-hover.png') });
    await page.evaluate(() => window.dispatchEvent(new Event('blur')));
    await expect(tooltip).toHaveCount(0);

    await page.mouse.move(850, 300);
    await row.scrollIntoViewIfNeeded();
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await row.hover();
    await expect(tooltip).toBeVisible();
    await page.getByRole('navigation', { name: '会话列表' }).evaluate(node => { node.scrollTop -= 50; });
    await expect(tooltip).toHaveCount(0);

    await page.mouse.move(850, 300);
    await row.scrollIntoViewIfNeeded();
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await row.hover();
    await expect(tooltip).toBeVisible();
    // A state-driven collapse has no pointerdown to dismiss the card; its hidden anchor must close it.
    await page.getByRole('button', { name: '折叠侧边栏', exact: true }).evaluate(button => button.dispatchEvent(new MouseEvent('click', { bubbles: true })));
    await expect(row).toBeHidden();
    await expect(tooltip).toHaveCount(0);
    expect(mock.counts.sends).toBe(0);
    expect(mock.counts.creates).toBe(0);
  } finally { await mock.close(); }
});

test('旧动态请求不覆盖新流状态，更新失败保留状态并可恢复', async ({ page }) => {
  const mock = await mockApi(page);
  try {
    await page.goto('/');
    const input = page.getByRole('textbox', { name: '发送消息' });
    await expect(input).toBeEnabled();
    mock.faults.holdActivity = true;
    await expect.poll(() => Boolean(mock.faults.releaseActivity)).toBe(true);
    await input.fill('慢速回复'); await input.press('Enter');
    await expect(page.getByText('A 的回复', { exact: true })).toBeVisible();
    mock.faults.releaseActivity!();
    await expect(page.locator('.conversation-indicator.running')).toHaveCount(1);
    mock.faults.activity = true;
    await expect(page.getByRole('status', { name: '数据更新状态' })).toBeVisible();
    await expect(page.locator('.conversation-indicator.running')).toHaveCount(1);
    await input.fill('保留草稿');
    mock.faults.activity = false;
    await expect(page.getByRole('status', { name: '数据更新状态' })).toHaveCount(0);
    mock.finish('A');
    await expect(page.getByRole('button', { name: '停止回复' })).toHaveCount(0);
    await expect(input).toHaveValue('保留草稿');
    expect(mock.counts.sends).toBe(1);
  } finally { await mock.close(); }
});

test('切换会话保留阅读位置，阅读旧内容不误标新回复已读', async ({ page }) => {
  const mock = await mockApi(page);
  try {
    const a = mock.sessions.get('A')!;
    a.messages = Array.from({ length: 30 }, (_, index) => ({ id: `history-${index}`, role: 'assistant' as const, text: `历史段落 ${index}\n\n${'需要继续阅读的内容。'.repeat(12)}` }));
    await page.goto('/');
    const conversation = page.getByLabel('对话内容', { exact: true });
    await expect(page.getByText(/^历史段落 0/)).toBeVisible();
    await conversation.evaluate(element => { element.scrollTop = 120; element.dispatchEvent(new Event('scroll')); });
    await page.getByRole('textbox', { name: '发送消息' }).fill('A 阅读草稿');
    await page.getByRole('button', { name: '会话 C', exact: true }).click();
    await page.getByRole('button', { name: '会话 A', exact: true }).click();
    await expect.poll(() => conversation.evaluate(element => element.scrollTop)).toBeCloseTo(120, 0);
    await page.getByRole('button', { name: '会话 B', exact: true }).click();
    await page.getByRole('button', { name: '会话 A', exact: true }).click();
    await expect.poll(() => conversation.evaluate(element => element.scrollTop)).toBeCloseTo(120, 0);
    await expect(page.getByRole('textbox', { name: '发送消息' })).toHaveValue('A 阅读草稿');
    a.messages.push({ id: 'new-answer', role: 'assistant', requestId: 'new-a', text: '新的最后一条回复' });
    a.lastResult = { requestId: 'new-a', status: 'succeeded' }; a.updatedAt = new Date().toISOString();
    await expect(page.locator('.conversation-indicator.unread')).toHaveCount(1);
    await expect.poll(() => conversation.evaluate(element => element.scrollTop)).toBeCloseTo(120, 0);
    await expect(page.getByText('新的最后一条回复', { exact: true })).toHaveCount(1);
    await conversation.evaluate(element => { element.scrollTop = element.scrollHeight; element.dispatchEvent(new Event('scroll')); });
    await expect(page.locator('.conversation-indicator.unread')).toHaveCount(0);
    expect(mock.counts.sends).toBe(0);
  } finally { await mock.close(); }
});

test('窄屏可从侧栏进入其他工作区，会话列表折叠可用且页面不溢出', async ({ page }) => {
  const mock = await mockApi(page);
  try {
    mock.sessions.get('C')!.active = { requestId: 'background', status: 'responding', phase: 'generating' };
    await page.setViewportSize({ width: 375, height: 812 });
    await page.goto('/');
    await page.getByRole('button', { name: '打开会话列表' }).click();
    await expect(page.getByRole('button', { name: '会话 C', exact: true }).getByRole('img', { name: '生成回复' })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
    await page.getByRole('button', { name: '会话 C', exact: true }).click();
    await expect(page.locator('.workspace-name')).toHaveText('另一工作区');
    await expect(page.getByRole('button', { name: '停止回复' })).toBeVisible();
    await page.getByRole('button', { name: '打开会话列表' }).click();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('button', { name: '打开会话列表' })).toBeFocused();
    expect(mock.counts.sends).toBe(0);
  } finally { await mock.close(); }
});

test('动态先发现新工作区，创建响应随后返回时只保留一个分组', async ({ page }) => {
  const mock = await mockApi(page);
  try {
    await page.goto('/');
    await page.locator('.catalog-heading').hover();
    await page.getByRole('button', { name: '新建项目', exact: true }).click();
    await page.getByLabel('项目名称').fill('并发创建区');
    mock.faults.holdWorkspaceCreate = true;
    await page.getByRole('button', { name: '创建项目', exact: true }).click();
    await expect.poll(() => Boolean(mock.faults.releaseWorkspaceCreate)).toBe(true);
    await expect(page.locator('.workspace-group[aria-label="并发创建区"]')).toHaveCount(1);
    mock.faults.releaseWorkspaceCreate!();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page.locator('.workspace-name')).toHaveText('并发创建区');
    await expect(page.locator('.workspace-group[aria-label="并发创建区"]')).toHaveCount(1);
    await expect(page.locator('.workspace-group')).toHaveCount(3);
    expect(mock.counts.workspaces).toBe(1);
    expect(mock.counts.sends).toBe(0);
  } finally { await mock.close(); }
});

test('刷新后摘要先于正文到达，停止按钮等待同一请求的正文快照就绪', async ({ page }) => {
  const mock = await mockApi(page);
  try {
    const a = mock.sessions.get('A')!;
    a.active = { requestId: 'background-active', status: 'responding', phase: 'generating' };
    mock.faults.holdSessionRead = true;
    await page.goto('/');
    await expect.poll(() => Boolean(mock.faults.releaseSessionRead)).toBe(true);
    await expect(page.locator('.conversation-indicator.running')).toHaveCount(1);
    await expect(page.getByRole('button', { name: '停止回复', exact: true })).toBeDisabled();
    await expect(page.getByRole('status', { name: '正在读取会话…', exact: true })).toBeVisible();
    mock.faults.holdSessionRead = false; mock.faults.releaseSessionRead!();
    await expect(page.getByRole('button', { name: '停止回复', exact: true })).toBeEnabled();
    await page.getByRole('button', { name: '停止回复', exact: true }).click();
    await expect.poll(() => mock.counts.cancels).toEqual(['background-active']);
    mock.finish('A', 'cancelled');
    await page.getByRole('textbox', { name: '发送消息' }).fill('可以继续');
    await expect(page.getByRole('button', { name: '发送消息', exact: true })).toBeEnabled();
    expect(mock.counts.sends).toBe(0);
  } finally { await mock.close(); }
});

test('新建对话页内选空间，离开不创建，项目加号同页且首次发送不抢回后续导航', async ({ page }) => {
  const mock = await mockApi(page);
  try {
    await page.goto('/');
    const input = page.getByRole('textbox', { name: '发送消息' });
    await page.getByRole('button', { name: '新建对话', exact: true }).click();
    await expect(page.getByLabel('对话保存位置')).toHaveText('默认工作区');
    await expect(page.getByRole('dialog')).toHaveCount(0); expect(mock.counts.creates).toBe(0);
    await page.getByRole('button', { name: '会话 A', exact: true }).click();
    expect(mock.counts.creates).toBe(0);
    await page.getByRole('button', { name: '新建对话', exact: true }).click();
    await page.getByLabel('对话保存位置').click(); await page.getByRole('menuitemradio', { name: '另一工作区', exact: true }).click();
    await expect(page.locator('.workspace-header .workspace-name')).toHaveText('另一工作区');
    expect(mock.counts.creates).toBe(0);
    await input.fill('另一空间首次发送'); await input.press('Enter');
    await expect(page.getByText('new-1 的回复', { exact: true })).toBeVisible();
    expect(mock.sessions.get('new-1')?.workspaceId).toBe('w2');
    await page.getByRole('button', { name: '折叠项目：默认工作区' }).click();
    const first = page.getByRole('button', { name: '在项目 默认工作区 中新建对话', exact: true });
    await first.locator('..').hover(); await first.click();
    await expect(page.getByLabel('对话保存位置')).toHaveText('默认工作区');
    expect(mock.counts.creates).toBe(1);
    await input.fill('保留在默认项目的草稿');
    mock.faults.holdCreate = true;
    const second = page.getByRole('button', { name: '在项目 另一工作区 中新建对话', exact: true });
    await second.locator('..').hover(); await second.click();
    await input.fill('延迟创建时的提交'); await input.press('Enter');
    await expect.poll(() => Boolean(mock.faults.releaseCreate)).toBe(true);
    await page.getByRole('button', { name: '会话 D', exact: true }).click();
    await input.fill('D 的独立草稿'); mock.faults.releaseCreate!();
    await expect.poll(() => mock.counts.sends).toBe(2);
    await expect(page.locator('.header-title')).toHaveText('会话 D');
    await expect(input).toHaveValue('D 的独立草稿');
    expect(mock.sessions.get('new-2')?.workspaceId).toBe('w2');
    expect(mock.counts.creates).toBe(2);
    await page.getByRole('button', { name: '进入项目：默认工作区', exact: true }).click();
    await expect(input).toHaveValue('保留在默认项目的草稿');
  } finally { await mock.close(); }
});

async function openDefaultModelSettings(page: Page) {
  await page.getByRole('list', { name: '平台列表', exact: true }).getByRole('button', { name: /含系统默认/ }).click();
  await page.getByRole('listitem').filter({ has: page.getByText('系统默认', { exact: true }) })
    .getByRole('button', { name: /^编辑模型 / }).click();
}

test('模型设置只修改所属平台和模型，保存后更新对话模型列表', async ({ page }) => {
  const mock = await mockApi(page);
  try {
    await page.goto('/');
    const trigger = page.getByRole('button', { name: '设置', exact: true });
    await trigger.click();
    await openDefaultModelSettings(page);
    const modal = page.getByRole('dialog', { name: '设置', exact: true });
    await expect(page.getByLabel('模型 ID')).toHaveValue('deepseek-flash');
    await expect(modal.getByLabel('API Key', { exact: true })).toHaveCount(0);
    await page.getByLabel('模型 ID').fill('deepseek-test');
    await page.getByRole('button', { name: '保存配置', exact: true }).click();
    await expect(modal.getByText('已保存，下次发送消息时使用新配置。')).toBeVisible();
    expect(mock.modelWrites).toHaveLength(1);
    expect(mock.modelWrites[0].platformId).toBe('default');
    expect(mock.modelWrites[0].apiKey).toBeUndefined();
    await page.keyboard.press('Escape');
    await expect(trigger).toBeFocused();
    await expect(page.getByRole('button', { name: '选择模型', exact: true })).toContainText('deepseek-test');
    await trigger.click();
    await openDefaultModelSettings(page);
    await expect(page.getByLabel('模型 ID')).toHaveValue('deepseek-test');
  } finally { await mock.close(); }
});

test('模型配置读取可重试，冲突和失败保留填写内容并要求读取后手动保存', async ({ page }) => {
  const mock = await mockApi(page);
  try {
    mock.modelFaults.read = true;
    await page.goto('/');
    await page.getByRole('button', { name: '设置', exact: true }).click();
    await openDefaultModelSettings(page);
    const modal = page.getByRole('dialog', { name: '设置', exact: true });
    await expect(modal.getByRole('alert')).toContainText('暂时无法读取模型配置');
    mock.modelFaults.read = false;
    await modal.getByRole('button', { name: '重试', exact: true }).click();
    await page.getByLabel('模型 ID').fill('my-draft-model');
    mock.modelFaults.conflict = true;
    await modal.getByRole('button', { name: '保存配置', exact: true }).click();
    await expect(modal.getByRole('alert')).toContainText('你填写的内容仍保留');
    await expect(page.getByLabel('模型 ID')).toHaveValue('my-draft-model');
    await expect(modal.getByRole('button', { name: '按最新版本保存', exact: true })).toBeDisabled();
    await modal.getByRole('button', { name: '查看最新配置', exact: true }).click();
    await expect(modal.getByLabel('最新模型配置')).toContainText('deepseek-flash');
    await expect(page.getByLabel('模型 ID')).toHaveValue('my-draft-model');
    expect(mock.modelWrites).toHaveLength(1);
    mock.modelFaults.conflict = false;
    mock.modelFaults.busy = true;
    await modal.getByRole('button', { name: '按最新版本保存', exact: true }).click();
    await expect(modal.getByRole('alert')).toContainText('仍有会话正在回复');
    await expect(page.getByLabel('模型 ID')).toHaveValue('my-draft-model');
    mock.modelFaults.busy = false;
    mock.modelFaults.write = true;
    await modal.getByRole('button', { name: '按最新版本保存', exact: true }).click();
    await expect(modal.getByRole('alert')).toContainText('模型配置保存失败');
    await expect(modal.getByRole('button', { name: '按最新版本保存', exact: true })).toBeDisabled();
    expect(mock.modelWrites).toHaveLength(3);
    mock.modelFaults.write = false;
    await modal.getByRole('button', { name: '查看最新配置', exact: true }).click();
    await modal.getByRole('button', { name: '按最新版本保存', exact: true }).click();
    await expect(modal.getByText('已保存，下次发送消息时使用新配置。')).toBeVisible();
    expect(mock.modelWrites).toHaveLength(4);
    expect(mock.modelWrites.at(-1)?.model).toBe('my-draft-model');
  } finally { await mock.close(); }
});

test('跨项目创建失败可见，切换会话保护后续选择，手机新建聚焦输入且设置遮挡不误读', async ({ page }) => {
  const mock = await mockApi(page);
  try {
    await page.goto('/');
    mock.faults.create = true;
    await page.locator('.workspace-group-heading').filter({ has: page.getByRole('button', { name: '在项目 另一工作区 中新建对话' }) }).hover(); await page.getByRole('button', { name: '在项目 另一工作区 中新建对话' }).click();
    await page.getByRole('textbox', { name: '发送消息' }).fill('首次发送失败'); await page.getByRole('textbox', { name: '发送消息' }).press('Enter');
    await expect(page.getByRole('alert')).toContainText('会话创建失败');
    await expect(page.locator('.workspace-header .workspace-name')).toHaveText('另一工作区');
    mock.faults.create = false;
    mock.faults.holdCreate = true;
    await page.locator('.workspace-group-heading').filter({ has: page.getByRole('button', { name: '在项目 另一工作区 中新建对话' }) }).hover(); await page.getByRole('button', { name: '在项目 另一工作区 中新建对话' }).click();
    await page.getByRole('textbox', { name: '发送消息' }).press('Enter');
    await expect.poll(() => Boolean(mock.faults.releaseCreate)).toBe(true);
    await page.getByRole('button', { name: '会话 B', exact: true }).click();
    mock.faults.releaseCreate!();
    await expect(page.getByRole('button', { name: '在项目 另一工作区 中新建对话' })).toBeEnabled();
    expect(await page.evaluate(() => sessionStorage.getItem('berserk.workspace'))).toBe('w1');
    await expect(page.getByRole('button', { name: '会话 B', exact: true })).toHaveAttribute('aria-current', 'page');
    await page.getByRole('button', { name: '会话 A', exact: true }).click();
    await page.setViewportSize({ width: 375, height: 812 });
    await page.getByRole('button', { name: '打开会话列表' }).click();
    await page.getByRole('button', { name: '新建对话', exact: true }).click();
    const input = page.getByRole('textbox', { name: '发送消息' });
    await expect(input).toBeFocused();
    await input.fill('慢速回复'); await input.press('Enter');
    await expect(page.getByText('new-2 的回复', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: '打开会话列表' }).click();
    await page.getByRole('button', { name: '设置', exact: true }).click();
    await expect(page.getByRole('heading', { name: '平台列表', exact: true })).toBeVisible();
    mock.finish('new-2');
    // Wait for the browser's terminal state, not merely an unread value that was already absent.
    await expect(page.locator('.composer-stop')).toHaveCount(0);
    await expect(page.getByRole('dialog', { name: '设置', exact: true })).toBeVisible();
    expect(await page.evaluate(() => JSON.parse(sessionStorage.getItem('berserk.read-results') || '{}')['new-2'])).toBeUndefined();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog', { name: '设置', exact: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: '设置', exact: true })).toBeFocused();
    await page.locator('.sidebar-brand').getByRole('button', { name: '关闭会话列表' }).click();
    // Reading requires a visible foreground document; element focus alone is insufficient.
    await page.bringToFront();
    await expect.poll(() => page.evaluate(() => document.hasFocus() && document.visibilityState === 'visible')).toBe(true);
    await expect.poll(async () => page.evaluate(() => JSON.parse(sessionStorage.getItem('berserk.read-results') || '{}')['new-2'])).toBe('request-2');
    expect(mock.counts.creates).toBe(2);
  } finally { await mock.close(); }
});

test('未知模型参数阻止发送并保留历史草稿，补填后不自动重发', async ({ page }) => {
  const mock = await mockApi(page);
  try {
    mock.setModel({ model: 'private-model', contextWindow: null, maxOutputTokens: null, compactionReserveTokens: null, compactionKeepRecentTokens: null, contextSource: 'unknown', outputSource: 'unknown', contextReady: false });
    mock.sessions.get('A')!.messages.push({ id: 'old', role: 'assistant', text: '仍能查看的原始历史' });
    await page.goto('/');
    const input = page.getByRole('textbox', { name: '发送消息' });
    await input.fill('等待模型配置的草稿'); await input.press('Enter');
    await expect(page.getByRole('button', { name: '发送消息', exact: true })).toBeDisabled();
    await expect(page.getByText('仍能查看的原始历史')).toBeVisible();
    await expect(input).toHaveValue('等待模型配置的草稿');
    expect(mock.counts.sends).toBe(0);
    await page.getByRole('button', { name: '设置', exact: true }).click();
    await openDefaultModelSettings(page);
    await expect(page.getByLabel('上下文容量（token）')).toBeEmpty();
    await page.getByLabel('上下文容量（token）').fill('32768');
    await page.getByLabel('最大输出能力（token）').fill('8192');
    await page.getByRole('button', { name: '保存配置', exact: true }).click();
    await expect(page.getByText('已保存，下次发送消息时使用新配置。')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(input).toHaveValue('等待模型配置的草稿');
    await expect(page.getByRole('button', { name: '发送消息', exact: true })).toBeEnabled();
    expect(mock.counts.sends).toBe(0);
    expect(mock.modelWrites[0]).toMatchObject({ contextWindow: 32768, maxOutputTokens: 8192 });
    await input.press('Enter');
    await expect.poll(() => mock.counts.sends).toBe(1);
  } finally { await mock.close(); }
});

test('容量参数来源、模型切换清空与冲突草稿保护，375px高级设置可用', async ({ page }) => {
  const mock = await mockApi(page);
  try {
    await page.setViewportSize({ width: 375, height: 812 });
    await page.goto('/');
    await page.getByRole('button', { name: '打开会话列表' }).click();
    await page.getByRole('button', { name: '设置', exact: true }).click();
    await openDefaultModelSettings(page);
    const modal = page.getByRole('dialog', { name: '设置', exact: true });
    await expect(page.getByLabel('上下文容量（token）')).toHaveValue('1000000');
    await expect(page.getByLabel('最大输出能力（token）')).toHaveValue('393216');
    await expect(modal.getByText(/来源：已核对的模型规格/).first()).toBeVisible();
    await page.getByLabel('模型 ID').fill('private-model');
    await expect(page.getByLabel('上下文容量（token）')).toBeEmpty();
    await expect(page.getByLabel('最大输出能力（token）')).toBeEmpty();
    await page.getByLabel('上下文容量（token）').fill('32768');
    await page.getByLabel('最大输出能力（token）').fill('8192');
    await modal.getByText('高级压缩参数', { exact: true }).click();
    await page.getByLabel('压缩预留量（token）').fill('8192');
    await page.getByLabel('近期原文保留量（token）').fill('8192');
    await expect(modal.getByRole('button', { name: '关闭面板' })).toBeVisible();
    await page.screenshot({ path: '/tmp/berserk-compaction-settings-mobile.png' });
    mock.modelFaults.conflict = true;
    await page.getByRole('button', { name: '保存配置', exact: true }).click();
    await expect(modal.getByRole('alert')).toContainText('你填写的内容仍保留');
    await modal.getByRole('button', { name: '查看最新配置' }).click();
    await expect(modal.getByLabel('最新模型配置')).toContainText('1000000');
    await expect(page.getByLabel('上下文容量（token）')).toHaveValue('32768');
    await expect(page.getByLabel('近期原文保留量（token）')).toHaveValue('8192');
    expect(mock.modelWrites).toHaveLength(1);
    expect(await modal.evaluate(element => element.scrollWidth > element.clientWidth)).toBe(false);
    mock.modelFaults.conflict = false;
    await page.getByRole('button', { name: '按最新版本保存' }).click();
    await expect(page.getByText('已保存，下次发送消息时使用新配置。')).toBeVisible();
    expect(mock.modelWrites.at(-1)).toMatchObject({ contextWindow: 32768, maxOutputTokens: 8192, compactionReserveTokens: 8192, compactionKeepRecentTokens: 8192 });
  } finally { await mock.close(); }
});

test('压缩状态跨项目可见，摘要完成不终结请求或产生未读，停止优先且忽略迟到事件', async ({ page }) => {
  const mock = await mockApi(page);
  try {
    await page.goto('/');
    const input = page.getByRole('textbox', { name: '发送消息' });
    await input.fill('慢速回复'); await input.press('Enter');
    await expect(page.getByText('A 的回复', { exact: true })).toBeVisible();
    const session = mock.sessions.get('A')!;
    const requestId = session.active!.requestId;
    session.active!.phase = 'compacting';
    mock.event('A', { type: 'context.compaction_started', sessionId: 'A', requestId, reason: 'threshold' });
    await expect(page.locator('.thinking')).toContainText('正在压缩上下文');
    await input.fill('A 的下一轮草稿');
    await expect(page.getByRole('button', { name: '会话 A', exact: true }).getByRole('img', { name: '正在压缩上下文' })).toBeVisible();
    await page.getByRole('button', { name: '会话 C', exact: true }).click();
    await input.fill('C 的独立草稿');
    const detail: CompactionDetail = { id: 'compact-A', sessionId: 'A', requestId, createdAt: new Date().toISOString(), reason: 'threshold', tokensBefore: 20000, tokensAfter: 5000, summary: 'A 的摘要', firstKeptEntryId: 'user-retained' };
    mock.compactions.set(detail.id, detail); session.latestCompaction = detail; session.active!.phase = 'generating';
    mock.event('A', { type: 'context.compaction_completed', sessionId: 'A', requestId, compaction: detail });
    await expect(page.getByRole('button', { name: /^会话 A/ }).getByRole('img', { name: '生成回复' })).toBeVisible();
    await expect(page.getByRole('button', { name: /^会话 A/ }).getByLabel('有新回复未读')).toHaveCount(0);
    await expect(input).toHaveValue('C 的独立草稿');
    await page.getByRole('button', { name: /^会话 A/ }).click();
    await expect(input).toHaveValue('A 的下一轮草稿');
    await page.getByRole('button', { name: '停止回复' }).click();
    mock.event('A', { type: 'context.compaction_started', sessionId: 'A', requestId, reason: 'threshold' });
    await expect(page.getByRole('button', { name: '正在停止', exact: true })).toBeDisabled();
    mock.finish('A', 'cancelled');
    await expect(page.getByRole('button', { name: '发送消息', exact: true })).toBeEnabled();
    await expect(page.getByText('终态之后的迟到内容不得展示')).toHaveCount(0);
    expect(mock.counts.cancels).toEqual([requestId]); expect(mock.counts.sends).toBe(1);
  } finally { await mock.close(); }
});

test('历史摘要详情只读且不替换原文，摘要属于历史请求并可在窄屏查看', async ({ page }) => {
  const mock = await mockApi(page);
  try {
    const session = mock.sessions.get('A')!;
    const detail: CompactionDetail = { id: 'compact-old-A', sessionId: 'A', requestId: 'old-request', createdAt: '2026-09-17T10:00:00Z', reason: 'overflow', tokensBefore: 24000, tokensAfter: 4100, summary: '保留最新目标与尚未完成的事项。' + '长摘要内容'.repeat(50), firstKeptEntryId: 'original-entry-81', model: 'deepseek-flash', usage: { input: 18000, output: 3000, cacheRead: 0, cacheWrite: 0, totalTokens: 21000 } };
    mock.compactions.set(detail.id, detail); session.latestCompaction = detail;
    session.messages = [{ id: 'old-u', role: 'user', requestId: 'old-request', text: '完整原始问题仍在' }, { id: 'old-a', role: 'assistant', requestId: 'old-request', text: '完整原始答复仍在' }, { id: 'new-a', role: 'assistant', requestId: 'new-request', text: '后续请求答复' }];
    session.lastResult = { requestId: 'new-request', status: 'succeeded' };
    await page.goto('/');
    await expect(page.getByText('完整原始问题仍在')).toBeVisible();
    await expect(page.getByRole('button', { name: '查看本轮资料' })).toHaveCount(0);
    await page.getByRole('button', { name: '查看最近压缩摘要' }).click();
    await expect(page.getByLabel('压缩摘要正文（只读）')).toHaveText(detail.summary);
    await expect(page.getByText('original-entry-81', { exact: true })).toBeVisible();
    await expect(page.getByText('上下文超限恢复', { exact: true })).toBeVisible();
    await expect(page.getByText('21,000 token', { exact: true })).toBeVisible();
    await page.setViewportSize({ width: 375, height: 812 });
    const panel = page.getByRole('dialog');
    expect(await panel.evaluate(element => element.scrollWidth > element.clientWidth)).toBe(false);
    expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
    await page.keyboard.press('Escape');
    await expect(page.getByText('完整原始答复仍在')).toBeVisible();
    await page.getByRole('button', { name: '查看最近压缩摘要' }).click();
    await expect(page.getByLabel('压缩摘要正文（只读）')).toHaveText(detail.summary);
    await page.screenshot({ path: '/tmp/berserk-compaction-detail-mobile.png' });
    expect(mock.counts.compactionReads).toEqual(['A:compact-old-A', 'A:compact-old-A']);
    expect(mock.counts.sends).toBe(0); expect(mock.counts.puts).toHaveLength(0); expect(mock.modelWrites).toHaveLength(0);
  } finally { await mock.close(); }
});


test('刷新压缩中的会话只查询状态，最终失败可见且保留下一轮草稿', async ({ page }) => {
  const mock = await mockApi(page);
  try {
    const session = mock.sessions.get('A')!;
    session.active = { requestId: 'existing-compaction', status: 'responding', phase: 'compacting' };
    session.messages = [{ id: 'existing-user', role: 'user', requestId: 'existing-compaction', text: '继续处理原任务' }];
    await page.goto('/');
    await expect(page.locator('.thinking')).toContainText('正在压缩上下文');
    const input = page.getByRole('textbox', { name: '发送消息' });
    await input.fill('下一轮补充信息');
    await page.reload();
    await expect(page.locator('.thinking')).toContainText('正在压缩上下文');
    await expect(input).toHaveValue('下一轮补充信息');
    expect(mock.counts.sends).toBe(0);
    session.active = null;
    session.lastResult = { requestId: 'existing-compaction', status: 'failed', message: '上下文压缩失败：摘要未完整生成，请调整后重试。' };
    await expect(page.getByRole('alert')).toContainText('上下文压缩失败');
    await expect(input).toHaveValue('下一轮补充信息');
    await expect(page.getByRole('button', { name: '发送消息', exact: true })).toBeEnabled();
    await expect(page.getByRole('button', { name: /^会话 A/ }).getByLabel('有新回复未读')).toHaveCount(0);
    expect(mock.counts.sends).toBe(0);
  } finally { await mock.close(); }
});


function childTask(requestId: string, id: string, role = 'analyst'): SubagentSummary {
  return { subagentId: id, parentRequestId: requestId, toolCallId: `call-${id}`, role, description: `${role} 的实际职责`, task: `处理 ${id} 的指定材料`, status: 'running', phase: 'preparing', startedAt: '2026-09-17T10:00:00Z' };
}

test('子任务按实际角色在所属请求内显示，结果替代工具正文且可键盘展开', async ({ page }) => {
  const mock = await mockApi(page);
  try {
    const old = { ...childTask('old-request', 'old-child'), status: 'succeeded' as const, result: '上一轮的分析结果' };
    const session = mock.sessions.get('A')!;
    session.subagents = [old];
    session.messages = [{ id: 'old-user', requestId: 'old-request', role: 'user', text: '上一轮的问题' }, { id: 'old-native-tool', toolCallId: old.toolCallId, requestId: 'old-request', role: 'tool', toolName: 'subagent', text: '不可展示的旧工具 JSON' }, { id: 'old-answer', requestId: 'old-request', role: 'assistant', text: '上一轮主回复' }];
    await page.goto('/');
    const input = page.getByRole('textbox', { name: '发送消息' });
    await input.fill('慢速回复'); await input.press('Enter');
    await expect(page.getByText('A 的回复', { exact: true })).toBeVisible();
    const requestId = session.active!.requestId;
    const analyst = childTask(requestId, 'analysis-1');
    mock.updateChild('A', { ...analyst, phase: 'tool', toolName: 'source_read' });
    const analysisCard = page.locator('[data-subagent-id="analysis-1"]');
    await expect(analysisCard).toContainText('正在读取资料');
    await expect(analysisCard).not.toHaveAttribute('open');
    await analysisCard.locator('summary').focus(); await page.keyboard.press('Enter');
    await expect(analysisCard).toHaveAttribute('open', '');
    await expect(analysisCard).toContainText(analyst.description);
    await expect(analysisCard).toContainText(analyst.task);
    mock.updateChild('A', { ...analyst, status: 'succeeded', result: '**分析完成**：有两处资料差异。' });
    await expect(analysisCard.locator('strong').filter({ hasText: '分析完成' })).toBeVisible();
    await expect(analysisCard.locator('summary')).toBeFocused();
    const reviewer = childTask(requestId, 'review-2', 'reviewer');
    mock.updateChild('A', reviewer);
    mock.updateChild('A', { ...reviewer, status: 'failed', error: '资料服务暂时不可用，未完成核对。' });
    const reviewCard = page.locator('[data-subagent-id="review-2"]');
    await reviewCard.locator('summary').click();
    await expect(reviewCard).toContainText('reviewer 的实际职责');
    await expect(reviewCard).toContainText('资料服务暂时不可用，未完成核对。');
    await expect(page.locator('.subagent-card')).toHaveCount(3);
    expect(await page.locator('.message-list').evaluate(element => {
      const text = element.textContent || '';
      return text.indexOf('上一轮主回复') < text.indexOf('处理 analysis-1') && text.indexOf('上一轮的问题') < text.indexOf('上一轮主回复');
    })).toBe(true);
    await expect(page.getByText(/不可展示的.*JSON/)).toHaveCount(0);
    await expect(page.getByRole('button', { name: '查看本轮资料' })).toHaveCount(0);
    mock.finish('A');
    await expect(page.getByText('迟到角色', { exact: true })).toHaveCount(0);
    await expect(page.locator('.subagent-card')).toHaveCount(3);
  } finally { await mock.close(); }
});

test('子任务完成不结束父请求或产生蓝点，跨项目草稿独立并拒绝外来子事件', async ({ page }) => {
  const mock = await mockApi(page);
  try {
    await page.goto('/');
    const input = page.getByRole('textbox', { name: '发送消息' });
    await input.fill('慢速回复'); await input.press('Enter');
    await expect(page.getByText('A 的回复', { exact: true })).toBeVisible();
    const requestId = mock.sessions.get('A')!.active!.requestId;
    const child = childTask(requestId, 'live-child', 'reviewer');
    mock.updateChild('A', { ...child, phase: 'compacting' });
    await expect(page.locator('[data-subagent-id="live-child"] > summary')).toContainText('正在压缩上下文');
    mock.event('A', { type: 'subagent.updated', sessionId: 'A', requestId, subagent: childTask('other-request', 'foreign-child', '不属于当前请求') });
    await expect(page.locator('[data-subagent-id="foreign-child"]')).toHaveCount(0);
    await input.fill('A 的后续草稿');
    await expect(page.getByRole('button', { name: '会话 A', exact: true }).getByRole('img', { name: '子任务处理中' })).toBeVisible();
    await page.getByRole('button', { name: '会话 C', exact: true }).click();
    await input.fill('C 的独立草稿');
    mock.updateChild('A', { ...child, status: 'succeeded', result: '检查完成，主 Agent 仍需综合。' });
    await expect(page.getByRole('button', { name: /^会话 A/ }).getByRole('img', { name: '准备资料' })).toBeVisible();
    await expect(page.getByRole('button', { name: /^会话 A/ }).getByLabel('有新回复未读')).toHaveCount(0);
    await expect(page.locator('.subagent-card')).toHaveCount(0);
    await expect(input).toHaveValue('C 的独立草稿');
    await page.getByRole('button', { name: /^会话 A/ }).click();
    await expect(input).toHaveValue('A 的后续草稿');
    await expect(page.getByRole('button', { name: '停止回复' })).toBeEnabled();
    mock.event('A', { type: 'subagent.updated', sessionId: 'A', requestId, subagent: { ...child, status: 'running' } });
    await expect(page.locator('[data-subagent-id="live-child"] > summary')).toContainText('已完成');
    await page.getByRole('button', { name: '会话 C', exact: true }).click();
    mock.finish('A');
    await expect(page.getByRole('button', { name: /^会话 A/ }).getByLabel('有新回复未读')).toHaveCount(1);
    expect(mock.counts.sends).toBe(1);
  } finally { await mock.close(); }
});

test('停止覆盖活动子任务，迟到进度不覆盖停止或父终态', async ({ page }) => {
  const mock = await mockApi(page);
  try {
    await page.goto('/');
    const input = page.getByRole('textbox', { name: '发送消息' });
    await input.fill('慢速回复'); await input.press('Enter');
    await expect(page.getByText('A 的回复', { exact: true })).toBeVisible();
    const requestId = mock.sessions.get('A')!.active!.requestId;
    const child = childTask(requestId, 'stop-child');
    mock.updateChild('A', { ...child, phase: 'retrying' });
    await expect(page.locator('[data-subagent-id="stop-child"] > summary')).toContainText('正在重试');
    await page.getByRole('button', { name: '停止回复' }).click();
    mock.event('A', { type: 'subagent.updated', sessionId: 'A', requestId, subagent: { ...child, phase: 'compacting' } });
    await expect(page.locator('[data-subagent-id="stop-child"] > summary')).toContainText('正在停止');
    await expect(page.getByRole('button', { name: '正在停止', exact: true })).toBeDisabled();
    await input.fill('停止后保留的新草稿'); await input.press('Enter');
    expect(mock.counts.sends).toBe(1);
    mock.updateChild('A', { ...child, status: 'cancelled', error: '用户停止了本次处理。' });
    mock.finish('A', 'cancelled');
    await expect(page.getByRole('button', { name: '发送消息', exact: true })).toBeEnabled();
    const card = page.locator('[data-subagent-id="stop-child"]');
    await card.locator('summary').click();
    await expect(card).toContainText('用户停止了本次处理。');
    await expect(card).toContainText('已取消');
    await expect(page.getByText('迟到角色', { exact: true })).toHaveCount(0);
    await expect(input).toHaveValue('停止后保留的新草稿');
    expect(mock.counts.cancels).toEqual([requestId]);
  } finally { await mock.close(); }
});

test('刷新查询恢复子卡片，手机安全Markdown与中断状态可读且不重发', async ({ page }) => {
  const mock = await mockApi(page);
  try {
    await page.setViewportSize({ width: 375, height: 812 });
    const session = mock.sessions.get('A')!;
    const child = childTask('existing-parent', 'restored-child', 'custom-role');
    session.active = { requestId: child.parentRequestId, status: 'responding', phase: 'subagent' };
    mock.updateChild('A', { ...child, phase: 'tool', toolName: 'skill_read' });
    session.messages.unshift({ id: 'parent-user', requestId: child.parentRequestId, role: 'user', text: '先前已发送的任务' });
    await page.goto('/');
    const input = page.getByRole('textbox', { name: '发送消息' });
    await input.fill('刷新仍保留的草稿');
    await page.reload();
    const card = page.locator('[data-subagent-id="restored-child"]');
    await expect(card).toContainText('正在读取 Skill');
    await expect(input).toHaveValue('刷新仍保留的草稿');
    await card.locator('summary').focus(); await page.keyboard.press('Enter');
    const result = `| 列一 | 很长的列二 | 很长的列三 |
| --- | --- | --- |
| 结果 | 需要横向查看的长字段 | 另一个长字段 |

<script>window.subagentInjected=true</script>
[不安全链接](javascript:alert(1))`;
    mock.updateChild('A', { ...child, status: 'succeeded', result });
    await expect(card).toContainText('已完成');
    await expect(card.getByRole('table')).toBeVisible();
    expect(await page.evaluate(() => 'subagentInjected' in window)).toBe(false);
    await expect(card.locator('a')).not.toHaveAttribute('href', /^javascript:/);
    expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
    await page.screenshot({ path: '/tmp/berserk-subagent-mobile.png' });
    const interrupted = { ...childTask(child.parentRequestId, 'interrupted-child'), status: 'interrupted' as const, error: '上次执行中断，未自动重新委派。' };
    mock.updateChild('A', interrupted);
    session.active = null; session.lastResult = { requestId: child.parentRequestId, status: 'failed', message: '上次执行中断。' };
    await expect(page.locator('[data-subagent-id="interrupted-child"]')).toContainText('执行中断');
    await expect(page.getByRole('alert')).toContainText('上次执行中断。');
    expect(mock.counts.sends).toBe(0); expect(mock.counts.creates).toBe(0);
  } finally { await mock.close(); }
});

test('子事件不抢阅读位置或输入焦点，断线后查询恢复且不重复发送', async ({ page }) => {
  const mock = await mockApi(page);
  try {
    const session = mock.sessions.get('A')!;
    session.messages = [{ id: 'long-old', requestId: 'old-request', role: 'assistant', text: '旧历史正文。\n\n'.repeat(150) }];
    await page.goto('/');
    const input = page.getByRole('textbox', { name: '发送消息' });
    await input.fill('慢速回复'); await input.press('Enter');
    await expect(page.getByText('A 的回复', { exact: true })).toBeVisible();
    const child = childTask(session.active!.requestId, 'reconnect-child');
    mock.updateChild('A', child);
    await expect(page.locator('[data-subagent-id="reconnect-child"]')).toHaveCount(1);
    await input.fill('断线也不丢失的下一轮草稿');
    const conversation = page.getByLabel('对话内容', { exact: true });
    await conversation.evaluate(element => { element.scrollTop = 0; element.dispatchEvent(new Event('scroll')); });
    mock.updateChild('A', { ...child, phase: 'tool', toolName: 'source_read' });
    await expect(page.locator('[data-subagent-id="reconnect-child"] > summary')).toContainText('正在读取资料');
    await expect(input).toBeFocused();
    expect(await conversation.evaluate(element => element.scrollTop)).toBeLessThan(5);
    const beforeReads = mock.counts.sessionReads.length;
    mock.disconnect('A');
    const reconnect = page.getByText('连接已断开，正在查询会话状态；消息不会重复发送。', { exact: true });
    await expect(reconnect).toBeVisible();
    await expect.poll(() => mock.counts.sessionReads.length).toBeGreaterThan(beforeReads);
    const priorResult: SessionSnapshot = {
      ...session,
      active: null,
      lastResult: { requestId: 'old-request', status: 'succeeded' },
      messages: [...session.messages, { id: 'prior-result', requestId: 'old-request', role: 'assistant', text: '前一轮的终态快照' }],
    };
    await page.route('**/api/sessions/A', route => route.fulfill({ json: priorResult }), { times: 1 });
    await expect(page.getByText('前一轮的终态快照', { exact: true })).toBeVisible();
    await expect(reconnect).toBeVisible();
    await expect(page.locator('[data-subagent-id="reconnect-child"]')).toHaveCount(1);
    mock.updateChild('A', { ...child, status: 'succeeded', result: '断线后由查询获取的结果。' });
    mock.finish('A');
    await expect(page.locator('[data-subagent-id="reconnect-child"] > summary')).toContainText('已完成');
    await expect(page.locator('.composer-stop')).toHaveCount(0);
    await expect(reconnect).toHaveCount(0);
    expect(await conversation.evaluate(element => element.scrollTop)).toBeLessThan(5);
    await expect(input).toHaveValue('断线也不丢失的下一轮草稿');
    await expect(page.getByRole('button', { name: /^会话 A/ }).getByLabel('有新回复未读')).toHaveCount(1);
    expect(mock.counts.sends).toBe(1);
  } finally { await mock.close(); }
});


test('启动工作区归属读取完成前保护输入，随后文字归入初始会话且可发送', async ({ page }) => {
  const mock = await mockApi(page);
  mock.faults.holdActivity = true;
  try {
    await page.goto('/');
    const input = page.getByRole('textbox', { name: '发送消息' });
    await expect(input).toBeDisabled();
    await expect(page.getByRole('button', { name: '添加文件或能力' })).toBeDisabled();
    await expect.poll(() => Boolean(mock.faults.releaseActivity)).toBe(true);
    mock.faults.releaseActivity!(); mock.faults.releaseActivity = undefined;
    await expect(input).toBeEditable();
    await input.fill('生成表格');
    await page.getByRole('button', { name: '会话 B', exact: true }).click();
    await expect(input).toHaveValue('');
    await page.getByRole('button', { name: '会话 A', exact: true }).click();
    await expect(input).toHaveValue('生成表格');
    await page.getByRole('button', { name: '发送消息', exact: true }).click();
    await expect(page.getByRole('table')).toBeVisible();
    expect(mock.counts.sends).toBe(1);
  } finally { mock.faults.releaseActivity?.(); await mock.close(); }
});

function presentationSession(session: SessionSnapshot) {
  session.active = { requestId: 'presentation', status: 'responding', phase: 'tool' };
  session.messages = [
    { id: 'presentation-user', requestId: 'presentation', role: 'user', text: '分析资料并提供结果。' },
    { id: 'presentation-note', requestId: 'presentation', role: 'assistant', text: '先核对资料中的依据。' },
    { id: 'presentation-read', requestId: 'presentation', role: 'tool', toolName: 'read', toolCallId: 'read-call', text: '资料原文完整保留。' },
  ];
}
function completePresentation(session: SessionSnapshot) {
  session.active = null;
  session.lastResult = { requestId: 'presentation', status: 'succeeded' };
  session.turns = [{ requestId: 'presentation', status: 'succeeded', finalMessageId: 'presentation-final' }];
  session.messages.push({ id: 'presentation-final', requestId: 'presentation', role: 'assistant', text: '核对完毕，最终建议如下。' });
  session.updatedAt = new Date().toISOString();
}

test('可靠成功后折叠连续过程，确认错误与成果保持顺序且手动展开跨会话稳定', async ({ page }, testInfo) => {
  const mock = await mockApi(page);
  try {
    const session = mock.sessions.get('A')!; presentationSession(session);
    session.interactions = [{ schemaVersion: 1, interactionId: 'past-confirm', workspaceId: 'w1', sessionId: 'A', requestId: 'presentation', toolCallId: 'confirm', toolName: 'bash', createdAt: '', kind: 'confirmation', status: 'approved', execution: 'unknown', action: { title: '处理文件', description: '核对操作', parameters: {}, command: 'echo test' }, rule: { ruleId: 'r', reason: '需要确认', version: '1' } }];
    session.messages.push(
      { id: 'confirmation', requestId: 'presentation', role: 'tool', toolName: 'bash', toolCallId: 'confirm', resultMissing: true, text: '未收到执行结果，无法确认是否已执行。' },
      { id: 'error', requestId: 'presentation', role: 'tool', toolName: 'custom_tool', isError: true, text: '服务暂不可用' },
      { id: 'file', requestId: 'presentation', role: 'tool', toolName: 'file_output', toolCallId: 'output', text: '已生成文件' },
    );
    session.fileOutputs = [{ downloadId: 'fixed', workspaceId: 'w1', sessionId: 'A', requestId: 'presentation', toolCallId: 'output', path: '报告.md', name: '报告.md', size: 40, hash: 'hash', createdAt: '' }];
    completePresentation(session);
    await page.goto('/');
    const process = page.locator('.process-group');
    await expect(process).not.toHaveAttribute('open');
    await expect(page.getByText('核对完毕，最终建议如下。', { exact: true })).toBeVisible();
    await expect(page.locator('.interaction-card')).toContainText('执行结果未确认');
    await expect(page.locator('.tool-result.failed > summary')).toHaveText('调用工具失败');
    await expect(page.locator('.file-output')).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath('chat-process-collapsed.png') });
    await process.locator(':scope > summary').click();
    await expect(page.getByText('先核对资料中的依据。', { exact: true })).toBeVisible();
    await page.locator('.tool-result').first().locator('summary').click();
    await expect(page.getByText('资料原文完整保留。', { exact: true })).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath('chat-process-expanded.png') });
    await page.getByRole('button', { name: /^会话 B/ }).click();
    await page.getByRole('button', { name: /^会话 A/ }).click();
    await expect(process).toHaveAttribute('open', '');
    expect(mock.counts.sends).toBe(0);
  } finally { await mock.close(); }
});

test('完成不会自动折叠有焦点的过程，也不重置手动展开', async ({ page }, testInfo) => {
  const mock = await mockApi(page);
  try {
    const session = mock.sessions.get('A')!; presentationSession(session);
    await page.goto('/');
    const process = page.locator('.process-group');
    await expect(process).toHaveAttribute('open', '');
    const tool = page.locator('.tool-result > summary'); await tool.focus();
    await page.screenshot({ path: testInfo.outputPath('chat-process-running.png') });
    completePresentation(session);
    await expect(page.getByText('核对完毕，最终建议如下。', { exact: true })).toBeVisible();
    await expect(process).toHaveAttribute('open', ''); await expect(tool).toBeFocused();
    await page.getByRole('textbox', { name: '发送消息' }).focus();
    await expect(process).toHaveAttribute('open', '');
    await process.locator(':scope > summary').click();
    await expect(process).not.toHaveAttribute('open');
    await expect(process.locator(':scope > summary')).toBeFocused();
    expect(mock.counts.sends).toBe(0);
  } finally { await mock.close(); }
});

test('向上阅读时完成保留展开与阅读位置，旧快照无终态依据不隐藏过程', async ({ page }) => {
  const mock = await mockApi(page);
  try {
    const session = mock.sessions.get('A')!; presentationSession(session);
    session.messages.unshift({ id: 'old-long', role: 'assistant', text: Array.from({ length: 60 }, (_, index) => `早前说明 ${index}`).join('\n\n') });
    await page.goto('/');
    const process = page.locator('.process-group'); await expect(process).toHaveAttribute('open', '');
    const scroll = page.locator('.conversation-scroll');
    await scroll.evaluate(node => { node.scrollTop = 200; node.dispatchEvent(new Event('scroll')); });
    completePresentation(session);
    await expect(page.getByText('核对完毕，最终建议如下。', { exact: true })).toBeAttached();
    await expect(process).toHaveAttribute('open', '');
    await expect.poll(() => scroll.evaluate(node => node.scrollTop)).toBe(200);
    delete session.turns;
    await page.reload();
    await expect(process).toHaveAttribute('open', '');
    expect(mock.counts.sends).toBe(0);
  } finally { await mock.close(); }
});

test('后台完成后返回向上阅读会话不自动收起新过程段', async ({ page }) => {
  const mock = await mockApi(page);
  try {
    const session = mock.sessions.get('A')!; presentationSession(session);
    session.messages.unshift({ id: 'old-long', role: 'assistant', text: Array.from({ length: 60 }, (_, index) => `早前说明 ${index}`).join('\n\n') });
    await page.goto('/'); await expect(page.locator('.process-group')).toHaveAttribute('open', '');
    const scroll = page.locator('.conversation-scroll');
    await scroll.evaluate(node => { node.scrollTop = 200; node.dispatchEvent(new Event('scroll')); });
    await page.getByRole('button', { name: /^会话 B/ }).click();
    session.messages.push({ id: 'boundary', requestId: 'presentation', role: 'tool', toolName: 'bash', isError: true, text: '需要核对' }, { id: 'another-read', requestId: 'presentation', role: 'tool', toolName: 'read', text: '新的资料结果' });
    completePresentation(session);
    await page.getByRole('button', { name: /^会话 A/ }).click();
    await expect(page.locator('.process-group')).toHaveCount(2);
    await expect(page.locator('.process-group[open]')).toHaveCount(2);
    await expect.poll(() => scroll.evaluate(node => node.scrollTop)).toBe(200);
    expect(mock.counts.sends).toBe(0);
  } finally { await mock.close(); }
});

for (const target of ['link', 'table'] as const) test(`流式说明保留在过程之外并保持${target}焦点`, async ({ page }) => {
  const mock = await mockApi(page);
  try {
    const session = mock.sessions.get('A')!; presentationSession(session);
    session.messages.pop();
    session.messages[1].text = target === 'link' ? '[来源](https://example.com/source)' : '| 字段 | 数据 |\n| --- | --- |\n| 目标 | 内容 |';
    await page.goto('/');
    const control = target === 'link' ? page.getByRole('link', { name: '来源', exact: true }) : page.getByRole('region', { name: '回复表格，可横向滚动' });
    await control.focus(); await expect(control).toBeFocused();
    session.messages.push({ id: 'new-read', requestId: 'presentation', role: 'tool', toolName: 'read', text: '读取完成' });
    completePresentation(session);
    await expect(page.getByText('核对完毕，最终建议如下。', { exact: true })).toBeVisible();
    await expect(control).toBeFocused(); await expect(control).toBeVisible();
    expect(await control.evaluate(node => node.closest('.process-group'))).toBeNull();
    await expect(page.locator('.process-group')).toHaveCount(1);
    await page.getByRole('button', { name: /^会话 B/ }).click();
    await page.getByRole('textbox', { name: '发送消息' }).focus();
    await page.getByRole('button', { name: /^会话 A/ }).click();
    await expect(control).not.toBeFocused();
    expect(mock.counts.sends).toBe(0);
  } finally { await mock.close(); }
});

test('尾部说明保持在过程之外且焦点稳定，运行中手动查看详情在完成时保留', async ({ page }) => {
  const mock = await mockApi(page);
  try {
    const session = mock.sessions.get('A')!; presentationSession(session);
    session.messages.push({ id: 'tail-note', requestId: 'presentation', role: 'assistant', text: '[继续核对来源](https://example.com/source)' });
    await page.goto('/');
    const process = page.locator('.process-group').first();
    await expect(process).toHaveAttribute('open', '');
    await expect(process.locator(':scope > summary')).toBeHidden();
    await process.locator('.tool-result > summary').click();
    const link = page.getByRole('link', { name: '继续核对来源' }); await link.focus();
    session.messages.push({ id: 'last-read', requestId: 'presentation', role: 'tool', toolName: 'read', text: '核对结果' });
    completePresentation(session);
    await expect(page.getByText('核对完毕，最终建议如下。', { exact: true })).toBeVisible();
    await expect(link).toBeFocused(); await expect(link).toBeVisible();
    expect(await link.evaluate(node => node.closest('.process-group'))).toBeNull();
    await expect(page.locator('.process-group')).toHaveCount(2);
    await expect(process).toHaveAttribute('open', '');
    await expect(process.locator('.tool-result')).toHaveAttribute('open', '');
    await process.locator(':scope > summary').click();
    await expect(process).not.toHaveAttribute('open');
    await process.locator(':scope > summary').click();
    await expect(process).toHaveAttribute('open', ''); await expect(process.locator(':scope > summary')).toBeFocused();
    await page.getByRole('textbox', { name: '发送消息' }).fill('保留下一轮草稿');
    await expect(process).toHaveAttribute('open', '');
    expect(mock.counts.sends).toBe(0);
  } finally { await mock.close(); }
});


test('桌面侧边栏可用键盘折叠展开，保留草稿且不影响手机抽屉', async ({ page }) => {
  const mock = await mockApi(page);
  try {
    await page.goto('/');
    const input = page.getByRole('textbox', { name: '发送消息' });
    await input.fill('折叠侧栏时保留草稿');
    for (const width of [1440, 900, 1720]) {
      await page.setViewportSize({ width, height: 960 });
      const expandedWidth = (await page.locator('main.workspace').boundingBox())!.width;
      const collapse = page.getByRole('button', { name: '折叠侧边栏', exact: true });
      await collapse.focus();
      await page.keyboard.press('Enter');
      const expand = page.getByRole('button', { name: '展开侧边栏', exact: true });
      await expect(expand).toBeFocused();
      await expect(expand).toHaveAttribute('aria-expanded', 'false');
      await expect(page.getByRole('button', { name: '设置', exact: true })).toBeVisible();
      await expect(page.getByRole('button', { name: '会话 B', exact: true })).toBeHidden();
      expect((await page.locator('main.workspace').boundingBox())!.width).toBeGreaterThan(expandedWidth);
      await expect(input).toHaveValue('折叠侧栏时保留草稿');
      await page.keyboard.press('Tab');
      await expect(page.getByRole('button', { name: '新建对话', exact: true })).toBeFocused();
      await expand.focus();
      await page.keyboard.press('Space');
      await expect(collapse).toBeFocused();
      await expect(collapse).toHaveAttribute('aria-expanded', 'true');
      await expect(page.getByRole('button', { name: '设置', exact: true })).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
    }
    await page.getByRole('button', { name: '折叠侧边栏', exact: true }).click();
    await page.setViewportSize({ width: 375, height: 812 });
    const menu = page.getByRole('button', { name: '打开会话列表' });
    await menu.click();
    await expect(page.getByRole('button', { name: '设置', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: '展开侧边栏', exact: true })).toBeHidden();
    await page.keyboard.press('Escape');
    await expect(menu).toBeFocused();
    await expect(input).toHaveValue('折叠侧栏时保留草稿');
    await page.setViewportSize({ width: 1440, height: 960 });
    await expect(page.getByRole('button', { name: '展开侧边栏', exact: true })).toBeVisible();
    await expect(page.locator('main.workspace')).not.toHaveAttribute('inert');
    expect(mock.counts.sends).toBe(0);
  } finally { await mock.close(); }
});


test('交付文件卡分组有序、默认折叠四项、固定下载且各宽度无溢出', async ({ page }, testInfo) => {
  const mock = await mockApi(page);
  try {
    const session = mock.sessions.get('A')!;
    const names = ['季度报告.md', '数据汇总.csv', '2026 年第三季度城市内涝风险综合分析报告（最终审定稿）.md', 'quarterly-urban-flood-risk-assessment-final-reviewed-2026Q3.csv', '现场照片.png'];
    session.messages = [
      { id: 'u1', requestId: 'r1', role: 'user', text: '整理本轮成果文件。' },
      ...names.map((name, index) => ({ id: `file-${index}`, requestId: 'r1', role: 'tool' as const, toolName: 'file_output', toolCallId: `call-${index}`, text: '已生成文件' })),
      { id: 'note', requestId: 'r1', role: 'assistant', text: '以上为本轮全部交付文件。' },
      { id: 'u2', requestId: 'r2', role: 'user', text: '再补一份说明。' },
      { id: 'file-single', requestId: 'r2', role: 'tool', toolName: 'file_output', toolCallId: 'call-single', text: '已生成文件' },
      { id: 'final', requestId: 'r2', role: 'assistant', text: '说明已单独附上。' },
    ];
    session.fileOutputs = [...names.map((name, index) => ({ downloadId: `fixed-${index}`, workspaceId: 'w1', sessionId: 'A', requestId: 'r1', toolCallId: `call-${index}`, path: name, name, size: 1024 * (index + 1), hash: 'hash', createdAt: '' })), { downloadId: 'fixed-single', workspaceId: 'w1', sessionId: 'A', requestId: 'r2', toolCallId: 'call-single', path: '说明.txt', name: '说明.txt', size: 128, hash: 'hash', createdAt: '' }];
    session.lastResult = { requestId: 'r2', status: 'succeeded' };
    await page.goto('/');
    const groups = page.locator('.file-output-group');
    await expect(groups).toHaveCount(2);
    const multi = groups.first();
    const single = groups.nth(1);
    await expect(multi.locator('.file-output')).toHaveCount(4);
    await expect(page.getByText('现场照片.png', { exact: true })).toHaveCount(0);
    const toggle = page.getByRole('button', { name: '展开其余 1 个文件' });
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await expect(page.getByRole('link', { name: '下载 数据汇总.csv', exact: true })).toHaveAttribute('href', '/api/workspaces/w1/downloads/fixed-1');
    await expect(page.getByRole('link', { name: '下载 说明.txt', exact: true })).toHaveAttribute('href', '/api/workspaces/w1/downloads/fixed-single');
    // Clicking the card body never downloads, navigates or sends.
    const before = page.url();
    await multi.locator('.file-output').first().locator('strong').click();
    expect(mock.counts.sends).toBe(0);
    expect(page.url()).toBe(before);
    // Two columns in the wide window; the long names wrap fully inside their cards.
    const cards = multi.locator('.file-output');
    const firstBox = (await cards.nth(0).boundingBox())!;
    const secondBox = (await cards.nth(1).boundingBox())!;
    expect(Math.abs(firstBox.y - secondBox.y)).toBeLessThan(2);
    expect(firstBox.width).toBeGreaterThanOrEqual(300);
    const longName = page.getByText('2026 年第三季度城市内涝风险综合分析报告（最终审定稿）.md', { exact: true });
    const longBox = (await longName.boundingBox())!;
    const longCard = (await cards.nth(2).boundingBox())!;
    expect(longBox.x).toBeGreaterThanOrEqual(longCard.x);
    expect(longBox.x + longBox.width).toBeLessThanOrEqual(longCard.x + longCard.width + 1);
    expect(longBox.height).toBeGreaterThan(24);
    // The single-file group keeps content width within 320–480px and aligns with the reply text.
    const singleBox = (await single.boundingBox())!;
    expect(singleBox.width).toBeGreaterThanOrEqual(319);
    expect(singleBox.width).toBeLessThanOrEqual(481);
    const replyBox = (await page.getByText('说明已单独附上。', { exact: true }).boundingBox())!;
    expect(Math.abs(singleBox.x - replyBox.x)).toBeLessThan(2);
    await page.screenshot({ path: testInfo.outputPath('file-cards-1440.png'), fullPage: true });
    // Keyboard expansion keeps the choice across subsequent viewport updates.
    await toggle.focus();
    await page.keyboard.press('Enter');
    const collapse = page.getByRole('button', { name: '收起文件列表' });
    await expect(collapse).toHaveAttribute('aria-expanded', 'true');
    await expect(collapse).toBeFocused();
    await expect(multi.locator('.file-output')).toHaveCount(5);
    await expect(page.getByText('现场照片.png', { exact: true })).toBeVisible();
    await page.setViewportSize({ width: 960, height: 960 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.screenshot({ path: testInfo.outputPath('file-cards-960.png'), fullPage: true });
    // A narrow desktop window keeps one readable column without page overflow.
    await page.setViewportSize({ width: 800, height: 900 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    const narrowFirst = (await cards.nth(0).boundingBox())!;
    const narrowSecond = (await cards.nth(1).boundingBox())!;
    expect(narrowSecond.y).toBeGreaterThan(narrowFirst.y + 20);
    const narrowSingle = (await single.boundingBox())!;
    expect(narrowSingle.width).toBeLessThanOrEqual(narrowFirst.width + 1);
    await page.screenshot({ path: testInfo.outputPath('file-cards-800.png'), fullPage: true });
    await page.setViewportSize({ width: 1440, height: 960 });
    await page.getByRole('button', { name: '收起文件列表' }).click();
    await expect(multi.locator('.file-output')).toHaveCount(4);
    expect(mock.counts.sends).toBe(0);
  } finally { await mock.close(); }
});

test('折叠侧栏仅保留全局入口，展开后恢复项目导航与草稿', async ({ page }) => {
  const mock = await mockApi(page);
  mock.workspaces.push(...Array.from({ length: 30 }, (_, index) => ({ id: `extra-${index}`, name: `额外项目 ${index}`, createdAt: '2026-11-12' })));
  try {
    await page.goto('/');
    const input = page.getByRole('textbox', { name: '发送消息' });
    await input.fill('图标导航保留草稿');
    await page.getByRole('button', { name: '折叠项目：另一工作区', exact: true }).click();
    const projects = page.locator('.workspace-groups');
    const scrollTop = await projects.evaluate(element => { element.scrollTop = 150; return element.scrollTop; });
    expect(scrollTop).toBeGreaterThan(0);
    await page.getByRole('button', { name: '折叠侧边栏', exact: true }).click();
    for (const name of ['新建对话', '能力中心', '设置']) {
      const button = page.getByRole('button', { name, exact: true });
      await expect(button).toBeVisible();
      await expect(button).toHaveAttribute('title', name);
      const bounds = (await button.boundingBox())!;
      expect(bounds.width).toBe(44);
      expect(bounds.height).toBeGreaterThanOrEqual(44);
      await expect(button.locator('svg:visible').first()).toBeVisible();
      if (await button.locator('span').count()) await expect(button.locator('span').first()).toBeHidden();
    }
    await expect(projects.locator('.workspace-entry')).toHaveCount(32);
    await expect(projects.locator('.workspace-entry:visible')).toHaveCount(0);
    await expect(page.locator('.sidebar button:visible')).toHaveCount(4);
    await expect(page.getByRole('button', { name: '新建项目', exact: true })).toBeHidden();
    await expect(page.getByRole('button', { name: '进入项目：默认工作区', exact: true })).toBeHidden();
    await expect(page.getByRole('button', { name: '进入项目：另一工作区', exact: true })).toBeHidden();
    await page.screenshot({ path: test.info().outputPath('compact-sidebar-r1.png') });
    const sidebar = page.locator('.sidebar');
    const footer = sidebar.locator('.sidebar-footer');
    expect((await footer.boundingBox())!.y + (await footer.boundingBox())!.height).toBe((await sidebar.boundingBox())!.height);
    await page.getByRole('button', { name: '新建对话', exact: true }).focus();
    await page.keyboard.press('Tab');
    await expect(page.getByRole('button', { name: '能力中心', exact: true })).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(page.getByRole('button', { name: '设置', exact: true })).toBeFocused();
    await page.getByRole('button', { name: '设置', exact: true }).click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('button', { name: '设置', exact: true })).toBeFocused();
    const header = page.locator('.workspace-header');
    const tools = header.getByRole('group', { name: '项目工具' });
    const resources = tools.getByRole('button', { name: '项目资料', exact: true });
    await expect(resources).toBeVisible();
    await expect(resources).toHaveAttribute('title', '项目资料');
    await expect(resources).toHaveAttribute('aria-haspopup', 'dialog');
    await expect(resources).toHaveText('');
    await expect(resources.locator('svg')).toBeVisible();
    await expect(page.getByRole('complementary', { name: '会话与资料' }).getByRole('button', { name: '项目资料', exact: true })).toHaveCount(0);
    const headerBox = (await header.boundingBox())!;
    const toolsBox = (await tools.boundingBox())!;
    expect(toolsBox.x).toBeGreaterThan(headerBox.x + headerBox.width / 2);
    await resources.click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(resources).toBeFocused();
    await page.getByRole('button', { name: '新建对话', exact: true }).click();
    await expect(page.getByLabel('对话保存位置')).toBeVisible();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    expect(mock.counts.creates).toBe(0);
    await expect(page.getByRole('button', { name: '全部动态', exact: true })).toHaveCount(0);
    await expect(resources).toBeVisible();
    await expect(resources).toBeEnabled();
    await page.getByRole('button', { name: '展开侧边栏', exact: true }).click();
    expect(await projects.evaluate(element => element.scrollTop)).toBe(scrollTop);
    await expect(page.getByRole('button', { name: '展开项目：另一工作区', exact: true })).toHaveAttribute('aria-expanded', 'false');
    await expect(page.getByRole('button', { name: '新建项目', exact: true })).toBeVisible();
    await page.getByRole('button', { name: '进入项目：另一工作区', exact: true }).click();
    await expect(page.locator('.workspace-header .workspace-name')).toHaveText('另一工作区');
    await page.getByRole('button', { name: '进入项目：默认工作区', exact: true }).click();
    await expect(input).toHaveValue('');
    await page.getByRole('button', { name: '会话 A', exact: true }).click();
    await expect(input).toHaveValue('图标导航保留草稿');
    await expect(page.getByRole('button', { name: '折叠侧边栏', exact: true })).toBeVisible();
    expect(mock.counts.sends).toBe(0);
  } finally { await mock.close(); }
});


test('折叠侧栏顶部默认显示 Logo，悬停或键盘聚焦切换为展开图标', async ({ page }) => {
  const mock = await mockApi(page);
  try {
    await page.goto('/');
    await page.getByRole('button', { name: '折叠侧边栏', exact: true }).click();
    const toggle = page.getByRole('button', { name: '展开侧边栏', exact: true });
    const logo = toggle.locator('img');
    const icon = toggle.locator('svg');
    const input = page.getByRole('textbox', { name: '发送消息' });
    await input.click();
    await expect(logo).toBeVisible();
    await expect(icon).toBeHidden();
    await expect(page.locator('.sidebar-brand > .brand-mark')).toBeHidden();
    const bounds = await toggle.boundingBox();
    await toggle.hover();
    await expect(icon).toBeVisible();
    await expect(logo).toBeHidden();
    expect(await toggle.boundingBox()).toEqual(bounds);
    await input.hover();
    await expect(logo).toBeVisible();
    await expect(icon).toBeHidden();
    await page.keyboard.press('Tab');
    await toggle.focus();
    await expect(icon).toBeVisible();
    await expect(logo).toBeHidden();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('button', { name: '折叠侧边栏', exact: true })).toBeFocused();
    await expect(page.locator('.sidebar-brand > .brand-mark')).toBeVisible();
    expect(mock.counts.sends).toBe(0);
  } finally { await mock.close(); }
});

for (const action of ['create', 'workspace'] as const) {
  test(`显式对话链接后${action === 'create' ? '新建对话' : '切换项目'}不会被旧 session 参数抢回`, async ({ page }) => {
    const mock = await mockApi(page);
    try {
      await page.goto('/?session=A');
      await expect(page.getByRole('button', { name: '会话 A', exact: true })).toHaveAttribute('aria-current', 'page');
      await page.getByRole('textbox', { name: '发送消息' }).fill('A 的原草稿');
      if (action === 'create') {
        await page.getByRole('button', { name: '新建对话', exact: true }).click();
        await page.getByLabel('对话保存位置').click(); await page.getByRole('menuitemradio', { name: '另一工作区', exact: true }).click();
            await expect(page).toHaveURL(/\?new(?:&|$)/);
        await expect(page.getByRole('dialog')).toHaveCount(0);
      } else {
        await page.getByRole('button', { name: '进入项目：另一工作区', exact: true }).click();
        await expect(page).not.toHaveURL(/\?session=A$/);
      }
      await expect(page.locator('.workspace-header .workspace-name')).toHaveText('另一工作区');
      await page.getByRole('textbox', { name: '发送消息' }).fill('另一项目的新草稿');
      await expect.poll(() => page.evaluate(() => sessionStorage.getItem('berserk.workspace'))).toBe('w2');
      await expect(page.getByRole('textbox', { name: '发送消息' })).toHaveValue('另一项目的新草稿');
      await page.getByRole('button', { name: '会话 A', exact: true }).click();
      await expect(page.getByRole('textbox', { name: '发送消息' })).toHaveValue('A 的原草稿');
      if (action === 'create') {
        await page.goBack();
        await expect(page).toHaveURL(/\?new(?:&|$)/);
        await expect(page.locator('.workspace-header .workspace-name')).toHaveText('另一工作区');
        await expect(page.getByRole('textbox', { name: '发送消息' })).toHaveValue('另一项目的新草稿');
        await page.goForward();
        await expect(page).toHaveURL(/\?session=A$/);
        await expect(page.getByRole('textbox', { name: '发送消息' })).toHaveValue('A 的原草稿');
      }
      expect(mock.counts.sends).toBe(0);
      expect(mock.counts.creates).toBe(0);
    } finally { await mock.close(); }
  });
}

test('首轮处理中动态标题更新后，流事件和详情轮询不会恢复新会话标题', async ({ page }) => {
  const mock = await mockApi(page);
  try {
    mock.sessions.get('A')!.title = '新会话';
    await page.goto('/');
    const input = page.getByRole('textbox', { name: '发送消息' });
    await input.fill('慢速回复'); await input.press('Enter');
    await expect(page.getByText('A 的回复', { exact: true })).toBeVisible();
    const session = mock.sessions.get('A')!;
    session.title = '请结合本任务的相关信息';
    const title = page.locator('.session-item.selected .session-title');
    await expect(title).toHaveText(session.title);
    // Observe every title mutation, including brief regressions hidden by a later poll.
    await title.evaluate(element => {
      element.setAttribute('data-title-regressions', '0');
      new MutationObserver(() => {
        if (element.textContent === '新会话') element.setAttribute('data-title-regressions', String(Number(element.getAttribute('data-title-regressions')) + 1));
      }).observe(element, { childList: true, characterData: true, subtree: true });
    });
    mock.event('A', { type: 'text.delta', sessionId: 'A', requestId: session.active!.requestId, delta: '，继续处理' });
    await expect(page.getByText('A 的回复，继续处理', { exact: true })).toBeVisible();
    const reads = mock.counts.sessionReads.length;
    await expect.poll(() => mock.counts.sessionReads.length).toBeGreaterThan(reads + 1);
    await expect(title).toHaveAttribute('data-title-regressions', '0');
    await expect(title).toHaveText(session.title);
    mock.finish('A');
    await expect(page.getByRole('button', { name: '停止回复' })).toHaveCount(0);
    await expect(title).toHaveText(session.title);
  } finally { await mock.close(); }
});

test('追加消息消费事件分隔连续回复，刷新后的原生历史保持同样顺序', async ({ page }) => {
  const mock = await mockApi(page);
  try {
    await page.goto('/');
    const input = page.getByRole('textbox', { name: '发送消息', exact: true });
    await input.fill('慢速回复'); await input.press('Enter');
    await expect(page.getByText('A 的回复', { exact: true })).toBeVisible();
    const session = mock.sessions.get('A')!;
    const requestId = session.active!.requestId;
    session.inputQueue = { requestId, revision: 1, available: true, items: [{ requestId, submissionId: 'queued-1', text: '后续问题', mode: 'followUp', status: 'pending' }] };
    mock.event('A', { type: 'input.queue', sessionId: 'A', requestId, queue: session.inputQueue });
    await expect(page.locator('.input-queue-row')).toContainText('后续问题');
    session.messages.push({ id: 'native-followup', role: 'user', requestId, text: '后续问题' }, { id: 'native-second-reply', role: 'assistant', requestId, text: '后续回答' });
    session.inputQueue = { requestId, revision: 2, available: false, items: [] };
    mock.event('A', { type: 'input.consumed', sessionId: 'A', requestId, submissionId: 'queued-1', text: '后续问题' });
    mock.event('A', { type: 'input.queue', sessionId: 'A', requestId, queue: session.inputQueue });
    mock.event('A', { type: 'text.delta', sessionId: 'A', requestId, delta: '后续回答' });
    await expect(page.getByText('A 的回复', { exact: true })).toBeVisible();
    await expect(page.getByText('后续问题', { exact: true })).toBeVisible();
    await expect(page.getByText('后续回答', { exact: true })).toBeVisible();
    await expect(page.locator('.input-queue-row')).toHaveCount(0);
    await expect(page.getByText('A 的回复后续回答', { exact: true })).toHaveCount(0);
    mock.finish('A');
    await page.reload();
    await expect(page.getByText('A 的回复', { exact: true })).toBeVisible();
    await expect(page.getByText('后续问题', { exact: true })).toBeVisible();
    await expect(page.getByText('后续回答', { exact: true })).toBeVisible();
    expect(mock.counts.sends).toBe(1);
  } finally { await mock.close(); }
});

test('地图聚焦时继续接收回复但不误标已读，返回对话保留草稿与阅读位置', async ({ page }) => {
  const mock = await mockApi(page);
  try {
    const session = mock.sessions.get('A')!;
    session.messages = Array.from({ length: 20 }, (_, index) => ({ id: `map-history-${index}`, role: 'assistant' as const, text: `地图前历史 ${index}\n\n${'需要继续阅读的内容。'.repeat(12)}` }));
    await page.goto('/');
    const input = page.getByRole('textbox', { name: '发送消息', exact: true });
    const conversation = page.getByLabel('对话内容', { exact: true });
    await input.fill('慢速回复'); await input.press('Enter');
    await expect(page.getByRole('button', { name: '停止回复' })).toBeVisible();
    await conversation.evaluate(element => { element.scrollTop = 120; element.dispatchEvent(new Event('scroll')); });
    await input.fill('地图查看期间保留的草稿');
    await page.getByRole('button', { name: '打开态势地图', exact: true }).click();
    await page.getByRole('button', { name: '放大地图', exact: true }).click();
    await expect(input).not.toBeVisible();
    const requestId = session.active!.requestId;
    session.messages.push({ id: 'map-hidden-answer', role: 'assistant', requestId, text: '地图聚焦期间收到的新回复' });
    mock.event('A', { type: 'text.delta', sessionId: 'A', requestId, delta: '地图聚焦期间收到的新回复' });
    mock.finish('A');
    await expect(page.locator('.conversation-indicator.unread')).toHaveCount(1);
    await expect(page.getByText('地图聚焦期间收到的新回复', { exact: true })).toHaveCount(1);
    await page.getByRole('button', { name: '关闭态势地图', exact: true }).click();
    await expect(input).toHaveValue('地图查看期间保留的草稿');
    await expect.poll(() => conversation.evaluate(element => element.scrollTop)).toBeCloseTo(120, 0);
    await expect(page.locator('.conversation-indicator.unread')).toHaveCount(1);
    await conversation.evaluate(element => { element.scrollTop = element.scrollHeight; element.dispatchEvent(new Event('scroll')); });
    await expect(page.locator('.conversation-indicator.unread')).toHaveCount(0);
    expect(mock.counts.sends).toBe(1);
  } finally { await mock.close(); }
});

test('B首批：思考和工具原序展示，真实累积输出更新且手动展开不被完成收起', async ({ page }, testInfo) => {
  const mock = await mockApi(page);
  try {
    const session = mock.sessions.get('A')!; presentationSession(session);
    session.messages[1] = { ...session.messages[1], content: [
      { id: 'native-think', type: 'thinking', text: '先检查依据\n核对资料范围。' },
      { id: 'native-note', type: 'text', text: '先核对资料中的依据。' },
    ] };
    session.messages[2] = { ...session.messages[2], toolName: 'bash', text: '第一行\n', toolStatus: 'running', toolInput: { command: 'python analyze.py' } };
    await page.goto('/');
    const thinking = page.locator('.thinking-result');
    await expect(thinking).not.toHaveAttribute('open');
    await expect(page.locator('.process-group.running > summary').first()).toBeHidden();
    await thinking.locator('summary').click();
    await expect(page.getByText('核对资料范围。', { exact: false })).toBeVisible();
    const command = page.locator('.tool-result').filter({ hasText: 'python analyze.py' });
    await command.locator('summary').click();
    await expect(command).toContainText('正在执行命令');
    session.messages[2].text = '第一行\n第二行';
    await expect(command.locator('.tool-body pre').last()).toHaveText('第一行\n第二行');
    await page.getByRole('textbox', { name: '发送消息' }).focus();
    await page.screenshot({ path: testInfo.outputPath('b-live-thinking-command.png') });
    session.messages[2].toolStatus = 'completed'; completePresentation(session);
    await expect(page.getByText('核对完毕，最终建议如下。', { exact: true })).toBeVisible();
    await expect(thinking).toBeVisible(); await expect(command).toHaveAttribute('open', '');
    expect(mock.counts.sends).toBe(0);
  } finally { await mock.close(); }
});

test('B首批：完成耗时入口收起过程但保留回复，展开查看原生diff且刷新保持内容', async ({ page }, testInfo) => {
  const mock = await mockApi(page);
  try {
    const session = mock.sessions.get('A')!; presentationSession(session);
    session.messages[2] = { ...session.messages[2], toolName: 'edit', toolInput: { path: '/workspace/brief.md' }, toolStatus: 'completed', toolDetails: { diff: '-旧内容\n+新内容' } };
    completePresentation(session);
    session.turns![0].startedAt = '2026-11-13T00:00:00Z'; session.turns![0].completedAt = '2026-11-13T00:00:23Z';
    await page.goto('/');
    const control = page.getByRole('button', { name: '已完成，用时 23 秒', exact: true });
    await expect(control).toHaveAttribute('aria-expanded', 'false');
    await expect(page.getByText('先核对资料中的依据。', { exact: true })).toBeVisible();
    await expect(page.getByText('核对完毕，最终建议如下。', { exact: true })).toBeVisible();
    await expect(page.locator('.process-group')).toBeHidden();
    await page.screenshot({ path: testInfo.outputPath('b-completed-collapsed.png') });
    await control.click(); await page.locator('.process-group > summary').click();
    await page.locator('.tool-result > summary').click();
    await expect(page.locator('.tool-diff')).toHaveText('-旧内容\n+新内容\n');
    await page.screenshot({ path: testInfo.outputPath('b-completed-diff-expanded.png') });
    await control.click(); await control.click();
    await expect(page.locator('.process-group')).not.toHaveAttribute('open');
    await page.reload(); await expect(control).toHaveAttribute('aria-expanded', 'false');
    expect(mock.counts.sends).toBe(0);
  } finally { await mock.close(); }
});

test('B首批：用户补充禁止整轮跨越折叠，纯文本不生成空过程', async ({ page }) => {
  const mock = await mockApi(page);
  try {
    const session = mock.sessions.get('A')!; presentationSession(session);
    session.messages.push({ id: 'steering', role: 'user', requestId: 'presentation', text: '只处理最新资料' });
    completePresentation(session); await page.goto('/');
    await expect(page.getByRole('button', { name: '已完成', exact: true })).toBeDisabled();
    await expect(page.getByText('只处理最新资料', { exact: true })).toBeVisible();
    session.messages = session.messages.filter(message => message.role !== 'tool');
    await page.reload(); await expect(page.locator('.process-group')).toHaveCount(0);
    expect(mock.counts.sends).toBe(0);
  } finally { await mock.close(); }
});

test('B首批：结构化流替换旧delta，工具累积输出不重复且终态保持披露身份', async ({ page }) => {
  const mock = await mockApi(page);
  try {
    await page.goto('/');
    await page.getByRole('textbox', { name: '发送消息' }).fill('慢速回复');
    await page.getByRole('button', { name: '发送消息', exact: true }).click();
    await expect(page.getByText('A 的回复', { exact: true })).toBeVisible();
    const session = mock.sessions.get('A')!, requestId = session.active!.requestId;
    const assistant = { id: `${requestId}:assistant:0`, presentationId: `${requestId}:assistant:0`, requestId, role: 'assistant' as const, text: '进度说明', content: [
      { id: 'stream-thought', type: 'thinking' as const, text: '逐项核对\n详细依据' }, { id: 'stream-note', type: 'text' as const, text: '进度说明' },
    ] };
    mock.event('A', { type: 'assistant.updated', sessionId: 'A', requestId, message: assistant });
    mock.event('A', { type: 'text.delta', sessionId: 'A', requestId, delta: '不应重复的正文' });
    await expect(page.getByText('进度说明', { exact: true })).toBeVisible();
    await expect(page.getByText('A 的回复', { exact: true })).toHaveCount(0);
    await expect(page.getByText('不应重复的正文', { exact: true })).toHaveCount(0);
    await page.locator('.thinking-result > summary').click();
    mock.event('A', { type: 'tool.started', sessionId: 'A', requestId, toolCallId: 'stream-bash', toolName: 'bash', toolInput: { command: 'echo report' } });
    mock.event('A', { type: 'tool.updated', sessionId: 'A', requestId, toolCallId: 'stream-bash', toolName: 'bash', text: 'one' });
    mock.event('A', { type: 'tool.updated', sessionId: 'A', requestId, toolCallId: 'stream-bash', toolName: 'bash', text: 'one\ntwo' });
    const command = page.locator('.tool-result').filter({ hasText: 'echo report' }); await command.locator('summary').click();
    await expect(command.locator('.tool-body pre').last()).toHaveText('one\ntwo');
    session.messages = [session.messages[0], { ...assistant, id: 'persisted-assistant' }, { id: 'persisted-tool', requestId, role: 'tool', toolName: 'bash', toolCallId: 'stream-bash', toolStatus: 'completed', toolInput: { command: 'echo report' }, text: 'one\ntwo' }, { id: 'stream-final', requestId, role: 'assistant', text: '处理完成' }];
    session.turns = [{ requestId, status: 'succeeded', finalMessageId: 'stream-final' }]; mock.finish('A');
    await expect(page.locator('.thinking-result')).toHaveAttribute('open', '');
    await expect(command).toHaveAttribute('open', '');
    await expect(page.getByText('处理完成', { exact: true })).toBeVisible();
    expect(mock.counts.sends).toBe(1);
  } finally { await mock.close(); }
});

test('并行子任务组在桌面会话与地图窄面板保留展开状态，候选产物可只读预览和下载', async ({ page, baseURL }) => {
  const mock = await mockApi(page, baseURL);
  try {
    const session = mock.sessions.get('A')!;
    session.messages = Array.from({ length: 10 }, (_, index) => ({ id: `history-${index}`, role: 'assistant', text: '以往记录。'.repeat(40) }));
    await page.route('**/api/sessions/A/delegatable-agents', route => route.fulfill({ json: [{
      expertId: 'role-analyst', revisionId: 'r1', name: '资料分析师', description: '分析资料', digest: 'hash', releaseVersion: '1.0',
      modes: ['delegated'], dependencies: [], availability: { state: 'enabled', available: true }, agent: { name: 'analyst', hash: 'hash', description: '分析资料' },
    }] }));
    const path = '/api/sessions/A/subagents/analysis/artifacts/full-output';
    const artifactBody = '完整分析记录';
    mock.artifactFiles.set(path, { name: 'report.txt', body: artifactBody });
    await page.goto(mock.origin);
    const input = page.getByRole('textbox', { name: '发送消息' });
    await input.fill('慢速回复'); await input.press('Enter');
    await expect(page.getByText('A 的回复', { exact: true })).toBeVisible();
    const requestId = session.active!.requestId;
    const analyst = { ...childTask(requestId, 'analysis'), expertId: 'role-analyst', revisionId: 'r1' };
    const reviewer = childTask(requestId, 'review', '审阅专家');
    const writer = childTask(requestId, 'write', '撰稿专家');
    const batch = { id: 'parallel-calls', role: 'assistant' as const, requestId, text: '', content: [], subagentToolCallIds: [analyst.toolCallId, reviewer.toolCallId, writer.toolCallId] };
    session.messages.push(batch);
    mock.event('A', { type: 'assistant.updated', sessionId: 'A', requestId, message: batch });
    mock.updateChild('A', analyst);
    const summary = page.getByLabel('资料分析师 Agent：正在准备');
    await summary.focus(); await summary.press('Enter');
    const card = page.locator('[data-subagent-id="analysis"]');
    await expect(card).toHaveAttribute('open', '');
    mock.updateChild('A', reviewer);
    mock.updateChild('A', { ...writer, phase: 'queued' });
    const group = page.getByRole('region', { name: '并行子任务组' });
    await expect(group.getByRole('status')).toHaveText(/已完成 0\/3 · 进行中 2 · 排队中 1/);
    await expect(summary).toBeFocused();
    await expect(card).toHaveAttribute('open', '');
    await expect(group.getByLabel('撰稿专家 Agent：排队中')).toBeVisible();
    const list = page.getByLabel('对话内容', { exact: true });
    const top = await list.evaluate(element => {
      element.scrollTop = 120; element.dispatchEvent(new Event('scroll')); return element.scrollTop;
    });
    expect(top).toBeGreaterThan(30);
    await input.focus();
    mock.updateChild('A', { ...analyst, status: 'succeeded', result: '简要结果', resultTruncated: true,
      artifacts: [{ artifactId: 'full-output', name: 'report.txt', description: '可核对的分析记录', kind: 'full_output', size: 2048, hash: '0123', path: 'report.txt' }] });
    mock.updateChild('A', { ...writer, status: 'failed', error: '读取资料失败' });
    await expect(group.getByRole('status')).toHaveText(/已完成 1\/3 · 进行中 1 · 失败 1/);
    await expect(input).toBeFocused();
    await expect.poll(() => list.evaluate(element => element.scrollTop)).toBeCloseTo(top, 0);
    await page.getByRole('button', { name: '打开态势地图', exact: true }).click();
    await page.getByRole('separator', { name: '调整对话与地图宽度' }).press('Home');
    await group.scrollIntoViewIfNeeded();
    await expect.poll(async () => (await group.boundingBox())!.width).toBeLessThan(360);
    expect(await group.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    await expect(card.getByText('完整正文已保存为候选产物。')).toBeVisible();
    const files = card.getByRole('region', { name: '候选产物' });
    await expect(files).toContainText('可核对的分析记录');
    await expect(files).toContainText('2.0 KiB');
    const [popup] = await Promise.all([page.waitForEvent('popup'), files.getByRole('link', { name: '预览 report.txt' }).click()]);
    await expect(popup).toHaveURL(new RegExp('preview=1$'));
    await expect(popup.locator('body')).toContainText(artifactBody);
    await popup.close();
    const [download] = await Promise.all([page.waitForEvent('download'), files.getByRole('link', { name: '下载 report.txt' }).click()]);
    expect(download.suggestedFilename()).toBe('report.txt');
    expect(await readFile((await download.path())!, 'utf8')).toBe(artifactBody);
    mock.updateChild('A', { ...reviewer, status: 'succeeded', result: '已核实' });
    mock.finish('A');
    await expect(group.getByRole('status')).toHaveText(/已完成 2\/3 · 失败 1/);
    await page.reload();
    await expect(group.getByRole('status')).toHaveText(/已完成 2\/3 · 失败 1/);
  } finally { await mock.close(); }
});
