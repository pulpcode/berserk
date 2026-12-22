import { describe, expect, it } from 'vitest';
import { validateWavBuffer } from '../src/server/speech-client.js';
import {
  computeRmsLevel,
  detectSpeechEnvironment,
  downsampleTo16k,
  encodeMonoWavBytes,
  mapMicrophoneError,
  TARGET_SAMPLE_RATE,
} from '../src/web/speech-recorder.js';
import { insertTextAtRange } from '../src/web/useVoiceInput.js';

describe('speech recorder helpers', () => {
  it('detects insecure HTTP contexts and unsupported browsers clearly', () => {
    const insecure = detectSpeechEnvironment({
      isSecureContext: false,
      navigator: { mediaDevices: { getUserMedia: () => Promise.resolve(null) } },
      AudioContext: function MockAudioContext() {},
    });
    expect(insecure.supported).toBe(false);
    if (!insecure.supported) {
      expect(insecure.reason).toBe('insecure-context');
      expect(insecure.message).toContain('HTTPS');
    }

    const unsupported = detectSpeechEnvironment({
      isSecureContext: true,
      navigator: {},
      AudioContext: undefined,
    });
    expect(unsupported.supported).toBe(false);
    if (!unsupported.supported) {
      expect(unsupported.reason).toBe('unsupported');
    }

    const ready = detectSpeechEnvironment({
      isSecureContext: true,
      navigator: { mediaDevices: { getUserMedia: () => Promise.resolve(null) } },
      AudioContext: function MockAudioContext() {},
    });
    expect(ready).toEqual({ supported: true });
  });

  it('maps common microphone errors to actionable Chinese notices', () => {
    expect(mapMicrophoneError(Object.assign(new Error('denied'), { name: 'NotAllowedError' }))).toContain('麦克风权限');
    expect(mapMicrophoneError(Object.assign(new Error('missing'), { name: 'NotFoundError' }))).toContain('未检测到');
    expect(mapMicrophoneError(Object.assign(new Error('busy'), { name: 'NotReadableError' }))).toContain('占用');
  });

  it('downsamples 48kHz audio to 16kHz PCM and produces valid backend-accepted WAV bytes', () => {
    const input = new Float32Array(4800); // 100ms @ 48kHz
    for (let i = 0; i < input.length; i++) {
      input[i] = Math.sin((2 * Math.PI * 440 * i) / 48_000) * 0.5;
    }
    const pcm = downsampleTo16k(input, 48_000, TARGET_SAMPLE_RATE);
    expect(pcm.length).toBe(1600);
    expect(computeRmsLevel(new Float32Array(128))).toBe(0);
    expect(computeRmsLevel(input)).toBeGreaterThan(0.5);

    const wav = encodeMonoWavBytes([pcm], TARGET_SAMPLE_RATE);
    expect(wav.byteLength).toBe(44 + 1600 * 2);
    const buffer = Buffer.from(wav);
    expect(buffer.toString('ascii', 0, 4)).toBe('RIFF');
    expect(buffer.toString('ascii', 8, 12)).toBe('WAVE');
    expect(buffer.readUInt16LE(22)).toBe(1); // mono
    expect(buffer.readUInt32LE(24)).toBe(16_000); // 16kHz
    expect(buffer.readUInt16LE(34)).toBe(16); // 16-bit
    expect(() => validateWavBuffer(buffer)).not.toThrow();
  });

  it('inserts transcribed text at cursor position without destroying existing draft', () => {
    expect(insertTextAtRange('请核查现场', '危化品储罐', 3, 3)).toEqual({
      text: '请核查危化品储罐现场',
      caret: 8,
    });
    expect(insertTextAtRange('请核查旧内容并上报', '最新态势', 3, 6)).toEqual({
      text: '请核查最新态势并上报',
      caret: 7,
    });
    expect(insertTextAtRange('', '开始处置', 10, 10)).toEqual({
      text: '开始处置',
      caret: 4,
    });
  });
});
