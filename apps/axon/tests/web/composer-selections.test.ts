import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DelegatableAgent } from '../../src/contracts/index';
import { composerTrigger, filterDelegatableAgents } from '../../src/web/ComposerReferences';
import { hasIntent, hasSelections, quoteLimitError, selectionInput, useComposerSelections } from '../../src/web/useComposerSelections';

function mountDraft() {
  let result!: ReturnType<typeof useComposerSelections>;
  function Probe() {
    result = useComposerSelections();
    return null;
  }
  renderToStaticMarkup(createElement(Probe));
  return result;
}

function stubStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  vi.stubGlobal('sessionStorage', {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => data.set(key, value),
  });
}

const analyst = { name: 'analyst', hash: 'old-digest', description: '分析资料' };
const reviewer = { name: 'reviewer', hash: 'review-digest', description: '核实来源', displayName: '资料校核专家' };

afterEach(() => vi.unstubAllGlobals());

describe('useComposerSelections', () => {
  const quote = { source: { type: 'file', path: 'reports/运输.md' }, text: '  下降 40%\n' } as const;
  const feedback = { ...quote, comment: '注明日期' };

  it('keeps web excerpts in the shared draft through reload, rejection and admission', () => {
    stubStorage();
    const draft = mountDraft();
    draft.setQuotes('one', [feedback]);
    for (const host of ['user@site.test', 'site.test/path', 'site.test?secret', '']) {
      expect(draft.appendWebQuote('one', host, '选文')).toBe(false);
    }
    expect(draft.appendWebQuote('one', 'site.test', '字'.repeat(8001))).toBe(false);
    expect(draft.appendWebQuote('one', 'localhost:4511', '选文')).toBe(true);
    const mixed = [feedback, { source: { type: 'web', host: 'localhost:4511' }, text: '选文' }];
    const reloaded = mountDraft();
    expect(reloaded.current('one').quotes).toEqual(mixed);
    expect(reloaded.current('two').quotes).toBeUndefined();
    reloaded.consume('one', reloaded.current('one'));
    reloaded.recover('one', true);
    expect(reloaded.current('one').quotes).toEqual(mixed);
    reloaded.consume('one', reloaded.current('one'));
    reloaded.clearSubmitted('one');
    reloaded.recover('one', true);
    expect(mountDraft().current('one').quotes).toBeUndefined();
  });

  it('submits ordered quotes including repeated excerpts and only accepts nonempty intent', () => {
    stubStorage();
    const draft = mountDraft();
    draft.setQuotes('workspace:test', [quote, feedback]);
    draft.move('workspace:test', 'session');
    const restored = mountDraft();
    expect(hasSelections(restored.current('workspace:test'))).toBe(false);
    expect(selectionInput(restored.current('session'))).toEqual({ quotes: [quote, feedback] });
    expect(hasIntent(' ', restored.current('session'))).toBe(true);
    expect(hasIntent(' ', { quotes: [quote, { ...quote, comment: ' ' }] })).toBe(false);
    expect(hasIntent('核对', { quotes: [quote] })).toBe(true);
    restored.setQuotes('session', []);
    expect(selectionInput(mountDraft().current('session'))).toEqual({});
  });

  it('recovers a comment-only submission after reload without overwriting newer references', () => {
    stubStorage();
    const draft = mountDraft();
    draft.setQuotes('session', [feedback]);
    draft.consume('session', draft.current('session'));
    const reloaded = mountDraft();
    expect(hasSelections(reloaded.current('session'))).toBe(false);
    reloaded.setQuotes('session', [quote]);
    reloaded.recover('session', true);
    expect(reloaded.current('session').quotes).toEqual([quote]);
    reloaded.restore('session');
    expect(mountDraft().current('session').quotes).toEqual([feedback]);
  });

  it('checks effective prompt characters and actual UTF-8 submission bytes before consumption', () => {
    expect(quoteLimitError('', { quotes: [{ ...quote, comment: '测'.repeat(16000) }] }, false)).toContain('16000');
    expect(quoteLimitError('好', { quotes: [{ ...quote, text: '测'.repeat(45000) }] }, true)).toContain('128 KiB');
    const payload = { text: 'hi', quotes: [{ ...quote, text: '1' }] };
    payload.quotes[0]!.text += 'a'.repeat(128 * 1024 - new TextEncoder().encode(JSON.stringify(payload)).byteLength);
    expect(quoteLimitError('hi', { quotes: payload.quotes }, false)).toBe('');
    expect(quoteLimitError('hi', { quotes: payload.quotes }, true)).toContain('128 KiB');
  });

  it('restores a legacy single selection, persists multiple experts by session, and only submits pinned identities', () => {
    stubStorage({ 'axon.composer-selections': JSON.stringify({ one: { agent: analyst } }) });
    const draft = mountDraft();
    expect(draft.current('one')).toEqual({ agents: [analyst] });
    draft.setAgents('one', [analyst, reviewer]);
    draft.setAgents('two', [reviewer]);
    const restored = mountDraft();
    expect(restored.current('one').agents).toEqual([analyst, reviewer]);
    expect(selectionInput(restored.current('one'))).toEqual({
      agents: [{ name: analyst.name, hash: analyst.hash }, { name: reviewer.name, hash: reviewer.hash }],
    });
    restored.setAgents('one', []);
    expect(selectionInput(mountDraft().current('one'))).toEqual({});
    expect(mountDraft().current('two').agents).toEqual([reviewer]);
  });

  it('recovers every submitted choice after failure while preserving a newer draft', () => {
    stubStorage();
    const draft = mountDraft();
    draft.setAgents('one', [analyst, reviewer]);
    const snapshot = draft.current('one');
    draft.consume('one', snapshot);
    expect(draft.current('one').agents).toBeUndefined();
    const reloaded = mountDraft();
    reloaded.setAgents('one', [reviewer]);
    reloaded.recover('one', true);
    expect(reloaded.current('one').agents).toEqual([reviewer]);
    reloaded.restore('one');
    expect(mountDraft().current('one').agents).toEqual([analyst, reviewer]);
  });

  it('prefers explicit arrays over the legacy field and bounds unique valid identities to 32', () => {
    const extra = Array.from({ length: 40 }, (_, index) => ({ ...analyst, name: 'expert-' + index }));
    stubStorage({ 'axon.composer-selections': JSON.stringify({
      empty: { agent: analyst, agents: [] },
      many: { agents: [null, { name: 'invalid' }, reviewer, { ...reviewer, hash: 'other' }, ...extra] },
    }) });
    const draft = mountDraft();
    expect(selectionInput(draft.current('empty'))).toEqual({});
    expect(draft.current('many').agents).toEqual([reviewer, ...extra.slice(0, 31)]);
  });
});

