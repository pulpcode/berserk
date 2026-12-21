import { describe, expect, it } from 'vitest';
import { declutter } from '../src/web/situation/label-declutter';

describe('label declutter', () => {
  it('keeps non-overlapping labels expanded', () => {
    const collapsed = declutter([
      { key: 'a', rect: { left: 0, top: 0, right: 80, bottom: 20 }, priority: 100 },
      { key: 'b', rect: { left: 100, top: 0, right: 180, bottom: 20 }, priority: 100 },
      { key: 'c', rect: { left: 0, top: 40, right: 80, bottom: 60 }, priority: 100 },
    ]);
    expect([...collapsed]).toEqual([]);
  });

  it('collapses lower-priority overlapping labels and keeps higher-priority ones', () => {
    const collapsed = declutter([
      { key: 'station-a', rect: { left: 100, top: 100, right: 220, bottom: 124 }, priority: 300 },
      { key: 'selected-site', rect: { left: 140, top: 108, right: 260, bottom: 132 }, priority: 10300 },
      { key: 'cluster', rect: { left: 150, top: 112, right: 270, bottom: 136 }, priority: 1050 },
    ]);
    expect(collapsed.has('selected-site')).toBe(false);
    expect(collapsed.has('station-a')).toBe(true);
    expect(collapsed.has('cluster')).toBe(true);
  });

  it('breaks priority ties deterministically by input order', () => {
    const collapsed = declutter([
      { key: 'first', rect: { left: 10, top: 10, right: 110, bottom: 32 }, priority: 200 },
      { key: 'second', rect: { left: 60, top: 15, right: 160, bottom: 37 }, priority: 200 },
      { key: 'third', rect: { left: 120, top: 10, right: 220, bottom: 32 }, priority: 200 },
    ]);
    // first wins -> second overlaps first and collapses -> third does not overlap first (110 + 4 < 120) so stays expanded!
    expect([...collapsed]).toEqual(['second']);
  });

  it('respects collision padding between adjacent labels', () => {
    const collapsedTight = declutter(
      [
        { key: 'left', rect: { left: 0, top: 0, right: 100, bottom: 20 }, priority: 100 },
        { key: 'right', rect: { left: 102, top: 0, right: 200, bottom: 20 }, priority: 90 },
      ],
      4,
    );
    expect([...collapsedTight]).toEqual(['right']);

    const collapsedZero = declutter(
      [
        { key: 'left', rect: { left: 0, top: 0, right: 100, bottom: 20 }, priority: 100 },
        { key: 'right', rect: { left: 102, top: 0, right: 200, bottom: 20 }, priority: 0 },
      ],
      0,
    );
    expect([...collapsedZero]).toEqual([]);
  });

  it('ignores zero-dimension rectangles without blocking visible labels', () => {
    const collapsed = declutter([
      { key: 'hidden', rect: { left: 50, top: 50, right: 50, bottom: 50 }, priority: 9999 },
      { key: 'visible', rect: { left: 40, top: 40, right: 120, bottom: 64 }, priority: 100 },
    ]);
    expect([...collapsed]).toEqual([]);
  });
});
