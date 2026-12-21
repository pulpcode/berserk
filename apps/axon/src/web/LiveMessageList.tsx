import { memo, useCallback, useLayoutEffect, useMemo, useSyncExternalStore, type ComponentProps } from 'react';
import { AxonThinkingMark } from './AxonThinkingMark';
import { ChatPresentation } from './ChatPresentation';
import type { TranscriptMessages } from './chat-transcript';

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
    {thinking && <div className="thinking"><AxonThinkingMark running /><span className="thinking-label">{active?.status === 'stopping' ? '正在停止本次回复…' : active?.phase === 'compacting' ? '正在压缩上下文…' : '正在思考…'}</span></div>}
  </div>;
});
