import { zipSync, type Zippable } from 'fflate';
import type { AuthoringProposal } from '../contracts/authoring.js';
import type { FileOutput } from '../contracts/files.js';
import type { FileService } from '../files/service.js';

/** The caller supplies a checked, full proposal from the request-local proposal store. */
export function exportAuthoringProposal(files: FileService, workspaceId: string, proposal: AuthoringProposal, toolCallId: string,
  seatId: string, signal: AbortSignal, check: () => void): Promise<FileOutput> {
  check();
  signal.throwIfAborted();
  const entries: Zippable = Object.create(null);
  if (proposal.candidate.kind === 'skill') {
    for (const file of proposal.candidate.files) entries[file.path] = Buffer.from(file.contentBase64, 'base64');
  } else {
    entries['expert.json'] = Buffer.from(JSON.stringify(proposal.candidate.content, null, 2) + '\n');
  }
  // Stable ZIP timestamps make the same candidate byte-identical on retry.
  const bytes = Buffer.from(zipSync(entries, { level: 1, mtime: new Date(1980, 0, 1) }));
  return files.publishBytes(workspaceId, {
    sessionId: proposal.sessionId, requestId: proposal.requestId, toolCallId, path: `candidate-${proposal.proposalId}.zip`,
  }, bytes, seatId, signal, check);
}
