import { Type, type Static } from 'typebox';
import { type ChartConfig } from '../contracts/dataset-chart.js';
import {
  resultDatasetCellValid, resultDatasetFormat, validateResultDataset, type ResultDatasetCell, type ResultDatasetColumn, type ResultDatasetV1,
} from '../contracts/result-dataset.js';
import { inlineSourceKinds, type InlineSourceKind } from '../contracts/ui-render.js';

export const strict = { additionalProperties: false };
export const shortText = (maxLength: number) => Type.String({ minLength: 1, maxLength, pattern: '\\S' });
export const titleProp = Type.Optional(shortText(120));
const unit = Type.Optional(shortText(40));
const num = Type.Number({ minimum: Number.MIN_SAFE_INTEGER, maximum: Number.MAX_SAFE_INTEGER });
const nullableNumber = Type.Union([num, Type.Null()]);
const scalar = Type.Union([Type.String({ maxLength: 512 }), num, Type.Boolean(), Type.Null()]);

const provenanceSchema = Type.Object({
  sourceKind: Type.Enum(inlineSourceKinds), source: shortText(500),
  scope: Type.Optional(shortText(500)), method: Type.Optional(shortText(500)),
}, strict);
const common = { title: titleProp, provenance: provenanceSchema };
const columnSchema = Type.Object({
  id: Type.Optional(Type.String({ pattern: '^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$' })),
  label: shortText(120), type: Type.Optional(Type.Enum(['string', 'number', 'boolean', 'datetime'])), unit,
}, strict);

export const inlineTableSchema = Type.Object({
  ...common,
  columns: Type.Array(columnSchema, { minItems: 1, maxItems: 16 }),
  rows: Type.Array(Type.Array(scalar, { maxItems: 16 }), { maxItems: 200 }),
}, strict);
export const inlineSeriesSchema = Type.Object({
  ...common,
  kind: Type.Enum(['bar', 'pie', 'line', 'radar']),
  labels: Type.Array(Type.Union([shortText(120), num, Type.Boolean()]), { minItems: 1, maxItems: 200 }),
  series: Type.Array(Type.Object({
    name: shortText(120), values: Type.Array(nullableNumber, { minItems: 1, maxItems: 200 }), unit,
  }, strict), { minItems: 1, maxItems: 8 }),
  horizontal: Type.Optional(Type.Boolean()), donut: Type.Optional(Type.Boolean()),
  scales: Type.Optional(Type.Array(Type.Object({
    min: num, max: num, direction: Type.Optional(Type.Enum(['higher', 'lower'])), source: Type.Optional(shortText(240)),
  }, strict), { minItems: 3, maxItems: 8 })),
}, strict);
export const inlineScatterSchema = Type.Object({
  ...common, kind: Type.Literal('scatter'),
  xLabel: Type.Optional(shortText(120)), xUnit: unit, yLabel: Type.Optional(shortText(120)), yUnit: unit,
  points: Type.Array(Type.Object({ label: Type.Optional(shortText(120)), x: nullableNumber, y: nullableNumber }, strict),
    { minItems: 1, maxItems: 1000 }),
}, strict);

type InlineProvenance = Static<typeof provenanceSchema>;
type TableProps = Static<typeof inlineTableSchema>;
type SeriesProps = Static<typeof inlineSeriesSchema>;
type ScatterProps = Static<typeof inlineScatterSchema>;
export type InlineData = { dataset: ResultDatasetV1; sourceKind: InlineSourceKind };

export class UiRenderInputError extends Error {
  constructor(public readonly problems: string[]) { super(JSON.stringify({ ok: false, errors: problems })); }
}

export function invalid(path: string, reason: string): never {
  throw new UiRenderInputError([`${path}：${reason}`]);
}

function makeData(provenance: InlineProvenance, columns: ResultDatasetColumn[], cells: ResultDatasetCell[][], path: string): InlineData {
  const rows = cells.map((values, i) => ({
    id: `row_${i}`, values: Object.fromEntries(columns.map((column, j) => [column.id, values[j]])),
  }));
  const result = validateResultDataset({
    format: resultDatasetFormat, columns, rows,
    provenance: { source: provenance.source, scope: provenance.scope ?? '本次展示数据', method: provenance.method ?? '未另行提供口径' },
  });
  if (!result.ok) throw new UiRenderInputError(result.errors.map(error => `${path}：${error}`));
  return { dataset: result.dataset, sourceKind: provenance.sourceKind };
}

export function tableData(props: TableProps, path: string): InlineData {
  for (const [i, row] of props.rows.entries()) {
    if (row.length !== props.columns.length) invalid(`${path}.rows[${i}]`, `请按 columns 顺序填写 ${props.columns.length} 个值，缺项写 null。`);
  }
  const reservedIds = new Set(props.columns.flatMap(column => column.id ? [column.id] : []));
  const columnIds = new Set<string>();
  let autoId = 0;
  const columns = props.columns.map((column, i): ResultDatasetColumn => {
    let id = column.id;
    if (id === undefined) {
      while (reservedIds.has(`col_${autoId}`)) autoId++;
      id = `col_${autoId++}`;
    }
    if (columnIds.has(id)) invalid(`${path}.columns[${i}].id`, '列 ID 重复，请使用唯一标识。');
    columnIds.add(id);
    const first = props.rows.find(row => row[i] !== null)?.[i];
    const inferred = typeof first === 'number' || (first == null && column.unit) ? 'number' : typeof first === 'boolean' ? 'boolean' : 'string';
    const type = column.type ?? inferred;
    if (column.unit && type !== 'number') invalid(`${path}.columns[${i}].unit`, '单位只适用于数值列。');
    for (const [j, row] of props.rows.entries()) {
      if (!resultDatasetCellValid(row[i], type)) {
        const format = type === 'datetime' ? '带时区的 ISO 日期时间' : type;
        invalid(`${path}.rows[${j}][${i}]`, `请填写 ${format} 类型的值，缺项写 null。`);
      }
    }
    return { ...column, id, type };
  });
  return makeData(props.provenance, columns, props.rows, path);
}

