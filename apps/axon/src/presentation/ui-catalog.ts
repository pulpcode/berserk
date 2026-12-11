import { Type, type Static, type TSchema } from 'typebox';
import { Check, Errors } from 'typebox/value';
import { chartKinds, datasetChartConfig, prepareDatasetChart } from '../contracts/dataset-chart.js';
import { inlineSourceKinds, type UiRenderArtifact, type UiRenderEvidence, type UiRenderLeaf } from '../contracts/ui-render.js';
import {
  inlineScatterSchema, inlineSeriesSchema, inlineTableSchema, invalid, scatterData, seriesData, shortText, strict,
  tableData, titleProp, UiRenderInputError,
} from './ui-inline-data.js';

const id = shortText(40);
const children = Type.Array(id, { maxItems: 8, uniqueItems: true });
const resultRef = shortText(500);
const columnId = Type.String({ pattern: '^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$' });
const empty = Type.Object({}, strict);
const resource = Type.Object({ resultRef }, strict);
const detail = Type.Object({ resultRef, section: Type.Enum(['sources', 'details']) }, strict);
const refTable = Type.Object({ resultRef, title: titleProp }, strict);
const refChart = Type.Object({
  resultRef, title: titleProp, kind: Type.Enum(chartKinds), x: columnId,
  y: Type.Array(columnId, { minItems: 1, maxItems: 8, uniqueItems: true }),
  horizontal: Type.Optional(Type.Boolean()), donut: Type.Optional(Type.Boolean()),
}, strict);

const catalog = {
  Stack: [empty], ResourceMetrics: [resource], ResourceBar: [resource], ResourceResultView: [detail],
  ResultTable: [refTable, inlineTableSchema], ChartView: [refChart, inlineSeriesSchema, inlineScatterSchema],
};
const componentTypes = Object.keys(catalog) as Array<keyof typeof catalog>;
const component = Type.Object({
  id, type: Type.Enum(componentTypes, { type: 'string' }), props: Type.Optional(Type.Object({}, { additionalProperties: true })),
  children: Type.Optional(children),
}, strict);
const cardFields = {
  title: titleProp,
  root: Type.String({ minLength: 1, maxLength: 40, pattern: '\\S', description: '根组件 id；先写 root 和布局，再按阅读顺序写 components。' }),
};
const bounds = { minItems: 1, maxItems: 16 };
export const uiRenderSchema = Type.Object({ ...cardFields, components: Type.Array(component, bounds) }, strict);
const envelopeSchema = Type.Object({ ...cardFields, components: Type.Array(Type.Unknown(), bounds) }, strict);

type InputNode = Static<typeof component>;
export type UiRenderValidation = { ok: true; artifact: UiRenderArtifact } | { ok: false; errors: string[] };

type Signature = {
  const?: string; enum?: string[]; anyOf?: Signature[]; items?: Signature; type?: string;
  properties?: Record<string, Signature>; required?: string[];
};
/** Display the same field names, alternatives and nesting that are used during validation. */
function signature(schema: Signature): string {
  if (schema.enum) return schema.enum.join('|');
  if (schema.const !== undefined) return schema.const;
  if (schema.anyOf) return schema.anyOf.map(signature).join('|');
  if (schema.items) return '[' + signature(schema.items) + ']';
  if (schema.properties) return '{' + Object.entries(schema.properties).map(([key, value]) =>
    key + (schema.required?.includes(key) ? ':' : '?:') + signature(value)).join(',') + '}';
  return schema.type ?? 'value';
}

export const uiRenderDescription = [
  '在聊天中展示图表、表格或资源明细。先写 root，再写 components，单个组件可直接作根。组合时第一个组件写成 {"id":"card","type":"Stack","children":["chart","table"]}，后续依次给出对应组件的 id、type、props。',
  '业务/文件计算结果复制对应工具的 resultRef。同一个组件只选一个数据来源。缺数写 null；内联数据按真实来源标为 user_provided、demo、estimate 或 context_summary。',
  '图表引用模式的 x、y 使用回执列 ID。雷达图引用至少三个有量程的数值列；内联雷达的 labels 为维度、series 为对象。饼图为单个可相加系列。字段错误按回执修正后重试。',
  ...Object.entries(catalog).map(([name, shapes]) => name + ' props ' + shapes.map(shape => signature(shape as Signature)).join(' 或 ')),
  '内联柱图示例 {"root":"orders","components":[{"id":"orders","type":"ChartView","props":{"kind":"bar","labels":["甲班","乙班"],"series":[{"name":"工单","values":[12,8],"unit":"件"}],"provenance":{"sourceKind":"user_provided","source":"用户提供"}}}]}',
].join('\n');

