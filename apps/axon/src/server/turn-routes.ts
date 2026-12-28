import { controlPath, extensionOrigin } from './browser-channel.js';
import { connectionDenied, type ConnectionRequest } from '../session/browser-channel.js';
import type { BrowserReadBody } from '../pi/browser-read.js';
import { validateMessage } from './validate-message.js';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { ComposerSelection } from '../contracts/index.js';
import { encodeTurnFrame } from '../pi/turn-frame.js';
import { TurnWriter } from './turn-writer.js';
import { RequestError } from '../contracts/errors.js';
import type { SessionService } from '../session/session-service.js';
import { workspaceIdentityOf } from './auth.js';
import type { apiScope } from './seat-scope.js';
import { SubmissionReceipts } from './submission-receipts.js';

export const chatSseWriteLimit = 256 * 1024;
export const chatHeartbeatMs = 15_000;

type SessionParams = { id: string };
type TurnParams = SessionParams & { requestId: string };
type SubmissionBody = ComposerSelection & { text: string; browserMode?: 'extension' | 'managed'; browserSnapshot?: boolean; browserReadId?: string; submissionId: string; uploadIds?: string[]; fileRefs?: {path: string}[] };

export function registerTurnRoutes(app: FastifyInstance, lab: SessionService, scope: ReturnType<typeof apiScope>, messageProperties: Record<string, unknown>) {
  const receipts = new SubmissionReceipts(lab.config.dataDir);
  const connections = new Set<() => void>();
  app.addHook('preClose', async () => { for (const disconnect of connections) disconnect(); });
  app.addHook('onClose', async () => { receipts.close(); });
  const uuid = { type: 'string', format: 'uuid' };
  const querystring = { type: 'object', additionalProperties: false };
  const base = `${scope.base}/sessions/:id`;
  const turnSchema = { params: scope.params({ id: uuid, requestId: uuid }), querystring };

  function owner(request: FastifyRequest, sessionId: string) {
    const seatId = scope.seat(request);
    const userId = lab.access ? workspaceIdentityOf(request).userId : undefined;
    const authorize = () => {
      if ((request.authValid && !request.authValid()) ||
          (userId && lab.access?.workspaceIdentity(userId)?.seatId !== seatId)) {
        throw new RequestError('AUTH_REQUIRED', '登录已失效，请重新登录。', 401);
      }
      lab.assertTurnAccess(sessionId, seatId);
    };
    authorize();
    return { seatId, userId, actorId: userId ? `user:${userId}` : `seat:${seatId}`, authorize };
  }

  if (lab.access && lab.config.auth && lab.config.publicOrigin && scope.base === '/api') {
    app.post<{ Params: SessionParams; Body: ConnectionRequest }>(controlPath, {
      bodyLimit: 128 * 1024,
      schema: { params: scope.params({ id: uuid }), querystring,
        body: { type: 'object', additionalProperties: false, required: ['phase', 'binding', 'browserReadId', 'site'],
          properties: { site: {type:'string',minLength:1,maxLength:512}, phase: { enum: ['prepare', 'claim', 'check', 'release', 'deny', 'timeout'] }, browserReadId: uuid,
            ready: {type:'boolean'}, automatic: {type:'boolean'}, observationId: uuid, text: {type:'string',minLength:1,maxLength:110592},
            binding: { type: 'string', pattern: '^[a-f0-9]{64}$' }, ticket: uuid } } },
    }, request => {
      const { seatId, userId } = owner(request, request.params.id);
      if (request.headers.origin !== extensionOrigin || !userId || !request.authValid?.()) return connectionDenied();
      return lab.browserConnection(request.params.id, seatId, userId, request.body);
    });
  }

  app.post<{Params: SessionParams; Body: BrowserReadBody}>(`${base}/browser-read`, {
    bodyLimit: 36 * 1024,
    schema: {
      params: scope.params({id: uuid}), querystring,
      body: { type: 'object', additionalProperties: false, required: ['browserReadId'],
        properties: {browserReadId: uuid, result: {type: 'object'}, error: {enum: ['unavailable', 'observation_unavailable']}} },
    },
  }, request => {
    const {seatId, userId} = owner(request, request.params.id);
    return lab.browserRead(request.params.id, seatId, userId, request.body);
  });

  app.post<{Params:SessionParams;Body:Pick<ComposerSelection,'connectorIds'>}>(`${base}/mcp-trust`, {schema:{
    params: scope.params({id:uuid}), querystring,
    body:{type:'object',additionalProperties:false,properties:{connectorIds:messageProperties.connectorIds}},
  }}, request => {
    const {seatId,userId}=owner(request,request.params.id);
    return userId ? lab.mcpTrustRequired(request.params.id,request.body,seatId,userId) : [];
  });

  app.post<{Params: SessionParams; Body: SubmissionBody}>(`${base}/submissions`, { schema: {
    params: scope.params({ id: uuid }), querystring, body: { type: 'object', additionalProperties: false,
      properties: { ...messageProperties, submissionId: uuid }, required: ['text', 'submissionId'] },
  } }, async (request, reply) => {
    const sessionId = request.params.id;
    const { actorId, userId, seatId } = owner(request, sessionId);
    const { submissionId, text: rawText, ...selection } = request.body;
    const text = rawText.trim();
    validateMessage(text, request.body.quotes, request.body.quoteAnchors);
    const { receipt, created } = receipts.admit({ seatId, actorId, sessionId, submissionId }, { ...selection, text }, admission => {
      // Rollback drains existing submissions, including a repeat of their original POST.
      if (lab.config.chatStreamReconnect === false) throw new RequestError('SUBMISSIONS_DISABLED', '此服务当前已关闭新的可恢复提交。', 503);
      const execution = lab.start(sessionId, text, selection, seatId, undefined, userId, admission);
      // No HTTP socket owns this task. Dispatch before the return, even if the peer has already left.
      void execution.run().catch(() => {
        // Pi owns execution cleanup and the authoritative result. An absent result remains interrupted.
      });
    });
    return reply.code(created ? 202 : 200).send(receipt);
  });

  app.get<{Params: SessionParams & {submissionId: string}}>(`${base}/submissions/:submissionId`, { schema: {
    params: scope.params({ id: uuid, submissionId: uuid }), querystring,
  } }, async request => {
    const { id: sessionId, submissionId } = request.params;
    const { seatId, actorId } = owner(request, sessionId);
    const receipt = receipts.get({ seatId, actorId, sessionId, submissionId });
    if (!receipt) throw new RequestError('SUBMISSION_NOT_FOUND', '未查到此提交的回执。', 404);
    return receipt;
  });

  app.get<{Params: TurnParams; Querystring: {scope?: 'turn'; baseLeaf?: string}}>(`${base}/requests/:requestId/state`, { schema: {
    ...turnSchema, querystring: { ...querystring, properties: { scope: {const:'turn'}, baseLeaf: {type:'string', maxLength:256} } },
  } }, async request => {
    const { id, requestId } = request.params;
    const { seatId } = owner(request, id);
    const {scope: mode, baseLeaf} = request.query;
    return lab.turnState(id, requestId, seatId, receipts.hasRequest(id, requestId), mode === 'turn' && baseLeaf !== undefined ? baseLeaf || null : undefined);
  });

  app.get<{Params: TurnParams}>(`${base}/requests/:requestId/events`, { schema: turnSchema }, async (request, reply) => {
    const { id, requestId } = request.params;
    const { seatId, authorize } = owner(request, id);
    const stream = reply.raw;
    const disconnect = () => { if (!stream.destroyed) stream.destroy(); };
    const allowed = () => {
      if (stream.destroyed || stream.writableEnded) return false;
      try { authorize(); return true; } catch { disconnect(); return false; }
    };
    const writer = new TurnWriter(stream, allowed);
    let observation;
    try {
      observation = lab.observeTurn(id, requestId, seatId, (_frame, encoded) => writer.send(encoded), receipts.hasRequest(id, requestId));
    } catch (error) {
      writer.close();
      throw error;
    }
    reply.hijack();
    connections.add(disconnect);
    const authTimer = lab.access ? setInterval(allowed, 1000) : undefined;
    const heartbeat = setInterval(() => writer.heartbeat(), chatHeartbeatMs);
    const cleanup = () => {
      connections.delete(disconnect);
      writer.close();
      observation.close();
      clearInterval(heartbeat);
      clearInterval(authTimer);
    };
    stream.once('close', cleanup);
    stream.once('error', disconnect);
    if (stream.destroyed) { cleanup(); return reply; }
    stream.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store, no-transform', 'X-Accel-Buffering': 'no' });
    writer.send(encodeTurnFrame(observation.ready));
    return reply;
  });
}
