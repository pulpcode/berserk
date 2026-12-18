import { describe, expect, it } from 'vitest';
import type { ConfirmationInteraction, FileOutput, Interaction, PublicMessage, SessionSnapshot, SubagentSummary } from '../../src/contracts/index';
import { isInteractionExecuting } from '../../src/web/ChatPresentation';
import { chatBlocks, processLabel, toolActionLabel, turnFoldable, turnDuration, type ProcessGroup } from '../../src/web/processGroups';
const msg = (id: string, role: PublicMessage['role'], extra: Partial<PublicMessage> = {}): PublicMessage => ({ id, role, text: id, requestId: 'r1', ...extra });
const base = (messages: PublicMessage[]): SessionSnapshot => ({ approvalMode: 'auto', id: 's1', workspaceId: 'w1', title: 'Test', updatedAt: '', active: null, lastResult: null, messages, turns: [{ requestId: 'r1', status: 'succeeded', finalMessageId: 'final' }] });
const child: SubagentSummary = { subagentId: 'child', parentRequestId: 'r1', toolCallId: 'child-call', role: 'reviewer', description: 'Review', task: 'Check', status: 'succeeded', startedAt: '', result: 'Done' };
const interaction: Interaction = { schemaVersion: 1, interactionId: 'q', workspaceId: 'w1', sessionId: 's1', requestId: 'r1', toolCallId: 'question', toolName: 'ask_user', createdAt: '', kind: 'question', status: 'answered', questions: [{ id: 'q1', prompt: 'Continue?' }] };
const file: FileOutput = { path: 'report.md', name: 'report.md', size: 10, hash: 'hash', downloadId: 'download', workspaceId: 'w1', sessionId: 's1', requestId: 'r1', toolCallId: 'output', createdAt: '' };

