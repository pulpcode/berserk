# Axon

面向消防救援等垂直场景的桌面端 Agent 作业与协同平台。以多轮对话为主要交互入口，基于统一 Harness（Tool、工作区指令文件、Skill、Subagent、上下文管理与压缩）连接多源信息与业务流程，支撑信息初析、任务分派、综合研判、成果交接与能力管理。

当前主线版本标识与发布记录见 [release/product.json](release/product.json) 与 [CHANGELOG.md](CHANGELOG.md)。

## 核心能力

- **多轮对话与工作区隔离**：按「任务 × 席位」隔离工作区文件与指令文件（`AGENTS.md`），支持独立会话、流式回复、断线重连恢复、原生上下文自动压缩及 `@` 文件/专家、`/` Skill 引用。
- **文件作业、执行沙盒与人工确认（HITL）**：支持普通文件上传/预览/下载、固定交付副本、无网络 Linux Docker 容器执行、并行子专家隔离沙盒，以及 `ask_user` 提问、操作确认与命令策略门禁。
- **席位协作与工作台**：支持账号登录与席位授权、公共/私有任务空间、跨席位任务分派与成果提交/退回/验收，以及统一工作待办与工作总览。
- **后台信息处理、多源上下文与态势地图**：支持外部信息可靠接入与后台预处理投递、特情与态势多源查询、持续研判、桌面地图交互与标绘，以及演练导调与控制席下达。
- **能力中心与模型管理**：独立管理员可集中管理多平台模型配置、专家与专家团（草稿、试用、发布、生命周期）、组织技能包与连接器，并在管理员私密对话中原生创作专家与技能草稿。

## 快速开始

应用位于 `apps/axon/`，运行环境需 Node.js 24（`>=24 <25`）、npm、Python 3；启用文件工具与脚本执行需本机或同机 Linux Docker。

```bash
cd apps/axon
npm ci
cp .env.example .env.local
npm run dev
```

默认开发界面为 `http://127.0.0.1:5173`，API 服务监听 `http://127.0.0.1:4310`。模型配置、登录账号初始化、执行镜像构建、迁移脚本与完整验证命令详见 [apps/axon/README.md](apps/axon/README.md)。

常用本地校验（在 `apps/axon/` 下执行）：

```bash
npm run typecheck
npm run lint
npm test
npm run build
```

## 仓库结构

```text
.
├── apps/axon/       # Axon 主应用（Web 前端、HTTP 服务、Pi 接入、沙盒与运维/验证脚本）
├── docs/            # 部署规范、开发规范、架构方案与阶段规划文档
├── release/         # 主线产品版本清单（product.json）与辅助镜像摘要清单（sandbox-image.json）
├── scripts/release/ # CI 无关的本地一键构建与离线交付包生成脚本（pack-delivery.sh）
├── Dockerfile       # Axon 非 root 主应用镜像构建定义
├── docker-compose.yml # 标准 DooD 容器编排文件
├── deploy.sh        # 宿主机容器部署、停服备份、升级与运维入口脚本
├── CHANGELOG.md     # 主线发布变更记录
├── AGENTS.md        # 面向 AI 协作的仓库约定与约束
└── .trellis/        # Trellis 开发工作流、编码规范（spec）与任务档案
```

> 注：本仓库及部分内部技术标识（如 npm 包名 `@berserk/axon`、部分镜像与事件前缀）沿用历史代号 `berserk`，产品与主应用统一使用 `Axon`。

## 文档导航

完整目录见 [docs/README.md](docs/README.md)。

### 架构与设计
- [模块边界与目录结构](docs/architecture/module-boundaries.md)
- [多 Agent 并行子任务沙盒隔离设计](docs/architecture/subagent-sandbox.md)
- [桌面地图底图配置](apps/axon/docs/map-basemaps.md)

### 部署与运维
- [Axon 部署规范](docs/deployment/standard.md)
- [构建打包与首次部署操作手册](docs/deployment/preset-setup.md)
- [运行维护、配置与数据迁移手册](docs/deployment/operations-and-migrations.md)
- [主线与支线版本规范](docs/development/versioning.md)
- [变更记录](CHANGELOG.md)

### 开发与测试
- [应用使用与本地启动](apps/axon/README.md)
- [本地测试与真实探针验收指南](docs/development/testing-and-probes.md)
- [开发工作流（Trellis）](.trellis/workflow.md)
- [Issue 管理规范](docs/development/issue-management.md)

### 历史归档
- [能力中心阶段规划（2026-11 归档）](docs/archive/capability-center/README.md)
- [MVP 早期规划与专项设计（2026-09～2026-11 归档）](docs/archive/mvp/README.md)
