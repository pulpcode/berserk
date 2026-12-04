import type { PublicMessage } from '../contracts/index';

/** A message may only use evidence preceding it in the same snapshot. */
export interface EvidencePrefix {
  message: PublicMessage;
  previous?: EvidencePrefix;
}

/** Keep the same prefix identity until an evidence message or its predecessors change. */
export function indexEvidence(messages: PublicMessage[], cache: WeakMap<PublicMessage, EvidencePrefix>) {
  const before = new Map<PublicMessage, EvidencePrefix>();
  let prefix: EvidencePrefix | undefined;
  for (const message of messages) {
    if ((message.role === 'assistant' || message.toolName === 'ui_render') && prefix) before.set(message, prefix);
    if (message.role !== 'tool' && !message.selections?.context?.queries?.length) continue;
    let next = cache.get(message);
    if (!next || next.previous !== prefix) {
      next = { message, previous: prefix };
      cache.set(message, next);
    }
    prefix = next;
  }
  return before;
}

/** Materialize only for a rendered evidence consumer, preserving native message order. */
export function evidenceMessages(prefix?: EvidencePrefix): PublicMessage[] {
  const result: PublicMessage[] = [];
  for (let entry = prefix; entry; entry = entry.previous) {
    result.push(entry.message);
  }
  return result.reverse();
}
