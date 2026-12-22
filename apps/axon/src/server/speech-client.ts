import { RequestError } from '../contracts/errors.js';
import {
  SPEECH_MAX_AUDIO_BYTES,
  type SpeechConnectionTestResult,
  type SpeechErrorCategory,
  type SpeechTranscriptionResult,
} from '../contracts/speech.js';
import { createModelFetch, ModelPolicyError } from './model-network.js';
import type { StoredSpeechSettings } from './speech-settings.js';

export type SpeechTarget = Pick<
  StoredSpeechSettings,
  'protocol' | 'baseUrl' | 'transcriptionPath' | 'model' | 'authMode' | 'httpConfirmed' | 'apiKey' | 'language' | 'prompt'
>;

const maxResponseBytes = 512 * 1024;
const defaultTranscribeTimeoutMs = 60_000;
const defaultTestTimeoutMs = 15_000;

class ResponseTooLarge extends Error {}

export function resolveTranscriptionPath(baseUrl: string, transcriptionPath?: string): string {
  if (transcriptionPath) return transcriptionPath;
  const basePath = new URL(baseUrl).pathname.replace(/\/+$/, '');
  if (!basePath || basePath === '/') return '/v1/audio/transcriptions';
  return `${basePath}/audio/transcriptions`;
}

/** Generate a minimal 16kHz 16-bit mono silent WAV buffer in memory for administrator connection probes. */
export function createSilentWavBuffer(durationMs = 500, sampleRate = 16_000): Buffer {
  const numChannels = 1;
  const bitsPerSample = 16;
  const bytesPerSample = bitsPerSample / 8;
  const numSamples = Math.max(1, Math.round((sampleRate * durationMs) / 1000));
  const dataSize = numSamples * numChannels * bytesPerSample;
  const buffer = Buffer.alloc(44 + dataSize);
  buffer.write('RIFF', 0, 4, 'ascii');
  buffer.writeUInt32LE(36 + dataSize, 4);
  buffer.write('WAVE', 8, 4, 'ascii');
  buffer.write('fmt ', 12, 4, 'ascii');
  buffer.writeUInt32LE(16, 16); // PCM fmt chunk size
  buffer.writeUInt16LE(1, 20); // PCM format
  buffer.writeUInt16LE(numChannels, 22);
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * numChannels * bytesPerSample, 28);
  buffer.writeUInt16LE(numChannels * bytesPerSample, 32);
  buffer.writeUInt16LE(bitsPerSample, 34);
  buffer.write('data', 36, 4, 'ascii');
  buffer.writeUInt32LE(dataSize, 40);
  return buffer;
}

export function validateWavBuffer(buffer: Buffer): void {
  if (!Buffer.isBuffer(buffer) || buffer.byteLength <= 44) {
    throw new RequestError('INVALID_AUDIO', '音频数据为空或格式不完整，请重新录音。', 400);
  }
  if (buffer.byteLength > SPEECH_MAX_AUDIO_BYTES) {
    throw new RequestError('AUDIO_TOO_LARGE', '音频体积超出上限，请缩短单次录音时长。', 413);
  }
  if (buffer.toString('ascii', 0, 4) !== 'RIFF' || buffer.toString('ascii', 8, 12) !== 'WAVE') {
    throw new RequestError('INVALID_AUDIO', '仅支持 WAV 音频上传。', 400);
  }
}

type Diagnostic = { category: SpeechErrorCategory; message: string; httpStatus?: number };

function statusDiagnostic(status: number): Diagnostic {
  if (status === 401 || status === 403) {
    return { category: 'auth', httpStatus: status, message: `语音服务认证失败（HTTP ${status}），请检查认证方式与 API Key。` };
  }
  if (status === 402 || status === 429) {
    return { category: 'quota', httpStatus: status, message: `语音服务额度不足或触发限流（HTTP ${status}）。` };
  }
  if (status === 404 || status === 405) {
    return { category: 'not_found', httpStatus: status, message: `未找到语音转写端点或模型（HTTP ${status}），请检查转写路径与模型 ID。` };
  }
  return { category: 'upstream', httpStatus: status, message: `语音服务返回异常（HTTP ${status}），请检查服务状态与模型 ID。` };
}

function failureDiagnostic(error: unknown): Diagnostic {
  for (let depth = 0; depth < 5 && error && typeof error === 'object'; depth++) {
    if (error instanceof ModelPolicyError) return { category: 'policy', message: error.message };
    if (error instanceof ResponseTooLarge) return { category: 'upstream', message: '语音服务返回内容超过 512 KiB 上限。' };
    if (error instanceof SyntaxError) return { category: 'upstream', message: '语音服务返回格式不受支持，请确认为 OpenAI 兼容转写接口。' };
    const code = 'code' in error ? String(error.code) : '';
    if ((error instanceof Error && error.name === 'TimeoutError') || /TIMEOUT|ETIMEDOUT/.test(code)) {
      return { category: 'timeout', message: '语音转写请求超时，请检查服务地址、网络或模型推理负载。' };
    }
    if (/^E(?:NOTFOUND|AI_|NODATA)/.test(code)) {
      return { category: 'dns', message: '无法解析语音服务地址，请检查主机名与 DNS 配置。' };
    }
    if (/CERT|TLS|SSL|SELF_SIGNED|UNABLE_TO_VERIFY|ISSUER/.test(code)) {
      return { category: 'tls', message: 'HTTPS 证书验证失败，请检查语音服务证书和协议配置。' };
    }
    error = 'cause' in error ? error.cause : undefined;
  }
  return { category: 'network', message: '无法连接到语音服务，请检查服务地址、端口及网络连通性。' };
}