function radarData(props: SeriesProps, path: string) {
  if (props.labels.length < 3 || props.labels.length > 8) invalid(`${path}.labels`, '雷达图需要 3–8 个维度。');
  if (new Set(props.labels.map(String)).size !== props.labels.length) invalid(`${path}.labels`, '雷达图的维度名称须互异。');
  if (props.scales && props.scales.length !== props.labels.length) invalid(`${path}.scales`, '每个维度需要一组量程。');
  const columns: ResultDatasetColumn[] = [{ id: 'group', label: '对象', type: 'string' }];
  for (const [i, label] of props.labels.entries()) {
    const values = props.series.map(series => series.values[i]);
    if (values.some(value => value === null)) invalid(`${path}.series`, '雷达图需要每个维度的原值，未知值可用表格展示。');
    const scale = props.scales?.[i];
    const numeric = values.filter((value): value is number => value !== null);
    const min = scale?.min ?? Math.min(0, ...numeric);
    const observedMax = Math.max(0, ...numeric);
    const max = scale?.max ?? (min === 0 && observedMax === 0 ? 1 : observedMax);
    if (min >= max || !Number.isFinite(max - min)) invalid(`${path}.scales[${i}]`, '量程的上限须高于下限且跨度为有限数。');
    if (numeric.some(value => value < min || value > max)) invalid(`${path}.scales[${i}]`, '声明的量程须覆盖所有原值。');
    columns.push({
      id: `axis_${i}`, label: String(label), type: 'number', ...(props.series[0].unit && { unit: props.series[0].unit }),
      radarScale: { min, max, direction: scale?.direction ?? 'higher', source: scale ? (scale.source ?? '本次指定的量程') : '按本图数据范围归一化' },
    });
  }
  return {
    data: makeData(props.provenance, columns, props.series.map(series => [series.name, ...series.values]), path),
    config: { kind: 'radar', x: 'group', y: columns.slice(1).map(column => column.id) } satisfies ChartConfig,
  };
}

export function seriesData(props: SeriesProps, path: string): { data: InlineData; config: ChartConfig } {
  for (const [i, series] of props.series.entries()) {
    if (series.values.length !== props.labels.length) invalid(`${path}.series[${i}].values`, `需要与 labels 一一对应的 ${props.labels.length} 个数值，未知值写 null。`);
    if (series.unit !== props.series[0].unit) invalid(`${path}.series[${i}].unit`, '共用数轴的系列须使用相同单位。');
  }
  if (props.horizontal !== undefined && props.kind !== 'bar') invalid(`${path}.horizontal`, '横向选项只适用于柱图。');
  if (props.donut !== undefined && props.kind !== 'pie') invalid(`${path}.donut`, '环形选项只适用于饼图。');
  if (props.scales !== undefined && props.kind !== 'radar') invalid(`${path}.scales`, '独立量程只适用于雷达图。');
  if (props.kind === 'radar') return radarData(props, path);
  if (props.kind === 'pie' && props.series.length !== 1) invalid(`${path}.series`, '饼图只接受一个同口径、可相加的系列。');

  const continuous = props.kind === 'line' && props.labels.every(label => typeof label === 'number');
  const columns: ResultDatasetColumn[] = [
    { id: 'label', label: '横轴', type: continuous ? 'number' : 'string' },
    ...props.series.map((series, i) => ({
      id: `value_${i}`, label: series.name, type: 'number' as const, ...(series.unit && { unit: series.unit }),
    })),
  ];
  const rows = props.labels.map((label, i) => [continuous ? label : String(label), ...props.series.map(series => series.values[i])]);
  const config: ChartConfig = {
    kind: props.kind, x: 'label', y: columns.slice(1).map(column => column.id),
    ...(props.kind === 'line' && !continuous && { categoryAxis: true }),
    ...(props.horizontal !== undefined && { horizontal: props.horizontal }), ...(props.donut !== undefined && { donut: props.donut }),
  };
  return { data: makeData(props.provenance, columns, rows, path), config };
}

export function scatterData(props: ScatterProps, path: string): { data: InlineData; config: ChartConfig } {
  const columns: ResultDatasetColumn[] = [
    { id: 'x', label: props.xLabel ?? '横轴', type: 'number', ...(props.xUnit && { unit: props.xUnit }) },
    { id: 'y', label: props.yLabel ?? '纵轴', type: 'number', ...(props.yUnit && { unit: props.yUnit }) },
  ];
  const hasLabel = props.points.some(point => point.label !== undefined);
  if (hasLabel) columns.push({ id: 'label', label: '对象', type: 'string' });
  const rows = props.points.map(point => hasLabel ? [point.x, point.y, point.label ?? null] : [point.x, point.y]);
  return { data: makeData(props.provenance, columns, rows, path), config: { kind: 'scatter', x: 'x', y: ['y'] } };
}
