import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { once } from 'node:events';
import { createServer, type IncomingHttpHeaders } from 'node:http';
import { expect, it } from 'vitest';
import { SessionService } from '../../src/session/session-service.js';
import { testConfig } from './fake-runtime.js';
import { configuredRuntime } from '../../src/pi/model-runtime.js';
import { controlledStream, emptyUsage } from '../../src/pi/controlled-stream.js';
import { generatePromptSuggestion } from '../../src/pi/prompt-suggestion.js';
import { generateWorkActivity } from '../../src/pi/work-activity.js';

function responseStream(anthropic: boolean, text: string) {
  if (!anthropic) {
    const chunk = { id: 'reply', object: 'chat.completion.chunk', created: 1, model: 'local',
      choices: [{ index: 0, delta: { role: 'assistant', content: text }, finish_reason: 'stop' }] };
    return `data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`;
  }
  return [
    { type: 'message_start', message: { id: 'reply', type: 'message', role: 'assistant', content: [], model: 'local', usage: { input_tokens: 4, output_tokens: 0 } } },
    { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } },
    { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 1 } },
    { type: 'message_stop' },
  ].map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join('');
}

it.each([
  ['openai-completions', 'none'], ['anthropic-messages', 'none'],
  ['openai-completions', 'apiKey'], ['anthropic-messages', 'apiKey'],
] as const)('sends the expected %s headers in %s mode for replies, compaction and auxiliary calls', async (api, authMode) => {
  const anthropic = api === 'anthropic-messages';
  const calls: { path: string; headers: IncomingHttpHeaders }[] = [];
  const server = createServer((req, res) => {
    req.resume();
    calls.push({ path: req.url!.split('?')[0], headers: req.headers });
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end(responseStream(anthropic, calls.length === 4 ? '{"items":[]}' : '已收到'));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Missing local test port');
    const cfg = testConfig('/unused', { api, authMode, httpConfirmed: true, model: 'local',
      baseUrl: `http://127.0.0.1:${address.port}${anthropic ? '' : '/v1'}`, apiKey: authMode === 'none' ? '' : 'synthetic-key' });
    const runtime = await configuredRuntime(cfg);
    const model = runtime.getModel(cfg.provider, cfg.model)!;
    const signal = AbortSignal.timeout(5000);
    for (const purpose of ['reply', 'compaction'] as const) {
      const reply = await controlledStream(runtime, cfg, model, { messages: [{ role: 'user', content: '测试', timestamp: 0 }] },
        undefined, purpose, signal, emptyUsage()).result();
      expect(reply.stopReason, reply.errorMessage).toBe('stop');
    }
    const source = { sourceRequestId: 'turn', finalMessageId: 'final' };
    expect(await generatePromptSuggestion(runtime, cfg, {
      id: 'session', workspaceId: 'ws', approvalMode: 'auto', active: null, lastResult: null, title: '', updatedAt: '',
      messages: [{ id: 'user', role: 'user', requestId: 'turn', text: '测试' }, { id: 'final', role: 'assistant', requestId: 'turn', text: '已收到' }],
    }, { ...source, expectedModelId: 'default' }, signal)).toBe('已收到');
    expect(await generateWorkActivity(runtime, cfg, {
      version: 'v1', source, canAnalyze: true, facts: [],
      evidence: [{ id: 'user', messageId: 'user', requestId: 'turn', kind: 'user', text: '测试' }],
    }, [], signal)).toEqual({ items: [], coverage: 'complete' });
    expect(calls).toHaveLength(4);
    for (const { path, headers } of calls) {
      expect(path).toBe(anthropic ? '/v1/messages' : '/v1/chat/completions');
      expect(headers.authorization).toBe(authMode === 'apiKey' && !anthropic ? 'Bearer synthetic-key' : undefined);
      expect(headers['x-api-key']).toBe(authMode === 'apiKey' && anthropic ? 'synthetic-key' : undefined);
    }
  } finally {
    server.close();
    server.closeAllConnections();
  }
});

it('publishes an anonymous HTTP platform to directory and session callers and retains it after restart', async () => {
  const calls: string[] = [];
  const headers: IncomingHttpHeaders[] = [];
  const server = createServer((req, res) => {
    req.resume();
    calls.push(req.url!);
    headers.push(req.headers);
    if (req.url === '/v1/models') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{"data":[{"id":"local"}]}');
    } else {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.end(responseStream(false, '已收到'));
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const dataDir = await mkdtemp(join(tmpdir(), 'axon-model-http-'));
  let lab: SessionService | undefined;
  try {
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Missing local test port');
    const cfg = testConfig(dataDir, { model: 'local' });
    lab = await SessionService.create(cfg);
    await lab.updateModelPlatform({ expectedVersion: lab.modelCatalog().version, name: '本地模型', provider: cfg.provider,
      baseUrl: `http://127.0.0.1:${address.port}/v1`, api: 'openai-completions', authMode: 'none', httpConfirmed: true });
    expect(await lab.testModelPlatform('default')).toMatchObject({ ok: true, discoveredCount: 1 });
    expect(await lab.discoverModels('default')).toMatchObject({ models: [{ id: 'local' }] });
    for (let i = 0; i < 2; i++) {
      if (i) {
        await lab.close();
        lab = await SessionService.create(cfg);
      }
      expect(lab.info().configured).toBe(true);
      const session = await lab.createSession();
      await lab.start(session.id, '检查连接').run(() => {});
      expect(lab.get(session.id).lastResult?.status).toBe('succeeded');
    }
    expect(calls).toEqual(['/v1/models', '/v1/models', '/v1/chat/completions', '/v1/chat/completions']);
    for (const request of headers) {
      expect(request.authorization).toBeUndefined();
      expect(request['x-api-key']).toBeUndefined();
    }
    const settings = await readFile(join(dataDir, 'model-settings.json'), 'utf8');
    expect(settings).not.toContain(cfg.apiKey);
    expect(settings).not.toContain('axon-no-auth');
  } finally {
    server.close();
    server.closeAllConnections();
    await lab?.close();
    await rm(dataDir, { recursive: true, force: true });
  }
});

it('enforces saved HTTP consent and authentication even with a caller-supplied fetch', async () => {
  const cfg = testConfig('/unused', { baseUrl: 'http://localhost:11434/v1', apiKey: 'local-key' });
  const runtime = await configuredRuntime(cfg);
  const selected = runtime.getModel(cfg.provider, cfg.model)!;
  let count = 0;
  const fetch = async () => {
    count++;
    return new Response(responseStream(false, '已收到'), { headers: { 'content-type': 'text/event-stream' } });
  };
  for (const invalid of [cfg, { ...cfg, httpConfirmed: true, apiKey: '' }]) {
    const reply = await controlledStream(runtime, invalid, selected, { messages: [{ role: 'user', content: '测试', timestamp: 0 }] },
      { fetch }, 'reply', AbortSignal.timeout(5000), emptyUsage()).result();
    expect(reply.stopReason).toBe('error');
  }
  expect(count).toBe(0);
});