async function readBoundedText(response: Response): Promise<string> {
  if (!response.body) return '';
  let size = 0;
  const limited = response.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      size += chunk.byteLength;
      if (size > maxResponseBytes) throw new ResponseTooLarge();
      controller.enqueue(chunk);
    },
  }));
  return new Response(limited).text();
}

function parseTranscriptionBody(rawText: string, contentType: string | null, apiKey: string): string | null {
  const mime = contentType?.split(';')[0]?.trim().toLowerCase() ?? '';
  let text: string | null = null;
  if (mime === 'text/plain') {
    text = rawText.trim();
  } else {
    try {
      const parsed: unknown = JSON.parse(rawText);
      if (typeof parsed === 'string') text = parsed.trim();
      else if (parsed && typeof parsed === 'object' && typeof (parsed as { text?: unknown }).text === 'string') {
        text = ((parsed as { text: string }).text).trim();
      }
    } catch {
      if (!mime && rawText.trim() && !rawText.trim().startsWith('<')) {
        text = rawText.trim();
      } else {
        return null;
      }
    }
  }
  if (text === null) return null;
  if (apiKey && text.includes(apiKey)) return null;
  return text;
}

export interface SpeechTransportOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
  transport?: typeof createModelFetch;
}

type UpstreamAttempt =
  | { ok: true; text: string; httpStatus: number; resolvedPath: string; latencyMs: number }
  | { ok: false; resolvedPath: string; latencyMs: number } & Diagnostic;

async function callOpenAiAudio(
  target: SpeechTarget,
  wavBuffer: Buffer,
  options: SpeechTransportOptions = {},
): Promise<UpstreamAttempt> {
  const started = Date.now();
  const resolvedPath = resolveTranscriptionPath(target.baseUrl, target.transcriptionPath);
  const url = `${new URL(target.baseUrl).origin}${resolvedPath}`;
  const key = target.authMode === 'none' ? '' : target.apiKey;
  const form = new FormData();
  const bytes = Uint8Array.from(wavBuffer);
  form.append('file', new Blob([bytes], { type: 'audio/wav' }), 'recording.wav');
  form.append('model', target.model);
  form.append('response_format', 'json');
  if (target.language) form.append('language', target.language);
  if (target.prompt) form.append('prompt', target.prompt);

  const headers: Record<string, string> = { Accept: 'application/json, text/plain' };
  if (key) headers.Authorization = `Bearer ${key}`;

  const timeoutSignal = AbortSignal.timeout(options.timeoutMs ?? defaultTranscribeTimeoutMs);
  const signal = options.signal ? AbortSignal.any([options.signal, timeoutSignal]) : timeoutSignal;
  const fetchFn = (options.transport ?? createModelFetch)(target);

  try {
    const response = await fetchFn(url, {
      method: 'POST',
      headers,
      body: form,
      signal,
    });
    const latencyMs = Date.now() - started;
    if (!response.ok) {
      await response.body?.cancel();
      return { ok: false, resolvedPath, latencyMs, ...statusDiagnostic(response.status) };
    }
    const rawText = await readBoundedText(response);
    const parsed = parseTranscriptionBody(rawText, response.headers.get('content-type'), key);
    if (parsed === null) {
      return {
        ok: false,
        resolvedPath,
        latencyMs,
        httpStatus: response.status,
        category: 'upstream',
        message: '语音服务响应格式不受支持，未找到有效的转写文本字段。',
      };
    }
    return { ok: true, text: parsed, httpStatus: response.status, resolvedPath, latencyMs };
  } catch (error) {
    if (options.signal?.aborted) throw error;
    return { ok: false, resolvedPath, latencyMs: Date.now() - started, ...failureDiagnostic(error) };
  }
}

export async function transcribeAudio(
  target: SpeechTarget,
  wavBuffer: Buffer,
  options: SpeechTransportOptions = {},
): Promise<SpeechTranscriptionResult> {
  validateWavBuffer(wavBuffer);
  const attempt = await callOpenAiAudio(target, wavBuffer, options);
  if (attempt.ok) {
    return { text: attempt.text, durationMs: attempt.latencyMs };
  }
  const status = attempt.category === 'timeout' ? 504 : attempt.category === 'policy' ? 403 : 502;
  throw new RequestError('SPEECH_TRANSCRIPTION_FAILED', attempt.message, status);
}

export async function testSpeechConnection(
  target: SpeechTarget,
  options: Omit<SpeechTransportOptions, 'timeoutMs'> = {},
): Promise<SpeechConnectionTestResult> {
  const probeWav = createSilentWavBuffer(500);
  const attempt = await callOpenAiAudio(target, probeWav, { ...options, timeoutMs: defaultTestTimeoutMs });
  if (attempt.ok) {
    return {
      ok: true,
      latencyMs: attempt.latencyMs,
      httpStatus: attempt.httpStatus,
      resolvedPath: attempt.resolvedPath,
      message: `连接成功，转写端点响应正常（HTTP ${attempt.httpStatus}）。`,
    };
  }
  return {
    ok: false,
    latencyMs: attempt.latencyMs,
    ...(attempt.httpStatus !== undefined ? { httpStatus: attempt.httpStatus } : {}),
    resolvedPath: attempt.resolvedPath,
    category: attempt.category,
    message: attempt.message,
  };
}
