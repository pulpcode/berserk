import { expect, it } from 'vitest';
import type { PublicMessage } from '../../src/contracts/index';
import { evidenceMessages, indexEvidence, type EvidencePrefix } from '../../src/web/chat-evidence';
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
