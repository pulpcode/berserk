import { randomUUID, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { WebSocketServer, WebSocket } from 'ws';
import { RequestError } from '../contracts/errors.js';
import {
  LIVEVIEW_WS_CLOSE_AUTH_EXPIRED,
  LIVEVIEW_WS_CLOSE_CLOSED,
  type ManagedBrowserClientMessage,
  type ManagedBrowserServerMessage,
} from '../contracts/managed-browser.js';
import type { SessionService } from '../session/session-service.js';
import type { LiveViewClientHandle } from '../session/managed-browser-manager.js';
import { workspaceIdentityOf } from './auth.js';
import type { apiScope } from './seat-scope.js';

function parseCookies(raw: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!raw) return out;
  for (const part of raw.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) out[key] = val;
  }
  return out;
}

function safeEqual(a: string | undefined, b: string | undefined): boolean {
  if (!a || !b) return false;
  const ab = Buffer.from(a, 'utf8');
  const bb = Buffer.from(b, 'utf8');
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

function parseClientMessage(raw: string): ManagedBrowserClientMessage | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const obj = parsed as Record<string, unknown>;
  switch (obj.type) {
    case 'frameAck':
      if (typeof obj.frameSeq === 'number' && Number.isInteger(obj.frameSeq) && obj.frameSeq >= 0) {
        return { type: 'frameAck', frameSeq: obj.frameSeq };
      }
      return null;
    case 'resize':
      if (typeof obj.width === 'number' && typeof obj.height === 'number' && Number.isFinite(obj.width) && Number.isFinite(obj.height)) {
        return { type: 'resize', width: obj.width, height: obj.height };
      }
      return null;
    case 'mouse':
      if ((obj.action === 'move' || obj.action === 'down' || obj.action === 'up')
        && typeof obj.x === 'number' && typeof obj.y === 'number'
        && Number.isFinite(obj.x) && Number.isFinite(obj.y)) {
        return {
          type: 'mouse',
          action: obj.action,
          x: obj.x,
          y: obj.y,
          ...(obj.button === 'left' || obj.button === 'middle' || obj.button === 'right' || obj.button === 'none' ? { button: obj.button } : {}),
          ...(typeof obj.buttons === 'number' ? { buttons: obj.buttons } : {}),
          ...(typeof obj.clickCount === 'number' ? { clickCount: obj.clickCount } : {}),
        };
      }
      return null;
    case 'wheel':
      if (typeof obj.x === 'number' && typeof obj.y === 'number'
        && typeof obj.deltaX === 'number' && typeof obj.deltaY === 'number') {
        return { type: 'wheel', x: obj.x, y: obj.y, deltaX: obj.deltaX, deltaY: obj.deltaY };
      }
      return null;
    case 'insertText':
      if (typeof obj.text === 'string' && obj.text.length <= 8192) {
        return { type: 'insertText', text: obj.text };
      }
      return null;
    case 'key':
      if ((obj.action === 'down' || obj.action === 'up') && typeof obj.key === 'string' && obj.key.length <= 64) {
        return {
          type: 'key',
          action: obj.action,
          key: obj.key,
          ...(typeof obj.code === 'string' && obj.code.length <= 64 ? { code: obj.code } : {}),
          ...(typeof obj.windowsVirtualKeyCode === 'number' ? { windowsVirtualKeyCode: obj.windowsVirtualKeyCode } : {}),
          ...(typeof obj.modifiers === 'number' ? { modifiers: obj.modifiers } : {}),
        };
      }
      return null;
    default:
      return null;
  }
}

