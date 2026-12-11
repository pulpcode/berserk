import { resultDatasetFormat, resultDatasetMaxBytes } from '../contracts/result-dataset.js';

export function buildResultUiInstructions(options: { resource: boolean; dataset: boolean }): string {
  const sections = [
    '用户需要图表、表格或可视化比较时可调用 ui_render，先给根节点和布局，再按阅读顺序给组件。普通问答、明确要求纯文字或只查看文件时直接回答。',
    '聊天正文给数、明确的演示或有依据的估算可内联并标明来源。附件实算必须引用 bash 数据集回执；read 只用于核对原文件，拿不到回执时应说明限制。缺失值保留未知。展示后正文补充独立结论、统计口径与限制。',
  ];
  if (options.resource) sections.push('任务实际资源用 task_resource_query 的获准 resultRef 展示指标、柱图或明细。纯文字核对须答全名单、数量、状态与限制。');
  if (options.dataset) sections.push(`文件计算以 bash 实算。需要查看原文件时单独调用；汇总数量列时累加原值。提交数据集的命令只向 stdout 输出一个 ${resultDatasetFormat} JSON（最多 ${resultDatasetMaxBytes / 1024} KiB），拿到 resultRef 后给图表和表格共用。列 id 用短 ASCII；示例 {"format":"result-dataset.v1","columns":[{"id":"team","label":"班组","type":"string"},{"id":"orders","label":"工单数","type":"number","unit":"件"}],"rows":[{"id":"甲班","values":{"team":"甲班","orders":12}}],"provenance":{"source":"工单.csv","scope":"本次文件","method":"按班组求和"}}。雷达的每个数值列需要 radarScale 的 min、max、direction 和 source。普通脚本保留文本输出。`);
  return sections.join('\n');
}
