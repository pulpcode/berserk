# 实施计划

各轮独立审阅。后续轮次以前一轮验收通过为前提。

| 轮次 | 交付 | 验收 |
|---|---|---|
| 第一轮：收拢入口 | 保持 `experiments/harness-lab/` 和 `PiLab` 入口。以标绘收拢 Web 挂载、HTTP 注册、工具装配和结果处理，核对 Skill、特情和后台证据依赖。 | 完整版能创建标绘、从对话引用并重开本版会话。可定位所有标绘入口，并明确特情初析所需证据。 |
| 第二轮：落实模块边界 | 保持应用路径和 `lab.ts` 入口。迁出 `PiLab` 的业务工具装配与结果授权，划清通用作业、特情初析和持续研判，整理涉及的前端文件。 | 用独立测试数据验证裁剪版。地图与态势的页面、路由、工具和输入引用已排除。聊天、文件、Skill 和保留的特情来报可用。从空库仅配置特情来源，不创建标绘服务，重启后可重开裁剪版会话。完整版验证历史工具结果在撤权后的结构化字段和工具正文均受现有授权约束。 |
| 第三轮：正式命名与路径迁移 | 将 `experiments/harness-lab/` 移至 `apps/axon/`。将 Axon 的会话编排归入 `src/session/session-service.ts` 的 `SessionService`，Pi SDK 适配归入 `src/pi/runtime.ts`。迁移调用点后移除 `lab.ts` 和 `PiLab`。相应调整部署、脚本、文档和测试路径。 | 在新路径验证开发启动、生产构建、HTTP 与静态资源、模拟器启动和部署入口。复跑前两轮验收，发布包保留旧位置到新应用的相对链接，核对 systemd unit，分别验证 beta.3 升级成功及健康检查失败回滚。 |

## 代码归位清单

- 将 `web/main.tsx` 内的地图查询和交互移到 `web/situation/`，标绘入口留在 `web/annotations/`，应用壳负责挂载。模型设置相关页面、表单、Hook 和样式逐步收进 `web/model-settings/`。
- 沿用 `server/annotation-routes.ts` 等路由文件，在 `server/app.ts` 明确注册。业务工具继续通过 `pi/` 接入会话；工具规则、引用解析和结果授权按职责归入对应业务目录。
- 将 `context/` 中的特情、态势查询按来源整理。优先把 `context/task-resources.ts` 这类明确归属态势的代码收进 `context/situation/`。共用的 HTTP 客户端、配置和查询校验按实际复用范围留在 `context/`。
- 先划清 `background/` 的执行器、作业状态与业务流程再移动。特情初析归 `incident-reports/`，需要态势证据的持续研判归 `assessments/`。对于同时被多类作业使用的文件，按具体调用确定归属。

[目标目录设计](../../../docs/development/module-boundaries-proposal.md)

## 第一轮依赖核对

- HTTP 注册点在 `server/app.ts`，仅在存在标绘服务时调用 `server/annotation-routes.ts`。服务创建仍在 `pi/lab.ts`，账号与后台存储仍会校验共享 schema 中已有的标绘表。第二轮需用有身份及后台服务的空库实例验证裁剪。
- 完整版的 `fixtures/background-context.example.json` 和 `fixtures/scenario-demo/background.example.json` 都给来报处理配置了 `situation_query`，二者的处理配置均未指定 Skill。裁剪验收需单列仅含特情来源的配置；不宜用上述多源样例直接证明独立运行。地图标绘与空间分析 Skill 需排除，保留的 Skill 通过真实加载入口逐项检查。
- 开启 `requireTaskAssessment` 时，`background/task-assessment-evidence.ts` 验证同一轮的任务搜索、已观察的任务版本、记录回执和最终回复。校验本身没有强制态势查询。特情内容所需证据与任务关联回执分别验收。
- 完整版原生标绘与会话恢复可复用 `tests/pi/annotation-source-history.test.ts`。历史授权可复用 `tests/pi/task-resource.test.ts` 的撤权用例，它同时检查结构化结果和工具正文。发布兼容链接仅在第三轮随路径迁移实施。

