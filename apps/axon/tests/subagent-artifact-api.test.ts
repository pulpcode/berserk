import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { AccessStore } from '../src/access/store.js';
import { openDatabase } from '../src/access/database.js';
import type { AuthSession } from '../src/contracts/access.js';
import { SessionService } from '../src/session/session-service.js';
import { saveSubagentArtifact } from '../src/pi/subagent-artifacts.js';
import { createApp } from '../src/server/app.js';
import { fakeRuntime, testConfig } from './pi/fake-runtime.js';

const cleanup: Array<() => Promise<unknown>> = [];
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close(); });

it('downloads and safely previews a verified candidate only through its real parent session and seat', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'berserk-candidate-api-'));
  cleanup.push(() => rm(dir, { recursive: true, force: true }));
  const db = await openDatabase(dir);
  const access = new AccessStore(db);
  const password = 'artifact-test-password';
  try {
    for (const seat of ['alpha', 'bravo']) await access.saveAccount({ username: seat, displayName: seat, seatId: seat, seatName: seat,
      password, createPublicTask: false, manageModelSettings: false });
  } finally { db.close(); }
  const config = testConfig(dir, { auth: { secret: 'artifact-test-only-signing-secret-at-least-32-characters', sessionMs: 28800000 } });
  const full = '# 分析'.repeat(3000);
  const fake = await fakeRuntime(config, (_context, index) => index === 0 ? { tools: [{ name: 'subagent', arguments: { agent: 'analyst', task: '分析' } }] } : { text: index === 1 ? full : '完成' });
  const lab = await SessionService.create(config, fake.runtime); const app = await createApp(lab); cleanup.push(() => app.close());
  async function login(seatId: string) {
    const first = await app.inject('/api/auth/session');
    const response = await app.inject({ method: 'POST', url: '/api/auth/login', headers: {
      cookie: first.cookies.map(item => item.name + '=' + item.value).join('; '), origin: 'http://localhost:4310', 'x-csrf-token': first.json<AuthSession>().csrf!,
    }, payload: { seatId, password } });
    expect(response.statusCode, response.body).toBe(200);
    return { cookie: response.cookies.map(item => item.name + '=' + item.value).join('; ') };
  }
  const alpha = await login('alpha'), bravo = await login('bravo');
  const actor = lab.access!.identityForSeat('alpha')!;
  const task = lab.access!.create(actor, { title: '候选产物核验', goal: '', visibility: 'private', clientActionId: randomUUID() });
  const workspace = await lab.workspaces.ensureWorkspace(task.id, 'alpha', task.title);
  const session = await lab.createSession(workspace.id, 'alpha', undefined, undefined, undefined, { userId: actor.userId });
  await lab.start(session.id, '请委派分析', {}, 'alpha', undefined, actor.userId).run(() => {});
  const child = lab.get(session.id, 'alpha').subagents![0];
  const owner = { workspaceId: session.workspaceId, seatId: 'alpha', sessionId: session.id, requestId: child.parentRequestId, subagentId: child.subagentId };
  const ref = child.artifacts![0];
  const unlisted = await saveSubagentArtifact(lab.files, owner, { kind: 'full_output', name: '完整结论.md', text: '# 分析' });
  const url = '/api/sessions/' + session.id + '/subagents/' + child.subagentId + '/artifacts/' + ref.artifactId;
  const get = (path: string) => app.inject({ url: path, headers: alpha });
  const download = await get(url);
  expect(download.statusCode).toBe(200); expect(download.payload).toBe(full);
  expect((await get(url.replace(ref.artifactId, unlisted.artifactId))).statusCode).toBe(404);
  expect(download.headers['content-disposition']).toContain('attachment');
  const preview = await get(url + '?preview=1');
  expect(preview.statusCode).toBe(200); expect(preview.headers['content-type']).toContain('text/plain');
  expect(preview.headers['content-security-policy']).toContain('sandbox');
  expect((await app.inject(url)).statusCode).toBe(401);
  expect((await app.inject({ url, headers: bravo })).statusCode).toBe(404);
  const second = await lab.createSession(session.workspaceId, 'alpha', undefined, undefined, undefined, { userId: actor.userId });
  expect((await get(url.replace(session.id, second.id))).statusCode).toBe(404);
  expect((await get(url.replace(child.subagentId, randomUUID()))).statusCode).toBe(404);
  expect((await get(url.replace(ref.artifactId, randomUUID()))).statusCode).toBe(404);
  const path = join(lab.files.storageDirectory(session.workspaceId, 'alpha'), 'subagent-artifacts', owner.requestId, child.subagentId, ref.artifactId + '-' + ref.name);
  await writeFile(path, '# 变更');
  expect((await get(url)).statusCode).toBe(409);
});
