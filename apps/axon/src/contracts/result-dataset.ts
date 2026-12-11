export const resultDatasetFormat = 'result-dataset.v1';
export const resultDatasetMaxBytes = 48 * 1024;
export const resultDatasetMaxColumns = 32;
export const resultDatasetMaxRows = 1000;

export type ResultDatasetCell = string | number | boolean | null;
export interface ResultDatasetColumn {
  id: string;
  label: string;
  type: 'string' | 'number' | 'boolean' | 'datetime';
  unit?: string;
  radarScale?: { min: number; max: number; direction: 'higher' | 'lower'; source: string };
}
export interface ResultDatasetV1 {
  format: typeof resultDatasetFormat;
  columns: ResultDatasetColumn[];
  rows: Array<{ id: string; values: Record<string, ResultDatasetCell> }>;
  provenance: { source: string; scope: string; method: string };
}
export interface ResultDatasetReceipt {
  resultRef: string;
  sessionId: string;
  requestId: string;
  toolCallId: string;
  dataset: ResultDatasetV1;
}
type ResultDatasetScope = Partial<Pick<ResultDatasetReceipt, 'sessionId' | 'requestId' | 'toolCallId' | 'resultRef'>>;

function record(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}
function fields(value: Record<string, unknown>, required: string[], optional: string[] = []) {
  return required.every(key => Object.hasOwn(value, key))
    && Object.keys(value).every(key => required.includes(key) || optional.includes(key));
}
function id(value: unknown): value is string {
  return typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(value);
}
function label(value: unknown, max: number): value is string {
  return typeof value === 'string' && value.length <= max && value.trim().length > 0;
}
function number(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
    && (!Number.isInteger(value) || Number.isSafeInteger(value));
}
function datetime(value: unknown): boolean {
  if (typeof value !== 'string') return false;
  const match = /^(\d{4})-(\d{2})-(\d{2})T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.exec(value);
  if (!match || !Number.isFinite(Date.parse(value)) || value.slice(11, 13) === '24') return false;
  const date = new Date(`${match[1]}-${match[2]}-${match[3]}T00:00:00Z`);
  return date.getUTCDate() === Number(match[3]);
}
export function resultDatasetCellValid(value: unknown, type: ResultDatasetColumn['type']): boolean {
  if (value === null) return true;
  switch (type) {
    case 'string': return typeof value === 'string' && value.length <= 512;
    case 'number': return number(value);
    case 'boolean': return typeof value === 'boolean';
    case 'datetime': return datetime(value);
  }
}
type DatasetValidation = { ok: true; dataset: ResultDatasetV1 } | { ok: false; errors: string[] };
const columnTypes = ['string', 'number', 'boolean', 'datetime'] as const;
const cellRequirement: Record<ResultDatasetColumn['type'], string> = {
  string: '必须为不超过 512 字符的字符串或 null',
  number: '必须为有限数值或 null，整数须在安全范围内',
  boolean: '必须为 true、false 或 null',
  datetime: '必须为带时区的有效 ISO 日期时间或 null',
};
const reservedRowIds = new Set(['__proto__', 'constructor', 'prototype']);

