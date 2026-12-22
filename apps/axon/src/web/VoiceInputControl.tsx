import { useEffect, useRef } from 'react';
import { ArrowUp, Loader2, Mic, Square, X } from 'lucide-react';
import type { VoiceInputControlState } from './useVoiceInput';

export type VoiceAutoSendMode = 'send' | 'queue' | 'disabled';

function formatShortClock(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  const m = Math.floor(safe / 60);
  const ss = String(safe % 60).padStart(2, '0');
  return `${m}:${ss}`;
}

function fillRoundedBar(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  if (typeof ctx.roundRect === 'function') {
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, r);
    ctx.fill();
    return;
  }
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
  ctx.fill();
}

const WAVE_HISTORY = 72;
const WAVE_FLOOR = 0.04;

function VoiceWaveform({ level }: { level: number }) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const latestLevelRef = useRef(0);
  const peakLevelRef = useRef(0);

  useEffect(() => {
    latestLevelRef.current = level;
    if (level > peakLevelRef.current) peakLevelRef.current = level;
  }, [level]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const history = new Array<number>(WAVE_HISTORY).fill(WAVE_FLOOR);
    const displayed = new Array<number>(WAVE_HISTORY).fill(WAVE_FLOOR);
    const reducedMotion = typeof window.matchMedia === 'function'
      && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    let rafId = 0;

    const draw = () => {
      const rect = canvas.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      const dpr = window.devicePixelRatio || 1;
      const w = Math.round(rect.width * dpr);
      const h = Math.round(rect.height * dpr);
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
      }

      const rootStyles = getComputedStyle(document.documentElement);
      const idleColor = rootStyles.getPropertyValue('--voice-wave-idle').trim() || 'rgba(22, 27, 24, 0.18)';
      const activeColor = rootStyles.getPropertyValue('--accent').trim() || '#155e54';

      ctx.clearRect(0, 0, w, h);

      const barW = 2.2 * dpr;
      const gap = 2.8 * dpr;
      const step = barW + gap;
      const count = Math.max(8, Math.floor((w + gap) / step));
      const usedW = count * step - gap;
      const startX = (w - usedW) / 2;
      const cy = h / 2;
      const maxBarH = Math.max(4 * dpr, h - 3 * dpr);
      const minBarH = 2.4 * dpr;

      for (let i = 0; i < count; i++) {
        const idx = WAVE_HISTORY - count + i;
        const target = idx >= 0 ? history[idx]! : WAVE_FLOOR;
        if (idx >= 0) {
          displayed[idx] = reducedMotion
            ? target
            : displayed[idx]! + (target - displayed[idx]!) * 0.36;
        }
        const raw = idx >= 0 ? displayed[idx]! : WAVE_FLOOR;
        const edge = Math.min(1, i / 4, (count - 1 - i) / 4);
        const amp = raw * (0.35 + 0.65 * edge);
        const barH = Math.max(minBarH, amp * maxBarH);
        const x = startX + i * step;
        const y = cy - barH / 2;

        ctx.fillStyle = raw < 0.1 ? idleColor : activeColor;
        fillRoundedBar(ctx, x, y, barW, barH, barW / 2);
      }
    };

    const sampleTimer = window.setInterval(() => {
      const next = Math.max(WAVE_FLOOR, Math.min(1, Math.max(peakLevelRef.current, latestLevelRef.current)));
      peakLevelRef.current = latestLevelRef.current * 0.55;
      history.shift();
      history.push(next);
      displayed.shift();
      displayed.push(displayed[displayed.length - 1] ?? WAVE_FLOOR);
      if (reducedMotion) draw();
    }, reducedMotion ? 140 : 65);

    const frame = () => {
      draw();
      rafId = window.requestAnimationFrame(frame);
    };

    if (reducedMotion) {
      draw();
    } else {
      rafId = window.requestAnimationFrame(frame);
    }

    return () => {
      window.clearInterval(sampleTimer);
      if (rafId) window.cancelAnimationFrame(rafId);
    };
  }, []);

  return <canvas ref={canvasRef} className="voice-wave-canvas" aria-hidden="true" />;
}

