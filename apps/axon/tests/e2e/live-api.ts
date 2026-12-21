import { createServer, request } from 'node:http';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import type { FastifyInstance } from 'fastify';

// Keep cookies and SSE on one browser origin without sharing Vite's fixed API port.
export async function liveApi(app: FastifyInstance, webOrigin: string) {
  const web = new URL(webOrigin);
  const server = createServer((incoming, outgoing) => {
    const path = incoming.url!;
    const target = path.startsWith('/api/') ? api : web;
    const headers = { ...incoming.headers, host: target.host };
    if (headers.origin === origin) headers.origin = web.origin;
    const upstream = request(target, { method: incoming.method, path, headers }, response => {
      outgoing.writeHead(response.statusCode!, response.headers);
      response.pipe(outgoing);
    });
    upstream.on('error', () => outgoing.destroy());
    outgoing.on('close', () => upstream.destroy());
    incoming.pipe(upstream);
  });
  app.addHook('onClose', async () => { server.close(); server.closeAllConnections(); });
  const api = new URL(await app.listen({ host: '127.0.0.1', port: 0 }));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
  return origin;
}
