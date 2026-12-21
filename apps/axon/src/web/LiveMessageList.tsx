import { memo, useCallback, useId, useLayoutEffect, useMemo, useSyncExternalStore, type ComponentProps } from 'react';
import { ChatPresentation } from './ChatPresentation';
import type { TranscriptMessages } from './chat-transcript';

const AXON_GLYPH_PATH = 'M 186 20 C 164 20 153 42 144 68 C 131 107 122 131 100 148 C 84 160 67 165 52 171 C 32 179 20 195 20 216 C 20 243 38 261 64 261 C 88 261 106 243 112 212 C 115 194 119 176 126 162 C 160 159 206 167 233 182 C 247 190 252 201 268 201 C 286 201 299 188 299 170 C 299 155 291 147 276 141 C 251 131 240 109 231 82 C 220 50 217 20 186 20 Z M 129 154 C 141 132 164 104 188 104 C 205 102 220 112 230 130 C 236 140 238 150 230 156 C 218 167 175 152 129 154 Z';
const AXON_OUTLINE_PATH = 'M 186 20 C 164 20 153 42 144 68 C 131 107 122 131 100 148 C 84 160 67 165 52 171 C 32 179 20 195 20 216 C 20 243 38 261 64 261 C 88 261 106 243 112 212 C 115 194 119 176 126 162 C 160 159 206 167 233 182 C 247 190 252 201 268 201 C 286 201 299 188 299 170 C 299 155 291 147 276 141 C 251 131 240 109 231 82 C 220 50 217 20 186 20 Z';

function AxonThinkingMark() {
  const id = useId();
  const clipId = `${id}-clip`;
  const glowId = `${id}-glow`;
  return (
    <svg className="axon-thinking-mark" width="18" height="16" viewBox="0 0 320 280" aria-hidden="true">
      <defs>
        <clipPath id={clipId}><path d={AXON_GLYPH_PATH} clipRule="evenodd" /></clipPath>
        <radialGradient id={glowId} cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor="var(--accent-pulse, #34d3b8)" stopOpacity="1" />
          <stop offset="52%" stopColor="var(--accent, #155e54)" stopOpacity="0.95" />
          <stop offset="100%" stopColor="var(--accent, #155e54)" stopOpacity="0" />
        </radialGradient>
      </defs>
      <path className="axon-thinking-base" d={AXON_GLYPH_PATH} fillRule="evenodd" />
      <g clipPath={`url(#${clipId})`}>
        <circle className="axon-impulse-wave" cx="160" cy="140" r="145" fill={`url(#${glowId})`} />
      </g>
      <path className="axon-impulse-stroke" d={AXON_OUTLINE_PATH} fill="none" strokeWidth="11" strokeLinecap="round" />
    </svg>
  );
}

type Props = ComponentProps<typeof ChatPresentation> & {
  transcript: TranscriptMessages;
  visible: boolean;
  showActivity: boolean;
  onLiveContent: () => void | (() => void);
};

/** Only the selected transcript subscribes to same-phase content updates. */
export const LiveMessageList = memo(function LiveMessageList({ transcript, visible, snapshot, showActivity, onLiveContent, ...presentation }: Props) {
  const subscribe = useCallback((notify: () => void) => {
    if (!visible) return () => {};
    const publishVisible = () => { if (document.visibilityState === 'visible') notify(); };
    const unsubscribe = transcript.subscribe(publishVisible);
    document.addEventListener('visibilitychange', publishVisible);
    return () => { unsubscribe(); document.removeEventListener('visibilitychange', publishVisible); };
  }, [transcript, visible]);
  const messages = useSyncExternalStore(subscribe, transcript.read);
  const current = useMemo(() => messages === snapshot.messages ? snapshot : { ...snapshot, messages }, [snapshot, messages]);
  useLayoutEffect(() => {
    if (messages !== snapshot.messages) return onLiveContent();
  }, [messages, snapshot.messages, onLiveContent]);
  const lastMessage = messages.at(-1);
  const { active } = presentation;
  const thinking = showActivity && (lastMessage?.role !== 'assistant'
    || (!lastMessage.text.trim() && !lastMessage.content?.some(block => block.text.trim())) || active?.phase === 'compacting');
  return <div className="message-list">
    <ChatPresentation {...presentation} snapshot={current} />
    {thinking && <div className="thinking"><AxonThinkingMark /><span className="thinking-label">{active?.status === 'stopping' ? '正在停止本次回复…' : active?.phase === 'compacting' ? '正在压缩上下文…' : '正在思考…'}</span></div>}
  </div>;
});
