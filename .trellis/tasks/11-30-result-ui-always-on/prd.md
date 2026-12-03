# 移除 LAB_RESULT_UI_ENABLED 开关并优化结果展示系统提示词

## 背景与目标

R1.1–R1.4 聊天内流式结果展示（资源指标/柱图/详情与通用计算数据集/五类图表）已合并入 `main`，但灰度期引入的服务端环境变量 `LAB_RESULT_UI_ENABLED` 仍默认为 `false`，导致新部署实例与常规开发环境默认关闭该能力，同时系统提示词在关闭分支、正文口径与重复协议说明上存在遗留问题。

本任务目标：
1. 移除 `LAB_RESULT_UI_ENABLED` 开关，使聊天内结果展示能力对符合条件的前台请求默认常驻启用，并平滑忽略线上旧配置中可能残余的 `LAB_RESULT_UI_ENABLED` 环境变量。
2. 梳理并重构常驻化后的系统提示词：去重公共协议、明确触发边界以防过度触发、消除 `task_resource_query` 既有规则与展示块正文要求之间的口径冲突，并统一工具与提示词的准入判定。
3. 在 `.trellis/spec/frontend/chat-result-ui.md` 中更新默认启用契约，并补充轻量架构边界说明（记录 `result-dataset.v1` 绑定 `bash` stdout 的权衡与后续演进触发条件）。

## 范围

### 包含
- 服务端配置与 `.env.example` 清理，兼容旧 `LAB_RESULT_UI_ENABLED` 环境变量（告警忽略、不阻断启动）。
- `src/presentation/` 结果展示指令模块化整理与去重。
- `src/pi/lab.ts` 移除开关分支、统一前台准入判定并对齐资源查询正文提示口径。
- 单元测试、Pi 集成测试与桌面端 Playwright E2E 回归更新与补充。
- `.trellis/spec/frontend/chat-result-ui.md` 同步更新。

### 不包含
- 不新增独立于 `bash` 的通用数据集提交工具（先记录边界与触发条件，待后续真实模型验收或跨工具需求触发）。
- 不修改 `berserk-ui-v1`、`resource-v1`、`dataset-v1`、`result-dataset.v1` 既有线上数据格式和前端渲染契约。
- 不自动提交或推送远程分支。

## 验收标准

1. 默认配置（不设置任何额外环境变量）启动服务时，符合条件的前台请求自动获得结果展示指引与 `bash` 数据集捕获能力；子 Agent、后台任务、服务预处理、创作模式、隔离试用及缺少对应工具的专家仍不注入展示指引、不捕获数据集。
2. 环境变量中残留 `LAB_RESULT_UI_ENABLED=true` 或 `false` 时，`loadConfig` 正常启动并打印旧配置已忽略告警，不报错、不改变默认行为。
3. 同时具备标注与沙盒的前台请求中，`systemPrompt` 仅包含一次 `berserk-ui-v1` 公共协议与触发边界，分别按工具能力包含 `resource-v1` 与 `dataset-v1` 差异指引及完整可执行示例；仅具备其中一项时只注入对应段；`task_resource_query` 的正文规则与展示块避免复述规则不再矛盾。
4. `npm run typecheck`、`npm run lint`、`npm run build`、相关 Vitest 与 R1 三项桌面 Playwright E2E 全部通过。
5. `.trellis/spec/frontend/chat-result-ui.md` 准确反映常驻启用行为及 `bash` 通道架构边界与演进触发线。
