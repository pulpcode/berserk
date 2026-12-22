import { randomUUID } from 'node:crypto';
import { mkdir, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { RequestError } from '../contracts/errors.js';
import {
  SPEECH_MAX_DURATION_SEC,
  type SpeechAuthMode,
  type SpeechCapability,
  type SpeechProtocol,
  type SpeechSettingsUpdate,
  type SpeechSettingsView,
} from '../contracts/speech.js';
import { atomicWrite, checkDirectory, missing, Mutex, parseJsonStrict, readControlled } from '../resources/files.js';
import { modelAuthReady, normalizeModelEndpoint } from './config.js';
import { remoteModelIdPattern } from './model-discovery.js';

export interface StoredSpeechSettings {
  schemaVersion: 1;
  version: string;
  protocol: SpeechProtocol;
  enabled: boolean;
  baseUrl: string;
  transcriptionPath?: string;
  model: string;
  authMode: SpeechAuthMode;
  httpConfirmed?: boolean;
  apiKey: string;
  language?: string;
  prompt?: string;
}

const maxSettingsBytes = 64 * 1024;
const versionPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const pathPattern = /^\/[a-zA-Z0-9_~.-][a-zA-Z0-9_~./-]{0,299}$/;
const languagePattern = /^[a-zA-Z]{2,8}(?:-[a-zA-Z0-9]{2,8})?$/;
const storedKeys = [
  'schemaVersion', 'version', 'protocol', 'enabled', 'baseUrl', 'transcriptionPath',
  'model', 'authMode', 'httpConfirmed', 'apiKey', 'language', 'prompt',
];
const updateKeys = [
  'expectedVersion', 'protocol', 'enabled', 'baseUrl', 'transcriptionPath',
  'model', 'authMode', 'httpConfirmed', 'apiKey', 'language', 'prompt',
];

const invalid = (message = '语音识别配置格式不正确，请检查服务地址、模型 ID 和认证方式。') =>
  new RequestError('INVALID_INPUT', message, 400);
const conflict = () => new RequestError('SPEECH_SETTINGS_CONFLICT', '语音识别配置已更新，请重新读取后再保存。', 409);

function object(value: unknown, keys: string[]): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value) || Object.keys(value).some(key => !keys.includes(key))) {
    throw invalid();
  }
  return value as Record<string, unknown>;
}

function validateProtocol(value: unknown): SpeechProtocol {
  if (value !== 'openai-audio') throw invalid('暂不支持所选语音识别协议。');
  return value;
}

function validateAuthMode(value: unknown): SpeechAuthMode {
  if (value !== 'apiKey' && value !== 'none') throw invalid('认证方式必须为 API Key 或无需认证。');
  return value;
}

function validateBaseUrl(value: unknown): string {
  if (typeof value !== 'string') throw invalid('服务地址必须为 HTTP 或 HTTPS 地址。');
  try {
    return normalizeModelEndpoint(value.trim());
  } catch (error) {
    throw invalid(error instanceof Error ? error.message : '服务地址格式不正确。');
  }
}

export function validateTranscriptionPath(value: unknown): string | undefined {
  if (value === undefined || value === '') return undefined;
  if (typeof value !== 'string') throw invalid('转写路径必须为同站点路径，例如 /v1/audio/transcriptions。');
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  if (!pathPattern.test(trimmed) || trimmed.split('/').some(segment => segment === '.' || segment === '..')) {
    throw invalid('转写路径请填写同一站点的路径，例如 /v1/audio/transcriptions。');
  }
  return trimmed;
}

function validateModel(value: unknown): string {
  if (typeof value !== 'string') throw invalid('请填写语音识别模型 ID。');
  const trimmed = value.trim();
  if (!remoteModelIdPattern.test(trimmed)) throw invalid('模型 ID 格式不正确，请检查后重试。');
  return trimmed;
}

function validateApiKey(value: unknown): string {
  if (value === undefined) return '';
  if (typeof value !== 'string' || value.length > 4096 || !/^[\x21-\x7e]*$/.test(value.trim())) {
    throw new RequestError('SPEECH_API_KEY_INVALID', 'API Key 格式不正确，请填写平台提供的密钥。', 400);
  }
  return value.trim();
}

function validateLanguage(value: unknown): string | undefined {
  if (value === undefined || value === '') return undefined;
  if (typeof value !== 'string') throw invalid('识别语言格式不正确，例如 zh 或 en。');
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  if (!languagePattern.test(trimmed)) throw invalid('识别语言请使用标准语种代码，例如 zh、en 或 zh-CN。');
  return trimmed;
}

function validatePrompt(value: unknown): string | undefined {
  if (value === undefined || value === '') return undefined;
  if (typeof value !== 'string') throw invalid('识别提示词格式不正确。');
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  if (trimmed.length > 1000) throw invalid('识别提示词不能超过 1000 个字符。');
  for (const char of trimmed) {
    const code = char.charCodeAt(0);
    if ((code < 32 && code !== 9 && code !== 10 && code !== 13) || code === 127) {
      throw invalid('识别提示词包含不受支持的控制字符。');
    }
  }
  return trimmed;
}

