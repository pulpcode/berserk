import { describe, expect, it } from 'vitest';
import type { FileOutput, FileRef } from '../../src/contracts/files';
import type { SessionSnapshot } from '../../src/contracts/index';
import { contentUrl, conversationFiles, outputRef } from '../../src/web/ChatFiles';
import { thumbnailText } from '../../src/web/FilePreview';
import { attachmentSelection, type DraftAttachment } from '../../src/web/useAttachments';

describe('chat attachment presentation', () => {
  it('limits text previews at complete UTF-8 characters and retains indentation for at most 32 lines', () => {
    const nearBoundary = ' '.repeat(8190);
    expect(thumbnailText(Buffer.from(nearBoundary + '评审'))).toEqual(nearBoundary);
    expect(thumbnailText(Buffer.from(nearBoundary + 'ab'))).toEqual(nearBoundary + 'ab');
    const lines = Array.from({ length: 35 }, (_, index) => '  第' + index + '行');
    expect(thumbnailText(Buffer.from(lines.join('\r\n')))).toEqual(lines.slice(0, 32).join('\n'));
  });

  const scope = { sessionId: 'session', workspaceId: 'workspace' };
  const draft: DraftAttachment = { id: 'a', workspaceId: scope.workspaceId, purpose: 'chat', uploadId: 'draft', name: 'a.md', size: 2, status: 'ready', progress: 100 };
  const project: FileRef = { name: 'a.md', path: 'a.md', size: 2, hash: 'current', source: 'project' };
  const input: FileRef = { ...project, path: 'input/a.md', source: 'input', inputId: 'input' };
  const output: FileOutput = { ...scope, ...project, downloadId: 'output', requestId: 'r1', toolCallId: 'tool', createdAt: '2026-01-01' };

  it('keeps selection identity and preview routes independent of filenames and local working paths', () => {
    const items = [draft, ...[input, project, outputRef(output)].map(file => ({ ...draft, purpose: undefined, uploadId: undefined, ...file }))];
    expect(items.map(attachmentSelection)).toEqual([
      { uploadId: 'draft' }, { inputId: 'input' }, { path: 'a.md', hash: 'current' }, { downloadId: 'output' },
    ]);
    expect(items.map(item => contentUrl(scope, item))).toEqual([
      '/api/workspaces/workspace/uploads/draft/content',
      '/api/sessions/session/inputs/input/content',
      '/api/workspaces/workspace/files/content?path=a.md&hash=current',
      '/api/workspaces/workspace/downloads/output',
    ]);
  });

  it('deduplicates by source while preserving last use and updated project versions', () => {
    const snapshot: SessionSnapshot = {
      id: scope.sessionId, workspaceId: scope.workspaceId, title: '测试', updatedAt: '', approvalMode: 'auto', active: null, lastResult: null,
      messages: [
        { id: '1', role: 'user', requestId: 'r1', text: '分析', attachments: [input, project] },
        { id: '2', role: 'user', requestId: 'r2', text: '复核', attachments: [outputRef(output), { ...project, hash: 'new' }, input] },
      ],
      fileOutputs: [output],
    };
    expect(conversationFiles(snapshot)).toEqual([input, { ...project, hash: 'new' }, outputRef(output)]);
  });
});
