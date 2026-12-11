import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { SessionService } from '../../src/session/session-service.js';
import { extractUiRender } from '../../src/pi/ui-render-tool.js';
import { hashContent } from '../../src/resources/files.js';
import type { StreamEvent } from '../../src/contracts/index.js';
import { fakeRuntime, testConfig, type Reply } from './fake-runtime.js';

const valid = {
  root: 'chart',
  components: [{ id: 'chart', type: 'ChartView', props: { kind: 'bar', labels: ['甲班', '乙班'],
    series: [{ name: '工单', values: [12, 8] }], provenance: { sourceKind: 'user_provided', source: '用户给数' } } }],
};
const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close(); });

it('replays the receipt wording saved at execution and rejects a later edit to that wording', () => {
  const scope = { sessionId: 'session', requestId: 'request', toolCallId: 'call' };
  const args = { root: 'metrics', components: [{ id: 'metrics', type: 'ResourceMetrics', props: { resultRef: 'example' } }] };
  const artifact = { schemaVersion: 1, root: 'metrics', components: [{ id: 'metrics', type: 'ResourceMetrics', resultRef: 'example' }] };
  const recordedText = '已在对话中展示资源指标。';
  const details = { uiRender: artifact, uiRenderDigest: hashContent(JSON.stringify([
    scope.sessionId, scope.requestId, scope.toolCallId, args, artifact, recordedText,
  ])) };
  expect(extractUiRender(details, false, recordedText, args, scope)).toEqual(artifact);
  expect(extractUiRender(details, false, '被替换的回执', args, scope)).toBeUndefined();
});

async function setup(reply: (index: number) => Reply, trial = false) {
  const dataDir = await mkdtemp(join(tmpdir(), 'axon-ui-render-'));
  cleanup.push(() => rm(dataDir, { recursive: true, force: true }));
  const config = testConfig(dataDir);
  const fake = await fakeRuntime(config, (_context, index) => reply(index));
  let lab = await SessionService.create(config, fake.runtime, undefined, trial ? { executionMode: 'trial' } : {});
  cleanup.push(() => lab.close());
  return { lab, fake, dataDir, async restart() {
    await lab.close();
    lab = await SessionService.create(config, fake.runtime);
    return lab;
  } };
}

it('renders inline without bash, corrects a failed call, persists a single bound receipt, and rejects modified history', async () => {
  const bad = { root: 'chart', components: [{ ...valid.components[0], props: { ...valid.components[0].props, resultRef: 'resource:missing' } }] };
  const env = await setup(index => index < 2 ? { tools: [{ name: 'ui_render', arguments: index === 0 ? bad : valid }] } : { text: '甲班工单较多。' });
  const session = await env.lab.createSession();
  const events: StreamEvent[] = [];
  await env.lab.start(session.id, '把甲班 12、乙班 8 画成柱图。').run(event => events.push(event));
  const tools = env.fake.calls[0].context.tools?.map(tool => tool.name) ?? [];
  expect(tools).toContain('ui_render');
  expect(tools).not.toContain('bash');
  expect(events.filter(event => event.type === 'assistant.updated' && event.preparingResultUi)).toHaveLength(1);
  const attempts = events.filter(event => event.type === 'tool.completed' && event.toolName === 'ui_render');
  expect(attempts.map(event => event.type === 'tool.completed' && event.isError)).toEqual([true, false]);
  expect(attempts[0]).toMatchObject({ text: expect.stringContaining('components[0]') });
  const cards = env.lab.get(session.id).messages.filter(item => item.uiRender);
  expect(cards).toHaveLength(1);
  expect(cards[0].uiRender?.components[0]).toMatchObject({ type: 'ChartView', data: { sourceKind: 'user_provided' } });
  expect((await env.restart()).get(session.id).messages.filter(item => item.uiRender)).toEqual(cards);
  const dir = join(env.dataDir, 'sessions');
  const file = (await readdir(dir)).find(name => name.endsWith(session.id + '.jsonl'))!;
  const path = join(dir, file);
  const lines = (await readFile(path, 'utf8')).trimEnd().split('\n').map(line => JSON.parse(line));
  expect(JSON.stringify(lines)).not.toContain('"preparingResultUi"');
  const success = lines.find(entry => entry.message?.details?.uiRender);
  success.message.details.uiRender.components[0].data.sourceKind = 'estimate';
  await writeFile(path, lines.map(line => JSON.stringify(line)).join('\n') + '\n');
  const restored = (await env.restart()).get(session.id);
  expect(restored.messages.some(item => item.uiRender)).toBe(false);
  expect(restored.messages.at(-1)?.text).toBe('甲班工单较多。');
});

