export const TARGET_SAMPLE_RATE = 16_000;

export type SpeechEnvironmentResult =
  | { supported: true }
  | { supported: false; reason: 'insecure-context' | 'unsupported'; message: string };

export interface EnvironmentLike {
  isSecureContext?: boolean;
  navigator?: { mediaDevices?: { getUserMedia?: unknown } };
  AudioContext?: unknown;
  webkitAudioContext?: unknown;
}

export function detectSpeechEnvironment(env: EnvironmentLike = window as unknown as EnvironmentLike): SpeechEnvironmentResult {
  if (env.isSecureContext === false) {
    return {
      supported: false,
      reason: 'insecure-context',
      message: '当前页面通过非 HTTPS 地址访问，浏览器限制调用麦克风。请改用 HTTPS 访问，或在 Chrome/Edge 中将该站点加入安全来源白名单。',
    };
  }
  const hasGetUserMedia = typeof env.navigator?.mediaDevices?.getUserMedia === 'function';
  const hasAudioContext = typeof env.AudioContext === 'function' || typeof env.webkitAudioContext === 'function';
  if (!hasGetUserMedia || !hasAudioContext) {
    return {
      supported: false,
      reason: 'unsupported',
      message: '当前浏览器不支持麦克风录音，请使用新版桌面 Chrome、Edge、Firefox 或 Safari。',
    };
  }
  return { supported: true };
}

export function mapMicrophoneError(error: unknown): string {
  const name = error && typeof error === 'object' && 'name' in error ? String(error.name) : '';
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError' || name === 'SecurityError') {
    return '未获得麦克风权限，请在浏览器地址栏允许本站点使用麦克风后重试。';
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
    return '未检测到可用麦克风设备，请检查音频输入设备连接。';
  }
  if (name === 'NotReadableError' || name === 'TrackStartError' || name === 'AbortError') {
    return '麦克风正被其他程序占用或无法启动，请释放设备后重试。';
  }
  return error instanceof Error && error.message ? error.message : '无法启动麦克风录音，请检查设备与浏览器权限。';
}

export function computeRmsLevel(samples: Float32Array): number {
  if (!samples.length) return 0;
  let sum = 0;
  for (let i = 0; i < samples.length; i++) {
    const sample = samples[i]!;
    sum += sample * sample;
  }
  const rms = Math.sqrt(sum / samples.length);
  // Amplify typical desktop speech RMS (~0.02–0.2) into a responsive 0..1 indicator range.
  return Math.min(1, rms * 4.5);
}

function floatToInt16(sample: number): number {
  const clamped = Math.max(-1, Math.min(1, sample));
  return clamped < 0 ? Math.round(clamped * 0x8000) : Math.round(clamped * 0x7fff);
}

/** Downsample mono Float32 PCM from inputSampleRate to targetSampleRate (default 16kHz) as signed 16-bit PCM. */
export function downsampleTo16k(samples: Float32Array, inputSampleRate: number, targetSampleRate = TARGET_SAMPLE_RATE): Int16Array {
  if (!samples.length || inputSampleRate <= 0) return new Int16Array(0);
  if (inputSampleRate === targetSampleRate) {
    const result = new Int16Array(samples.length);
    for (let i = 0; i < samples.length; i++) result[i] = floatToInt16(samples[i]!);
    return result;
  }
  if (inputSampleRate < targetSampleRate) {
    const ratio = inputSampleRate / targetSampleRate;
    const length = Math.max(1, Math.round(samples.length / ratio));
    const result = new Int16Array(length);
    for (let i = 0; i < length; i++) {
      const position = i * ratio;
      const lower = Math.floor(position);
      const upper = Math.min(samples.length - 1, lower + 1);
      const frac = position - lower;
      const interpolated = samples[lower]! + (samples[upper]! - samples[lower]!) * frac;
      result[i] = floatToInt16(interpolated);
    }
    return result;
  }
  const ratio = inputSampleRate / targetSampleRate;
  const length = Math.max(1, Math.floor(samples.length / ratio));
  const result = new Int16Array(length);
  let offset = 0;
  for (let i = 0; i < length; i++) {
    const nextOffset = Math.min(samples.length, Math.round((i + 1) * ratio));
    let sum = 0;
    let count = 0;
    for (let j = offset; j < nextOffset; j++) {
      sum += samples[j]!;
      count++;
    }
    result[i] = floatToInt16(count > 0 ? sum / count : samples[Math.min(offset, samples.length - 1)]!);
    offset = nextOffset;
  }
  return result;
}

function writeAscii(view: DataView, offset: number, value: string) {
  for (let i = 0; i < value.length; i++) view.setUint8(offset + i, value.charCodeAt(i));
}

