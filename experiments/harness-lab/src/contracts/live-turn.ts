import type { InstructionUpdate, RequestResult, SessionSnapshot, StreamEvent } from './index.js';

export interface TurnVersion {
  sessionId: string;
  requestId: string;
  epoch: string;
  seq: number;
}

export type TurnStatus = 'active' | RequestResult['status'];
export interface TurnCheckpoint extends TurnVersion {
  status: TurnStatus;
  snapshot: SessionSnapshot;
  instructionChanges?: InstructionUpdate[];
}

export type TurnFrame = TurnVersion & (
  | {type: 'ready'}
  | {type: 'event'; event: Exclude<StreamEvent, {snapshot: SessionSnapshot}>}
  | {type: 'settled'; status: RequestResult['status']}
);
