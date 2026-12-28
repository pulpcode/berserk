import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { AgentSession } from '@earendil-works/pi-coding-agent';
import { createApp } from '../src/server/app.js';
import { SessionService } from '../src/session/session-service.js';
import { fakeRuntime, testConfig } from './pi/fake-runtime.js';

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const close of cleanup.splice(0).reverse()) await close();
});

async function setup(waitForAbort = false) {
  const dir = await mkdtemp(join(tmpdir(), 'axon-chat-attachment-'));
  cleanup.push(() => rm(dir, { recursive: true, force: true }));
  const config = { ...testConfig(dir), chatStreamReconnect: true };
  const fake = await fakeRuntime(config, () => waitForAbort ? { waitForAbort } : { text: '已处理' });
  async function open() {
    const lab = await SessionService.create(config, fake.runtime);
    const app = await createApp(lab);
    cleanup.push(() => app.close());
    return { lab, app };
  }
  const { lab, app } = await open();
  const { id, workspaceId } = await lab.createSession();
  const url = '/api/workspaces/' + workspaceId;
  const sessions = '/api/sessions/';
  const input = (inputId: string, sessionId = id) => sessions + sessionId + '/inputs/' + inputId + '/content?preview=1';
  const draft = async (content: string) => {
    const bytes = Buffer.from(content);
    const { uploadId } = await lab.files.createUpload(workspaceId, { name: '材料.md', size: bytes.length, purpose: 'chat' });
    await lab.files.receiveUpload(workspaceId, uploadId, (async function* () { yield bytes; })());
    return uploadId;
  };
  return { lab, app, open, fake, id, workspaceId, url, draft, input, sessionUrl: sessions + id };
}

it('binds ordered sources to a single native user entry across receipt replay and restart', async () => {
  const { app, lab, fake, id, workspaceId, draft, input, url, sessionUrl, open } = await setup();
  const first = await draft('PRIVATE_BODY_ONE');
  const second = await draft('PRIVATE_BODY_TWO');
  await writeFile(join(lab.files.filesDirectory(workspaceId), '材料.md'), 'PROJECT_BODY');
  expect((await app.inject(input(first))).statusCode).toBe(404);
  const payload = { text: '请比较', submissionId: randomUUID(), attachments: [{ uploadId: second }, { path: '材料.md' }, { uploadId: first }] };
  const submit = () => app.inject({ method: 'POST', url: sessionUrl + '/submissions', payload });
  const receipt = await submit();
  expect(receipt.statusCode).toBe(202);
  expect((await submit()).json().requestId).toBe(receipt.json().requestId);
  await vi.waitFor(() => expect(lab.get(id).lastResult?.status).toBe('succeeded'));
  const users = lab.get(id).messages.filter(message => message.role === 'user');
  expect(users).toHaveLength(1);
  expect(users[0]?.attachments).toMatchObject([{ inputId: second, source: 'input' }, { source: 'project' }, { inputId: first, source: 'input' }]);
  const context = JSON.stringify(fake.calls[0].context.messages);
  expect(context).toContain('/inputs/' + first + '/材料.md');
  expect(context).toContain('/project/材料.md');
  expect(context).not.toMatch(/PRIVATE_BODY|PROJECT_BODY/);
  expect((await app.inject(input(second))).payload).toBe('PRIVATE_BODY_TWO');
  expect((await app.inject(url + '/files')).json().entries).toHaveLength(1);
  const other = await lab.createSession(workspaceId);
  expect((await app.inject(input(first, other.id))).statusCode).toBe(404);
  await lab.start(other.id, '读取', { attachments: [{ inputId: first }] }).run();
  expect(lab.get(other.id).messages.filter(message => message.role === 'user')).toHaveLength(0);
  await app.close();
  const restored = await open();
  expect(restored.lab.get(id).isolatedFiles).toBe(true);
  expect(restored.lab.get(id).messages.filter(message => message.role === 'user')).toEqual(users);
  expect((await restored.app.inject(input(first))).payload).toBe('PRIVATE_BODY_ONE');
  expect(fake.calls).toHaveLength(1);
});

it('preserves the draft on invalid sources, schema ambiguity and cancellation before append', async () => {
  const { lab, app, workspaceId, id, draft, input, url, sessionUrl } = await setup();
  const uploadId = await draft('DRAFT');
  const attachments = [{ uploadId }];
  const post = (extra: object) => app.inject({ method: 'POST', url: sessionUrl + '/messages', payload: { text: '处理', attachments, ...extra } });
  expect((await post({ fileRefs: [{ path: '材料.md' }] })).statusCode).toBe(400);
  expect((await post({ attachments: [{ uploadId, path: '材料.md' }] })).statusCode).toBe(400);
  await writeFile(join(lab.files.filesDirectory(workspaceId), '材料.md'), 'changed');
  await lab.start(id, '版本已变化', { attachments: [...attachments, { path: '材料.md', hash: '0'.repeat(64) }] }).run();
  expect(lab.get(id).lastResult?.status).toBe('failed');
  const turn = lab.start(id, '放弃', { attachments });
  lab.cancel(id, turn.requestId);
  await turn.run();
  expect((await app.inject(url + '/uploads/' + uploadId + '/content?preview=1')).payload).toBe('DRAFT');
  expect((await app.inject(input(uploadId))).statusCode).toBe(404);
  expect(lab.get(id).messages.some(message => message.role === 'user')).toBe(false);
  await lab.start(id, '重试', { attachments }).run();
  expect((await app.inject(input(uploadId))).payload).toBe('DRAFT');
});

