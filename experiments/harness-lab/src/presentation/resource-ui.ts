export const resourceUiFence = 'berserk-ui-v1';
export const resourceUiCatalog = 'resource-v1';
export const resourceUiComponents = {
  stack: 'Stack',
  metrics: 'ResourceMetrics',
  bar: 'ResourceBar',
  view: 'ResourceResultView',
} as const;

const resourceUiExampleLines = [
  '```' + resourceUiFence,
  JSON.stringify({ id: 'resources', catalog: resourceUiCatalog, resultRef: 'resource:从工具结果复制' }),
  JSON.stringify({ op: 'add', path: '/root', value: 'overview' }),
  JSON.stringify({ op: 'add', path: '/elements/overview', value: { type: resourceUiComponents.stack, props: {}, children: ['metrics', 'chart'] } }),
  JSON.stringify({ op: 'add', path: '/elements/metrics', value: { type: resourceUiComponents.metrics, props: {}, children: [] } }),
  JSON.stringify({ op: 'add', path: '/elements/chart', value: { type: resourceUiComponents.bar, props: {}, children: [] } }),
  '```',
];

export const resourceUiSectionInstructions = [
  `【资源展示 catalog: "${resourceUiCatalog}"】仅在本轮 task_resource_query 成功后使用 data.resultRef。`,
  'Stack 可按需组合 ResourceMetrics（记录数、条目数、实体总数）、ResourceBar（统计范围内按类别计数的柱状图，单位为项），以及至多一个折叠叶组件 ResourceResultView（props 仅写 {"section":"sources"} 看来源覆盖，或 {"section":"details"} 看分页名单、逐项依据与来源，children 写 []）。',
  '比较类别用柱状图，核对来源或名单用详情；候选名单可能含未计入统计的条目，请保留此区别。使用展示块时正文避免复述图表与明细中的数字、标题或范围。示例（替换 resultRef）：',
  ...resourceUiExampleLines,
].join('\n');

export const resourceUiInstructions = [
  '仅在用户要求图表或资源可视化时，在正常 Markdown 回复中插入专用展示块。先给出一句可独立阅读的结论，展示围栏从行首开始，围栏内每行是完整 JSON，展示块只编排已注册组件，严禁写入数值、样式、URL 或动作。',
  resourceUiSectionInstructions,
].join('\n');
