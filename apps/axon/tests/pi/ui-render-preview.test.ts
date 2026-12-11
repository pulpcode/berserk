import { describe, expect, it } from 'vitest';
import { UiArgumentStream } from '../../src/pi/ui-render-preview.js';

describe('complete components in a native tool argument stream', () => {
  const layout = { id: 'layout', type: 'Stack', children: ['chart', 'table'] };
  const chart = { id: 'chart', type: 'ChartView', props: { labels: ['甲"班}'], values: [12] } };
  const table = { id: 'table', type: 'ResultTable', props: { rows: [['"𠮷', 12]] } };
  it('never previews a partial number and emits the first chart before the table begins', () => {
    const stream = new UiArgumentStream();
    const first = JSON.stringify({ root: 'layout', components: [layout, chart, table] });
    const split = first.indexOf('12]') + 1;
    const second = first.indexOf(JSON.stringify(table));
    expect(stream.push(first.slice(0, split))).toEqual({ root: 'layout', components: [layout] });
    expect(stream.complete()).toBeUndefined();
    expect(stream.push(first.slice(split, second))).toEqual({ root: 'layout', components: [layout, chart] });
    expect(stream.push(first.slice(second))).toEqual(JSON.parse(first));
    expect(stream.complete()).toEqual(JSON.parse(first));
  });

  it('handles a late root, one-character chunks, braces in strings and escaped titles', () => {
    const args = { components: [layout, chart, table], title: '报告 "新版"}', root: 'layout' };
    const stream = new UiArgumentStream();
    const seen: unknown[] = [];
    for (const c of JSON.stringify(args)) {
      const result = stream.push(c);
      if (result) seen.push(result);
    }
    expect(seen).toContainEqual({ components: [layout, chart] });
    expect(seen).toContainEqual({ components: [layout, chart, table], title: args.title });
    expect(stream.complete()).toEqual(args);
  });

  it('rejects duplicate fields and malformed or truncated arguments at finalization', () => {
    for (const raw of ['{"root":"a","root":"b","components":[]}', '{"components":[{"id":"a"}', '{"components":[}]', '{"components":[]}garbage']) {
      const stream = new UiArgumentStream();
      stream.push(raw);
      expect(stream.complete()).toBeUndefined();
    }
  });
});
