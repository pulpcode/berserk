import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { SPEECH_MAX_DURATION_SEC, type SpeechTranscriptionResult } from '../contracts/speech';
import { ApiFailure, checkResponse, useApi } from './api';
import {
  createWavRecorder,
  detectSpeechEnvironment,
  mapMicrophoneError,
  type WavRecorderHandle,
} from './speech-recorder';

export type VoiceInputStatus = 'idle' | 'starting' | 'recording' | 'transcribing';

export interface VoiceNotice {
  tone: 'info' | 'error';
  text: string;
}

export interface VoiceInputControlState {
  visible: boolean;
  status: VoiceInputStatus;
  autoSubmitPending: boolean;
  elapsedSec: number;
  maxDurationSec: number;
  level: number;
  notice?: VoiceNotice;
  toggle: () => void;
  finish: () => void;
  finishAndSend: () => void;
  cancel: () => void;
  dismissNotice: () => void;
}

const minRecordingDurationMs = 300;

export function insertTextAtRange(draft: string, inserted: string, start: number, end: number): { text: string; caret: number } {
  const safeStart = Math.max(0, Math.min(start, draft.length));
  const safeEnd = Math.max(safeStart, Math.min(end, draft.length));
  const next = `${draft.slice(0, safeStart)}${inserted}${draft.slice(safeEnd)}`;
  return { text: next, caret: safeStart + inserted.length };
}

