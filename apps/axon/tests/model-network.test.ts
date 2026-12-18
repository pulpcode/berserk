import { once } from 'node:events';
import { createServer, type IncomingHttpHeaders } from 'node:http';
import { afterEach, expect, it, vi } from 'vitest';
import { discoverPlatformModels, testPlatformConnection } from '../src/server/model-discovery.js';
import { createModelFetch, createModelLookup, isAllowedModelAddress } from '../src/server/model-network.js';

const servers: ReturnType<typeof createServer>[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map(server => {
    server.closeAllConnections();
    return new Promise<void>(resolve => server.close(() => resolve()));
  }));
});

async function fixture() {
  const requests: IncomingHttpHeaders[] = [];
  const server = createServer((req, res) => {
    requests.push(req.headers);
    if (req.url === '/redirect') return res.writeHead(307, {location: '/v1/models'}).end();
    if (req.url === '/big') {
      res.write(' '.repeat(512 * 1024));
      return res.end('{"data":[]}');
    }
    res.end(JSON.stringify({ data: [{id: 'demo', name: 'Demo'}] }));
  });
  servers.push(server);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No address');
  const baseUrl = 'http://localhost:' + address.port + '/v1';
  return { requests, platform: { baseUrl, api: 'openai-completions', httpConfirmed: true } as const };
}

it('admits public, local and private unicast, but excludes special and metadata addresses', () => {
  for (const ip of ['127.0.0.1', '10.2.3.4', '172.16.0.2', '192.168.0.2', '::1', '::ffff:127.0.0.1', 'fd01::1', '1.1.1.1', '2606:4700:4700::1111']) {
    expect(isAllowedModelAddress(ip), ip).toBe(true);
  }
  for (const ip of ['0.0.0.0', '::', '169.254.169.254', '168.63.129.16', '100.100.100.200', 'fe80::1', 'fd00:ec2::254', '::ffff:169.254.169.254', '224.0.0.1', 'ff02::1']) {
    expect(isAllowedModelAddress(ip), ip).toBe(false);
  }
});

it('checks every answer once per dial and rejects mixed or changed DNS answers', async () => {
  const good = { address: '172.17.0.2', family: 4 };
  const bad = { address: '169.254.169.254', family: 4 };
  const resolve = vi.fn().mockResolvedValueOnce([good]).mockResolvedValueOnce([good, bad]).mockResolvedValueOnce([bad]);
  const lookup = createModelLookup(resolve);
  const dial = () => new Promise((yes, no) => lookup('ollama', { all: true }, (error, addresses) => error ? no(error) : yes(addresses)));
  await expect(dial()).resolves.toEqual([good]);
  await expect(dial()).rejects.toThrow('策略');
  await expect(dial()).rejects.toThrow('策略');
  expect(resolve).toHaveBeenCalledTimes(3);
});

it('rejects unconfirmed HTTP, disallowed IP literals and off-origin requests before dispatch', async () => {
  const send = vi.fn<typeof fetch>();
  for (const baseUrl of ['http://localhost', 'https://[::ffff:a9fe:a9fe]', 'https://168.63.129.16']) {
    await expect(createModelFetch({ baseUrl }, send)(baseUrl)).rejects.toThrow('策略');
  }
  await expect(createModelFetch({ baseUrl: 'https://one.invalid' }, send)('https://two.invalid')).rejects.toThrow('策略');
  expect(send).not.toHaveBeenCalled();
});

it.each(['openai-completions', 'anthropic-messages'] as const)('probes and lists %s via local HTTP with and without credentials', async api => {
  const {platform, requests} = await fixture();
  const anonymous = { ...platform, api, authMode: 'none' as const };
  await expect(testPlatformConnection(anonymous, '')).resolves.toMatchObject({ok:true, discoveredCount:1});
  await expect(discoverPlatformModels(anonymous, '')).resolves.toEqual([{id:'demo', name:'Demo'}]);
  await (await createModelFetch(anonymous)(new Request(platform.baseUrl, { headers: { Authorization: 'Bearer ignored', 'x-api-key': 'ignored' } }))).text();
  expect(requests).toHaveLength(3);
  for (const headers of requests) {
    expect(headers.authorization).toBeUndefined();
    expect(headers['x-api-key']).toBeUndefined();
  }
  if (api === 'anthropic-messages') expect(requests[0]['anthropic-version']).toBe('2023-06-01');
  await expect(testPlatformConnection({...platform, api}, 'example-key')).resolves.toMatchObject({ ok:true });
  expect(requests[3]).toMatchObject(api === 'anthropic-messages' ? { 'x-api-key':'example-key' } : {authorization:'Bearer example-key'});
});

it('refuses redirects and limits decoded directory response bytes', async () => {
  const {platform, requests} = await fixture();
  await expect(testPlatformConnection({...platform, modelsPath:'/redirect'}, 'example-key')).resolves.toMatchObject({ok:false, category:'policy'});
  expect(requests).toHaveLength(1);
  await expect(discoverPlatformModels({...platform, modelsPath:'/big'}, 'example-key')).rejects.toThrow('上限');
});

it.each([['ENOTFOUND','dns'],['ECONNREFUSED','network'],['ETIMEDOUT','timeout'],['DEPTH_ZERO_SELF_SIGNED_CERT','tls']])('sanitizes nested %s failures', async (code,category) => {
  const transport = () => vi.fn<typeof fetch>().mockRejectedValue(new Error('example-key', { cause: { code } }));
  const result = await testPlatformConnection({ baseUrl:'https://example.invalid',api:'openai-completions' }, 'example-key', transport);
  expect(result).toMatchObject({ok:false, category});
  expect(result.message).not.toContain('example-key');
});
