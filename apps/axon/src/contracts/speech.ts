export type SpeechProtocol = 'openai-audio';

export type SpeechAuthMode = 'apiKey' | 'none';

export type SpeechErrorCategory =
  | 'policy'
  | 'dns'
  | 'network'
  | 'timeout'
  | 'tls'
  | 'auth'
  | 'quota'
  | 'not_found'
  | 'upstream';

export const SPEECH_MAX_DURATION_SEC = 120;
export const SPEECH_MAX_AUDIO_BYTES = 6 * 1024 * 1024;

export interface SpeechCapability {
  enabled: boolean;
  maxDurationSec: number;
}

export interface SpeechSettingsView {
  configured: boolean;
  available: boolean;
  version: string;
  protocol: SpeechProtocol;
  enabled: boolean;
  baseUrl: string;
  transcriptionPath?: string;
  model: string;
  authMode: SpeechAuthMode;
  httpConfirmed?: boolean;
  hasApiKey: boolean;
  language?: string;
  prompt?: string;
  error?: string;
}

export interface SpeechSettingsUpdate {
  expectedVersion: string;
  protocol: SpeechProtocol;
  enabled: boolean;
  baseUrl: string;
  transcriptionPath?: string;
  model: string;
  authMode: SpeechAuthMode;
  httpConfirmed?: boolean;
  apiKey?: string;
  language?: string;
  prompt?: string;
}

export interface SpeechConnectionTestResult {
  ok: boolean;
  latencyMs: number;
  httpStatus?: number;
  resolvedPath: string;
  category?: SpeechErrorCategory;
  message: string;
}

export interface SpeechTranscriptionResult {
  text: string;
  durationMs?: number;
}
