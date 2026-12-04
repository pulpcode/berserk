import { describe, expect, it, vi } from 'vitest';
import { isUiRenderArtifact, type UiRenderEvidence } from '../src/contracts/ui-render';
import { prepareDatasetChart } from '../src/contracts/dataset-chart';
import type { ResultDatasetV1 } from '../src/contracts/result-dataset';
import { uiRenderDescription, uiRenderSchema, validateUiRender } from '../src/presentation/ui-catalog';

const provenance = { sourceKind: 'user_provided', source: '本轮提供的班组数据' };
const emptyEvidence: UiRenderEvidence = { resource: () => false, dataset: () => undefined };
const fixed: ResultDatasetV1 = {
  format: 'result-dataset.v1', columns: [{ id: 'team', type: 'string', label: '班组' }, { id: 'n', type: 'number', label: '数量' }],
  rows: [{ id: 'r_a', values: { team: '甲', n: 12 } }], provenance: { source: '工单.csv', scope: '本次文件', method: '按班组求和' },
};
const chartProps = { kind: 'bar', labels: ['甲', '乙'], series: [{ name: '数量', values: [12, 8], unit: '件' }], provenance };
const chart = { id: 'chart', type: 'ChartView', props: chartProps };
const table = { id: 'table', type: 'ResultTable', props: { columns: [{ label: '班组' }, { label: '数量' }], rows: [['甲', 12], ['乙', null]], provenance } };
const stack = { id: 'root', type: 'Stack', children: ['chart', 'table'] };

function card(components: unknown[], root = 'root') { return { root, components }; }
function good(args: unknown, evidence = emptyEvidence, preview = false) {
  const result = validateUiRender(args, evidence, preview);
  if (!result.ok) throw new Error(result.errors.join('\n'));
  expect(isUiRenderArtifact(JSON.parse(JSON.stringify(result.artifact)))).toBe(true);
  return result.artifact;
}
function reason(args: unknown, evidence = emptyEvidence, preview = false) {
  const result = validateUiRender(args, evidence, preview);
  if (result.ok) throw new Error('Unexpectedly accepted UI');
  return result.errors.join('\n');
}

