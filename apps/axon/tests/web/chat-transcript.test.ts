import { expect, it, vi } from 'vitest';
import type { SessionSnapshot } from '../../src/contracts';
import { createTranscriptSources } from '../../src/web/chat-transcript';

it('同阶段的正文共用订阅，终态快照与新请求的正文不能进入旧视图', () => {
  const initial: SessionSnapshot = {
    approvalMode: 'auto', id: 'A', workspaceId: 'w1', title: '', updatedAt: '', messages: [],
    active: { requestId: 'r1', status: 'responding', phase: 'generating' }, lastResult: null,
  };
  const sources = createTranscriptSources();
  const old = sources.forSnapshot(initial);
  const notify = vi.fn();
  const unsubscribe = old.subscribe(notify);
  const live: SessionSnapshot = { ...initial, messages: [{ role: 'assistant', id: 'temporary', text: '回复一半' }] };
  sources.publishContent(initial, live);
  expect(notify).toHaveBeenCalledOnce();
  expect(sources.forSnapshot(live)).toBe(old);
  expect(old.read()).toBe(live.messages);

  const terminal: SessionSnapshot = { ...live, active: null, lastResult: { requestId: 'r1', status: 'succeeded' },
    messages: [{ role: 'assistant', id: 'final', text: '最终回复' }] };
  expect(sources.forSnapshot(terminal).read()).toBe(terminal.messages);
  const nextRun: SessionSnapshot = { ...terminal, active: { requestId: 'r2', status: 'responding' } };
  const nextText: SessionSnapshot = { ...nextRun, messages: [...terminal.messages, { role: 'assistant', id: 'next', text: '新回复' }] };
  sources.publishContent(nextRun, nextText);
  expect(notify).toHaveBeenCalledOnce();
  expect(old.read()).toBe(live.messages);
  unsubscribe();
});
