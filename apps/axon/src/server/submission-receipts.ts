import { randomUUID } from 'node:crypto';
import { closeSync, constants, fstatSync, openSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { capabilityDigest } from '../capabilities/service.js';
import { RequestError } from '../contracts/errors.js';
import { stateError } from '../resources/files.js';

interface SubmissionKey {
  seatId: string;
  actorId: string;
  sessionId: string;
  submissionId: string;
}
interface Receipt { sessionId: string; submissionId: string; requestId: string }

export class SubmissionReceipts {
  private readonly db: DatabaseSync;

  constructor(dataDir: string) {
    const path = join(dataDir, 'chat-submissions.sqlite');
    const file = openSync(path, constants.O_CREAT | constants.O_RDWR | constants.O_NOFOLLOW, 0o600);
    try {
      const stat = fstatSync(file);
      if (!stat.isFile() || stat.nlink !== 1) throw stateError();
    } finally { closeSync(file); }
    this.db = new DatabaseSync(path);
    try {
      this.db.exec(`PRAGMA busy_timeout=3000; PRAGMA synchronous=FULL;
        CREATE TABLE IF NOT EXISTS submissions(
          seat_id TEXT NOT NULL, actor_id TEXT NOT NULL, session_id TEXT NOT NULL,
          submission_id TEXT NOT NULL, digest TEXT NOT NULL, request_id TEXT NOT NULL UNIQUE,
          error_code TEXT, error_message TEXT, error_status INTEGER,
          PRIMARY KEY(seat_id, actor_id, session_id, submission_id)
        ) STRICT`);
    } catch (error) { this.db.close(); throw error; }
  }

  close() { this.db.close(); }

  get(key: SubmissionKey, digest?: string): Receipt | undefined {
    const row = this.db.prepare(`SELECT request_id, digest, error_code, error_message, error_status FROM submissions
      WHERE seat_id=? AND actor_id=? AND session_id=? AND submission_id=?`).get(
      key.seatId, key.actorId, key.sessionId, key.submissionId);
    if (!row) return;
    if (digest !== undefined && row.digest !== digest) {
      throw new RequestError('SUBMISSION_CONFLICT', '此提交标识已经用于其他内容。', 409);
    }
    if (row.error_code) throw new RequestError(String(row.error_code), String(row.error_message), Number(row.error_status));
    return { sessionId: key.sessionId, submissionId: key.submissionId, requestId: String(row.request_id) };
  }

  hasRequest(sessionId: string, requestId: string) {
    return !!this.db.prepare('SELECT 1 FROM submissions WHERE session_id=? AND request_id=? AND error_code IS NULL').get(sessionId, requestId);
  }

  admit(key: SubmissionKey, payload: unknown, start: (admission: {requestId: string; claim(): void}) => void) {
    const digest = capabilityDigest(payload);
    const existing = this.get(key, digest);
    if (existing) return { receipt: existing, created: false };
    const requestId = randomUUID();
    let claimed = false;
    // A competing connection may insert this key between our read and its own admission.
    const duplicate = new Error('Submission already claimed');
    try {
      start({ requestId, claim: () => {
        const row = this.db.prepare(`INSERT INTO submissions(seat_id,actor_id,session_id,submission_id,digest,request_id) VALUES(?,?,?,?,?,?)
          ON CONFLICT(seat_id,actor_id,session_id,submission_id) DO NOTHING`).run(
          key.seatId, key.actorId, key.sessionId, key.submissionId, digest, requestId);
        if (!row.changes) throw duplicate;
        claimed = true;
      } });
    } catch (error) {
      if (error === duplicate) return { receipt: this.get(key, digest)!, created: false };
      // The durable claim is authoritative. If setup failed after it, a state read
      // reconciles the original ID with Pi's evidence (or reports interruption).
      if (!claimed) throw error;
      if (error instanceof RequestError && error.statusCode >= 400 && error.statusCode < 500) {
        // Admission checks can reject while reserving a writable task or capability.
        // Preserve a definitive refusal even if its first HTTP response is lost.
        this.db.prepare('UPDATE submissions SET error_code=?, error_message=?, error_status=? WHERE request_id=?')
          .run(error.code, error.message, error.statusCode, requestId);
        throw error;
      }
    }
    if (!claimed) throw new Error('Pi accepted a submission without claiming its receipt');
    return { receipt: { sessionId: key.sessionId, submissionId: key.submissionId, requestId }, created: true };
  }
}