it('cannot commit copied attachment values as inline observations in an actual request', async () => {
  const props = { ...valid.components[0].props, provenance: { sourceKind: 'user_provided', source: '工单.csv' } };
  const args = { ...valid, components: [{ ...valid.components[0], props }] };
  const env = await setup(index => index === 0 ? { tools: [{ name: 'ui_render', arguments: args }] } : { text: '未取得文件计算回执。' });
  const session = await env.lab.createSession();
  const csv = Buffer.from('班组,件数\n甲班,12\n乙班,8\n');
  const upload = await env.lab.files.createUpload(session.workspaceId, { name: '工单.csv', size: csv.length });
  await env.lab.files.receiveUpload(session.workspaceId, upload.uploadId, (async function* () { yield csv; })());
  const events: StreamEvent[] = [];
  await env.lab.start(session.id, '汇总附件工单并画图。', { uploadIds: [upload.uploadId] }).run(event => events.push(event));
  expect(events.find(event => event.type === 'tool.completed' && event.toolName === 'ui_render')).toMatchObject({ isError: true, text: expect.stringContaining('resultRef') });
  expect(env.lab.get(session.id).messages.some(message => message.uiRender)).toBe(false);
});

it('keeps result rendering out of isolated expert trials', async () => {
  const env = await setup(() => ({ text: '纯文字试用。' }), true);
  const session = await env.lab.createSession();
  await env.lab.start(session.id, '您好').run(() => {});
  expect(env.fake.calls[0].context.tools?.map(tool => tool.name)).not.toContain('ui_render');
  expect(env.fake.calls[0].context.systemPrompt).not.toContain('ui_render');
});

it('returns a field error for invalid fields that Pi would coerce in a complete tool call without deltas', async () => {
  const env = await setup(index => index < 2
    ? { tools: [{ name: 'ui_render', arguments: index ? valid : { ...valid, title: null } }] }
    : { text: '已展示用户提供的数据。' });
  const session = await env.lab.createSession();
  const events: StreamEvent[] = [];
  await env.lab.start(session.id, '展示两组用户提供的工单。').run(event => events.push(event));
  const attempts = events.filter(event => event.type === 'tool.completed' && event.toolName === 'ui_render');
  expect(attempts).toMatchObject([{ isError: true, text: expect.stringContaining('title') }, { isError: false, uiRender: { root: 'chart' } }]);
  expect((await env.restart()).get(session.id).messages.filter(message => message.uiRender)).toHaveLength(1);
});

it('associates early OpenAI argument deltas when the provider sends the call ID and name later', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'axon-ui-wire-'));
  cleanup.push(() => rm(dataDir, { recursive: true, force: true }));
  const config = testConfig(dataDir, { api: 'openai-completions' });
  const frame = (delta: object, finish_reason: string | null = null) =>
    'data: ' + JSON.stringify({ id: 'turn', object: 'chat.completion.chunk', model: config.model, created: 1, choices: [{ index: 0, delta, finish_reason }] }) + '\n\n';
  const done = 'data: [DONE]\n\n';
  const json = JSON.stringify(valid);
  const split = json.length - 2; // The chart object is closed. Only the array and top-level object are still open.
  let release!: () => void;
  const consumedPrefix = new Promise<void>(resolve => { release = resolve; });
  let requests = 0;
  vi.stubGlobal('fetch', async () => {
    const headers = { 'content-type': 'text/event-stream' };
    if (++requests > 1) return new Response(frame({ role: 'assistant', content: '完成' }) + frame({}, 'stop') + done, { headers });
    return new Response(new ReadableStream<Uint8Array>({ async start(controller) {
      const send = (data: string) => controller.enqueue(new TextEncoder().encode(data));
      send(frame({ role: 'assistant', tool_calls: [{ index: 0, type: 'function', function: { arguments: json.slice(0, split) } }] }));
      await consumedPrefix;
      send(frame({ tool_calls: [{ index: 0, id: 'late-id', function: { name: 'ui_render', arguments: json.slice(split) } }] }));
      send(frame({}, 'tool_calls') + done);
      controller.close();
    } }), { headers });
  });
  cleanup.push(async () => { release(); vi.unstubAllGlobals(); });
  const lab = await SessionService.create(config);
  cleanup.push(() => lab.close());
  const session = await lab.createSession();
  const events: StreamEvent[] = [];
  let updates = 0;
  let earlyPreview = false;
  await lab.start(session.id, '把两组工单数显示成柱图。').run(event => {
    events.push(event);
    if (event.type === 'assistant.updated' && ++updates === 2) {
      earlyPreview = events.some(item => item.type === 'ui.preview');
      release();
    }
  });
  expect(earlyPreview).toBe(false);
  expect(events.find(event => event.type === 'ui.preview')).toMatchObject({ toolCallId: 'late-id', uiRender: { root: 'chart' } });
  expect(events.find(event => event.type === 'tool.completed')).toMatchObject({ isError: false, toolCallId: 'late-id', uiRender: { root: 'chart' } });
  expect(lab.get(session.id).messages.filter(message => message.uiRender)).toHaveLength(1);
});