function decode<T extends TSchema>(schema: T, value: unknown, field: string): Static<T> {
  if (Check(schema, value)) return value;
  const errors = Errors(schema, value).slice(0, 8).flatMap(error => {
    const path = field + error.instancePath.split('/').slice(1).map(key =>
      /^\d+$/.test(key) ? '[' + key + ']' : '.' + key.replace(/~1/g, '/').replace(/~0/g, '~')).join('');
    if (error.keyword === 'required') return error.params.requiredProperties.map(key => key === 'sourceKind'
      ? `${path}.${key}：请选择数据来源 ${inlineSourceKinds.join(' / ')}。` : `${path}.${key}：请填写此字段。`);
    if (error.keyword === 'enum') return [`${path}：请使用 ${error.params.allowedValues.join(' / ')} 中的一项。`];
    if (error.keyword === 'additionalProperties') return error.params.additionalProperties.map(key => `${path}.${key}：当前组件不接受此字段。`);
    return [`${path}：${error.message}`];
  });
  throw new UiRenderInputError(errors);
}

/** Pi validates a converted clone. Check the original shape before it can drop or coerce a field in the signed call. */
export function prepareUiRenderArguments(input: unknown) {
  return decode(uiRenderSchema, input, 'ui_render');
}

function leaf(node: InputNode, path: string, evidence: UiRenderEvidence): UiRenderLeaf {
  const props = (node.props ?? {}) as Record<string, unknown>;
  const field = path + '.props';
  if (node.children?.length) invalid(path + '.children', '只有 Stack 可以包含子组件。');
  if (node.type === 'ResourceMetrics' || node.type === 'ResourceBar' || node.type === 'ResourceResultView') {
    const authorized = (ref: string) => {
      if (!evidence.resource(ref)) invalid(field + '.resultRef', '请使用当前会话获准的任务资源查询回执。');
      return ref;
    };
    if (node.type === 'ResourceResultView') {
      const { resultRef, section } = decode(detail, props, field);
      return { id: node.id, type: node.type, resultRef: authorized(resultRef), section };
    }
    return { id: node.id, type: node.type, resultRef: authorized(decode(resource, props, field).resultRef) };
  }
  const titled = typeof props.title === 'string' ? { title: props.title } : {};
  if (Object.hasOwn(props, 'resultRef')) {
    if (['columns', 'rows', 'series', 'labels', 'points', 'provenance'].some(key => Object.hasOwn(props, key))) {
      invalid(field, '不能同时指定 resultRef 和内联数据；请二选一。');
    }
    if (node.type === 'ResultTable') {
      const { resultRef } = decode(refTable, props, field);
      if (!evidence.dataset(resultRef)) invalid(field + '.resultRef', '请使用本轮成功的 bash 数据集回执。');
      return { id: node.id, type: node.type, data: { resultRef }, ...titled };
    }
    const { resultRef, kind, x, y, horizontal, donut } = decode(refChart, props, field);
    const dataset = evidence.dataset(resultRef);
    if (!dataset) invalid(field + '.resultRef', '请使用本轮成功的 bash 数据集回执。');
    const config = datasetChartConfig({ kind, x, y, horizontal, donut });
    if (!config) {
      if (y.includes(x)) invalid(field + '.y', '请使用与 x 不同的数值列。');
      if (horizontal !== undefined && kind !== 'bar') invalid(field + '.horizontal', '横向选项只适用于柱图。');
      if (donut !== undefined && kind !== 'pie') invalid(field + '.donut', '环形选项只适用于饼图。');
      invalid(field, '请按图表规格填写坐标轴与样式字段。');
    }
    const ids = new Set(dataset.columns.map(column => column.id));
    if (!ids.has(config.x)) invalid(field + '.x', '请填写回执中的横轴列 ID。');
    const missing = config.y.findIndex(key => !ids.has(key));
    if (missing >= 0) invalid(field + '.y[' + missing + ']', '请填写回执中的数值列 ID。');
    prepareDatasetChart(dataset, config, (key, message) => invalid(field + '.' + (key === 'rows' ? 'resultRef' : key), message));
    return { id: node.id, type: 'ChartView', data: { resultRef }, config, ...titled };
  }
  if (node.type === 'ResultTable') {
    return { id: node.id, type: node.type, data: tableData(decode(inlineTableSchema, props, field), field), ...titled };
  }
  const view = props.kind === 'scatter' ? scatterData(decode(inlineScatterSchema, props, field), field)
    : seriesData(decode(inlineSeriesSchema, props, field), field);
  prepareDatasetChart(view.data.dataset, view.config, (key, message) => {
    const sourceField = view.config.kind === 'scatter' ? 'points' : key === 'x' ? 'labels' : 'series';
    return invalid(field + '.' + sourceField, message);
  });
  return { id: node.id, type: 'ChartView', ...view, ...titled };
}