function checkDataset(value: unknown, historicalReceipt: boolean): DatasetValidation {
  const errors: string[] = [];
  const paths = new Set<string>();
  const report = (path: string, issue: string) => {
    if (errors.length < 8 && !paths.has(path)) {
      paths.add(path);
      errors.push(`${path} ${issue}`);
    }
  };
  function objectShape(input: unknown, path: string, required: string[], optional: string[] = []): input is Record<string, unknown> {
    if (!record(input)) { report(path, '必须为对象'); return false; }
    const prefix = path === '$' ? '' : path + '.';
    for (const key of required) if (!Object.hasOwn(input, key)) report(prefix + key, '为必填字段');
    for (const key of Object.keys(input)) if (!required.includes(key) && !optional.includes(key)) report(prefix + key.slice(0, 64), '为未定义字段');
    return true;
  }
  if (!objectShape(value, '$', ['format', 'columns', 'rows', 'provenance'])) return { ok: false, errors };
  if (value.format !== resultDatasetFormat) report('format', `必须为 ${resultDatasetFormat}`);

  const columns = new Map<string, ResultDatasetColumn['type']>();
  if (!Array.isArray(value.columns) || !value.columns.length || value.columns.length > resultDatasetMaxColumns) {
    report('columns', `必须包含 1 至 ${resultDatasetMaxColumns} 列`);
  } else {
    value.columns.forEach((column: unknown, i: number) => {
      const path = `columns[${i}]`;
      if (!objectShape(column, path, ['id', 'label', 'type'], ['unit', 'radarScale'])) return;
      if (!id(column.id)) report(path + '.id', '必须为 1 至 64 位 ASCII 标识符，以英文字母或数字开头，其余可含下划线或短横线');
      else if (columns.has(column.id)) report(path + '.id', '必须唯一');
      if (!label(column.label, 120)) report(path + '.label', '必须为 1 至 120 字符的非空列名');
      const type = columnTypes.find(type => type === column.type);
      if (!type) report(path + '.type', '必须为 string、number、boolean 或 datetime');
      if (type && id(column.id)) columns.set(column.id, type);
      if (Object.hasOwn(column, 'unit') && (type !== 'number' || !label(column.unit, 40))) report(path + '.unit', '仅适用于数值列，须为 1 至 40 字符的非空单位');
      if (!Object.hasOwn(column, 'radarScale')) return;
      const scale = column.radarScale;
      const scalePath = path + '.radarScale';
      if (type !== 'number') report(scalePath, '仅适用于数值列');
      if (!objectShape(scale, scalePath, ['min', 'max', 'direction', 'source'])) return;
      if (!number(scale.min)) report(scalePath + '.min', '必须为有限数值，整数须在安全范围内');
      if (!number(scale.max) || (number(scale.min) && scale.max <= scale.min)) report(scalePath + '.max', '必须为大于 min 的有限数值，整数须在安全范围内');
      if (scale.direction !== 'higher' && scale.direction !== 'lower') report(scalePath + '.direction', '必须为 higher 或 lower');
      if (!label(scale.source, 240)) report(scalePath + '.source', '必须为 1 至 240 字符的非空量程依据');
    });
  }
  if (objectShape(value.provenance, 'provenance', ['source', 'scope', 'method'])) {
    for (const key of ['source', 'scope', 'method']) if (!label(value.provenance[key], 500)) report('provenance.' + key, '必须为 1 至 500 字符的非空说明');
  }
  if (!Array.isArray(value.rows) || value.rows.length > resultDatasetMaxRows) {
    report('rows', `必须为数组，最多 ${resultDatasetMaxRows} 行`);
  } else {
    const rowIds = new Set<string>();
    for (const [i, row] of value.rows.entries()) {
      const path = `rows[${i}]`;
      if (!objectShape(row, path, ['id', 'values'])) continue;
      // Old receipts could use the ASCII IDs "constructor" or "prototype".
      // Admit them only when decoding an already captured native receipt.
      if (typeof row.id !== 'string' || !row.id.trim() || !/^[^\p{Cc}]{1,64}$/u.test(row.id)
        || (reservedRowIds.has(row.id.trim()) && !(historicalReceipt && id(row.id)))) report(path + '.id', '必须为 1 至 64 字符的非空行 ID，不得含控制字符或使用保留名称');
      else if (rowIds.has(row.id)) report(path + '.id', '必须唯一');
      else rowIds.add(row.id);
      if (!record(row.values)) { report(path + '.values', '必须为列 ID 到单元格值的对象'); continue; }
      for (const [key, type] of columns) {
        if (!Object.hasOwn(row.values, key)) report(path + '.values.' + key, '缺少此列，请用 null 表示未知');
        else if (!resultDatasetCellValid(row.values[key], type)) report(path + '.values.' + key, cellRequirement[type]);
      }
      for (const key of Object.keys(row.values)) if (!columns.has(key)) report(path + '.values.' + key.slice(0, 64), '未在 columns 中声明');
    }
  }
  if (!errors.length && new TextEncoder().encode(JSON.stringify(value)).length > resultDatasetMaxBytes) report('$', 'JSON 超过 48 KiB');
  return errors.length ? { ok: false, errors } : { ok: true, dataset: value as unknown as ResultDatasetV1 };
}

export function validateResultDataset(value: unknown): DatasetValidation {
  return checkDataset(value, false);
}
export function resultDatasetValid(value: unknown): value is ResultDatasetV1 {
  return validateResultDataset(value).ok;
}

export function createResultDatasetRef(requestId: string, toolCallId: string): string {
  return `dataset:${requestId}:${encodeURIComponent(toolCallId)}`;
}
export function resultDatasetReceipt(value: unknown, scope: ResultDatasetScope = {}): ResultDatasetReceipt | undefined {
  if (!record(value) || !fields(value, ['resultRef', 'sessionId', 'requestId', 'toolCallId', 'dataset'])
    || !label(value.sessionId, 128) || !label(value.toolCallId, 256) || !label(value.resultRef, 500)
    || typeof value.requestId !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(value.requestId)
    || Object.entries(scope).some(([key, expected]) => value[key] !== expected)) return;
  try {
    if (value.resultRef !== createResultDatasetRef(value.requestId, value.toolCallId)) return;
    const result = checkDataset(value.dataset, true);
    if (result.ok) return { resultRef: value.resultRef, sessionId: value.sessionId, requestId: value.requestId, toolCallId: value.toolCallId, dataset: result.dataset };
  } catch { return; }
}
