export type ManagedBrowserViewState = 'closed' | 'open';
export type ManagedBrowserControlOwner = 'agent' | 'human';
export type ManagedBrowserStatus = 'starting' | 'ready' | 'stopped' | 'crashed';
export type ManagedBrowserMode = 'extension' | 'managed';

export type ManagedBrowserErrorCode =
  | 'BROWSER_UNAVAILABLE'
  | 'BROWSER_CAPACITY_FULL'
  | 'USER_BROWSER_LIMIT_REACHED'
  | 'HOST_MEMORY_LOW'
  | 'TAKEOVER_ACTIVE'
  | 'OBSERVATION_PAUSED'
  | 'PRIVACY_DOWNLOAD_FORBIDDEN'
  | 'STAGING_NOT_FOUND'
  | 'STAGING_EXPIRED'
  | 'NO_ACTIVE_EXECUTION_CONTEXT'
  | 'BROWSER_MODE_CONFLICT'
  | 'BROWSER_CONTROL_REPLACED';

export interface ManagedBrowserNetworkSummary {
  publicAccess: 'allow_public' | 'allowlist_only' | 'disabled';
  privateAccess: 'restricted' | 'disabled';
  assistantAccess: 'approval' | 'disabled';
}

export interface ManagedBrowserViewport {
  width: number;
  height: number;
}

export interface StagedDownloadInfo {
  stagingId: string;
  filename: string;
  size: number;
  mimeType: string;
  origin: string;
  inIframe: boolean;
  isPdf: boolean;
  privacyTainted: boolean;
  createdAt: string;
  expiresAt: string;
}

export interface ManagedBrowserStateSnapshot {
  browserId: string;
  sessionId: string;
  status: ManagedBrowserStatus;
  viewState: ManagedBrowserViewState;
  controlOwner: ManagedBrowserControlOwner;
  privacyPaused: boolean;
  controlEpoch: number;
  url: string;
  title: string;
  canGoBack: boolean;
  canGoForward: boolean;
  viewport: ManagedBrowserViewport;
  passwordPromptHint: boolean;
  stagedDownloads: StagedDownloadInfo[];
  idleExpiresAt?: string;
  error?: string;
}

export interface ManagedBrowserLiveViewTicket {
  ticket: string;
  expiresAt: string;
  browserId: string;
  wsPath: string;
}

export type ManagedBrowserClientMessage =
  | { type: 'frameAck'; frameSeq: number }
  | { type: 'mouse'; action: 'move' | 'down' | 'up'; x: number; y: number; button?: 'left' | 'middle' | 'right' | 'none'; buttons?: number; clickCount?: number }
  | { type: 'wheel'; x: number; y: number; deltaX: number; deltaY: number }
  | { type: 'insertText'; text: string }
  | { type: 'key'; action: 'down' | 'up'; key: string; code?: string; windowsVirtualKeyCode?: number; modifiers?: number }
  | { type: 'resize'; width: number; height: number };

export type ManagedBrowserNoticeKind =
  | 'download_staged'
  | 'download_blocked'
  | 'privacy_hint'
  | 'network_error'
  | 'policy_denied'
  | 'idle_warning'
  | 'control_conflict'
  | 'crashed';

export type ManagedBrowserServerMessage =
  | { type: 'network_reset' }
  | { type: 'state'; state: ManagedBrowserStateSnapshot }
  | { type: 'notice'; kind: ManagedBrowserNoticeKind; message: string; download?: StagedDownloadInfo; origin?: string }
  | { type: 'error'; code: string; message: string };

/** Fixed 18-byte binary Live View frame header layout (Big Endian). */
export const LIVEVIEW_FRAME_HEADER_BYTES = 18;
export const LIVEVIEW_FLAG_HD_RECOVERY = 1;

/** Custom WebSocket close codes for Live View lifecycle. */
export const LIVEVIEW_WS_CLOSE_REPLACED = 4001;
export const LIVEVIEW_WS_CLOSE_AUTH_EXPIRED = 4401;
export const LIVEVIEW_WS_CLOSE_CLOSED = 4000;
