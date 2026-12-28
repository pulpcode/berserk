import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { lstat, readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import type { ExpertRevision } from '../src/contracts/capabilities.js';
import type { SessionSnapshot } from '../src/contracts/index.js';
import { openStrictSession } from '../src/pi/compaction-history.js';
import type { SessionService } from '../src/session/session-service.js';
import { decodeSubagentResult, decodeSubagentStart, subagentHistory, SUBAGENT_RESULT_V2, SUBAGENT_START_V2 } from '../src/pi/subagent-history.js';

const ref = ({ expertId, revisionId }: ExpertRevision) => ({ expertId, revisionId });
const hash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const candidateName = 'training-note.txt';
const promotedPath = 'training-reviewed.txt';

async function nativeEntries(directory: string, sessionId: string) {
  const names = (await readdir(directory)).filter(name => name.endsWith('_' + sessionId + '.jsonl'));
  assert.equal(names.length, 1, '每个会话必须有唯一的原生文件');
  return (await openStrictSession(join(directory, names[0]), directory)).getBranch();
}

export async function verifyProbeReplay(lab: SessionService, snapshot: SessionSnapshot, expected: unknown) {
  assert.equal(snapshot.recoveryWarning, undefined);
  assert.deepEqual(snapshot.subagents, expected);
  const entries = await nativeEntries(join(lab.config.dataDir, 'sessions'), snapshot.id);
  const { starts } = subagentHistory(entries, snapshot.workspaceId, snapshot.id);
  const parents = new Set(lab.list().map(item => item.id));
  assert.ok(parents.has(snapshot.id));
  for (const start of starts) assert.ok(!parents.has(start.childSessionId), '子会话不得出现在主会话列表');
}

/** A later published revision makes using "latest" distinguishable from resolving the team's pin. */
export async function prepareProbeTeam(lab: SessionService, sandbox: boolean) {
  const base = { releaseVersion: '1.0.0', selectable: false, system: false, skills: [], modes: ['delegated' as const] };
  const writer = await lab.capabilities.registerExpert({ ...base, expertId: 'probe-training-writer', name: '培训记录员',
    description: '核对培训记录和准备指定的文本文件。', instructions: '依照任务读取资料。要求交付候选产物时使用相对文件名在自己的工作目录写入，并调用 subagent_artifact_save。',
    allowedTools: sandbox ? ['source_read', 'write', 'subagent_artifact_save'] : ['source_read'] });
  const reviewer = await lab.capabilities.registerExpert({ ...base, expertId: 'probe-training-reviewer', name: '培训复核员',
    description: '独立核对培训约束。', instructions: '使用 source_read 核对指定的培训资料并简短回复。', allowedTools: ['source_read'] });
  const members = [writer, reviewer];
  const team = await lab.capabilities.registerExpert({ ...base, expertId: 'probe-training-team', name: '培训资料小组',
    description: '并行核对培训记录。', instructions: '首次回复必须在同一条 assistant 消息中发出两个 subagent 工具调用，各指派一位成员。收齐结果后按用户要求处理。',
    modes: ['interactive'], selectable: true, allowedTools: ['source_read', 'subagent', ...(sandbox ? ['write', 'subagent_artifact_promote', 'file_output'] : [])],
    delegateExperts: members.map(ref) });
  const latest = await lab.capabilities.registerExpert({ ...writer, releaseVersion: '2.0.0', instructions: '这是新版培训说明。' });
  assert.notEqual(latest.revisionId, writer.revisionId);
  const session = await lab.createSession(undefined, undefined, undefined, undefined, undefined,
    { expertRef: ref(team), expectedDigest: team.digest, clientActionId: randomUUID() });
  const seat = lab.config.seatId ?? 'test-seat';
  const directory = await lab.delegatableAgents(session.id, seat, 'seat:' + seat);
  assert.deepEqual(directory.map(item => item.revisionId).sort(), members.map(item => item.revisionId).sort());
  const instructions = [
    '请在同一条回复同时调用两次 subagent，各调用一次，两个任务相互独立。',
    '将任务一交给 probe-training-writer，实际读取 meeting-notes 并报告培训人数。',
    ...(sandbox ? ['在任务一中要求记录员使用 write 把单行文本 training-record-12 写入自身目录的 training-note.txt，再用 subagent_artifact_save 登记该文件。'] : []),
    '将任务二交给 probe-training-reviewer，实际读取 resource-brief 并报告培训预算。两项都返回后才开始综合。',
    ...(sandbox ? ['由主专家从真实候选回执中取 artifactId，调用 subagent_artifact_promote，targetPath 为 training-reviewed.txt，deliverToUser 为 true。'] : []),
    '最后简要总结两份结果。',
  ];
  return { session, members, latestWriterRevisionId: latest.revisionId, input: instructions.join('\n') };
}

export async function verifyProbeTeam(lab: SessionService, snapshot: SessionSnapshot, members: ExpertRevision[]) {
  const children = snapshot.subagents ?? [];
  assert.equal(children.length, 2);
  assert.equal(snapshot.recoveryWarning, undefined);
  assert.equal(snapshot.lastResult?.status, 'succeeded');
  const requestId = snapshot.lastResult.requestId;
  const batch = snapshot.messages.filter(message => message.requestId === requestId && message.role === 'assistant' && message.subagentToolCallIds?.length);
  assert.equal(batch.length, 1, '两次委派必须属于同一条原生 assistant 消息');
  assert.deepEqual([...batch[0].subagentToolCallIds!].sort(), children.map(child => child.toolCallId).sort());
  const entries = await nativeEntries(join(lab.config.dataDir, 'sessions'), snapshot.id);
  const starts = entries.flatMap(entry => entry.type === 'custom' && entry.customType === SUBAGENT_START_V2
    ? [decodeSubagentStart(entry.data, snapshot.workspaceId, snapshot.id, SUBAGENT_START_V2)] : []);
  const results = entries.filter(entry => entry.type === 'custom' && entry.customType === SUBAGENT_RESULT_V2);
  assert.equal(starts.length, 2); assert.equal(results.length, 2);
  const intervals = [];
  for (const member of members) {
    const child = children.find(item => item.expertId === member.expertId);
    assert.ok(child?.completedAt && child.status === 'succeeded', '固定版本成员必须完成委派');
    assert.equal(child.revisionId, member.revisionId);
    const start = starts.find(item => item.subagentId === child.subagentId);
    assert.ok(start);
    assert.deepEqual(start.expertRef, ref(member));
    assert.equal(start.expertDigest, member.digest);
    assert.equal(start.requestId, requestId);
    assert.equal(start.toolCallId, child.toolCallId);
    assert.equal(start.startedAt, child.startedAt);
    const receipt = results.find(entry => entry.type === 'custom' && (entry.data as { subagentId: string }).subagentId === child.subagentId);
    assert.ok(receipt?.type === 'custom');
    const { summary, usage } = decodeSubagentResult(receipt.data, start);
    assert.deepEqual(summary, child); assert.ok(usage.modelAttempts > 0);
    const native = await nativeEntries(join(lab.config.dataDir, 'subagents', snapshot.id, child.subagentId), start.childSessionId);
    const input = native.find(entry => entry.type === 'message' && entry.message.role === 'user');
    assert.ok(input, '独立子会话必须已实际开始，排队时间不计入执行重叠');
    const succeededTools = native.flatMap(entry => entry.type === 'message' && entry.message.role === 'toolResult' && !entry.message.isError ? [entry.message.toolName] : []);
    assert.ok(succeededTools.includes('source_read'), child.role + ' 缺少读取培训资料的回执');
    if (member.allowedTools?.includes('subagent_artifact_save')) {
      for (const tool of ['write', 'subagent_artifact_save']) assert.ok(succeededTools.includes(tool), '缺少子专家工具回执 ' + tool);
    }
    intervals.push({ expertId: member.expertId, revisionId: member.revisionId, toolCallId: child.toolCallId, subagentId: child.subagentId,
      startedAt: child.startedAt, executingAt: input.timestamp, completedAt: child.completedAt, modelAttempts: usage.modelAttempts });
  }
  const end = Math.min(...intervals.map(item => Date.parse(item.completedAt)));
  const overlapMs = end - Math.max(...intervals.map(item => Date.parse(item.startedAt)));
  const executionOverlapMs = end - Math.max(...intervals.map(item => Date.parse(item.executingAt)));
  assert.ok(executionOverlapMs > 0 && overlapMs > 0, '两个已获准运行的子会话必须存在正时长交集');
  return { requestId, startVersion: SUBAGENT_START_V2, resultVersion: SUBAGENT_RESULT_V2, intervals, overlapMs, executionOverlapMs };
}

export async function verifyProbeArtifact(lab: SessionService, app: FastifyInstance, snapshot: SessionSnapshot) {
  const child = snapshot.subagents?.find(item => item.expertId === 'probe-training-writer');
  const artifact = child?.artifacts?.find(item => item.kind === 'file' && item.name === candidateName);
  assert.ok(child && artifact, '缺少指定的文件候选');
  const promote = snapshot.messages.find(item => item.requestId === child.parentRequestId && item.role === 'tool'
    && item.toolName === 'subagent_artifact_promote' && item.toolStatus === 'completed' && !item.isError);
  assert.ok(promote?.toolCallId, '缺少主专家的成功晋升回执');
  const output = snapshot.fileOutputs?.find(item => item.sessionId === snapshot.id && item.requestId === child.parentRequestId
    && item.toolCallId === promote.toolCallId && item.path === promotedPath);
  assert.ok(output && output.hash === artifact.hash && output.size === artifact.size, '缺少此次晋升产生的匹配交付回执');
  const seat = lab.config.seatId ?? 'test-seat';
  assert.equal(snapshot.isolatedFiles, true);
  const root = lab.files.forSession(snapshot.id).filesDirectory(snapshot.workspaceId, seat);
  await assert.rejects(lstat(join(lab.files.filesDirectory(snapshot.workspaceId, seat), promotedPath)), { code: 'ENOENT' });
  const promoted = await readFile(join(root, promotedPath));
  assert.equal(promoted.toString('utf8').trim(), 'training-record-12');
  assert.equal(hash(promoted), artifact.hash);
  const base = lab.config.testSeats ? '/api/test-seats/' + encodeURIComponent(seat) : '/api';
  const paths = [base + '/sessions/' + snapshot.id + '/subagents/' + child.subagentId + '/artifacts/' + artifact.artifactId,
    base + '/workspaces/' + snapshot.workspaceId + '/downloads/' + output.downloadId];
  for (const url of paths) {
    const response = await app.inject({ method: 'GET', url, headers: { host: '127.0.0.1' } });
    assert.equal(response.statusCode, 200); assert.match(String(response.headers['content-disposition']), /^attachment;/);
    assert.equal(response.rawPayload.length, artifact.size);
    assert.equal(hash(response.rawPayload), artifact.hash, '下载内容 SHA-256 必须与候选、晋升文件一致');
  }
  await assert.rejects(lstat(join(root, '.axon-subagents')), { code: 'ENOENT' });
  return { artifactId: artifact.artifactId, sha256: artifact.hash, bytes: artifact.size, path: output.path, downloadId: output.downloadId,
    downloadPaths: paths, scratchRemoved: true };
}