it('keeps a sent original when the user stops the reply', async () => {
  const { lab, fake, app, id, draft, input } = await setup(true);
  const uploadId = await draft('SENT');
  const turn = lab.start(id, '确认', { attachments: [{ uploadId }] });
  const running = turn.run();
  await vi.waitFor(() => expect(fake.calls).toHaveLength(1));
  lab.cancel(id, turn.requestId);
  await running;
  expect(lab.get(id).lastResult?.status).toBe('cancelled');
  expect((await app.inject(input(uploadId))).payload).toBe('SENT');
});

it('preserves shared workspace bindings and original reference paths when they gain new chat attachments', async () => {
  const { app, lab, workspaceId, draft, fake, open, input } = await setup();
  const shared = await lab.createSession(workspaceId, undefined, undefined, randomUUID());
  expect(shared.isolatedFiles).toBe(false);
  const path = '旧资料.md';
  await writeFile(join(lab.files.filesDirectory(workspaceId), path), '原项目内容');
  await lab.start(shared.id, '旧引用', { fileRefs: [{ path }] }).run();
  const uploadId = await draft('对话内容');
  await lab.start(shared.id, '继续', { attachments: [{ path }, { uploadId }] }).run();
  const messages = JSON.stringify(fake.calls[1].context.messages);
  expect(messages).toContain('/workspace/' + path);
  expect(messages).toContain('/inputs/' + uploadId + '/材料.md');
  expect(messages).not.toContain('/project/');
  await app.close();
  const restored = await open();
  const snapshot = restored.lab.get(shared.id);
  expect(snapshot.isolatedFiles).toBe(false);
  expect(snapshot.messages.filter(message => message.role === 'user')).toHaveLength(2);
  expect((await restored.app.inject(input(uploadId, shared.id))).payload).toBe('对话内容');
  expect(await readFile(join(restored.lab.files.filesDirectory(workspaceId), path), 'utf8')).toBe('原项目内容');
});

it('uses the persisted native message to finish an interrupted commit without resending', async () => {
  const { lab, app, fake, id, draft, input, open } = await setup();
  const uploadId = await draft('RECOVERED');
  vi.spyOn(lab.files, 'settleInputs').mockRejectedValueOnce(new Error('interrupted'));
  await lab.start(id, '核对', { attachments: [{ uploadId }] }).run();
  expect(lab.get(id).recoveryWarning).toBeTruthy();
  await app.close();
  const count = fake.calls.length;
  const restored = await open();
  expect((await restored.app.inject(input(uploadId))).payload).toBe('RECOVERED');
  expect(restored.lab.get(id).messages.filter(message => message.role === 'user')).toHaveLength(1);
  expect(fake.calls).toHaveLength(count);
});

it('does not expose a file reference left by a failure before the native user entry', async () => {
  const { app, lab, id, draft, fake, open, url } = await setup();
  const uploadId = await draft('未发送');
  vi.spyOn(AgentSession.prototype, 'prompt').mockRejectedValueOnce(new Error('stop before append'));
  await lab.start(id, '未发出', { attachments: [{ uploadId }] }).run();
  expect(lab.get(id).messages.some(message => message.role === 'user')).toBe(false);
  await app.close();
  const restored = await open();
  await restored.lab.start(id, '新的问题').run();
  expect(fake.calls).toHaveLength(1);
  expect(JSON.stringify(fake.calls[0].context.messages)).not.toContain(uploadId);
  expect((await restored.app.inject(url + '/uploads/' + uploadId + '/content?preview=1')).payload).toBe('未发送');
});

it('blocks recovery when a valid-looking reservation points at a different draft', async () => {
  const { app, lab, id, draft, input, open, workspaceId } = await setup();
  const selected = await draft('已选');
  const unrelated = await draft('不应进入会话');
  const storage = lab.files.storageDirectory(workspaceId);
  vi.spyOn(lab.files, 'settleInputs').mockRejectedValueOnce(new Error('interrupted'));
  await lab.start(id, '核对', { attachments: [{ uploadId: selected }] }).run();
  await app.close();
  const path = join(storage, 'reservations', id + '.json');
  const pending = JSON.parse(await readFile(path, 'utf8'));
  await writeFile(path, JSON.stringify({ ...pending, drafts: [unrelated] }));
  const restored = await open();
  expect(restored.lab.get(id).recoveryWarning).toContain('附件归档');
  expect((await restored.app.inject(input(unrelated))).statusCode).toBe(404);
  expect(await readFile(join(storage, 'drafts', selected, '材料.md'), 'utf8')).toBe('已选');
  expect(await readFile(join(storage, 'drafts', unrelated, '材料.md'), 'utf8')).toBe('不应进入会话');
});