function decodeStored(text: string): StoredSpeechSettings {
  const value = object(parseJsonStrict(text), storedKeys);
  if (value.schemaVersion !== 1 || typeof value.version !== 'string' || !versionPattern.test(value.version)) throw invalid();
  if (typeof value.enabled !== 'boolean') throw invalid();
  const protocol = validateProtocol(value.protocol);
  const baseUrl = validateBaseUrl(value.baseUrl);
  const transcriptionPath = validateTranscriptionPath(value.transcriptionPath);
  const model = validateModel(value.model);
  const authMode = validateAuthMode(value.authMode);
  const apiKey = validateApiKey(value.apiKey);
  if (authMode === 'none' && apiKey) throw invalid();
  const isHttp = baseUrl.startsWith('http:');
  const httpConfirmed = value.httpConfirmed === undefined ? false : value.httpConfirmed;
  if (typeof httpConfirmed !== 'boolean') throw invalid();
  if (isHttp && !httpConfirmed) throw invalid('请在语音识别配置中确认 HTTP 明文传输风险。');
  const language = validateLanguage(value.language);
  const prompt = validatePrompt(value.prompt);
  return {
    schemaVersion: 1,
    version: value.version,
    protocol,
    enabled: value.enabled,
    baseUrl,
    ...(transcriptionPath ? { transcriptionPath } : {}),
    model,
    authMode,
    ...(isHttp ? { httpConfirmed: true } : {}),
    apiKey,
    ...(language ? { language } : {}),
    ...(prompt ? { prompt } : {}),
  };
}

function encodeStored(value: StoredSpeechSettings): string {
  return `${JSON.stringify(value, null, 2)}\n`;
}

/** Independent administrator-managed speech recognition settings store (`speech-settings.json`, mode 0600). */
export class SpeechSettingsStore {
  private readonly mutex = new Mutex();

  private constructor(
    private readonly path: string,
    private raw: string | null,
    private stored: StoredSpeechSettings | null,
    private version: string,
    private corruptError?: string,
  ) {}

  static async open(dataDir: string): Promise<SpeechSettingsStore> {
    await mkdir(dataDir, { recursive: true, mode: 0o700 });
    await checkDirectory(dataDir);
    const path = join(dataDir, 'speech-settings.json');
    let raw: string | null;
    try {
      raw = await readControlled(path, maxSettingsBytes, true);
    } catch {
      console.warn('本地语音识别配置文件无法安全读取，已降级为未启用状态。');
      return new SpeechSettingsStore(path, null, null, randomUUID(), '本地语音识别配置无法安全读取，请检查文件权限或重新保存以恢复。');
    }
    if (raw === null) {
      return new SpeechSettingsStore(path, null, null, randomUUID());
    }
    try {
      const stored = decodeStored(raw);
      return new SpeechSettingsStore(path, raw, stored, stored.version);
    } catch {
      console.warn('本地语音识别配置内容损坏，已降级为未启用状态。');
      return new SpeechSettingsStore(path, raw, null, randomUUID(), '本地语音识别配置内容损坏，请检查配置文件或重新保存以覆盖恢复。');
    }
  }

  isAvailable(): boolean {
    if (!this.stored || !this.stored.enabled) return false;
    return modelAuthReady({ authMode: this.stored.authMode, apiKey: this.stored.apiKey });
  }

  capability(): SpeechCapability {
    return {
      enabled: this.isAvailable(),
      maxDurationSec: SPEECH_MAX_DURATION_SEC,
    };
  }

  view(): SpeechSettingsView {
    if (!this.stored) {
      return {
        configured: false,
        available: false,
        version: this.version,
        protocol: 'openai-audio',
        enabled: false,
        baseUrl: '',
        model: '',
        authMode: 'apiKey',
        hasApiKey: false,
        ...(this.corruptError ? { error: this.corruptError } : {}),
      };
    }
    const { apiKey, schemaVersion: _schema, ...safe } = this.stored;
    void _schema;
    return {
      ...safe,
      configured: true,
      available: this.isAvailable(),
      hasApiKey: Boolean(apiKey),
    };
  }

  activeConfig(): StoredSpeechSettings {
    if (!this.isAvailable() || !this.stored) {
      throw new RequestError('SPEECH_NOT_CONFIGURED', '语音输入当前未启用。', 503);
    }
    return { ...this.stored };
  }

  testConfig(): StoredSpeechSettings {
    if (!this.stored) {
      throw new RequestError('SPEECH_NOT_CONFIGURED', '请先保存语音识别配置后再测试连接。', 400);
    }
    if (this.stored.authMode !== 'none' && !this.stored.apiKey) {
      throw new RequestError('SPEECH_API_KEY_REQUIRED', '请先在语音识别配置中保存 API Key。', 400);
    }
    return { ...this.stored };
  }