describe('conversation presentation boundaries', () => {
  it('retains one render call identity through preview and native completion, and hides uncommitted or failed attempts', () => {
    const result = msg('ui-preview:call', 'tool', { toolCallId: 'call', toolName: 'ui_render', toolStatus: 'running',
      uiRender: { schemaVersion: 1, root: 'rows', components: [{ id: 'rows', type: 'ResultTable', data: { resultRef: 'dataset:r1:source' } }] } });
    const snapshot = base([result]);
    snapshot.active = { requestId: 'r1', status: 'responding' };
    const previews = chatBlocks(snapshot);
    expect(previews.map(block => block.kind)).toEqual(['ui-render']);
    expect(chatBlocks({ ...snapshot, active: { requestId: 'other', status: 'responding' } })).toEqual([]);
    expect(chatBlocks({ ...snapshot, active: { requestId: 'r1', status: 'stopping' } })).toEqual([]);
    expect(chatBlocks({ ...snapshot, active: null })).toEqual([]);
    const complete = { ...result, id: 'native-event-id', toolStatus: 'completed' as const };
    const history = chatBlocks(base([complete]));
    expect(history.map(block => [block.kind, block.key])).toEqual([['ui-render', previews[0].key]]);
    expect(chatBlocks(base([{ ...complete, isError: true }])).map(block => block.kind)).toEqual(['process']);
    expect(chatBlocks(base([{ ...complete, toolName: 'bash' }])).map(block => block.kind)).toEqual(['process']);
  });
  it('keeps each reply visible when native follow-ups share a host request', () => {
    const snapshot = base([msg('u1', 'user'), msg('reply1', 'assistant'), msg('u2', 'user'), msg('final', 'assistant')]);
    expect(chatBlocks(snapshot).map(item => item.kind)).toEqual(['message', 'message', 'message', 'message']);
    snapshot.active = { requestId: 'r1', status: 'responding' };
    expect(chatBlocks(snapshot).map(item => item.kind)).toEqual(['message', 'message', 'message', 'message']);
  });
  it('keeps progress notes visible and folds only tool and Agent records', () => {
    const snapshot = base([msg('user', 'user'), msg('note', 'assistant'), msg('read', 'tool', { toolName: 'read' }), msg('child-result', 'tool', { toolName: 'subagent', toolCallId: 'child-call' }), msg('final', 'assistant')]);
    snapshot.subagents = [child, child];
    const blocks = chatBlocks(snapshot);
    expect(blocks.map(item => item.kind)).toEqual(['message', 'message', 'process', 'message']);
    const group = blocks[2];
    expect(group.kind === 'process' && group.collapsible).toBe(true);
    if (group.kind !== 'process') throw new Error('Expected process');
    expect(group.items).toHaveLength(2);
    expect(processLabel(group)).toBe('处理过程 · 1 次工具调用（读取文件） · 1 个 Agent 任务');
  });
  it('keeps every assistant note visible in order between adjacent tool segments', () => {
    const snapshot = base([msg('u', 'user'), msg('note1', 'assistant'), msg('read', 'tool', { toolName: 'read' }), msg('note2', 'assistant'), msg('run', 'tool', { toolName: 'bash' }), msg('probe', 'tool', { toolName: 'custom_probe' }), msg('final', 'assistant')]);
    const blocks = chatBlocks(snapshot);
    expect(blocks.map(item => item.kind)).toEqual(['message', 'message', 'process', 'message', 'process', 'message']);
    const groups = blocks.filter((block): block is ProcessGroup => block.kind === 'process');
    expect(groups).toHaveLength(2);
    expect(groups.every(group => group.collapsible)).toBe(true);
    expect(processLabel(groups[0])).toBe('处理过程 · 1 次工具调用（读取文件）');
    expect(processLabel(groups[1])).toBe('处理过程 · 2 次工具调用（执行命令、其他工具）');
    expect(toolActionLabel('custom_probe')).toBe('调用工具');
    expect(toolActionLabel('constructor')).toBe('调用工具');
  });
  it.each(['missing-turns', 'failed', 'interrupted', 'no-final', 'wrong-request', 'active'] as const)('never collapses without trusted final evidence: %s', variant => {
    const snapshot = base([msg('user', 'user'), msg('read', 'tool', { toolName: 'read' }), msg('final', 'assistant')]);
    if (variant === 'missing-turns') delete snapshot.turns;
    if (variant === 'failed' || variant === 'interrupted') snapshot.turns![0].status = variant;
    if (variant === 'no-final') delete snapshot.turns![0].finalMessageId;
    if (variant === 'wrong-request') snapshot.messages[2].requestId = 'other';
    if (variant === 'active') snapshot.active = { requestId: 'r1', status: 'responding' };
    expect(chatBlocks(snapshot).filter(item => item.kind === 'process').every(item => !item.collapsible)).toBe(true);
  });
  it('keeps interactions, errors, unknown effects and file downloads at their original boundaries', () => {
    const snapshot = base([msg('read', 'tool', { toolName: 'read' }), msg('ask', 'tool', { toolName: 'ask_user', toolCallId: 'question' }), msg('edit', 'tool', { toolName: 'edit' }), msg('error', 'tool', { toolName: 'bash', isError: true }), msg('unknown', 'tool', { toolName: 'write', resultMissing: true }), msg('output', 'tool', { toolName: 'file_output', toolCallId: 'output' }), msg('final', 'assistant')]);
    snapshot.interactions = [interaction]; snapshot.fileOutputs = [file, file];
    const blocks = chatBlocks(snapshot);
    expect(blocks.map(item => item.kind)).toEqual(['process', 'interaction', 'process', 'message', 'message', 'files', 'message']);
    expect(blocks.filter(item => item.kind === 'files')).toHaveLength(1);
  });
  it('does not fold failed Agents or match another request with a reused tool call ID', () => {
    const snapshot = base([msg('old-output', 'tool', { requestId: 'old', toolName: 'file_output', toolCallId: 'output', resultMissing: true }), msg('child-result', 'tool', { toolName: 'subagent', toolCallId: 'child-call', isError: true }), msg('output', 'tool', { toolName: 'file_output', toolCallId: 'output' }), msg('final', 'assistant')]);
    snapshot.subagents = [{ ...child, status: 'failed' }]; snapshot.fileOutputs = [file];
    expect(chatBlocks(snapshot).map(item => item.kind)).toEqual(['message', 'subagent', 'files', 'message']);
  });
  it('does not add empty controls to a plain conversation and keeps stable process IDs while streaming', () => {
    expect(chatBlocks(base([msg('user', 'user'), msg('final', 'assistant')])).map(item => item.kind)).toEqual(['message', 'message']);
    const snapshot = base([msg('read', 'tool', { toolName: 'read' })]);
    const key = chatBlocks(snapshot)[0].key;
    snapshot.messages.push(msg('edit', 'tool', { toolName: 'edit' }), msg('final', 'assistant'));
    expect(chatBlocks(snapshot)[0].key).toBe(key);
  });
  it('keeps a fallback interaction at its own request when later tools reuse its call ID', () => {
    const snapshot = base([msg('u1', 'user'), msg('final', 'assistant'), msg('u2', 'user', { requestId: 'r2' }), msg('later-tool', 'tool', { requestId: 'r2', toolName: 'ask_user', toolCallId: 'question' })]);
    snapshot.interactions = [interaction];
    expect(chatBlocks(snapshot).map(item => item.key)).toEqual(['message:u1', 'message:final', 'interaction:q', 'message:u2', 'process:r2:message:later-tool']);
  });
  it('anchors multiple same-toolCallId bash and network confirmations inside their owning turns', () => {
    const bashConfirm = (interactionId: string, requestId: string, toolCallId: string): ConfirmationInteraction => ({
      schemaVersion: 1, interactionId, workspaceId: 'w1', sessionId: 's1', requestId, toolCallId, toolName: 'bash',
      createdAt: '2026-12-13T00:00:00Z', resolvedAt: '2026-12-13T00:00:01Z', kind: 'confirmation', status: 'approved', execution: 'succeeded',
      origin: { kind: 'main' }, allowSessionApproval: false, approvedScope: 'once',
      action: { title: '执行命令', description: '确认执行', parameters: { command: 'python3 -c "..."' }, payload: { type: 'bash', command: 'python3 -c "..."', cwd: '/workspace', destructive: false } },
      rule: { ruleId: 'shell.review', reason: '需要人工检查', version: 'axon-bash-v3' },
    });
    const netConfirm = (interactionId: string, requestId: string, toolCallId: string, host: string, scope: 'once' | 'session' = 'once'): ConfirmationInteraction => ({
      schemaVersion: 1, interactionId, workspaceId: 'w1', sessionId: 's1', requestId, toolCallId, toolName: 'bash',
      createdAt: '2026-12-13T00:00:02Z', resolvedAt: '2026-12-13T00:00:03Z', kind: 'confirmation', status: 'approved', execution: 'succeeded',
      origin: { kind: 'main' }, allowSessionApproval: true, approvedScope: scope,
      action: { title: `允许访问外部域名 ${host}`, description: `连接 ${host}:443`, parameters: { command: 'python3 -c "..."' }, payload: { type: 'network', host, port: 443, protocol: 'https', sessionKey: `domain:${host}` } },
      rule: { ruleId: 'network.ask_unknown', reason: '需人工确认', version: 'axon-net-v1' },
    });
    const snapshot: SessionSnapshot = {
      approvalMode: 'auto', id: 's1', workspaceId: 'w1', title: 'Test', updatedAt: '', active: null, lastResult: null,
      turns: [{ requestId: 'r1', status: 'succeeded', finalMessageId: 'final1' }, { requestId: 'r2', status: 'succeeded', finalMessageId: 'final2' }],
      messages: [
        msg('u1', 'user', { requestId: 'r1' }),
        msg('t1', 'tool', { requestId: 'r1', toolName: 'bash', toolCallId: 'call-1' }),
        msg('final1', 'assistant', { requestId: 'r1' }),
        msg('u2', 'user', { requestId: 'r2' }),
        msg('t2', 'tool', { requestId: 'r2', toolName: 'bash', toolCallId: 'call-2' }),
        msg('final2', 'assistant', { requestId: 'r2' }),
      ],
      interactions: [
        bashConfirm('bash-1', 'r1', 'call-1'),
        netConfirm('net-1', 'r1', 'call-1', 'www.baidu.com', 'once'),
        bashConfirm('bash-2', 'r2', 'call-2'),
        netConfirm('net-2', 'r2', 'call-2', 'www.baidu.com', 'session'),
      ],
    };
    const blocks = chatBlocks(snapshot);
    expect(blocks.map(item => item.key)).toEqual([
      'message:u1', 'interaction:bash-1', 'interaction:net-1', 'message:final1',
      'message:u2', 'interaction:bash-2', 'interaction:net-2', 'message:final2',
    ]);
    expect(blocks[1].kind === 'interaction' && blocks[1].result?.id).toBe('t1');
    expect(blocks[2].kind === 'interaction' && blocks[2].result).toBeUndefined();

    // Auto-allowed bash without a bash confirmation preserves the bash tool row and keeps all network cards right after it.
    const autoAllowed = base([msg('u1', 'user'), msg('t1', 'tool', { toolName: 'bash', toolCallId: 'call-auto' }), msg('final', 'assistant')]);
    autoAllowed.interactions = [
      netConfirm('net-a', 'r1', 'call-auto', 'a.example.com'),
      netConfirm('net-b', 'r1', 'call-auto', 'b.example.com'),
    ];
    expect(chatBlocks(autoAllowed).map(item => item.key)).toEqual([
      'message:u1', 'process:r1:message:t1', 'interaction:net-a', 'interaction:net-b', 'message:final',
    ]);

    // Executing indicator stays active when bash + network confirmations share one unresolved toolCallId.
    const runningBash = { ...bashConfirm('bash-run', 'r1', 'call-run'), execution: undefined };
    const runningNet = { ...netConfirm('net-run', 'r1', 'call-run', 'www.baidu.com'), execution: undefined };
    const runningSnapshot: SessionSnapshot = {
      ...base([msg('u1', 'user')]),
      active: { requestId: 'r1', status: 'responding', phase: 'tool', toolName: 'bash' },
      interactions: [runningBash, runningNet],
    };
    expect(isInteractionExecuting(runningSnapshot, runningSnapshot.active, runningBash)).toBe(true);
    expect(isInteractionExecuting(runningSnapshot, runningSnapshot.active, runningNet)).toBe(true);
    // Still rejects ambiguity across two distinct unresolved bash toolCallIds.
    const secondCall = { ...bashConfirm('bash-other', 'r1', 'call-other'), execution: undefined };
    const ambiguous = { ...runningSnapshot, interactions: [runningBash, runningNet, secondCall] };
    expect(isInteractionExecuting(ambiguous, ambiguous.active, runningBash)).toBe(false);
  });
  it('uses matching fixed output as file evidence but retains actual errors beside the download', () => {
    const snapshot = base([msg('unknown', 'tool', { toolName: 'file_output', toolCallId: 'output', resultMissing: true })]);
    snapshot.fileOutputs = [file];
    expect(chatBlocks(snapshot).map(item => item.kind)).toEqual(['files']);
    snapshot.messages[0].isError = true;
    expect(chatBlocks(snapshot).map(item => item.kind)).toEqual(['message', 'files']);
    snapshot.fileOutputs = [];
    expect(chatBlocks(snapshot).map(item => item.kind)).toEqual(['message']);
  });
  it('merges only adjacent same-request files and keeps their original order', () => {
    const second = { ...file, downloadId: 'download-2', name: '数据.csv', toolCallId: 'output-2' };
    const snapshot = base([msg('output', 'tool', { toolName: 'file_output', toolCallId: 'output' }), msg('output-2', 'tool', { toolName: 'file_output', toolCallId: 'output-2' }), msg('final', 'assistant')]);
    snapshot.fileOutputs = [file, second];
    const blocks = chatBlocks(snapshot);
    expect(blocks.map(item => item.kind)).toEqual(['files', 'message']);
    const group = blocks[0];
    if (group.kind !== 'files') throw new Error('Expected file group');
    expect(group.requestId).toBe('r1');
    expect(group.files.map(item => item.name)).toEqual(['report.md', '数据.csv']);
  });
  it('starts a new group across messages, other requests and error cards', () => {
    const other = { ...file, downloadId: 'download-2', name: 'b.md', requestId: 'r2', toolCallId: 'output-2' };
    const crossRequest = base([msg('output', 'tool', { toolName: 'file_output', toolCallId: 'output' }), msg('output-2', 'tool', { requestId: 'r2', toolName: 'file_output', toolCallId: 'output-2' }), msg('final', 'assistant')]);
    crossRequest.fileOutputs = [file, other];
    expect(chatBlocks(crossRequest).map(item => item.kind)).toEqual(['files', 'files', 'message']);
    const split = base([msg('output', 'tool', { toolName: 'file_output', toolCallId: 'output' }), msg('note', 'assistant'), msg('output-2', 'tool', { toolName: 'file_output', toolCallId: 'output-2' }), msg('final', 'assistant')]);
    split.fileOutputs = [file, { ...other, requestId: 'r1' }];
    expect(chatBlocks(split).map(item => item.kind)).toEqual(['files', 'message', 'files', 'message']);
    const splitByInteraction = base([msg('output', 'tool', { toolName: 'file_output', toolCallId: 'output' }), msg('ask', 'tool', { toolName: 'ask_user', toolCallId: 'question' }), msg('output-2', 'tool', { toolName: 'file_output', toolCallId: 'output-2' }), msg('final', 'assistant')]);
    splitByInteraction.interactions = [interaction]; splitByInteraction.fileOutputs = [file, { ...other, requestId: 'r1' }];
    expect(chatBlocks(splitByInteraction).map(item => item.kind)).toEqual(['files', 'interaction', 'files', 'message']);
    const afterError = base([msg('output', 'tool', { toolName: 'file_output', toolCallId: 'output', isError: true }), msg('output-2', 'tool', { toolName: 'file_output', toolCallId: 'output-2' }), msg('final', 'assistant')]);
    afterError.fileOutputs = [file, { ...other, requestId: 'r1' }];
    expect(chatBlocks(afterError).map(item => item.kind)).toEqual(['message', 'files', 'message']);
  });
  it('keeps legacy files without request ownership aligned and does not merge unknown owners', () => {
    const snapshot = base([]);
    snapshot.fileOutputs = [{ ...file, requestId: '' }, { ...file, downloadId: 'download-2', requestId: '' }];
    const blocks = chatBlocks(snapshot);
    expect(blocks.map(item => item.kind)).toEqual(['files', 'files']);
    expect(blocks.every(item => item.kind === 'files' && item.files.length === 1)).toBe(true);
  });
  it('keeps a stable group key while more same-request files stream in', () => {
    const snapshot = base([msg('output', 'tool', { toolName: 'file_output', toolCallId: 'output' })]);
    snapshot.fileOutputs = [file];
    const key = chatBlocks(snapshot)[0]!.key;
    snapshot.messages.push(msg('output-2', 'tool', { toolName: 'file_output', toolCallId: 'output-2' }), msg('final', 'assistant'));
    snapshot.fileOutputs.push({ ...file, downloadId: 'download-2', name: 'b.md', toolCallId: 'output-2' });
    const blocks = chatBlocks(snapshot);
    expect(blocks[0]!.key).toBe(key);
    expect(blocks[0]!.kind === 'files' && blocks[0]!.files).toHaveLength(2);
  });

});

