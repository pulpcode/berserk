import type { CapabilityToolOption } from '../contracts/capability-management.js';

type Tier = NonNullable<CapabilityToolOption['subagentTier']>;

function options(group: CapabilityToolOption['group'], subagentTier: Tier, entries: [string, string][], requiresFileEnvironment = false): CapabilityToolOption[] {
  return entries.map(([id, name]) => ({
    id, name, group, subagentTier, ...(requiresFileEnvironment ? { requiresFileEnvironment } : {}),
  }));
}

/** Configurable grants. The host registers only tools applicable to the execution role. */
export const capabilityTools: CapabilityToolOption[] = [
  ...options('read', 1, [
    ['source_list', '列出资料'], ['source_read', '读取资料'], ['instructions_read', '读取工作区指令'],
    ['skill_read', '读取技能'], ['read', '读取文件'], ['ls', '列出目录'], ['find', '查找文件'], ['grep', '搜索文件'],
  ]),
  // Single-level delegation is available only on the parent.
  ...options('read', 4, [['ask_user', '询问用户'], ['subagent', '专家委派']]),
  ...options('files', 3, [['write', '写入文件'], ['edit', '编辑文件'], ['bash', '运行脚本或命令'],
    ['subagent_artifact_save', '保存子专家候选产物']], true),
  ...options('files', 4, [['file_output', '交付文件'], ['subagent_artifact_promote', '晋升候选产物']], true),
  ...options('files', 4, [['instructions_update', '更新工作区指令']]),
  ...options('read', 2, [
    ['information_search', '查询信息'], ['information_read', '读取信息'], ['situation_query', '查询态势'],
    ['task_search', '查找任务'], ['task_read', '读取任务'], ['task_information_list', '任务信息列表'],
    ['task_information_read', '读取任务信息'], ['work_item_list', '工作列表'], ['work_item_read', '读取工作'],
    ['simulation_command_read', '读取指令'], ['annotation_list', '标注列表'], ['annotation_read', '读取标注'],
    ['task_resource_query', '查询任务资源'], ['spatial_analyze', '空间分析'],
  ]),
  ...options('business', 4, [
    ['work_item_action', '业务办理'], ['handoff_import_file', '导入交接文件'], ['simulation_command_send', '下达业务指令'],
    ['annotation_from_source', '从资料创建标注'], ['annotation_action', '标注操作'], ['annotation_from_analysis', '从分析创建标注'],
  ]),
];

/** Tools outside the reviewed catalog, including external tools, are restricted. */
export function subagentTier(id: string): Tier {
  return capabilityTools.find(tool => tool.id === id)?.subagentTier ?? 4;
}
