import { resultDatasetFormat, resultDatasetMaxBytes, resultDatasetMaxColumns, resultDatasetMaxRows } from '../contracts/result-dataset.js';
import { resourceUiFence } from './resource-ui.js';

export const datasetUiCatalog = 'dataset-v1';

const datasetUiExampleLines = [
  '```' + resourceUiFence,
  JSON.stringify({ id: 'orders', catalog: datasetUiCatalog, resultRef: 'dataset:从工具结果复制' }),
  JSON.stringify({ op: 'add', path: '/root', value: 'overview' }),
  JSON.stringify({ op: 'add', path: '/elements/overview', value: { type: 'Stack', props: {}, children: ['table', 'chart'] } }),
  JSON.stringify({ op: 'add', path: '/elements/table', value: { type: 'ResultTable', props: {}, children: [] } }),
  JSON.stringify({ op: 'add', path: '/elements/chart', value: { type: 'ChartView', props: { kind: 'bar', x: 'team', y: ['orders'] }, children: [] } }),
  '```',
];

export const datasetUiSectionInstructions = [
  `【计算展示 catalog: "${datasetUiCatalog}"】用户要求用图表或表格展示文件或数据计算结果时，先通过 bash 执行实际计算；只要求展示时无需调用 file_output。`,
  `需要展示时，将结果作为命令的唯一 stdout 输出为 UTF-8 单行 JSON（无前置日志、说明或代码标记），format 写 "${resultDatasetFormat}"，上限 ${resultDatasetMaxBytes / 1024} KiB、${resultDatasetMaxColumns} 列、${resultDatasetMaxRows} 行；超限则先明确汇总范围后重算。数据集示例：`,
  JSON.stringify({
    format: resultDatasetFormat,
    columns: [{ id: 'team', label: '班组', type: 'string' }, { id: 'orders', label: '工单数', type: 'number', unit: '件' }],
    rows: [{ id: 'team-a', values: { team: '甲班', orders: 12 } }],
    provenance: { source: '工单明细 CSV', scope: '已识别班组的记录', method: '按班组计数' },
  }),
  '列类型支持 string、number、boolean、datetime（含时区 ISO 时间）；每行提供全部已声明列，缺失写 null，行列 ID 唯一，数值有限且整数在 JavaScript 安全整数范围内。',
  '拿到 bash 数据集回执后复制 resultRef 编排 Stack、ResultTable 和 ChartView（仅填已返回列 ID 与受控选项）：kind 支持 bar（类别对比，x 为文字/布尔，可选 horizontal）、pie（同一总体构成，x 为文字/布尔，单 y，可选 donut）、line（连续趋势，x 为数值/时间）、radar（多项指标，x 为文字/布尔，至少 3 个带 radarScale{min,max,direction,source} 的 y）、scatter（两变量分布，数值 x 与单 y）；y 至多 8 个互异数值列。需精确读数或只看表时保留 ResultTable；未获有效回执时如实说明限制或重算。示例（替换 resultRef）：',
  ...datasetUiExampleLines,
].join('\n');

export const datasetUiInstructions = [
  '仅在用户要求用图表或表格展示计算结果时，在正常 Markdown 回复中插入专用展示块；常规脚本保持普通命令输出。展示围栏从行首开始，每行是完整 JSON。',
  datasetUiSectionInstructions,
].join('\n');
