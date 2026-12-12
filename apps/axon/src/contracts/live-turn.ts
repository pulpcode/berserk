import type { InstructionUpdate, RequestResult, SessionSnapshot, StreamEvent } from './index.js';

export interface TurnVersion {
  sessionId: string;
  requestId: string;
  epoch: string;
  seq: number;
}

export type TurnStatus = 'active' | RequestResult['status'];
interface StateVersion extends TurnVersion {
  status: TurnStatus;
  instructionChanges?: InstructionUpdate[];
}

export interface FullTurnCheckpoint extends StateVersion {
  scope?: 'full';
  snapshot: SessionSnapshot;
}
export type TurnSlice = Pick<SessionSnapshot, 'id' | 'workspaceId' | 'title' | 'updatedAt' | 'workItemId' | 'approvalMode'
  | 'messages' | 'active' | 'turns' | 'lastResult' | 'interactions' | 'fileOutputs' | 'commandPolicies'
  | 'subagents' | 'inputQueue' | 'latestCompaction'>;
export interface SliceTurnCheckpoint extends StateVersion {
  scope: 'turn';
  baseLeaf: string | null;
  historyLeaf: string | null;
  turn: TurnSlice;
}
export type TurnCheckpoint = FullTurnCheckpoint | SliceTurnCheckpoint;

export type TurnFrame = TurnVersion & (
  | {type: 'ready'; historyLeaf?: string | null}
  | {type: 'event'; event: Exclude<StreamEvent, {snapshot: SessionSnapshot}>}
  | {type: 'settled'; historyLeaf?: string | null; status: RequestResult['status']}
);
