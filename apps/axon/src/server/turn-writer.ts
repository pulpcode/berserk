import { turnBufferBytes, turnBufferFrames } from '../contracts/turn-buffer.js';
import type { EncodedTurnFrame } from '../pi/turn-frame.js';

interface TurnStream {
  write(data: string): boolean;
  end(): unknown;
  destroy(): unknown;
  on(event: 'drain', handler: () => void): unknown;
  off(event: 'drain', handler: () => void): unknown;
}

const heartbeat = ': keepalive\n\n';

/** write(false) has already accepted that frame. Queue only the following frames. */
export class TurnWriter {
  private queue: Array<EncodedTurnFrame | undefined> = [];
  private head = 0;
  private count = 0;
  private bytes = 0;
  private draining = false;
  private ending = false;
  private closed = false;

  constructor(private readonly stream: TurnStream, private readonly allowed: () => boolean, private readonly byteLimit = turnBufferBytes) {
    stream.on('drain', this.flush);
  }

  get queuedFrames() { return this.count; }
  get queuedBytes() { return this.bytes; }

  send(frame: EncodedTurnFrame) {
    if (this.closed || this.ending) return;
    if (!this.allowed()) { this.disconnect(); return; }
    this.ending = frame.settled;
    if (this.draining) {
      if (this.count >= turnBufferFrames || this.bytes + frame.bytes > this.byteLimit) {
        this.disconnect();
        return;
      }
      this.queue[(this.head + this.count) % turnBufferFrames] = frame;
      this.count++;
      this.bytes += frame.bytes;
      return;
    }
    this.draining = !this.stream.write(frame.data);
    if (this.ending && !this.draining) this.finish();
  }

  heartbeat() {
    if (this.closed || this.draining || this.ending) return;
    if (!this.allowed()) { this.disconnect(); return; }
    this.draining = !this.stream.write(heartbeat);
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.stream.off('drain', this.flush);
    this.queue = [];
    this.count = this.bytes = 0;
  }

  private flush = () => {
    if (this.closed || !this.draining) return;
    // Revocation can precede the periodic authorization check. No write before this gate.
    if (!this.allowed()) { this.disconnect(); return; }
    this.draining = false;
    while (this.count > 0 && !this.draining) {
      const frame = this.queue[this.head]!;
      this.queue[this.head] = undefined;
      this.head = (this.head + 1) % turnBufferFrames;
      this.count--;
      this.bytes -= frame.bytes;
      this.draining = !this.stream.write(frame.data);
    }
    if (!this.draining && this.ending) this.finish();
  };

  private finish() {
    this.close();
    this.stream.end();
  }

  private disconnect() {
    this.close();
    this.stream.destroy();
  }
}
