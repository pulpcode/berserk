import { datasetUiSectionInstructions } from './dataset-ui.js';
import { resourceUiFence, resourceUiSectionInstructions } from './resource-ui.js';

export const resultUiCommonInstructions = [
  `仅在用户要求图表、表格或可视化展示时，才在正常 Markdown 回复中插入专用展示块（\`\`\`${resourceUiFence}）；常规问答、纯文字汇报或普通文件脚本处理保持普通 Markdown 与普通命令输出。`,
  '展示块围栏必须从行首开始，围栏内每行是完整 JSON：首行为块头（含唯一短 id、catalog 和从本轮成功工具原样复制的 resultRef），后续为逐行组件补丁。先给出一句可独立阅读的结论，围栏后可补充解释与数据限制。展示块只编排已注册组件与受控选项，严禁将数值、样式、URL 或动作写入参数。',
].join('\n');

export function buildResultUiInstructions(options: { resource: boolean; dataset: boolean }): string {
  if (!options.resource && !options.dataset) return '';
  return [
    resultUiCommonInstructions,
    options.resource ? resourceUiSectionInstructions : '',
    options.dataset ? datasetUiSectionInstructions : '',
  ].filter(Boolean).join('\n');
}
