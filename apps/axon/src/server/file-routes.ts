import type { FastifyInstance, FastifyRequest } from 'fastify';
import { Readable } from 'node:stream';
import type { SessionService } from '../session/session-service.js';
import { openSubagentArtifact } from '../pi/subagent-artifacts.js';
import { RequestError } from '../contracts/errors.js';
import { sendFile } from './file-response.js';
import { apiScope } from './seat-scope.js';

const uuid = { type: 'string', format: 'uuid' };
const emptyQuery = { type: 'object', additionalProperties: false };
const previewQuery = { ...emptyQuery, properties: { preview: { type: 'string', enum: ['1'] } } };
const hash = { type: 'string', pattern: '^[0-9a-f]{64}$' };

export async function fileRoutes(app: FastifyInstance, lab: Pick<SessionService, 'files' | 'get' | 'access'>, maxFileBytes: number, scope = apiScope({})) {
  const files = lab.files;
  const sweep = setInterval(() => {
    void files.cleanupDrafts().catch(error => app.log.error({ err: error }, '草稿附件清理失败'));
  }, 30 * 60 * 1000);
  sweep.unref();
  app.addHook('onClose', async () => { clearInterval(sweep); });
  const authorize = (request: FastifyRequest, seatId: string) => {
    if ((request.authValid && !request.authValid()) || (request.workspaceIdentity && lab.access?.workspaceIdentity(request.workspaceIdentity.userId)?.seatId !== seatId)) {
      throw new RequestError('AUTH_REQUIRED', '登录已失效，请重新登录。', 401);
    }
  };
  const checkRead = <T extends {stream: Readable}>(request: FastifyRequest, seatId: string, content: T) => {
    try { authorize(request, seatId); return content; }
    catch (error) { content.stream.destroy(); throw error; }
  };
  const params = (key?: string) => scope.params({ id: uuid, ...(key ? { [key]: uuid } : {}) });
  app.get<{ Params: { sessionId: string; subagentId: string; artifactId: string }; Querystring: { preview?: string } }>(
    `${scope.base}/sessions/:sessionId/subagents/:subagentId/artifacts/:artifactId`, {
      schema: { params: scope.params({ sessionId: uuid, subagentId: uuid, artifactId: uuid }), querystring: {
        type: 'object', additionalProperties: false, properties: { preview: { type: 'string', enum: ['1'] } },
      } },
    }, async (request, reply) => {
      const seatId = scope.seat(request);
      const { sessionId, subagentId, artifactId } = request.params;
      const session = lab.get(sessionId, seatId);
      const child = session.subagents?.find(item => item.subagentId === subagentId);
      const ref = child?.artifacts?.find(item => item.artifactId === artifactId);
      const terminalV2 = child?.expertId !== undefined && !['running', 'stopping'].includes(child.status);
      if (!child || child.status === 'interrupted' || ((terminalV2 || child.artifacts !== undefined) && !ref)) throw new RequestError('SUBAGENT_ARTIFACT_NOT_FOUND', '候选产物不存在。', 404);
      const owner = { workspaceId: session.workspaceId, seatId, sessionId, requestId: child.parentRequestId, subagentId };
      const content = await openSubagentArtifact(files, owner, artifactId, ref);
      return sendFile(reply, checkRead(request, seatId, content), !!request.query.preview);
    });
  app.post<{ Params: { id: string }; Body: { name: string; size: number; purpose?: 'chat' } }>(`${scope.base}/workspaces/:id/uploads`, {
    schema: { params: params(), querystring: emptyQuery, body: { type: 'object', required: ['name', 'size'], additionalProperties: false,
      properties: { name: { type: 'string', minLength: 1, maxLength: 255 }, size: { type: 'integer', minimum: 0, maximum: maxFileBytes }, purpose: { type: 'string', enum: ['chat'] } } } },
  }, async (request, reply) => {
    const seatId = scope.seat(request);
    return reply.code(201).send(await files.createUpload(request.params.id, request.body, seatId, request.workspaceIdentity?.userId, () => authorize(request, seatId)));
  });
  await app.register(async streaming => {
    streaming.addContentTypeParser('application/octet-stream', (_request, payload, done) => done(null, payload));
    streaming.put<{ Params: { id: string; uploadId: string }; Body: Readable }>(`${scope.base}/workspaces/:id/uploads/:uploadId/content`, {
      bodyLimit: maxFileBytes, schema: { params: params('uploadId'), querystring: emptyQuery },
    }, async request => {
      if (request.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/octet-stream' || !(request.body instanceof Readable)) throw new RequestError('INVALID_CONTENT_TYPE', '文件上传需要 application/octet-stream 字节流。', 415);
      const abort = new AbortController();
      const disconnected = () => abort.abort();
      request.raw.once('aborted', disconnected);
      const seatId = scope.seat(request);
      try { return await files.receiveUpload(request.params.id, request.params.uploadId, request.body, abort.signal, seatId, request.workspaceIdentity?.userId, () => authorize(request, seatId)); }
      finally { request.raw.removeListener('aborted', disconnected); }
    });
  });
  app.get<{ Params: { id: string; uploadId: string } }>(`${scope.base}/workspaces/:id/uploads/:uploadId`, { schema: { params: params('uploadId'), querystring: emptyQuery } }, request => files.getUpload(request.params.id, request.params.uploadId, scope.seat(request), request.workspaceIdentity?.userId));
  app.delete<{ Params: { id: string; uploadId: string } }>(`${scope.base}/workspaces/:id/uploads/:uploadId`, { schema: { params: params('uploadId'), querystring: emptyQuery } }, request => files.cancelUpload(request.params.id, request.params.uploadId, scope.seat(request), request.workspaceIdentity?.userId));
  app.get<{ Params: { id: string; uploadId: string } }>(`${scope.base}/workspaces/:id/uploads/:uploadId/content`, {
    schema: { params: params('uploadId'), querystring: previewQuery },
  }, async (request, reply) => {
    const seatId = scope.seat(request);
    const content = await files.openDraft(request.params.id, request.params.uploadId, seatId, request.workspaceIdentity?.userId);
    return sendFile(reply, checkRead(request, seatId, content), true);
  });
  app.get<{ Params: { sessionId: string; inputId: string }; Querystring: { preview?: string } }>(`${scope.base}/sessions/:sessionId/inputs/:inputId/content`, {
    schema: { params: scope.params({sessionId: uuid, inputId: uuid}), querystring: previewQuery },
  }, async (request, reply) => {
    const seatId = scope.seat(request);
    const { sessionId, inputId } = request.params;
    const session = lab.get(sessionId, seatId);
    const content = await files.openInput(session.workspaceId, sessionId, inputId, seatId);
    return sendFile(reply, checkRead(request, seatId, content), !!request.query.preview);
  });
  app.post<{ Params: { sessionId: string }; Body: { asCopy?: boolean } & ({inputId: string}|{downloadId: string}) }>(`${scope.base}/sessions/:sessionId/save-to-project`, {
    schema: { params: scope.params({sessionId: uuid}), querystring: emptyQuery, body: {
      type: 'object', additionalProperties: false, properties: {inputId: uuid, downloadId: uuid, asCopy: {type: 'boolean'}},
      oneOf: [{required:['inputId']},{required:['downloadId']}],
    } },
  }, async request => {
    const seatId = scope.seat(request);
    const { sessionId } = request.params;
    const session = lab.get(sessionId, seatId);
    const source = request.body;
    if ('downloadId' in source && !session.fileOutputs?.some(file => file.downloadId === source.downloadId)) {
      throw new RequestError('DOWNLOAD_NOT_FOUND', '该对话中没有此交付文件。', 404);
    }
    return files.saveToProject(session.workspaceId, sessionId, source, seatId, source.asCopy, () => authorize(request, seatId));
  });
  app.get<{ Params: { id: string }; Querystring: { path: string; hash?: string } }>(`${scope.base}/workspaces/:id/files/status`, {
    schema: { params: params(), querystring: { type: 'object', required: ['path'], additionalProperties: false, properties: {
      path: { type: 'string', minLength: 1, maxLength: 4096 }, hash,
    } } },
  }, async request => {
    try {
      const [file] = await files.resolveInputs(request.params.id, { fileRefs: [{ path: request.query.path }] }, scope.seat(request));
      return { state: !request.query.hash || file.hash === request.query.hash ? 'current' : 'changed', file };
    } catch (error) {
      if (error instanceof RequestError && error.code === 'FILE_NOT_FOUND') return { state: 'missing' };
      throw error;
    }
  });
  app.get<{ Params: { id: string }; Querystring: { path?: string; search?: string; offset?: string; limit?: string } }>(`${scope.base}/workspaces/:id/files`, {
    schema: { params: params(), querystring: { type: 'object', additionalProperties: false, properties: {
      path: { type: 'string', maxLength: 4096 }, search: { type: 'string', maxLength: 255 }, offset: { type: 'string', pattern: '^\\d{1,8}$' }, limit: { type: 'string', pattern: '^\\d{1,3}$' },
    } } },
  }, request => files.list(request.params.id, { path: request.query.path, search: request.query.search,
    ...(request.query.offset === undefined ? {} : { offset: Number(request.query.offset) }), ...(request.query.limit === undefined ? {} : { limit: Number(request.query.limit) }) }, scope.seat(request)));
  app.get<{ Params: { id: string }; Querystring: { path: string; preview?: string; hash?: string } }>(`${scope.base}/workspaces/:id/files/content`, {
    schema: { params: params(), querystring: { ...previewQuery, required: ['path'], properties: { ...previewQuery.properties, path: { type: 'string', minLength: 1, maxLength: 4096 }, hash } } },
  }, async (request, reply) => {
    const seatId = scope.seat(request);
    const content = await files.openContent(request.params.id, request.query.path, seatId, request.query.hash);
    return sendFile(reply, checkRead(request, seatId, content), !!request.query.preview);
  });
  app.get<{ Params: { id: string; downloadId: string }; Querystring: { preview?: string } }>(`${scope.base}/workspaces/:id/downloads/:downloadId`, { schema: { params: params('downloadId'), querystring: previewQuery } }, async (request, reply) => {
    const seatId = scope.seat(request);
    const content = await files.openDownload(request.params.id, request.params.downloadId, seatId);
    return sendFile(reply, checkRead(request, seatId, content), !!request.query.preview);
  });
}
