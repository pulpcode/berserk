import type { PublicMessage } from '../contracts/index';
export { updateToolMessages } from '../contracts/turn-messages';

const previewId = (toolCallId: string) => `ui-preview:${toolCallId}`;

/** A subsequent GET can restore only a committed native result. Drop all uncommitted leaves as soon as the stream is lost. */
export function withdrawUiPreviews(messages: PublicMessage[], requestId: string | undefined) {
  if (!requestId || !messages.some(message => message.requestId === requestId && message.toolStatus === 'running' && message.uiRender)) return messages;
  return messages.filter(message => message.requestId !== requestId || message.id !== previewId(message.toolCallId ?? ''))
    .map(message => message.requestId === requestId && message.toolStatus === 'running' && message.uiRender ? { ...message, uiRender: undefined } : message);
}