export function VoiceMicButton({ voice, disabled }: { voice: VoiceInputControlState; disabled?: boolean }) {
  if (!voice.visible) return null;
  return (
    <button
      type="button"
      className="icon-button voice-mic-button"
      aria-label="语音输入"
      title="语音输入"
      disabled={disabled}
      onClick={voice.toggle}
    >
      <Mic size={18} aria-hidden="true" />
    </button>
  );
}

export function VoiceToolbar({
  voice,
  sendMode,
}: {
  voice: VoiceInputControlState;
  sendMode: VoiceAutoSendMode;
}) {
  if (!voice.visible || voice.status === 'idle') return null;

  if (voice.status === 'recording') {
    const remaining = Math.max(0, voice.maxDurationSec - voice.elapsedSec);
    const nearLimit = remaining <= 15;
    const sendEnabled = sendMode !== 'disabled';
    const sendLabel = sendMode === 'queue'
      ? '停止录音并加入排队'
      : sendMode === 'send'
        ? '停止录音并发送'
        : '当前暂不支持自动发送';
    const sendTitle = sendMode === 'queue'
      ? '停止录音并加入排队 (Enter)'
      : sendMode === 'send'
        ? '停止录音并发送 (Enter)'
        : '当前暂不支持自动发送';

    return (
      <div className="voice-inline-bar is-recording" role="status" aria-live="polite">
        <button
          type="button"
          className="voice-circle-btn voice-cancel-btn"
          aria-label="取消录音"
          title="取消录音"
          onClick={voice.cancel}
        >
          <X size={15} aria-hidden="true" />
        </button>
        <div className="voice-wave-capsule">
          <span className="voice-live-dot" aria-hidden="true" />
          <span className="visually-hidden">正在录音</span>
          <VoiceWaveform level={voice.level} />
          <span className={`voice-timer${nearLimit ? ' is-near-limit' : ''}`}>
            {nearLimit ? `还剩 ${remaining}s` : formatShortClock(voice.elapsedSec)}
          </span>
        </div>
        <div className="voice-inline-actions">
          <button
            type="button"
            className="voice-circle-btn voice-stop-btn"
            aria-label="停止录音并填入"
            title="停止录音并填入 (Esc)"
            onClick={voice.finish}
          >
            <Square size={11} fill="currentColor" aria-hidden="true" />
          </button>
          <button
            type="button"
            className="send-button voice-send-btn"
            aria-label={sendLabel}
            title={sendTitle}
            disabled={!sendEnabled}
            onClick={voice.finishAndSend}
          >
            <ArrowUp size={20} aria-hidden="true" />
          </button>
        </div>
      </div>
    );
  }

  const starting = voice.status === 'starting';
  const busyText = starting
    ? '正在请求麦克风权限…'
    : voice.autoSubmitPending
      ? (sendMode === 'queue' ? '正在转写并加入排队…' : '正在转写并发送…')
      : '正在转写语音…';

  return (
    <div className={`voice-inline-bar is-${voice.status}`} role="status" aria-live="polite">
      <button
        type="button"
        className="voice-circle-btn voice-cancel-btn"
        aria-label={starting ? '取消录音' : '取消转写'}
        title={starting ? '取消录音 (Esc)' : '取消转写 (Esc)'}
        onClick={voice.cancel}
      >
        <X size={15} aria-hidden="true" />
      </button>
      <div className="voice-inline-status">
        <Loader2 size={15} className="voice-spin" aria-hidden="true" />
        <span className="voice-shimmer-text">{busyText}</span>
      </div>
      <button type="button" className="send-button voice-send-btn" disabled aria-label="发送消息">
        <ArrowUp size={20} aria-hidden="true" />
      </button>
    </div>
  );
}

export function VoiceNoticeBanner({ voice }: { voice: VoiceInputControlState }) {
  if (!voice.notice) return null;
  return (
    <div className={`attachment-notice voice-notice${voice.notice.tone === 'error' ? ' is-error' : ''}`} role={voice.notice.tone === 'error' ? 'alert' : 'status'}>
      <span>{voice.notice.text}</span>
      <button type="button" className="icon-button voice-notice-close" aria-label="关闭语音提示" onClick={voice.dismissNotice}>
        <X size={14} aria-hidden="true" />
      </button>
    </div>
  );
}