  async save(input: SpeechSettingsUpdate, authorize?: () => void): Promise<SpeechSettingsView> {
    return this.mutex.run(async () => {
      authorize?.();
      const value = object(input, updateKeys);
      this.checkVersion(value.expectedVersion);
      if (typeof value.enabled !== 'boolean') throw invalid('启用开关格式不正确。');

      const protocol = validateProtocol(value.protocol);
      const baseUrl = validateBaseUrl(value.baseUrl);
      const transcriptionPath = validateTranscriptionPath(value.transcriptionPath);
      const model = validateModel(value.model);
      const authMode = validateAuthMode(value.authMode);
      const suppliedKey = validateApiKey(value.apiKey);
      if (authMode === 'none' && suppliedKey) {
        throw invalid('免认证模式不能同时填写 API Key。');
      }

      const current = this.stored;
      const destinationChanged = Boolean(
        current && (
          current.protocol !== protocol
          || current.baseUrl !== baseUrl
          || (current.transcriptionPath ?? '') !== (transcriptionPath ?? '')
        ),
      );
      const authModeChanged = Boolean(current && current.authMode !== authMode);

      if (authMode === 'apiKey' && (destinationChanged || authModeChanged) && current?.apiKey && !suppliedKey) {
        throw new RequestError('SPEECH_API_KEY_REQUIRED', '更换服务地址、路径、协议或认证方式时，请重新填写对应的 API Key。', 400);
      }

      const apiKey = authMode === 'none'
        ? ''
        : suppliedKey || (!destinationChanged && !authModeChanged ? current?.apiKey ?? '' : '');

      const isHttp = baseUrl.startsWith('http:');
      const retainConsent = Boolean(current && !destinationChanged && !authModeChanged && current.httpConfirmed);
      const httpConfirmed = value.httpConfirmed === undefined ? retainConsent : value.httpConfirmed;
      if (typeof httpConfirmed !== 'boolean') throw invalid();
      if (isHttp && !httpConfirmed) {
        throw invalid('请先确认 HTTP 明文传输风险后再保存。');
      }

      const language = validateLanguage(value.language);
      const prompt = validatePrompt(value.prompt);
      const next: StoredSpeechSettings = {
        schemaVersion: 1,
        version: randomUUID(),
        protocol,
        enabled: value.enabled,
        baseUrl,
        ...(transcriptionPath ? { transcriptionPath } : {}),
        model,
        authMode,
        ...(isHttp ? { httpConfirmed: true } : {}),
        apiKey,
        ...(language ? { language } : {}),
        ...(prompt ? { prompt } : {}),
      };

      const checkCurrent = async () => {
        const disk = await readControlled(this.path, maxSettingsBytes, true);
        if (disk !== this.raw) throw conflict();
        authorize?.();
      };

      try {
        await checkCurrent();
        const encoded = encodeStored(next);
        if (Buffer.byteLength(encoded) > maxSettingsBytes) throw invalid();
        await atomicWrite(this.path, encoded, undefined, { beforeRename: checkCurrent });
        this.stored = next;
        this.raw = encoded;
        this.version = next.version;
        this.corruptError = undefined;
      } catch (error) {
        if (error instanceof RequestError && ['SPEECH_SETTINGS_CONFLICT', 'FORBIDDEN', 'AUTH_REQUIRED', 'IDENTITY_CHANGED'].includes(error.code)) {
          throw error;
        }
        throw new RequestError('SPEECH_SETTINGS_SAVE_FAILED', '语音识别配置未保存，请检查数据目录权限后重试。', 503);
      }

      return this.view();
    });
  }

  async clear(expectedVersion: string, authorize?: () => void): Promise<SpeechSettingsView> {
    return this.mutex.run(async () => {
      authorize?.();
      this.checkVersion(expectedVersion);

      const checkCurrent = async () => {
        const disk = await readControlled(this.path, maxSettingsBytes, true);
        if (disk !== this.raw) throw conflict();
        authorize?.();
      };

      try {
        await checkCurrent();
        await checkDirectory(join(this.path, '..'));
        try {
          await unlink(this.path);
        } catch (error) {
          if (!missing(error)) throw error;
        }
        this.stored = null;
        this.raw = null;
        this.version = randomUUID();
        this.corruptError = undefined;
      } catch (error) {
        if (error instanceof RequestError && ['SPEECH_SETTINGS_CONFLICT', 'FORBIDDEN', 'AUTH_REQUIRED', 'IDENTITY_CHANGED'].includes(error.code)) {
          throw error;
        }
        throw new RequestError('SPEECH_SETTINGS_SAVE_FAILED', '语音识别配置清除失败，请检查数据目录权限后重试。', 503);
      }

      return this.view();
    });
  }

  private checkVersion(version: unknown) {
    if (typeof version !== 'string' || !versionPattern.test(version)) throw invalid();
    if (version !== this.version) throw conflict();
  }
}