## 第二轮实施与验收

- 第一轮复审通过。核对了全局/任务地图路由的协作条件、工具装配条件和回放时校验回执的行为。
- 启用参数为 `AXON_EDITION=intel-only`。正式启动和测试都使用仅配置 intel 的示例。前台工具装配、地图结果授权分别归入 `pi/map-tools.ts` 与 `pi/map-history.ts`；后台执行契约、逐条来报证据和持续研判的任务发现分别归入 `background/jobs/`、`background/incident-reports/`、`background/assessments/`。
- 实际进程验收使用临时数据根和业务账号，独立启动模拟器与 `npm start`。两次启动均通过正式登录、对独立模拟器的报告查询和通知入站。重启后重复通知返回同一 eventId。两次访问态势 API 及页面均为 404。
- `tests/context-background.test.ts` 从空库加载两份配置，使用确定性模型运行原生 Pi 工具循环。覆盖来报读取和投递、聊天、上传、两个保留 Skill 的正文读取、拒绝地图输入，以及重启恢复会话、文件和收件箱。用例断言模拟器收到的每个业务查询均指向 intel。

## 第三轮实施与验收

- 应用和独立模拟器迁至 `apps/axon/`；HTTP 主入口通过 `src/session/session-service.ts` 的 `SessionService.create` 组装会话。Pi SDK 会话创建、资源加载、历史文件处理和助手消息事件转换归入 `src/pi/runtime.ts`。会话编排继续通过 Pi 的公开 API 访问同一份历史。构建脚本继续检查 SDK 依赖边界。
- 在新目录验证 `npm run dev` 的 Vite 页面、源码模块和 API 代理；生产构建后用 `npm start` 从 HTTP 读取登录页及其引用的静态资源。独立运行 `npm run mock:context`，两次正式启动均可查询特情，重启后重发通知返回同一回执。
- Vitest 全量 2311 项通过、5 项跳过。4 项桌面 Playwright 通过，覆盖完整版标绘、引用、历史重开，以及仅特情版浏览和聊天。类型检查、依赖边界、Lint 和生产构建通过；Lint 有两条既有 Hook 警告，构建提示部分前端分块较大。
- 隔离部署演练先安装 `axon-v0.1.0-beta.3`，再用包含新会话入口的候选 Git 归档运行部署脚本。候选健康检查故障触发回切，旧服务恢复 HTTP。再次升级后，systemd unit 内容与旧版逐字一致；健康、登录席位和静态资源检查通过。旧工作目录仅作为发布包中的相对链接保留。
- 演练在 macOS 上执行，使用真实归档、npm 安装与构建、Node 进程、SQLite 和 HTTP；systemd 调度与 GNU 文件工具由隔离适配器模拟。未在 Linux systemd 或生产实例上部署。

### Linux systemd 补充验收

在项目线上 Linux 主机新建临时实例，使用独立回环端口、模拟器、合成账号与数据。先以 beta.3 部署脚本安装并启动旧目录版本。随后用候选脚本部署仅在健康接口返回失败的测试提交；journal 确认请求到达该候选进程，脚本回切到原 current，systemd 恢复旧目录下的进程，HTTP 健康检查通过。部署正常候选后，已安装 unit 的 SHA-256 与旧版一致，进程实际工作目录为新发布的 apps/axon，健康、登录席位和静态首页检查通过。

线上根分区空间有限，测试发布和数据放在临时内存目录，复用版本与锁文件核对过的依赖及本地生产构建产物。实际执行 Git 归档、预设初始化、Linux 文件操作、systemd 启停及 HTTP 检查；本次跳过在线 npm 安装、编译和容器沙盒。测试结束后已停用并移除临时 unit，停止模拟器并清理目录，主线 4316 服务的 PID 与激活时间保持一致。
