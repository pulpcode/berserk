# Axon 模块边界调整方案

状态：已审阅，分轮实施。本文描述 Axon 的目标目录与模块边界。

## 架构决策

保留一个仓库和一个 Axon 主应用。前端集中在 `src/web/`，后端保留 `src/server/` 和按职责划分的服务目录，通过 HTTP 和共享契约交互。应用入口显式组装业务。沿用现有目录，在功能边界稳定后再移动文件。

Pi 继续作为 npm 运行时依赖。复用其会话、工具接口、历史、压缩与模型能力。Axon 的权限、人工确认和业务规则由 Axon 管理。当前按具体调用拆分职责，待第二种内核有实际接入需求时再提炼接口。

## 模块归属

下表的当前源码路径相对于 `apps/axon/src/`。

| 模块 | 当前主要位置 | 调整方向 |
|---|---|---|
| 前端与 HTTP | `web/`、`server/`、`contracts/` | 前端按功能收拢页面、状态和样式；HTTP 层集中注册业务路由；共享契约按语义明确归属 |
| Agent 与模型 | `pi/`、`server/model-*.ts`、`background/model-permits.ts` | Pi 接入负责会话执行，Axon 负责模型配置与运行策略；会话编排通过 SessionService 调用业务工具装配、结果授权和投影 |
| 身份与作业基础 | `access/`、`workspaces/`、`files/`、`execution/` | 负责账号、席位、授权、工作区、文件式 Memory 和沙盒 |
| 后台、交互与展示 | `background/`、`pi/interactions.ts`、`presentation/` | 提供执行、取消、状态和重跑，以及人工交互和通用结果展示 |
| 任务与交付 | `collaboration/`、`workbench/`、任务相关路由和工具 | 分清任务协作、任务信息与证据、成果交付与审核 |
| 能力与外部工具 | `capabilities/`、`skills/`、`authoring/`、`connectors/`、`commands/` | 分别承载专家与 Skill、连接器与 MCP、命令管理 |
| 特情、态势与地图 | `context/`、`annotations/`、`spatial/` 和对应页面、工具、路由 | 特情来报独立归属；态势查询、业务资源、地图与标绘按各自职责接入 |
| 研判与导调 | `background/`、`scenario/` 和对应路由 | 具体作业声明所需证据，场景导调显式使用模拟控制接口 |


## 整理后的源码目录

以下是目标布局。树中列出关键归位点，小模块可以保持平铺。图中列出源码的目标归属。

```text
apps/axon/
  src/
    web/
      main.tsx                  # React 启动入口
      app/                      # 应用壳、导航和功能挂载
      chat/                     # 聊天、消息流、输入和引用
      model-settings/           # 模型设置页面、状态和样式
      tasks/                    # 任务、工作台、协作和交付界面
      capabilities/             # 能力中心、专家和 Skill
      connectors/               # 连接器管理
      commands/                 # 命令管理
      information/              # 特情、任务信息与研判界面
      situation/                # 态势界面和地图交互
      annotations/              # 标绘编辑
      map-symbols/              # 地图图符
      scenarios/                # 场景与导调界面
      result-ui/                # 通用结果渲染
      api.ts                    # 浏览器 HTTP 与流式请求
    server/
      main.ts                   # 服务启动
      app.ts                    # 服务与功能路由装配
      auth.ts                   # 请求认证
      *-routes.ts               # 按功能组织 HTTP 路由
      model-*.ts                # 模型发现与配置接口
    contracts/                  # 跨层消息、事件、业务数据协议
    session/
      session-service.ts        # Axon 会话编排
    pi/
      runtime.ts                # Pi 会话、历史、压缩与事件适配
                                # Pi 工具接入也在 pi/
    access/                     # 身份、席位、权限
    workspaces/                 # 工作区与文件式 Memory
    files/                      # 文件服务
    execution/                  # 沙盒与执行策略
    resources/                  # 工作区资源与 Skill 元数据
    collaboration/              # 任务流转与成果交付
    workbench/                  # 工作台汇总
    capabilities/               # 能力及专家管理
    authoring/                  # 能力编制与导出
    skills/                     # Skill 生命周期和包处理
    connectors/                 # 外部连接器与凭据
    commands/                   # 命令管理
    context/
      intel/                    # 特情来源适配、查询与数据转换
      situation/                # 态势来源适配、查询与业务资源
                                # 通用 HTTP、来源配置仍放 context/
    annotations/                # 标绘服务、存储与校验
    spatial/                    # 几何和空间计算
    background/
      jobs/                     # 执行、状态、取消和重跑
      incident-reports/         # 特情触发、初析与投递
      assessments/              # 持续研判、任务发现与证据
    scenario/                   # 场景与导调的后端业务
    presentation/               # 通用结果展示协议支撑
    tools/                      # 现有资料来源定义
  scripts/
    mock-context/               # 共用一个模拟进程，服务特情与态势 API
  fixtures/
  tests/
  execution-image/
```

## 设计边界

Axon 的会话编排由 `SessionService` 负责，Pi SDK 的运行时适配集中在 `pi/runtime.ts`。

## 模拟系统

模拟器继续放在 `scripts/mock-context/`，通过现有命令单独启动。特情与态势保留各自的 API 和数据逻辑，共享场景时钟、推进、重置和联合数据。当前沿用一个进程和现有工程归属。出现第二个复用方或独立发布需求时，再评估工程拆分。

Axon 通过现有 HTTP 接口和通知接入两类来源，负责查询、引用、权限、工具和研判。调整优先发生在 Axon 接入侧。支线可以用同一个模拟进程测试特情，并逐项确认特情初析和保留的 Skill 是否需要态势工具或证据。

## 裁剪版与完整版

裁剪边界在 Axon 的服务装配层。裁剪版不创建标绘服务，不挂载地图与态势页面、HTTP 路由、业务工具或输入引用。允许共享库保留未使用的标绘表。用独立空库、只配置特情来源，验证启动、聊天、文件、保留的 Skill、特情来报和重启后的会话恢复。模拟器仍是单独启动的 HTTP 进程。

完整版迁移结果授权时保留历史投影的现有校验。用有权和撤权后的同一条历史工具结果验证结构化结果及其工具正文的可见性。

### 启动仅含特情的版本

沿用主应用的登录、账号开通和启动命令。为本版初始化独立的 `LAB_DATA_DIR`，用 `AXON_EDITION=intel-only` 选择装配。默认值为 `full`。在 `apps/axon/` 下，来源配置使用 [特情查询示例](../../apps/axon/fixtures/intel-only/context.example.json)，后台使用 [特情入站示例](../../apps/axon/fixtures/intel-only/background.example.json)。分别将两个文件的绝对路径设为 `LAB_CONTEXT_CONFIG`、`LAB_BACKGROUND_CONFIG`。

模拟器通过 `npm run mock:context` 单独启动。查询凭证 `MOCK_CONTEXT_API_TOKEN` 由两端共用，入站使用独立的 `MOCK_INTEL_SOURCE_TOKEN`。在上述环境中执行 `npm start`。沿用现有规则管理入口配置来报处理及接收席位；执行模型按实例正常配置。前端与完整版共用构建产物，桌面入口根据当前实例装配。

## 路径迁移与部署

源码及构建入口迁到 `apps/axon/`。发布包在旧位置保留相对符号链接 `experiments/harness-lab -> ../apps/axon`。现有 systemd unit 沿用原工作目录，回滚继续切换 current 发布链接。通过已安装 beta.3 的测试实例验证成功升级，并在一次健康检查失败后验证原版本恢复服务。
