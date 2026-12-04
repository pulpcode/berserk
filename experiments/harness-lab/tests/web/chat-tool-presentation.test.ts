import { expect, it } from 'vitest';
import type { PublicMessage } from '../../src/contracts/index';
import { evidenceMessages, indexEvidence, type EvidencePrefix } from '../../src/web/chat-evidence';
import { updateToolMessages, withdrawUiPreviews } from '../../src/web/chat-tool-stream';
import type { UiRenderArtifact } from '../../src/contracts/ui-render';
import { patchLineCounts } from '../../src/web/ChatMessage';

it('counts native patch hunks without mistaking ++/-- content for file headers', () => {
  expect(patchLineCounts('--- a/report.ts\n+++ b/report.ts\n@@ -1,2 +1,2 @@\n---counter;\n+++counter;\n context\n@@ -6 +6 @@\n-old\n+new')).toEqual({ added: 2, removed: 2 });
  expect(patchLineCounts('--- a/report.ts\n+++ b/report.ts')).toBeUndefined();
  expect(patchLineCounts(undefined)).toBeUndefined();
});

it('keeps the evidence for an earlier answer stable and invalidates later answers after a corrected receipt', () => {
  const first: PublicMessage = { role: 'assistant', id: 'a1', text: 'Before the tool' };
  const receipt: PublicMessage = { role: 'tool', id: 't1', text: 'Preview', toolStatus: 'running' };
  const second: PublicMessage = { role: 'assistant', id: 'a2', text: 'After the tool' };
  const receipt2: PublicMessage = { role: 'tool', id: 't2', text: 'Another tool' };
  const last: PublicMessage = { role: 'assistant', id: 'a3', text: 'Last' };
  const cache = new WeakMap<PublicMessage, EvidencePrefix>();
  const original = indexEvidence([first, receipt, second, receipt2, last], cache);
  const updated = { ...last, text: 'Last updated' };
  const append = indexEvidence([first, receipt, second, receipt2, updated], cache);
  expect(append.get(first)).toBeUndefined();
  expect(append.get(second)).toBe(original.get(second));
  expect(append.get(updated)).toBe(original.get(last));
  expect(evidenceMessages(append.get(second))).toEqual([receipt]);

  const corrected = { ...receipt, text: 'Final', toolStatus: 'completed' } as const;
  const refreshed = indexEvidence([first, corrected, second, receipt2, last], cache);
  expect(refreshed.get(last)).not.toBe(original.get(last));
  expect(evidenceMessages(refreshed.get(last))).toEqual([corrected, receipt2]);
  expect(evidenceMessages(original.get(last))).toEqual([receipt, receipt2]);
});


it('binds each render event to its request/call and retains only completed artifacts through recovery', () => {
  const scope = { sessionId: 'session', requestId: 'r', toolCallId: 'call' };
  const artifact: UiRenderArtifact = { schemaVersion: 1, root: 'table', components: [{ type: 'ResultTable', id: 'table', data: { resultRef: 'dataset:r:query' } }] };
  const preview = { ...scope, type: 'ui.preview' as const, uiRender: artifact };
  const nativeStart = { ...scope, type: 'tool.started' as const, toolName: 'ui_render' };
  const success = { ...scope, type: 'tool.completed' as const, toolName: 'ui_render', isError: false, text: '已展示', uiRender: artifact };
  const fromDelta = updateToolMessages([], preview);
  const started = updateToolMessages(fromDelta, nativeStart);
  expect(fromDelta).toHaveLength(1);
  expect(started).toHaveLength(1);
  expect(started[0]).toMatchObject({ id: 'call', uiRender: artifact, toolStatus: 'running' });
  expect(updateToolMessages(fromDelta, { ...preview, uiRender: null })).toEqual([]);
  expect(updateToolMessages(started, { ...preview, uiRender: null })[0].uiRender).toBeUndefined();
  const otherRequest = { ...preview, requestId: 'other' };
  const overlapping = updateToolMessages(fromDelta, otherRequest);
  expect(withdrawUiPreviews(overlapping, 'r')).toEqual([overlapping[1]]);
  expect(withdrawUiPreviews(started, 'r')[0].uiRender).toBeUndefined();
  const complete = updateToolMessages(started, success);
  expect(updateToolMessages([], success)).toEqual(complete);
  expect(updateToolMessages(complete, preview)).toBe(complete);
  expect(withdrawUiPreviews(complete, 'r')).toBe(complete);
  expect(updateToolMessages(started, { ...success, isError: true })[0].uiRender).toBeUndefined();
  expect(updateToolMessages([{ ...started[0], toolName: 'bash' }], preview)[0].toolName).toBe('bash');
  const source: PublicMessage = { id: 'origin', role: 'tool', toolName: 'bash', toolStatus: 'completed', text: 'ok' };
  const after: PublicMessage = { ...source, id: 'later' };
  const indexed = indexEvidence([source, complete[0], after], new WeakMap());
  expect(evidenceMessages(indexed.get(complete[0]))).toEqual([source]);
});
