import type { FastifyInstance, FastifyRequest } from 'fastify';
import { RequestError } from '../contracts/errors.js';
import { SPEECH_MAX_AUDIO_BYTES, type SpeechSettingsUpdate } from '../contracts/speech.js';
import type { SessionService } from '../session/session-service.js';
import type { apiScope } from './seat-scope.js';

const emptyQuery = { type: 'object', additionalProperties: false };

const speechSettingsBody = {
  type: 'object',
  additionalProperties: false,
  required: ['expectedVersion', 'protocol', 'enabled', 'baseUrl', 'model', 'authMode'],
  properties: {
    expectedVersion: { type: 'string', format: 'uuid' },
    protocol: { type: 'string', enum: ['openai-audio'] },
    enabled: { type: 'boolean' },
    baseUrl: { type: 'string', minLength: 1, maxLength: 2048 },
    transcriptionPath: { type: 'string', maxLength: 301 },
    model: { type: 'string', minLength: 1, maxLength: 200 },
    authMode: { type: 'string', enum: ['apiKey', 'none'] },
    httpConfirmed: { type: 'boolean' },
    apiKey: { type: 'string', maxLength: 4096 },
    language: { type: 'string', maxLength: 32 },
    prompt: { type: 'string', maxLength: 1000 },
  },
};

export async function speechRoutes(
  app: FastifyInstance,
  lab: SessionService,
  scope: ReturnType<typeof apiScope>,
  authorizeModelSettings: (request: FastifyRequest) => void,
) {
  const requireAdmin = async (request: FastifyRequest) => authorizeModelSettings(request);

  app.get(`${scope.base}/settings/speech`, {
    preHandler: requireAdmin,
    schema: { querystring: emptyQuery },
  }, async () => lab.speechSettings());

  app.put<{ Body: SpeechSettingsUpdate }>(`${scope.base}/settings/speech`, {
    preHandler: requireAdmin,
    schema: { querystring: emptyQuery, body: speechSettingsBody },
  }, async request => lab.updateSpeechSettings(request.body, () => authorizeModelSettings(request)));

  app.delete<{ Body: { expectedVersion: string } }>(`${scope.base}/settings/speech`, {
    preHandler: requireAdmin,
    schema: {
      querystring: emptyQuery,
      body: {
        type: 'object',
        additionalProperties: false,
        required: ['expectedVersion'],
        properties: { expectedVersion: { type: 'string', format: 'uuid' } },
      },
    },
  }, async request => lab.clearSpeechSettings(request.body.expectedVersion, () => authorizeModelSettings(request)));

  app.post(`${scope.base}/settings/speech/test`, {
    preHandler: requireAdmin,
    schema: { querystring: emptyQuery, body: { type: 'object', additionalProperties: false } },
    preValidation: async request => { request.body ??= {}; },
  }, async request => {
    const result = await lab.testSpeechSettings();
    authorizeModelSettings(request);
    return result;
  });

  // Scoped binary WAV parser with bounded 6 MiB limit; leaves global 128 KiB JSON limit untouched.
  await app.register(async wavScope => {
    wavScope.addContentTypeParser('audio/wav', { parseAs: 'buffer' }, (_request, body, done) => done(null, body));
    wavScope.post<{ Body: Buffer }>(`${scope.base}/speech/transcribe`, {
      bodyLimit: SPEECH_MAX_AUDIO_BYTES,
      schema: { querystring: emptyQuery },
    }, async (request, reply) => {
      if (request.authValid && !request.authValid()) {
        throw new RequestError('AUTH_REQUIRED', '账号已失效，请重新登录。', 401);
      }
      if (lab.access && !lab.access.canUseWorkspace(scope.seat(request))) {
        throw new RequestError('FORBIDDEN', '当前账号无权使用对话语音输入。', 403);
      }
      const mime = request.headers['content-type']?.split(';')[0]?.trim().toLowerCase();
      if (mime !== 'audio/wav' || !Buffer.isBuffer(request.body)) {
        throw new RequestError('INVALID_CONTENT_TYPE', '语音转写需要 audio/wav 音频数据。', 415);
      }
      const abort = new AbortController();
      const onDisconnect = () => {
        if (!reply.raw.writableEnded) abort.abort();
      };
      request.raw.once('aborted', onDisconnect);
      reply.raw.once('close', onDisconnect);
      try {
        return await lab.transcribeSpeech(request.body, abort.signal);
      } finally {
        request.raw.removeListener('aborted', onDisconnect);
        reply.raw.removeListener('close', onDisconnect);
      }
    });
  });
}