describe('B first batch process content', () => {
  it('keeps thinking and ordinary text in native block order', () => {
    const snapshot = base([msg('u', 'user'), msg('a', 'assistant', { content: [
      { id: 'b0', type: 'thinking', text: '思考内容' }, { id: 'b1', type: 'text', text: '进度说明' }, { id: 'b2', type: 'thinking', text: '再次核对' },
    ] }), msg('read', 'tool', { toolName: 'read' }), msg('final', 'assistant')]);
    const blocks = chatBlocks(snapshot);
    expect(blocks.map(block => block.kind)).toEqual(['message', 'process', 'message', 'process', 'message']);
    expect(blocks[1].kind === 'process' && blocks[1].items[0].key).toBe('thinking:b0');
    expect(blocks[2].kind === 'message' && blocks[2].blockText).toBe('进度说明');
    expect(blocks[3].kind === 'process' && blocks[3].items[0].key).toBe('thinking:b2');
  });
});

it('B first batch never hides across consumed user inputs or unresolved results', () => {
  const snapshot = base([msg('u', 'user'), msg('read', 'tool'), msg('u2', 'user'), msg('edit', 'tool'), msg('final', 'assistant')]);
  const groups = chatBlocks(snapshot).filter((block): block is ProcessGroup => block.kind === 'process');
  expect(turnFoldable(snapshot.messages.filter(message => message.requestId === 'r1'), groups)).toBe(false);
  snapshot.messages = snapshot.messages.filter(message => message.id !== 'u2');
  expect(turnFoldable(snapshot.messages.filter(message => message.requestId === 'r1'), groups)).toBe(true);
  snapshot.messages[1].resultMissing = true;
  expect(turnFoldable(snapshot.messages.filter(message => message.requestId === 'r1'), groups)).toBe(false);
});
it('B first batch uses only reliable matching times', () => {
  expect(turnDuration('2026-11-13T00:00:00Z', '2026-11-13T00:00:23Z')).toBe('23 秒');
  expect(turnDuration(undefined, '2026-11-13T00:00:23Z')).toBeUndefined();
  expect(turnDuration('bad', 'bad')).toBeUndefined();
  expect(turnDuration('2026-11-13T00:00:23Z', '2026-11-13T00:00:00Z')).toBeUndefined();
});