describe('desktop expert mentions', () => {
  it('matches an at-sign only at a line start or after whitespace and keeps the exact editor fragment', () => {
    expect(composerTrigger('@', 1, true)).toMatchObject({ mode: 'agents', query: '' });
    const start = '前段\n  '.length;
    expect(composerTrigger('前段\n  @校核 后段', start + 3, true)).toEqual({
      mode: 'agents', query: '校核', fragment: { start, end: start + 3, text: '@校核' },
    });
    for (const value of ['a@b.com', '请找reader@', 'alpha@Beta', '@a@b', '中文@专家']) {
      expect(composerTrigger(value, value.length, true)).toBeUndefined();
    }
    expect(composerTrigger('@', 1, false)).toBeUndefined();
    expect(composerTrigger('/syn', 4, false)?.mode).toBe('skills');
  });

  it('filters by Chinese name, description, expert id or role identifier', () => {
    const expert: DelegatableAgent = {
      expertId: 'role-reviewer', revisionId: 'rev-1', releaseVersion: '1.0.0', digest: 'sha',
      name: '资料校核专家', description: '核实页码', modes: ['delegated'], dependencies: [],
      availability: { available: true, state: 'enabled' }, agent: { ...reviewer, name: 'verifier' },
    };
    for (const query of ['资料', ' 页码 ', 'ROLE-REVIEWER', 'VERIFIER']) {
      expect(filterDelegatableAgents([expert], query)).toEqual([expert]);
    }
    expect(filterDelegatableAgents([expert], '未知')).toEqual([]);
  });
});