function rejectUpgrade(socket: Duplex, status: number, message: string): void {
  if (!socket.destroyed) {
    socket.write(`HTTP/1.1 ${status} ${message}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
    socket.destroy();
  }
}

export async function managedBrowserRoutes(
  app: FastifyInstance,
  lab: SessionService,
  scope: ReturnType<typeof apiScope>,
  options: { trustedOrigins: Set<string>; rootServer: FastifyInstance },
): Promise<void> {
  const uuid = { type: 'string', format: 'uuid' };
  const querystring = { type: 'object', additionalProperties: false };
  const base = `${scope.base}/sessions/:id/managed-browser`;
  const sessionParams = scope.params({ id: uuid });
  const ticketBindings = new Map<string, { authSessionId?: string; cookieValue?: string; userId?: string }>();

  function resolveActor(request: FastifyRequest, sessionId: string) {
    const seatId = scope.seat(request);
    const userId = lab.access ? workspaceIdentityOf(request).userId : undefined;
    if ((request.authValid && !request.authValid())
      || (userId && lab.access?.workspaceIdentity(userId)?.seatId !== seatId)) {
      throw new RequestError('AUTH_REQUIRED', '登录已失效，请重新登录。', 401);
    }
    lab.assertTurnAccess(sessionId, seatId);
    const session = lab.get(sessionId, seatId);
    return {
      seatId,
      workspaceId: session.workspaceId,
      userId,
      actorUserId: userId ?? `seat:${seatId}`,
    };
  }

  function requireManager() {
    if (!lab.managedBrowser) {
      throw new RequestError('BROWSER_UNAVAILABLE', '当前服务未启用托管浏览器。', 503);
    }
    return lab.managedBrowser;
  }

  app.get<{ Params: { id: string } }>(base, { schema: { params: sessionParams, querystring } }, async request => {
    const { seatId, actorUserId } = resolveActor(request, request.params.id);
    const manager = lab.managedBrowser;
    if (!manager) return { status: { enabled: false, available: false, reason: '托管浏览器未启用。' }, instance: null };
    return {
      status: manager.status(),
      instance: manager.getSnapshot(request.params.id, actorUserId, seatId),
    };
  });

  app.post<{ Params: { id: string }; Body: { replaceExisting?: boolean } }>(base, {
    schema: {
      params: sessionParams,
      querystring,
      body: { type: 'object', additionalProperties: false, properties: { replaceExisting: { type: 'boolean' } } },
    },
    preValidation: async request => { request.body ??= {}; },
  }, async (request, reply) => {
    const { seatId, workspaceId, actorUserId } = resolveActor(request, request.params.id);
    const manager = requireManager();
    const state = await manager.ensureInstance(
      { sessionId: request.params.id, workspaceId, seatId, actorUserId },
      { replaceExisting: request.body.replaceExisting === true, initiatedBy: 'user' },
    );
    return reply.code(200).send(state);
  });

  app.delete<{ Params: { id: string } }>(base, { schema: { params: sessionParams, querystring } }, async request => {
    const { seatId, actorUserId } = resolveActor(request, request.params.id);
    const manager = lab.managedBrowser;
    if (!manager) return { ok: true };
    // Verify ownership before destroying
    manager.getSnapshot(request.params.id, actorUserId, seatId);
    await manager.destroySession(request.params.id);
    return { ok: true };
  });

  app.post<{ Params: { id: string }; Body: { action: 'takeover' | 'handback'; exitPrivacy?: boolean } }>(`${base}/control`, {
    schema: {
      params: sessionParams,
      querystring,
      body: {
        type: 'object',
        additionalProperties: false,
        required: ['action'],
        properties: {
          action: { enum: ['takeover', 'handback'] },
          exitPrivacy: { type: 'boolean' },
        },
      },
    },
  }, async request => {
    const { seatId, actorUserId } = resolveActor(request, request.params.id);
    const adapter = requireManager().getAdapter(request.params.id, actorUserId, seatId);
    if (!adapter) throw new RequestError('BROWSER_UNAVAILABLE', '当前会话尚未启动托管浏览器。', 404);
    return request.body.action === 'takeover'
      ? adapter.takeover()
      : adapter.handback(request.body.exitPrivacy === true);
  });

  app.post<{ Params: { id: string }; Body: { paused: boolean } }>(`${base}/privacy`, {
    schema: {
      params: sessionParams,
      querystring,
      body: { type: 'object', additionalProperties: false, required: ['paused'], properties: { paused: { type: 'boolean' } } },
    },
  }, async request => {
    const { seatId, actorUserId } = resolveActor(request, request.params.id);
    const adapter = requireManager().getAdapter(request.params.id, actorUserId, seatId);
    if (!adapter) throw new RequestError('BROWSER_UNAVAILABLE', '当前会话尚未启动托管浏览器。', 404);
    return adapter.setPrivacyPaused(request.body.paused);
  });

  app.post<{ Params: { id: string }; Body: { state: 'closed' } }>(`${base}/view`, {
    schema: {
      params: sessionParams,
      querystring,
      body: { type: 'object', additionalProperties: false, required: ['state'], properties: { state: { const: 'closed' } } },
    },
  }, async request => {
    const { seatId, actorUserId } = resolveActor(request, request.params.id);
    const adapter = requireManager().getAdapter(request.params.id, actorUserId, seatId);
    if (!adapter) throw new RequestError('BROWSER_UNAVAILABLE', '当前会话尚未启动托管浏览器。', 404);
    await adapter.closeView();
    return adapter.snapshot();
  });

  app.post<{ Params: { id: string }; Body: { action: 'goto' | 'back' | 'forward' | 'reload'; url?: string } }>(`${base}/navigate`, {
    schema: {
      params: sessionParams,
      querystring,
      body: {
        type: 'object',
        additionalProperties: false,
        required: ['action'],
        properties: {
          action: { enum: ['goto', 'back', 'forward', 'reload'] },
          url: { type: 'string', maxLength: 2048 },
        },
      },
    },
  }, async request => {
    const { seatId, actorUserId } = resolveActor(request, request.params.id);
    const adapter = requireManager().getAdapter(request.params.id, actorUserId, seatId);
    if (!adapter) throw new RequestError('BROWSER_UNAVAILABLE', '当前会话尚未启动托管浏览器。', 404);
    return adapter.humanNavigate(request.body.action, request.body.url);
  });

  app.post<{ Params: { id: string }; Body: { transfer?: boolean } }>(`${base}/liveview-ticket`, {
    schema: {
      params: sessionParams,
      querystring,
      body: { type: 'object', additionalProperties: false, properties: { transfer: { type: 'boolean' } } },
    },
    preValidation: async request => { request.body ??= {}; },
  }, async request => {
    const { seatId, userId, actorUserId } = resolveActor(request, request.params.id);
    const manager = requireManager();
    const cookies = parseCookies(request.headers.cookie);
    const cookieValue = cookies['axon.session'];
    const authSessionId = request.session?.sessionId;
    const issued = manager.issueLiveViewTicket({
      sessionId: request.params.id,
      actorUserId,
      seatId,
      viewId: typeof request.headers['x-axon-view'] === 'string' ? request.headers['x-axon-view'] : undefined,
      sessionCookieId: cookieValue,
      transfer: request.body.transfer === true,
    });
    const wsPath = `${scope.base}/sessions/${encodeURIComponent(request.params.id)}/managed-browser/ws?ticket=${encodeURIComponent(issued.ticket)}`;
    ticketBindings.set(issued.ticket, { authSessionId, cookieValue, userId });
    setTimeout(() => { ticketBindings.delete(issued.ticket); }, 20_000).unref();
    return { ...issued, wsPath };
  });

  const downloadParams = scope.params({ id: uuid, stagingId: uuid });

  app.get<{ Params: { id: string; stagingId: string } }>(`${base}/downloads/:stagingId`, {
    schema: { params: downloadParams, querystring },
  }, async (request, reply) => {
    const { seatId, actorUserId } = resolveActor(request, request.params.id);
    const adapter = requireManager().getAdapter(request.params.id, actorUserId, seatId);
    if (!adapter) throw new RequestError('BROWSER_UNAVAILABLE', '当前会话尚未启动托管浏览器。', 404);
    const { filename, mimeType, bytes } = await adapter.readStagedForLocalDownload(request.params.stagingId);
    const encodedName = encodeURIComponent(filename);
    return reply
      .header('Content-Type', mimeType || 'application/octet-stream')
      .header('Content-Disposition', `attachment; filename="download"; filename*=UTF-8''${encodedName}`)
      .header('X-Content-Type-Options', 'nosniff')
      .send(bytes);
  });

  app.post<{ Params: { id: string; stagingId: string } }>(`${base}/downloads/:stagingId/save`, {
    schema: { params: downloadParams, querystring },
  }, async request => {
    const { seatId, actorUserId } = resolveActor(request, request.params.id);
    const adapter = requireManager().getAdapter(request.params.id, actorUserId, seatId);
    if (!adapter) throw new RequestError('BROWSER_UNAVAILABLE', '当前会话尚未启动托管浏览器。', 404);
    return adapter.saveStagedToWorkspace(request.params.stagingId);
  });

  app.delete<{ Params: { id: string; stagingId: string } }>(`${base}/downloads/:stagingId`, {
    schema: { params: downloadParams, querystring },
  }, async request => {
    const { seatId, actorUserId } = resolveActor(request, request.params.id);
    const adapter = requireManager().getAdapter(request.params.id, actorUserId, seatId);
    if (!adapter) throw new RequestError('BROWSER_UNAVAILABLE', '当前会话尚未启动托管浏览器。', 404);
    await adapter.discardStagedDownload(request.params.stagingId);
    return { ok: true };
  });

  // ---- WebSocket upgrade handler on root HTTP server ----
  const wss = new WebSocketServer({ noServer: true, maxPayload: 128 * 1024 });
  const wsPathRegex = /^\/api(?:\/seats\/[a-zA-Z0-9_-]{1,64})?\/sessions\/([0-9a-f-]{36})\/managed-browser\/ws$/;

  const onUpgrade = (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    const rawUrl = req.url ?? '';
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(rawUrl, 'http://127.0.0.1');
    } catch {
      return;
    }
    const match = wsPathRegex.exec(parsedUrl.pathname);
    if (!match) return;

    const manager = lab.managedBrowser;
    if (!manager || !manager.status().available) {
      rejectUpgrade(socket, 503, 'Service Unavailable');
      return;
    }

    // Origin check (anti-CSWSH)
    const origin = req.headers.origin;
    if (!origin || !options.trustedOrigins.has(origin)) {
      rejectUpgrade(socket, 403, 'Origin Rejected');
      return;
    }

    const sessionId = match[1];
    const ticketParam = parsedUrl.searchParams.get('ticket') ?? '';
    const extra = ticketBindings.get(ticketParam);
    ticketBindings.delete(ticketParam);

    const cookies = parseCookies(req.headers.cookie);
    const cookieValue = cookies['axon.session'];
    if (lab.access && lab.config.auth) {
      if (!extra?.cookieValue || !safeEqual(cookieValue, extra.cookieValue)) {
        rejectUpgrade(socket, 401, 'Auth Required');
        return;
      }
    }

    let consumed;
    try {
      consumed = manager.consumeLiveViewTicket(ticketParam, sessionId, cookieValue);
    } catch (error) {
      const code = error instanceof RequestError ? error.statusCode : 401;
      rejectUpgrade(socket, code, 'Unauthorized');
      return;
    }

    const verifyAuthStillValid = (): boolean => {
      if (!lab.access || !lab.config.auth) return true;
      if (!extra?.userId || !extra.authSessionId) return false;
      const acct = lab.access.accountIdentity(extra.userId);
      const wsId = lab.access.workspaceIdentity(extra.userId);
      if (!acct || !wsId || wsId.seatId !== consumed.seatId) return false;
      const row = lab.access.db
        .prepare('SELECT id FROM auth_sessions WHERE id=? AND user_id=? AND expires>?')
        .get(extra.authSessionId, extra.userId, Date.now());
      return Boolean(row);
    };

    if (!verifyAuthStillValid()) {
      rejectUpgrade(socket, 401, 'Auth Expired');
      return;
    }

    wss.handleUpgrade(req, socket, head, ws => {
      const connectionId = randomUUID();
      const handle: LiveViewClientHandle = {
        connectionId,
        viewId: consumed.viewId,
        isPopoutTransfer: consumed.transfer,
        sendBinary(frame: Buffer): boolean {
          if (ws.readyState !== WebSocket.OPEN) return false;
          ws.send(frame);
          return true;
        },
        sendJson(msg: ManagedBrowserServerMessage): void {
          if (ws.readyState !== WebSocket.OPEN) return;
          ws.send(JSON.stringify(msg));
        },
        close(code: number, reason: string): void {
          if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
            ws.close(code, reason);
          }
        },
      };

      const authTimer = lab.access && lab.config.auth
        ? setInterval(() => {
            if (!verifyAuthStillValid()) {
              ws.close(LIVEVIEW_WS_CLOSE_AUTH_EXPIRED, 'AUTH_EXPIRED');
            }
          }, 5_000)
        : undefined;
      authTimer?.unref();

      ws.on('message', (data: Buffer | string, isBinary: boolean) => {
        if (isBinary) return;
        const msg = parseClientMessage(typeof data === 'string' ? data : data.toString('utf8'));
        if (!msg) return;
        void manager.handleLiveViewMessage(sessionId, connectionId, msg);
      });

      const cleanup = () => {
        if (authTimer) clearInterval(authTimer);
        void manager.detachLiveViewClient(sessionId, connectionId);
      };
      ws.once('close', cleanup);
      ws.once('error', () => {
        ws.terminate();
      });

      void manager.attachLiveViewClient(
        sessionId,
        consumed.actorUserId,
        consumed.seatId,
        handle,
        consumed.transfer === true,
      ).catch(() => {
        ws.close(LIVEVIEW_WS_CLOSE_CLOSED, 'ATTACH_FAILED');
      });
    });
  };

  options.rootServer.server.on('upgrade', onUpgrade);
  // Terminate active WebSocket clients in preClose (BEFORE httpServer.close() waits for open sockets)
  // so graceful shutdown / app.close() never deadlocks while a Live View stream is connected.
  options.rootServer.addHook('preClose', async () => {
    options.rootServer.server.off('upgrade', onUpgrade);
    for (const client of wss.clients) client.terminate();
  });
  options.rootServer.addHook('onClose', async () => {
    options.rootServer.server.off('upgrade', onUpgrade);
    for (const client of wss.clients) client.terminate();
    await new Promise<void>(resolve => wss.close(() => resolve()));
  });
}
