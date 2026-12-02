# 技术设计方案

## 1. 配置移除与平滑兼容（`src/server/config.ts`）

- 从 `LabConfig` 接口移除 `resultUiEnabled?: boolean`。
- 从 `loadConfig` 移除 `LAB_RESULT_UI_ENABLED` 合法性报错校验与 `resultUiEnabled` 字段返回。
- 沿用 `loadConfig` 既有 `legacy` 废弃配置告警机制：当 `env.LAB_RESULT_UI_ENABLED !== undefined` 时，输出一次中文 `console.warn`（提示该旧实验开关已忽略，聊天结果展示现已按当前会话工具能力默认启用），避免线上实例（如 `4316`）升级时因 `instance.env` 残余变量导致启动失败。
- 从 `experiments/harness-lab/.env.example` 移除过时的 `LAB_RESULT_UI_ENABLED` 示例与注释。

## 2. 准入判定统一（`src/pi/lab.ts`）

原实现中，`systemPrompt` 组装（`L1304-L1308`）与 `customTools` / `authorizeDataset` 注册（`L1411-L1438`）各自重复判断权限与 `active.expert.allowedTools`。本次改为在 `openSession` 中由同一组判定派生：

- `expertAllowsTool(name)`：统一检查 `!active.expert?.allowedTools || active.expert.allowedTools.includes(name)`。
- `foregroundResultUi`：`!role && !active.service && !authoring && !active.background && this.executionMode !== 'trial'`。
- `resourceToolsEligible`：`!role && !active.background && !authoring && Boolean(this.annotations && active.annotationActor)`。
- `resourceUiAvailable`：`foregroundResultUi && resourceToolsEligible && expertAllowsTool('task_resource_query')`。
- `datasetUiAvailable`：`foregroundResultUi && Boolean(active.sandbox) && expertAllowsTool('bash')`。

`writableFileTools` 的 `authorizeDataset` 直接受 `datasetUiAvailable` 控制（不再检查 `config.resultUiEnabled`）。历史投影（`messages` 快照与 `tool.completed` 事件）和前端 `ResultUiBlock` 本身已独立于开关，保持不变。

## 3. 系统提示词结构重构（`src/presentation/` & `src/pi/lab.ts`）

### 3.1 去重与分层
新增 `src/presentation/result-ui-instructions.ts` 导出 `buildResultUiInstructions({ resource, dataset })`：

1. **公共段（仅出现一次）**：
   - 明确触发边界：仅在用户要求图表、表格或可视化展示时插入 `berserk-ui-v1` 展示块；常规问答、纯文字汇报或普通文件脚本保持普通 Markdown 与普通命令输出，避免常驻后过度触发。
   - 公共围栏协议：行首开始、每行完整 JSON、块头包含唯一短 `id`、`catalog` 与本轮成功工具原样复制的 `resultRef`；先给出一句可独立阅读的结论，围栏后可补充说明与限制；仅编排已注册组件和受控选项，严禁将数值、样式、URL 或动作写入参数。
2. **`resource-v1` 专属段**（`resource === true` 时追加）：
   - 仅在 `task_resource_query` 成功后使用 `data.resultRef`；
   - `Stack` 组合 `ResourceMetrics`、`ResourceBar` 及至多一个折叠 `ResourceResultView`（`sources` / `details`）；
   - 使用展示块时正文避免复述图表与明细中的数字、标题或范围，保留候选名单与纳入统计条目的区别；
   - 保留原有 7 行完整可执行 `berserk-ui-v1` 示例围栏。
3. **`dataset-v1` 专属段**（`dataset === true` 时追加）：
   - 仅在用户要求图表或表格展示文件/数据计算结果时，通过 `bash` 将唯一 stdout 输出为 UTF-8 单行 `result-dataset.v1` JSON（≤ 48 KiB、32 列、1000 行，无前置日志或代码标记；只看展示无需调用 `file_output`）；
   - 保留 1 行 JSON 数据集示例与列类型、缺失值、安全整数约束；
   - 拿到 `resultRef` 后编排 `Stack`、`ResultTable` 与五类 `ChartView`（`bar` / `pie` / `line` / `radar` / `scatter`）的字段及量程约束；
   - 保留原有 7 行完整可执行 `berserk-ui-v1` 示例围栏。

`resource-ui.ts` 和 `dataset-ui.ts` 仍保留原有导出名（`resourceUiInstructions`、`datasetUiInstructions` 等）及末尾 7 行可执行围栏格式，确保现有测试与调用方兼容。

### 3.2 对齐 `lab.ts` 既有资源正文规则
将 `lab.ts` 中原有：
> 工具成功后仍须答全名单、数量、状态及限制，不能把相关说成已分配或把未知说成零。

调整为：
> 工具成功后不得把相关说成已分配或把未知说成零；未用展示块时正文须答全名单、数量、状态及限制，使用展示块时正文给结论、口径与限制，不重复图表与明细中的数字。

两条指令不再冲突，同时完整保留核心业务语义约束。

## 4. 规范文档与轻量 ADR（`.trellis/spec/frontend/chat-result-ui.md`）

- 更新开关描述为默认按前台工具能力启用，历史回放始终独立可用。
- 新增架构边界说明：明确 `result-dataset.v1` 当前复用 `bash` stdout 是为了复用容器计算、审批与 Pi 原生回执；后续满足「跨工具/非文件/无沙盒出图需求」或「真实模型频繁因 stdout 污染失败」任一触发条件时，再另行设计解耦的数据集提交通道。

## 5. 兼容性与回滚

- 无数据库或会话历史格式变更，旧历史中的 `resource-v1` / `dataset-v1` 围栏及回执完全兼容。
- 回滚只需还原本次提交，无迁移数据清理成本。
