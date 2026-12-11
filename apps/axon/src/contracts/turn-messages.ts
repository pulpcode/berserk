import type { PublicMessage, StreamEvent } from './index.js';

type ChatToolEvent = Extract<StreamEvent, { type: 'ui.preview' | 'tool.started' | 'tool.updated' | 'tool.completed' }>;
const previewId = (toolCallId: string) => `ui-preview:${toolCallId}`;

/** Providers may emit UI argument deltas before Pi starts the native tool. Both belong to the same call. */
export function updateToolMessages(messages: PublicMessage[], event: ChatToolEvent): PublicMessage[] {
  const index = messages.findIndex(message => message.role === 'tool' && message.requestId === event.requestId && message.toolCallId === event.toolCallId);
  const previous = index < 0 ? undefined : messages[index];
  if (previous?.toolStatus === 'completed') return messages;
  const provisional = previewId(event.toolCallId);
  let next: PublicMessage = previous ?? { role: 'tool', text: '', id: event.toolCallId, requestId: event.requestId,
    toolStatus: 'running', toolCallId: event.toolCallId };
  switch (event.type) {
    case 'ui.preview':
      if (previous?.toolName && previous.toolName !== 'ui_render') return messages;
      if (!event.uiRender && (!previous || previous.id === provisional)) return previous ? messages.filter((_, i) => i !== index) : messages;
      next = { ...next, id: previous?.id ?? provisional, toolName: 'ui_render', uiRender: event.uiRender ?? undefined };
      break;
    case 'tool.started':
      next = { ...next, id: event.toolCallId, toolName: event.toolName, toolInput: event.toolInput,
        uiRender: event.toolName === 'ui_render' ? next.uiRender : undefined };
      break;
    case 'tool.updated':
      if (!previous) return messages;
      next = { ...next, text: event.text, toolDetails: event.toolDetails };
      break;
    case 'tool.completed':
      if (!previous && event.toolName !== 'ui_render') return messages;
      next = { ...next, id: event.toolCallId, toolName: event.toolName, text: event.text, toolStatus: 'completed', toolInput: event.toolInput ?? next.toolInput,
        toolDetails: event.toolDetails, isError: event.isError, annotationResult: event.annotationResult, spatialResult: event.spatialResult, taskDiscovery: event.taskDiscovery,
        resourceResult: event.resourceResult, resultDataset: event.resultDataset, uiRender: !event.isError && event.toolName === 'ui_render' ? event.uiRender : undefined };
      break;
  }
  return previous ? messages.map((message, i) => i === index ? next : message) : [...messages, next];
}

export function appendBlockText(messages: PublicMessage[], requestId: string, presentationId: string, blockId: string, delta: string): PublicMessage[] {
  if (!delta) return messages;
  const position = messages.findLastIndex(message =>
    message.role === 'assistant' && message.requestId === requestId && message.presentationId === presentationId);
  const message: PublicMessage = messages[position] ?? { id: presentationId, presentationId, requestId, role: 'assistant', text: '' };
  const content = [...(message.content ?? [])];
  const index = content.findIndex(block => block.id === blockId);
  if (index === -1) content.push({ id: blockId, type: 'text', text: delta });
  else {
    if (content[index].type !== 'text') return messages;
    content[index] = { ...content[index], text: content[index].text + delta };
  }
  const updated = { ...message, content, text: content.filter(block => block.type === 'text').map(block => block.text).join('\n') };
  if (position === -1) return [...messages, updated];
  const next = [...messages];
  next[position] = updated;
  return next;
}