describe('ui_render source, layout and chart catalog', () => {
  it('documents actual props and validates published single-root example', () => {
    expect(uiRenderSchema.type).toBe('object');
    expect(uiRenderSchema.required).toEqual(expect.arrayContaining(['root', 'components']));
    const example = JSON.parse(uiRenderDescription.slice(uiRenderDescription.lastIndexOf('示例 ') + 3));
    expect(good(example).components).toHaveLength(1);
  });

  it('previews only closed reachable leaves, keeps display order and finalizes all nodes', () => {
    const partial = card([stack, chart]);
    expect(good(partial, emptyEvidence, true).components.map(n => n.id)).toEqual(['chart']);
    expect(reason(partial)).toMatch(/children\[1\].*table/);
    expect(reason(card([chart]), emptyEvidence, true)).toMatch(/root/);
    const badBranch = card([{ ...stack, children: ['chart', 'other'] }, chart, { id: 'other', type: 'Stack', props: { hidden: true }, children: ['table'] }, table]);
    expect(good(badBranch, emptyEvidence, true).components.map(n => n.id)).toEqual(['chart']);
    expect(reason(badBranch)).toMatch(/props\.hidden/);
    const done = good(card([table, stack, chart]));
    expect(done.components.map(n => n.id)).toEqual(['chart', 'table']);
    expect(done.components[1]).toMatchObject({ data: { sourceKind: 'user_provided', dataset: {
      columns: [{ id: 'col_0', type: 'string' }, { id: 'col_1', type: 'number' }],
      rows: [{ values: { col_0: '甲', col_1: 12 } }, { values: { col_0: '乙', col_1: null } }],
    } } });
  });

  it('uses a scoped receipt without persisting or rewriting its rows and rejects mixed/unavailable data', () => {
    const evidence: UiRenderEvidence = { dataset: vi.fn(ref => ref === 'fixed' ? fixed : undefined), resource: vi.fn(() => false) };
    const columns = { resultRef: 'fixed', kind: 'bar', x: 'team', y: ['n'] };
    const args = card([{ ...chart, props: columns }], 'chart');
    expect(good(args, evidence).components[0]).toEqual({ id: 'chart', type: 'ChartView', config: { kind: 'bar', x: 'team', y: ['n'] }, data: { resultRef: 'fixed' } });
    expect(reason(args)).toMatch(/resultRef/);
    expect(reason(card([{ ...chart, props: { ...columns, x: 'unknown' } }], 'chart'), evidence)).toMatch(/props\.x/);
    expect(reason(card([{ ...chart, props: { ...columns, y: ['unknown'] } }], 'chart'), evidence)).toMatch(/props\.y\[0\]/);
    expect(reason(card([{ ...chart, props: { ...columns, kind: 'line' } }], 'chart'), evidence)).toMatch(/props\.x.*横轴/);
    expect(reason(card([{ ...chart, props: { ...chartProps, resultRef: 'fixed' } }], 'chart'), evidence)).toMatch(/不能同时/);
    expect(reason(card([{ ...table, props: { ...table.props, resultRef: 'fixed' } }], 'table'), evidence)).toMatch(/不能同时/);
  });

  it('requires a receipt when inline observations name a selected attachment, while allowing independent examples', () => {
    const evidence = { ...emptyEvidence, attachments: [{ name: '工单.csv', path: '工单.csv' }, { name: '12 月工单.csv', path: '月报/12 月工单.csv' }] };
    const args = (source: string, sourceKind: string) => card([{ ...chart, props: { ...chartProps, provenance: { source, sourceKind } } }], 'chart');
    for (const source of ['工单.csv', '/workspace/工单.csv', '用户上传的《工单.csv》', '用户上传的《12 月工单.csv》', '附件「/workspace/月报/12 月工单.csv」']) {
      expect(reason(args(source, 'user_provided'), evidence, true)).toMatch(/provenance\.source.*resultRef/);
      expect(reason(args(source, 'context_summary'), evidence)).toMatch(/provenance\.source.*resultRef/);
    }
    expect(good(args('用户本条消息', 'user_provided'), evidence).components).toHaveLength(1);
    expect(good(args('用户消息里的《另一份工单.csv》示例', 'user_provided'), evidence).components).toHaveLength(1);
    expect(good(args('沿用《工单.csv》的列名，数值为虚构示例', 'demo'), evidence).components).toHaveLength(1);
    expect(good(args('以《工单.csv》的班组范围做的人工估算', 'estimate'), evidence).components).toHaveLength(1);
  });

  it('withholds inaccessible resource nodes in preview and requires live evidence for final validation', () => {
    const resource = { id: 'resource', type: 'ResourceMetrics', props: { resultRef: 'r' } };
    const args = card([{ ...stack, children: ['chart', 'resource'] }, resource, chart]);
    expect(good(args, emptyEvidence, true).components).toHaveLength(1);
    expect(reason(args)).toMatch(/components\[1\]\.props\.resultRef/);
    expect(good(args, { ...emptyEvidence, resource: ref => ref === 'r' }).components[1]).toEqual({ id: 'resource', type: 'ResourceMetrics', resultRef: 'r' });
    expect(reason(card([{ ...resource, props: { ...resource.props, counts: [12] } }], 'resource'))).toMatch(/props\.counts/);
  });

  it('rejects cycles, unreachable nodes, duplicate ids, extra detail views and oversized graphs', () => {
    expect(reason(card([{ ...stack, children: ['root'] }]))).toMatch(/循环/);
    expect(reason(card([chart, table], 'chart'))).toMatch(/root/);
    expect(reason(card([stack, chart, chart]))).toMatch(/组件 ID 重复/);
    const d = { id: 'one', type: 'ResourceResultView', props: { resultRef: 'r', section: 'details' } };
    const evidence = { ...emptyEvidence, resource: () => true };
    expect(reason(card([{ ...stack, children: ['one', 'two'] }, d, { ...d, id: 'two' }]), evidence)).toMatch(/至多包含一个/);
    expect(reason(card(Array.from({ length: 17 }, (_, i) => ({ ...chart, id: String(i) }))))).toMatch(/components/);
  });

  it('reports specific missing/malformed fields and rejects a unit mismatch or multiple pie series', () => {
    const run = (props: unknown) => reason(card([{ ...chart, props }], 'chart'));
    expect(run({ ...chartProps, series: [{ name: '数量', values: [1] }] })).toMatch(/components\[0\]\.props\.series\[0\]\.values/);
    expect(run({ ...chartProps, provenance: { source: '用户消息' } })).toMatch(/props\.provenance\.sourceKind/);
    expect(run({ ...chartProps, kind: 'pie', series: [...chartProps.series, ...chartProps.series] })).toMatch(/饼图/);
    expect(run({ ...chartProps, kind: 'pie', series: [{ name: '数量', values: [null, 3] }] })).toMatch(/未知/);
    expect(run({ ...chartProps, series: [...chartProps.series, { name: '耗时', unit: '小时', values: [1, 2] }] })).toMatch(/unit/);
    expect(reason(card([{ ...table, props: { ...table.props, rows: [['甲', 1], ['乙', '2']] } }], 'table'))).toMatch(/rows\[1\]\[1\]/);
    expect(reason(card([{ ...table, props: { columns: [{ label: '日期', type: 'datetime' }], rows: [['2026-02-30T02:03:04Z']], provenance } }], 'table')))
      .toMatch(/props\.rows\[0\]\[0\].*日期时间/);
  });

  it('rejects invalid normalized chart mappings and a forged mixture of receipt and inline data on replay', () => {
    const artifact = good(card([chart], 'chart'));
    const leaf = artifact.components[0];
    if (leaf.type !== 'ChartView') throw new Error('Expected chart');
    expect(isUiRenderArtifact({ ...artifact, components: [{ ...leaf, config: { ...leaf.config, x: 'missing' } }] })).toBe(false);
    expect(isUiRenderArtifact({ ...artifact, components: [{ ...leaf, data: { ...leaf.data, resultRef: 'mixed' } }] })).toBe(false);
  });

  it('preserves declared radar scales and rejects an axis whose values lie outside its declared range', () => {
    const scales = [{ min: 0, max: 10, direction: 'lower', source: '工时标准' }, { min: 0, max: 20 }, { min: 0, max: 30 }];
    const props = { kind: 'radar', labels: ['用时', '质量', '数量'], series: [{ name: '甲', values: [8, 12, 15] }], provenance, scales };
    const leaf = good(card([{ ...chart, props }], 'chart')).components[0];
    if (leaf.type !== 'ChartView' || !('dataset' in leaf.data)) throw new Error('Expected inline radar');
    expect(leaf.data.dataset.columns[1].radarScale).toEqual(scales[0]);
    expect(reason(card([{ ...chart, props: { ...props, scales: [{ ...scales[0], max: 7 }, ...scales.slice(1)] } }], 'chart')))
      .toMatch(/props\.scales\[0\].*覆盖/);
  });

  it('supports all five chart kinds; keeps categorical lines, unknown values, radar axes and scatter point pairs', () => {
    const fixtures = [
      { ...chartProps },
      { ...chartProps, kind: 'pie' },
      { ...chartProps, kind: 'line', series: [{ name: '数量', values: [null, 10] }] },
      { kind: 'radar', provenance: { sourceKind: 'estimate', source: '用户要求的预测' }, labels: ['质量', '时效', '满意'],
        series: [{ name: '甲', values: [90, 75, 60] }, { name: '乙', values: [80, 80, 70] }] },
      { kind: 'scatter', provenance, xLabel: '耗时', yLabel: '工单', points: [{ label: '甲', x: 35, y: 12 }, { label: '乙', x: 25, y: 8 }] },
    ];
    const views = fixtures.map(props => {
      const leaf = good(card([{ ...chart, props }], 'chart')).components[0];
      if (leaf.type !== 'ChartView' || !('dataset' in leaf.data)) throw new Error('expected inline chart');
      const plotted = prepareDatasetChart(leaf.data.dataset, leaf.config);
      if (typeof plotted === 'string') throw new Error(plotted);
      return { leaf, plotted };
    });
    expect(views.map(view => view.leaf.config.kind)).toEqual(['bar', 'pie', 'line', 'radar', 'scatter']);
    expect(views[1].plotted.total).toBe(20);
    expect(views[2].leaf.config.categoryAxis).toBe(true);
    expect(views[2].plotted.rows.map(row => row.values.value_0)).toEqual([null, 10]);
    expect(views[3].plotted.y.map(axis => axis.radarScale!.max)).toEqual([90, 80, 70]);
    expect(views[3].plotted.y.every(axis => axis.radarScale?.source === '按本图数据范围归一化')).toBe(true);
    expect(views[4].plotted.rows.map(row => row.values)).toEqual([{ label: '甲', x: 35, y: 12 }, { label: '乙', x: 25, y: 8 }]);
  });
});