function collect(error: unknown, errors: string[]) {
  if (!(error instanceof UiRenderInputError)) throw error;
  errors.push(...error.problems);
}

const sourceNameBoundary = /[\s`'"“”‘’《》「」『』【】（）()[\]：:，,；;、。！？!?]/u;
function namesFile(source: string, reference: string) {
  const name = reference.normalize('NFC');
  if (!name) return false;
  for (let at = source.indexOf(name); at >= 0; at = source.indexOf(name, at + 1)) {
    const end = at + name.length;
    if ((at === 0 || sourceNameBoundary.test(source[at - 1])) &&
        (end === source.length || sourceNameBoundary.test(source[end]))) return true;
  }
  return false;
}

function checkInlineSource(component: UiRenderLeaf, path: string, evidence: UiRenderEvidence) {
  if (!evidence.attachments?.length || !('data' in component) || !('dataset' in component.data)) return;
  if (component.data.sourceKind === 'demo' || component.data.sourceKind === 'estimate') return;
  const source = component.data.dataset.provenance.source.normalize('NFC').trim();
  const attachment = evidence.attachments.find(file => [file.name, file.path, '/workspace/' + file.path].some(reference => namesFile(source, reference)));
  if (attachment) invalid(path + '.props.provenance.source', `「${attachment.name}」是本轮附件。请用 bash 实际计算并将回执的 resultRef 交给图表和表格；如果无法取得回执，请在正文说明限制。`);
}

/** Preview inputs contain only lexically closed nodes. Absent siblings wait; final validation checks the entire tree. */
export function validateUiRender(input: unknown, evidence: UiRenderEvidence, preview = false): UiRenderValidation {
  const errors: string[] = [];
  try {
    const raw = decode(envelopeSchema, input, 'ui_render');
    const nodes = new Map<string, { node: InputNode; path: string }>();
    for (const [i, item] of raw.components.entries()) {
      const path = `components[${i}]`;
      let node: InputNode;
      try { node = decode(component, item, path); }
      catch (error) { collect(error, errors); continue; }
      if (nodes.has(node.id)) invalid(path + '.id', '组件 ID 重复，请使用唯一标识。');
      nodes.set(node.id, { node, path });
    }
    const visited = new Set<string>();
    const components: UiRenderLeaf[] = [];
    const visit = (key: string, from: string) => {
      const entry = nodes.get(key);
      if (!entry) {
        if (!preview) errors.push(`${from}：找不到组件 ${key}。`);
        return;
      }
      if (visited.has(key)) invalid(from, '组件树存在循环或重复引用；每个组件只能出现一次。');
      visited.add(key);
      const { node, path } = entry;
      if (node.type === 'Stack') {
        try {
          decode(empty, node.props ?? {}, path + '.props');
          if (!node.children?.length) invalid(path + '.children', 'Stack 需要至少一个子组件。');
        } catch (error) { collect(error, errors); return; }
        node.children.forEach((child, i) => visit(child, `${path}.children[${i}]`));
      } else {
        try {
          const component = leaf(node, path, evidence);
          checkInlineSource(component, path, evidence);
          components.push(component);
        }
        catch (error) { collect(error, errors); }
      }
    };
    visit(raw.root, 'root');
    if (!preview && visited.size !== nodes.size) errors.push('components：所有组件都应能从 root 访问，请检查 children。');
    if (components.filter(node => node.type === 'ResourceResultView').length > 1) invalid('components', '每张卡至多包含一个资源明细组件。');
    if ((!preview && errors.length) || !components.length) {
      return { ok: false, errors: errors.length ? errors.slice(0, 16) : ['root：还没有可展示的组件。'] };
    }
    return { ok: true, artifact: { schemaVersion: 1, root: raw.root, ...(raw.title && { title: raw.title }), components } };
  } catch (error) {
    collect(error, errors);
    return { ok: false, errors: errors.slice(0, 16) };
  }
}