export function useVoiceInput({
  enabled,
  maxDurationSec = SPEECH_MAX_DURATION_SEC,
  scope,
  composerReady,
  textarea,
  draft,
  setDraft,
  onEdit,
  onAutoSend,
  onDisabled,
  createRecorder = createWavRecorder,
}: {
  enabled: boolean;
  maxDurationSec?: number;
  scope: string;
  composerReady: boolean;
  textarea: RefObject<HTMLTextAreaElement | null>;
  draft: string;
  setDraft: (value: string) => void;
  onEdit?: () => void;
  onAutoSend?: () => void;
  onDisabled?: () => void;
  createRecorder?: typeof createWavRecorder;
}): VoiceInputControlState {
  const { request, url } = useApi();
  const [status, setStatus] = useState<VoiceInputStatus>('idle');
  const [autoSubmitPending, setAutoSubmitPending] = useState(false);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [level, setLevel] = useState(0);
  const [noticeState, setNoticeState] = useState<{ scope: string; notice: VoiceNotice }>();
  const notice = enabled && noticeState?.scope === scope ? noticeState.notice : undefined;
  const setNotice = useCallback((next?: VoiceNotice) => {
    setNoticeState(next ? { scope, notice: next } : undefined);
  }, [scope]);

  const statusRef = useRef<VoiceInputStatus>('idle');
  const recorderRef = useRef<WavRecorderHandle | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const timerRef = useRef<number | undefined>(undefined);
  const startedAtRef = useRef(0);
  const generationRef = useRef(0);
  const draftRef = useRef(draft);
  const setDraftRef = useRef(setDraft);
  const onEditRef = useRef(onEdit);
  const onAutoSendRef = useRef(onAutoSend);
  const onDisabledRef = useRef(onDisabled);
  const selectionRef = useRef<{ start: number; end: number }>({ start: 0, end: 0 });
  const hasUserCaretRef = useRef(false);
  const finishRef = useRef<() => void>(() => {});

  useEffect(() => { draftRef.current = draft; }, [draft]);
  useEffect(() => { setDraftRef.current = setDraft; }, [setDraft]);
  useEffect(() => { onEditRef.current = onEdit; }, [onEdit]);
  useEffect(() => { onAutoSendRef.current = onAutoSend; }, [onAutoSend]);
  useEffect(() => { onDisabledRef.current = onDisabled; }, [onDisabled]);

  useEffect(() => {
    const input = textarea.current;
    hasUserCaretRef.current = Boolean(input && document.activeElement === input);
    if (!input) return;
    const markCaret = () => { hasUserCaretRef.current = true; };
    input.addEventListener('focus', markCaret);
    input.addEventListener('select', markCaret);
    return () => {
      input.removeEventListener('focus', markCaret);
      input.removeEventListener('select', markCaret);
    };
  }, [scope, enabled, composerReady, textarea]);

  const updateStatus = useCallback((next: VoiceInputStatus) => {
    statusRef.current = next;
    setStatus(next);
  }, []);

  const clearTimer = useCallback(() => {
    if (timerRef.current !== undefined) {
      window.clearInterval(timerRef.current);
      timerRef.current = undefined;
    }
  }, []);

  const teardown = useCallback((invalidate = true) => {
    if (invalidate) generationRef.current++;
    clearTimer();
    const activeRecorder = recorderRef.current;
    recorderRef.current = null;
    if (activeRecorder) void activeRecorder.cancel().catch(() => {});
    const activeAbort = abortRef.current;
    abortRef.current = null;
    activeAbort?.abort();
    setElapsedSec(0);
    setLevel(0);
    setAutoSubmitPending(false);
    updateStatus('idle');
  }, [clearTimer, updateStatus]);

  // Stop recording or abort transcribing whenever conversation/view scope changes or speech is disabled.
  useEffect(() => {
    return () => {
      teardown(true);
    };
  }, [scope, enabled, teardown]);

  const finishRecording = (autoSend: boolean) => {
    if (statusRef.current !== 'recording') return;
    const activeRecorder = recorderRef.current;
    recorderRef.current = null;
    clearTimer();
    setLevel(0);
    if (!activeRecorder) {
      setAutoSubmitPending(false);
      updateStatus('idle');
      return;
    }
    const gen = generationRef.current;
    setAutoSubmitPending(autoSend);
    updateStatus('transcribing');
    setNotice(undefined);

    void (async () => {
      try {
        const audio = await activeRecorder.stop();
        if (gen !== generationRef.current) return;
        if (audio.durationMs < minRecordingDurationMs || audio.sampleCount === 0) {
          setNotice({
            tone: 'info',
            text: autoSend ? '录音时间过短，未自动发送。' : '录音时间过短，请重新点击麦克风口述。',
          });
          setAutoSubmitPending(false);
          updateStatus('idle');
          setElapsedSec(0);
          return;
        }
        const controller = new AbortController();
        abortRef.current = controller;
        const response = await checkResponse(await request(url('/api/speech/transcribe'), {
          method: 'POST',
          headers: { 'Content-Type': 'audio/wav' },
          body: audio.blob,
          signal: controller.signal,
        }));
        const payload = await response.json() as SpeechTranscriptionResult;
        if (gen !== generationRef.current) return;
        abortRef.current = null;
        const text = (payload.text || '').trim();
        if (!text) {
          setNotice({
            tone: 'info',
            text: autoSend ? '未识别到有效语音内容，未自动发送。' : '未识别到有效语音内容，请靠近麦克风重试。',
          });
        } else {
          const input = textarea.current;
          const latestDraft = draftRef.current;
          const range = input && document.activeElement === input
            ? { start: input.selectionStart, end: input.selectionEnd }
            : selectionRef.current;
          const inserted = insertTextAtRange(latestDraft, text, range.start, range.end);
          onEditRef.current?.();
          setDraftRef.current(inserted.text);
          selectionRef.current = { start: inserted.caret, end: inserted.caret };
          if (autoSend) {
            onAutoSendRef.current?.();
            requestAnimationFrame(() => {
              const target = textarea.current;
              if (target?.isConnected) target.focus({ preventScroll: true });
            });
          } else {
            requestAnimationFrame(() => {
              const target = textarea.current;
              if (target?.isConnected) {
                target.focus({ preventScroll: true });
                target.setSelectionRange(inserted.caret, inserted.caret);
              }
            });
          }
        }
      } catch (error) {
        if (gen !== generationRef.current) return;
        if (error instanceof DOMException && error.name === 'AbortError') return;
        if (error instanceof ApiFailure && error.code === 'SPEECH_NOT_CONFIGURED') {
          setNotice({ tone: 'info', text: '语音输入当前已停用。' });
          onDisabledRef.current?.();
        } else {
          setNotice({
            tone: 'error',
            text: error instanceof Error && error.message ? error.message : '语音转写失败，请稍后重试。',
          });
        }
      } finally {
        if (gen === generationRef.current) {
          abortRef.current = null;
          setElapsedSec(0);
          setAutoSubmitPending(false);
          updateStatus('idle');
        }
      }
    })();
  };

  const finish = () => finishRecording(false);
  const finishAndSend = () => finishRecording(true);

  useEffect(() => { finishRef.current = () => finishRecording(false); });

  const start = () => {
    if (!enabled || !composerReady || statusRef.current !== 'idle') return;
    const env = detectSpeechEnvironment();
    if (!env.supported) {
      setNotice({ tone: 'error', text: env.message });
      return;
    }

    const input = textarea.current;
    const currentDraft = draftRef.current;
    selectionRef.current = input && (document.activeElement === input || hasUserCaretRef.current)
      ? { start: input.selectionStart, end: input.selectionEnd }
      : { start: currentDraft.length, end: currentDraft.length };

    const gen = ++generationRef.current;
    setNotice(undefined);
    setElapsedSec(0);
    setLevel(0);
    setAutoSubmitPending(false);
    updateStatus('starting');

    void createRecorder({
      onLevel: value => {
        if (gen === generationRef.current && statusRef.current === 'recording') {
          setLevel(value);
        }
      },
    }).then(handle => {
      if (gen !== generationRef.current) {
        void handle.cancel().catch(() => {});
        return;
      }
      recorderRef.current = handle;
      startedAtRef.current = Date.now();
      updateStatus('recording');
      clearTimer();
      timerRef.current = window.setInterval(() => {
        if (gen !== generationRef.current || statusRef.current !== 'recording') return;
        const elapsedMs = Date.now() - startedAtRef.current;
        const seconds = Math.min(maxDurationSec, Math.floor(elapsedMs / 1000));
        setElapsedSec(seconds);
        if (elapsedMs >= maxDurationSec * 1000) {
          finishRef.current();
        }
      }, 250);
    }).catch((error: unknown) => {
      if (gen !== generationRef.current) return;
      setNotice({ tone: 'error', text: mapMicrophoneError(error) });
      updateStatus('idle');
    });
  };

  const cancel = () => {
    if (statusRef.current === 'idle') return;
    setNotice(undefined);
    teardown(true);
  };

  const toggle = () => {
    if (statusRef.current === 'idle') start();
    else if (statusRef.current === 'recording') finish();
  };

  return {
    visible: enabled,
    status,
    autoSubmitPending,
    elapsedSec,
    maxDurationSec,
    level,
    notice,
    toggle,
    finish,
    finishAndSend,
    cancel,
    dismissNotice: () => setNotice(undefined),
  };
}