/** Encode mono 16-bit PCM chunks into a standard 44-byte-header RIFF/WAVE binary payload. */
export function encodeMonoWavBytes(chunks: Int16Array[], sampleRate = TARGET_SAMPLE_RATE): Uint8Array<ArrayBuffer> {
  let totalSamples = 0;
  for (const chunk of chunks) totalSamples += chunk.length;
  const dataBytes = totalSamples * 2;
  const buffer = new ArrayBuffer(44 + dataBytes);
  const view = new DataView(buffer);
  writeAscii(view, 0, 'RIFF');
  view.setUint32(4, 36 + dataBytes, true);
  writeAscii(view, 8, 'WAVE');
  writeAscii(view, 12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true); // byte rate
  view.setUint16(32, 2, true); // block align
  view.setUint16(34, 16, true); // bits per sample
  writeAscii(view, 36, 'data');
  view.setUint32(40, dataBytes, true);
  let offset = 44;
  for (const chunk of chunks) {
    for (let i = 0; i < chunk.length; i++) {
      view.setInt16(offset, chunk[i]!, true);
      offset += 2;
    }
  }
  return new Uint8Array(buffer);
}

export function encodeMonoWav(chunks: Int16Array[], sampleRate = TARGET_SAMPLE_RATE): Blob {
  return new Blob([encodeMonoWavBytes(chunks, sampleRate)], { type: 'audio/wav' });
}

export interface RecordedAudio {
  blob: Blob;
  durationMs: number;
  sampleCount: number;
}

export interface WavRecorderHandle {
  stop: () => Promise<RecordedAudio>;
  cancel: () => Promise<void>;
}

const workletSource = `
class AxonPcmCaptureProcessor extends AudioWorkletProcessor {
  process(inputs) {
    const channel = inputs[0] && inputs[0][0];
    if (channel && channel.length) {
      this.port.postMessage(channel.slice(0));
    }
    return true;
  }
}
registerProcessor('axon-pcm-capture', AxonPcmCaptureProcessor);
`;

export async function createWavRecorder(options: { onLevel?: (level: number) => void } = {}): Promise<WavRecorderHandle> {
  const env = detectSpeechEnvironment();
  if (!env.supported) throw new Error(env.message);

  const stream = await navigator.mediaDevices.getUserMedia({
    audio: {
      channelCount: 1,
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
    },
  });

  const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  const context = new AudioCtx();
  const source = context.createMediaStreamSource(stream);
  const mute = context.createGain();
  mute.gain.value = 0;

  const chunks: Int16Array[] = [];
  let totalSamples = 0;
  let closed = false;
  let workletUrl: string | undefined;
  let processorNode: AudioNode | undefined;
  const startedAt = Date.now();
  let lastLevelAt = 0;

  const ingest = (samples: Float32Array) => {
    if (closed || !samples.length) return;
    const pcm = downsampleTo16k(samples, context.sampleRate, TARGET_SAMPLE_RATE);
    if (pcm.length) {
      chunks.push(pcm);
      totalSamples += pcm.length;
    }
    const now = Date.now();
    if (options.onLevel && now - lastLevelAt >= 60) {
      lastLevelAt = now;
      options.onLevel(computeRmsLevel(samples));
    }
  };

  try {
    if (context.state === 'suspended') await context.resume();
    if (typeof AudioWorkletNode === 'function' && context.audioWorklet) {
      try {
        workletUrl = URL.createObjectURL(new Blob([workletSource], { type: 'application/javascript' }));
        await context.audioWorklet.addModule(workletUrl);
        const node = new AudioWorkletNode(context, 'axon-pcm-capture', { numberOfInputs: 1, numberOfOutputs: 1, channelCount: 1 });
        node.port.onmessage = event => {
          if (event.data instanceof Float32Array) ingest(event.data);
        };
        source.connect(node);
        node.connect(mute);
        mute.connect(context.destination);
        processorNode = node;
      } catch {
        if (workletUrl) {
          URL.revokeObjectURL(workletUrl);
          workletUrl = undefined;
        }
      }
    }

    if (!processorNode) {
      const legacy = context.createScriptProcessor(4096, 1, 1);
      legacy.onaudioprocess = event => {
        ingest(event.inputBuffer.getChannelData(0));
      };
      source.connect(legacy);
      legacy.connect(mute);
      mute.connect(context.destination);
      processorNode = legacy;
    }
  } catch (error) {
    for (const track of stream.getTracks()) track.stop();
    if (workletUrl) URL.revokeObjectURL(workletUrl);
    await context.close().catch(() => {});
    throw error;
  }

  const cleanup = async () => {
    if (closed) return;
    closed = true;
    try { source.disconnect(); } catch { /* ignore */ }
    try { processorNode?.disconnect(); } catch { /* ignore */ }
    try { mute.disconnect(); } catch { /* ignore */ }
    for (const track of stream.getTracks()) track.stop();
    if (workletUrl) {
      URL.revokeObjectURL(workletUrl);
      workletUrl = undefined;
    }
    await context.close().catch(() => {});
  };

  return {
    async stop() {
      const durationMs = Math.max(0, Date.now() - startedAt);
      await cleanup();
      return {
        blob: encodeMonoWav(chunks, TARGET_SAMPLE_RATE),
        durationMs,
        sampleCount: totalSamples,
      };
    },
    async cancel() {
      chunks.length = 0;
      totalSamples = 0;
      await cleanup();
    },
  };
}
