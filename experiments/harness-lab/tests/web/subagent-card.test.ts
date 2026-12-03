import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { SubagentSummary } from '../../src/contracts/index';
import { ApiContext, createApiClient } from '../../src/web/api';
import { SubagentCard, SubagentProgress, subagentStatus } from '../../src/web/SubagentCard';

const child: SubagentSummary = {
  subagentId: 'child/1', parentRequestId: 'r', toolCallId: 'call', role: 'analyst', description: '检查数据', task: '比对记录',
  startedAt: '', status: 'succeeded', result: '摘录', resultTruncated: true,
  artifacts: [
    { artifactId: 'artifact#1', kind: 'full_output', path: 'private', hash: 'hash', size: 2048, name: '记录.txt', description: '完整分析记录' },
    { artifactId: 'artifact2', kind: 'file', path: 'private', hash: 'hash', size: 100, name: '表.csv' },
  ],
};
const render = (formal: boolean) => renderToStaticMarkup(createElement(ApiContext.Provider, { value: createApiClient('seatA') },
  createElement(SubagentCard, { child, displayName: '分析专家', parentStopping: false, focusKey: 'key', focusTransfers: new Map(),
    artifactSessionId: formal ? 'session/a' : undefined })));

describe('delegated expert cards', () => {
  it('renders scoped read-only links and audit metadata without exposing internal paths', () => {
    const markup = render(true);
    const path = '/api/test-seats/seatA/sessions/session%2Fa/subagents/child%2F1/artifacts/artifact%231';
    for (const value of ['分析专家', '完整正文已保存为候选产物', '完整分析记录', '2.0 KiB', '100 B', '候选文件', '记录.txt',
      `href="${path}?preview=1"`, `href="${path}" download="记录.txt"`]) expect(markup).toContain(value);
    expect(markup).not.toContain('private');
    expect(render(false)).not.toContain('href=');
  });
  it('distinguishes queue, execution, faults and terminal counts', () => {
    const queued: SubagentSummary = { ...child, status: 'running', phase: 'queued' };
    expect(subagentStatus(queued)).toBe('排队中');
    expect(subagentStatus(queued, true)).toBe('正在停止');
    const html = renderToStaticMarkup(createElement(SubagentCard, { child: queued, parentStopping: false, focusKey: 'key', focusTransfers: new Map() }));
    expect(html).toContain('subagent-status running queued');
    const children: SubagentSummary[] = [child, queued, { ...child, status: 'running' }, { ...child, status: 'failed' }, { ...child, status: 'cancelled' }];
    expect(renderToStaticMarkup(createElement(SubagentProgress, { children }))).toContain('已完成 1/5 · 进行中 1 · 排队中 1 · 失败 1 · 已取消 1');
  });
});
