import type { PublicMessage, SessionSnapshot } from '../contracts';

function messageSource(initial: PublicMessage[]) {
  let messages = initial;
  const listeners = new Set<() => void>();
  return {
    read: () => messages,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    publish(next: PublicMessage[]) {
      messages = next;
      for (const listener of listeners) listener();
    },
  };
}

export type TranscriptMessages = Pick<ReturnType<typeof messageSource>, 'read' | 'subscribe'>;

/** Associate only content-only revisions. A new phase or terminal snapshot owns a new source. */
export function createTranscriptSources() {
  const sources = new WeakMap<SessionSnapshot, ReturnType<typeof messageSource>>();
  function forSnapshot(snapshot: SessionSnapshot) {
    let source = sources.get(snapshot);
    if (!source) {
      source = messageSource(snapshot.messages);
      sources.set(snapshot, source);
    }
    return source;
  }
  return {
    forSnapshot,
    publishContent(previous: SessionSnapshot, next: SessionSnapshot) {
      const source = forSnapshot(previous);
      sources.set(next, source);
      source.publish(next.messages);
    },
  };
}
