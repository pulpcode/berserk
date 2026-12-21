import { RequestError } from '../contracts/errors.js';
import { randomUUID } from 'node:crypto';

export type ConnectionRequest = {
  browserReadId: string;
  binding: string;
  site: string;
  phase: 'prepare' | 'claim' | 'check' | 'release' | 'deny' | 'timeout';
  ticket?: string;
  ready?: boolean;
  automatic?: boolean;
  observationId?: string;
  text?: string;
};

export function connectionDenied(): never {
  throw new RequestError('FORBIDDEN', '浏览器请求已失效或不属于当前前台会话。', 403);
}
export class BrowserChannel {
  private readonly ticket = randomUUID();
  private readonly expires = Date.now() + 120_000;
  private state: 'pending' | 'claimed' | 'closed' = 'pending';
  constructor(private readonly binding: string, readonly site: string, workbench?: string) {
    let url: URL;
    try { url = new URL(site); } catch { return connectionDenied(); }
    if (!['http:', 'https:'].includes(url.protocol) || url.origin !== site || site === workbench) connectionDenied();
  }

  get claimed() { return this.state === 'claimed'; }

  exchange(input: ConnectionRequest) {
    if (input.site !== this.site || input.binding !== this.binding || this.state === 'closed') connectionDenied();
    if (input.phase === 'prepare') {
      if (this.state !== 'pending' || Date.now() >= this.expires) connectionDenied();
      return { ticket: this.ticket };
    }
    if (input.ticket !== this.ticket) connectionDenied();
    if (input.phase === 'claim') {
      if (this.state !== 'pending' || Date.now() >= this.expires) connectionDenied();
      this.state = 'claimed';
    } else if (input.phase === 'deny' || input.phase === 'timeout') {
      if (this.state !== 'pending') connectionDenied();
      this.state = 'closed';
    } else if (input.phase === 'release') this.state = 'closed';
    else if (input.phase !== 'check' || (this.state === 'pending' && Date.now() >= this.expires)) connectionDenied();
    return { status: this.state };
  }
}
