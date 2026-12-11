# 本地测试与真实探针验收指南

本指南汇总 Axon（`apps/axon/`）的常规自动化校验、容器执行验证与各类 `probe:*` 真实模型端到端验收命令。所有命令默认在 `apps/axon/` 目录下执行。

## 1. 常规自动化校验（离线、确定性）

```bash
npm run typecheck     # TypeScript 类型检查
npm run lint          # ESLint 与模块边界检查（scripts/check-boundaries.mjs）
npm test              # Vitest 单元与集成测试（使用确定性模型流，真实运行 Pi 会话与工具）
npm run test:e2e      # Playwright 桌面浏览器端到端回归（受控 API 响应）
npm run build         # Vite 前端构建与产物检查
```

- macOS 优先使用已安装的 Chrome；Linux 或无 Chrome 环境需先准备 Playwright Chromium（`npx playwright install chromium`）。
- 本软件面向桌面浏览器，不要求移动端专项回归。

## 2. 容器沙盒、扫描器与性能度量（不消耗模型额度）

| 命令 | 依赖条件 | 验证内容 |
| --- | --- | --- |
| `npm run probe:execution` | Linux Docker + 执行镜像 | 文件格式、容器只读/无网隔离、并发取消与残留清理 |
| `npm run probe:skills:scanner` | Linux Docker + 扫描镜像 | R3 技能包静态扫描器隔离运行与报告输出 |
| `npm run probe:skills:rollback` | 无 | R3 升级后配对旧版本与备份的回滚兼容性（合成模型流） |
| `npm run measure:skills:r3` | 无 | R3 技能包存储与元数据开销测量 |
| `npm run measure:skills:context` | 无 | 技能上下文准备耗时测量（原生 Pi + 替身模型） |

## 3. 真实模型与端到端探针（会调用真实模型并消耗额度）

所有真实探针均遵循以下隔离原则：
- 自动创建**独立临时数据目录**，不读取或修改用户的正式/开发数据目录，也不启动生产监听端口或重启线上服务；
- 依赖 `.env.local` 中的模型配置（部分早期探针通过 `LLM_API_KEY` 获取隔离运行凭证）；涉及文件工具与脚本的探针还需同机 Linux Docker 与已构建的执行镜像；
- 探针输出独立证据目录与调用记录，方便人工核对语义质量。

| 分类 | 命令 | 验证范围 |
| --- | --- | --- |
| 基础对话与工作区 | `npm run probe:live -- --case C02` | Pi 多轮对话与最小只读工具接入 |
| 基础对话与工作区 | `npm run probe:workspace` | 工作区迁移、真实 SSE 调用、重启恢复及页面指令保存冲突 |
| 上下文与子 Agent | `npm run probe:compaction` | 自动上下文压缩、连续压缩、原文保留、摘要中断与重启续聊 |
| 上下文与子 Agent | `npm run probe:subagent` | 角色选择、资料分析/检查、同轮委派、停止与刷新重载（支持 `-- --browser <证据目录> <父会话ID>` 查看页面展示） |
| 文件作业与人工确认 | `npm run probe:files` | 上传、容器脚本处理、固定下载副本、只读子 Agent 与重启 |
| 文件作业与人工确认 | `npm run probe:files-continuation` | 压缩后继续处理原文件、停止长命令及后续读取 |
| 文件作业与人工确认 | `npm run probe:hitl` | `ask_user` 提问、操作确认与命令策略门禁 |
| 席位协作与访问控制 | `npm run probe:handoff` | 双席位任务分派、签收修订、固定成果提交与退回/验收 |
| 席位协作与访问控制 | `npm run probe:references` | `@` 文件/专家与 `/` Skill 组合引用与历史复现 |
| 席位协作与访问控制 | `npm run probe:access` | 正式登录、任务上下文、席位隔离与重启续聊 |
| 后台处理与多源研判 | `npm run probe:background` | 外部上传接入、后台预处理、双席位投递、接手分析与交接闭环（`-- --feedback` 单独验证后台命令受阻反馈） |
| 后台处理与多源研判 | `npm run probe:context -- E1 E2` | 多源 HTTP 查询、任务关联与综合研判（省略参数运行全场景；`-- late-notice` 验证旧通知晚到；无需 Docker） |
| 后台处理与多源研判 | `npm run probe:recipients` | 四席位职责、补充投递建议与总体席审批 |
| 能力中心（R3/R3A/R4） | `npm run probe:skills:r3` | R3 组织技能包装载与真实模型/容器执行 |
| 能力中心（R3/R3A/R4） | `npm run probe:authoring:r3a` | 管理员私密对话原生创作专家与方法型技能草稿 |
| 能力中心（R3/R3A/R4） | `npm run probe:mcp:r4` | R4 远程 MCP 协议（`2026-07-28` / `2025-11-25`）真实受控连接 |
| 能力中心（R3/R3A/R4） | `npm run probe:connectors:r4 -- --output-dir /绝对路径/报告目录` | R4 连接器与模型调用完整闭环 |

地图与专项场景探针另见应用目录下的对应说明：
- [probe-desktop-map.README.md](../../apps/axon/scripts/probe-desktop-map.README.md)
- [probe-map-workflow.README.md](../../apps/axon/scripts/probe-map-workflow.README.md)
- [probe-source-annotations.README.md](../../apps/axon/scripts/probe-source-annotations.README.md)