describe('parallel delegation batches', () => {
  function member(id: string, start: number, end: number): SubagentSummary {
    return { ...child, subagentId: id, toolCallId: id, startedAt: new Date(start).toISOString(), completedAt: new Date(end).toISOString() };
  }
  const result = (id: string, requestId = 'r1') => msg(id, 'tool', { toolName: 'subagent', toolCallId: id, requestId });
  const marker = (id: string, calls: string[]) => msg(id, 'assistant', { text: '', content: [], subagentToolCallIds: calls });
  it('uses native call order across interleaved results, retains distinct batches and skips tool-only assistant bubbles', () => {
    const snapshot = base([result('a', 'old'), marker('m1', ['a', 'b']), result('b'), result('a'), marker('m2', ['c', 'd']), result('d'), result('c'), msg('final', 'assistant')]);
    snapshot.subagents = [member('b', 3, 4), member('a', 1, 2), { ...member('a-old', 1, 2), toolCallId: 'a', parentRequestId: 'old' },
      { ...member('d', 5, 7), status: 'failed' }, member('c', 5, 8)];
    const blocks = chatBlocks(snapshot);
    expect(blocks.map(block => block.kind)).toEqual(['process', 'subagent-group', 'subagent-group', 'message']);
    const members = blocks.flatMap(block => block.kind === 'subagent-group' ? [block.children.map(item => item.subagentId)] : []);
    expect(members).toEqual([['a', 'b'], ['c', 'd']]);
    snapshot.subagents = snapshot.subagents.filter(entry => entry.subagentId !== 'a');
    expect(chatBlocks(snapshot)[1].key).toBe(blocks[1].key);
  });

  it('only groups adjacent overlapping legacy calls and preserves sequential boundaries', () => {
    const snapshot = base([result('a'), result('b'), result('c'), msg('note', 'assistant'), result('d')]);
    snapshot.subagents = [member('a', 0, 3), member('b', 2, 4), member('c', 4, 6), member('d', 5, 7)];
    const blocks = chatBlocks(snapshot);
    expect(blocks.map(block => block.kind)).toEqual(['subagent-group', 'process', 'message', 'process']);
    expect(blocks[0].kind === 'subagent-group' && blocks[0].children.map(item => item.subagentId)).toEqual(['a', 'b']);
  });
});
