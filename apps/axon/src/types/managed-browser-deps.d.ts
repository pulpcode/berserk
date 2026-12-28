declare module 'ws' {
  import type { EventEmitter } from 'node:events';
  import type { IncomingMessage } from 'node:http';
  import type { Duplex } from 'node:stream';

  export class WebSocket extends EventEmitter {
    static readonly CONNECTING = 0;
    static readonly OPEN = 1;
    static readonly CLOSING = 2;
    static readonly CLOSED = 3;
    readonly readyState: number;
    readonly bufferedAmount: number;
    constructor(address: string | URL, options?: { headers?: Record<string, string> });
    send(data: string | Buffer | ArrayBuffer | Uint8Array, cb?: (err?: Error) => void): void;
    close(code?: number, data?: string | Buffer): void;
    terminate(): void;
    ping(data?: string | Buffer): void;
  }

  export class WebSocketServer extends EventEmitter {
    readonly clients: Set<WebSocket>;
    constructor(options?: { noServer?: boolean; maxPayload?: number });
    handleUpgrade(
      request: IncomingMessage,
      socket: Duplex,
      upgradeHead: Buffer,
      callback: (client: WebSocket, request: IncomingMessage) => void,
    ): void;
    close(cb?: (err?: Error) => void): void;
  }

  export default WebSocket;
}

declare module '*extension/extract.js' {
  export function extractPage(options?: { scope?: 'document' | 'selection'; expectedSelection?: string; page?: number }): unknown;
}

declare module '*extension/snapshot.js' {
  export interface SnapshotObserver {
    observe(scope?: string, compact?: boolean): Promise<string>;
    resolve(ref: string | undefined, kind: string, report?: (reason: string) => void): Promise<{ key: number; label: string; offscreen?: string } | undefined>;
    clear(): void;
  }
  export function snapshots(driver: { capture(): Promise<unknown>; check(key: number): Promise<unknown> }, signal: AbortSignal): SnapshotObserver;
}

declare module '*extension/actions.js' {
  export interface LocalDownloadBridge {
    allowed(): Promise<boolean>;
    deniedReason?: string;
    save(name: string, base64: string, signal?: AbortSignal): Promise<string>;
  }
  export function browserActions(
    observer: unknown,
    driver: unknown,
    foreground: () => Promise<void>,
    signal: AbortSignal,
    navigation?: unknown,
    localDownload?: LocalDownloadBridge,
  ): {
    prepare(command: Record<string, unknown>): Promise<Record<string, unknown>>;
    execute(token: string, upload?: { name: string; data: string }): Promise<Record<string, unknown>>;
  };
}

declare module '*scripts/companion-observe.js' {
  export function observationDriver(page: unknown, signal: AbortSignal): {
    capture(): Promise<unknown>;
    check(key: number): Promise<unknown>;
  };
}

declare module '*scripts/companion-input.js' {
  export function inputDriver(page: unknown, signal: AbortSignal, options?: { allowSameOriginNewTab?: boolean }): {
    inspect(key: number, command: Record<string, unknown>, report?: (reason: string) => void): Promise<Record<string, unknown> | undefined>;
    dispatch(key: number, command: Record<string, unknown>, plan: Record<string, unknown>, foreground: () => Promise<void>, upload?: unknown, navigation?: unknown, scrolled?: boolean): Promise<Record<string, unknown> | undefined>;
    waitForResult(): Promise<boolean>;
    scrollIntoView(key: number): Promise<void>;
  };
}
