import type { TurnFrame } from '../contracts/live-turn.js';

export interface EncodedTurnFrame {
  readonly data: string;
  readonly bytes: number;
  readonly settled: boolean;
}

export function encodeTurnFrame(frame: TurnFrame): EncodedTurnFrame {
  const data = 'data: ' + JSON.stringify(frame) + '\n\n';
  return { data, bytes: Buffer.byteLength(data), settled: frame.type === 'settled' };
}
