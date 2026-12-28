import { createServer, request } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { expect, test } from '@playwright/test';
import { SessionService } from '../../src/session/session-service';
import { createApp } from '../../src/server/app';
import { fakeRuntime, testConfig } from '../pi/fake-runtime';

function gate() {
  let open!: () => void;
  const promise = new Promise<void>(resolve => { open = resolve; });
  return { open, promise };
}

test('丢失受理回包后找回同轮，断线期间通过状态追平，重连后通过 SSE 继续出字', async ({ page, baseURL }) => {
  test.setTimeout(60_000);
  const dir = await mkdtemp(join(tmpdir(), 'berserk-chat-reconnect-'));
  const config = testConfig(dir, { chatStreamReconnect: true });
  const offline = gate(), online = gate(), done = gate();
  let runs = 0;
  const fake = await fakeRuntime(config, context => {
    if (context.systemPrompt?.startsWith('预测用户')) return { text: 'NONE' };
    runs++;
    return { textChunks: (async function* () {
      yield '开头。';
      await offline.promise;
      yield '离线补齐。';
      await online.promise;
      yield '重连续写。';
      await done.promise;
      yield '结束。';
    })() };
  });
  const lab = await SessionService.create(config, fake.runtime);
  const session = await lab.createSession();
  // Pause after admission so the live checkpoint initially contains only the user text.
  const inputs = gate();
  const prepare = lab.files.prepareInputs.bind(lab.files);
  lab.files.prepareInputs = async (...args) => { await inputs.promise; return prepare(...args); };
  const app = await createApp(lab);
  const target = new URL(await app.listen({ port: 0, host: '127.0.0.1' }));
  const sessionPath = '/api/sessions/' + session.id;
  const subscriptions: string[] = [];
  let sends = 0, receiptReads = 0, stateReads = 0, blockedReads = 0;
  const stateResponses: Array<{query: string | null; scope: string; status: string}> = [];
  let rejectedScope = false;
  let disconnect: (() => void) | undefined;
  let allowSse = true, allowReads = true;
  const proxy = createServer((incoming, outgoing) => {
    const url = new URL(incoming.url!, target);
    const path = url.pathname;
    const isApi = path.startsWith('/api/');
    const isStream = path.startsWith(sessionPath + '/requests/') && path.endsWith('/events');
    const isState = path.startsWith(sessionPath + '/requests/') && path.endsWith('/state');
    const isSend = incoming.method === 'POST' && [sessionPath + '/submissions', sessionPath + '/messages'].includes(path);
    if (isSend) sends++;
    if (path.startsWith(sessionPath + '/submissions/')) receiptReads++;
    if (isState) stateReads++;
    if ((isState || path === sessionPath) && !allowReads) blockedReads++;
    if ((isStream && !allowSse) || ((isState || path === sessionPath) && !allowReads)) {
      outgoing.writeHead(503); outgoing.end(); return;
    }
    if (isState && url.searchParams.get('scope') === 'turn' && !rejectedScope) {
      rejectedScope = true;
      outgoing.writeHead(400); outgoing.end(); return;
    }
    const upstream = isApi ? target : new URL(baseURL!);
    const headers = { ...incoming.headers, host: upstream.host };
    if (isApi && headers.origin) headers.origin = 'http://127.0.0.1:' + config.port;
    const forward = request(new URL(incoming.url!, upstream), { method: incoming.method, headers }, response => {
      // Truncate an acknowledged response mid-body. A reset before any headers
      // can trigger a transparent socket retry in Chrome and skip the lookup path.
      if (isSend && sends === 1 && response.statusCode === 202) {
        response.resume();
        outgoing.writeHead(202, response.headers);
        outgoing.write('{', () => outgoing.destroy());
        return;
      }
      if (isStream && response.statusCode === 200) {
        subscriptions.push(path);
        disconnect = () => outgoing.destroy();
      }
      if (isState && response.statusCode === 200) {
        const chunks: Buffer[] = [];
        response.on('data', chunk => chunks.push(chunk));
        response.on('end', () => {
          const state = JSON.parse(Buffer.concat(chunks).toString());
          stateResponses.push({query: url.searchParams.get('baseLeaf'), scope: state.scope, status: state.status});
        });
      }
      outgoing.writeHead(response.statusCode!, response.headers);
      response.pipe(outgoing);
    });
    forward.on('error', () => outgoing.destroy());
    outgoing.on('close', () => forward.destroy());
    incoming.pipe(forward);
  });
  await new Promise<void>(resolve => proxy.listen(0, '127.0.0.1', resolve));
  const origin = 'http://127.0.0.1:' + (proxy.address() as AddressInfo).port;
  try {
    await page.goto(origin + '/?session=' + session.id);
    const input = page.getByRole('textbox', { name: '发送消息', exact: true });
    const png = await page.screenshot({ clip: { x: 0, y: 0, width: 96, height: 64 } });
    await page.getByLabel('选择附件', { exact: true }).setInputFiles({ name: '截图.png', mimeType: 'image/png', buffer: png });
    const draft = page.getByLabel('消息附件');
    await expect(draft.locator('.chat-file-open')).toBeEnabled();
    const thumbnail = draft.locator('.chat-file-mini img');
    await expect(thumbnail).toHaveJSProperty('naturalWidth', 96);
    const local = await thumbnail.getAttribute('src');
    await input.fill('分四段给出验证回复');
    await input.press('Enter');
    const admitted = page.locator('article[data-work-message-id$=":user"]');
    await expect(admitted.locator('.chat-file-mini img')).toHaveAttribute('src', local!, { timeout: 12_000 });
    inputs.open();
    const reply = page.getByLabel('Axon 的回复', { exact: true });
    await expect(reply).toHaveText('开头。', { timeout: 12_000 });
    await expect(admitted.locator('.chat-file-mini img')).toHaveAttribute('src', local!);
    await expect.poll(() => receiptReads).toBeGreaterThan(0);
    const path = sessionPath + '/requests/' + lab.get(session.id).active!.requestId + '/events';
    expect(subscriptions).toEqual([path]);
    allowSse = false;
    disconnect!();
    offline.open();
    await expect(reply).toHaveText('开头。离线补齐。', { timeout: 12_000 });
    const before = stateReads;
    const responsesBeforeReconnect = stateResponses.length;
    allowSse = true;
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await expect.poll(() => subscriptions.length, { timeout: 15_000 }).toBe(2);
    await expect.poll(() => stateReads).toBeGreaterThan(before);
    await expect.poll(() => stateResponses.slice(responsesBeforeReconnect)).toContainEqual({
      query: session.historyLeaf ?? '', scope: 'turn', status: 'active',
    });
    expect(rejectedScope).toBe(true);
    expect(stateResponses).toContainEqual({query: null, scope: 'full', status: 'active'});
    allowReads = false;
    online.open();
    await expect(reply).toHaveText('开头。离线补齐。重连续写。');
    // Three former 1.8s polling periods must pass without a detail or state GET.
    await new Promise(resolve => setTimeout(resolve, 5600));
    expect(blockedReads).toBe(0);
    expect(subscriptions).toEqual([path, path]);
    allowReads = true;
    const second = await page.context().newPage();
    await second.goto(origin + '/?session=' + session.id);
    const secondReply = second.getByLabel('Axon 的回复', { exact: true });
    await expect(secondReply).toHaveText('开头。离线补齐。重连续写。');
    await expect.poll(() => subscriptions.length).toBeGreaterThanOrEqual(3);
    const countBeforeReload = subscriptions.length;
    await page.reload();
    await expect(reply).toHaveText('开头。离线补齐。重连续写。');
    await expect.poll(() => subscriptions.length).toBeGreaterThan(countBeforeReload);
    await page.goto('about:blank');
    done.open();
    await expect(secondReply).toHaveText('开头。离线补齐。重连续写。结束。');
    await expect(second.getByRole('button', { name: '停止回复' })).toHaveCount(0);
    await expect.poll(() => stateResponses).toContainEqual({query: session.historyLeaf ?? '', scope: 'turn', status: 'succeeded'});
    await second.close();
    expect(new Set(subscriptions)).toEqual(new Set([path]));
    expect(sends).toBe(1);
    expect(runs).toBe(1);
    expect(lab.get(session.id).messages.filter(message => message.role === 'user')).toHaveLength(1);
  } finally {
    inputs.open(); offline.open(); online.open(); done.open();
    await page.goto('about:blank');
    proxy.closeAllConnections();
    await new Promise<void>(resolve => proxy.close(() => resolve()));
    await app.close();
    await rm(dir, { recursive: true, force: true });
  }
});
