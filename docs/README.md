# Axon 文档索引

本目录维护 Axon 面向研发与运维人员的持久文档，按**现行文档**与**历史归档**分区管理：

- **现行文档**随代码演进原地更新，不按迭代无限追加流水账。
- **版本变更与问题状态**统一由根目录 [CHANGELOG.md](../CHANGELOG.md) 与 [GitHub Issues](https://github.com/pulpcode/berserk/issues) 维护。
- **AI 研发工作流、编码规范与任务档案**位于 [.trellis/](../.trellis/workflow.md)。

## 现行文档

### 架构与设计（`architecture/`）
- [Axon 模块边界与目录结构](architecture/module-boundaries.md)：主应用前后端目录归属、Pi 集成边界、模拟系统与裁剪版（`intel-only`）装配说明。
- [多 Agent 并行子任务沙盒隔离设计](architecture/subagent-sandbox.md)：并行子专家四层隔离架构、Linux Landlock + seccomp 分级降级机制与关键源码索引。
- [Agent 内网服务调用与沙箱网络审批调研](architecture/agent-network-research.md) 记录调用路径和六款产品对照。参见[沙箱私网审批方案与部署配置](../.trellis/tasks/12-15-sandbox-private-network/design.md)。
- [桌面地图底图配置](../apps/axon/docs/map-basemaps.md)：影像/路网/混合视图数据源、缩放层级与配置入口（位于应用目录内）。

### 部署与运维（`deployment/`）
- [Axon 部署规范](deployment/standard.md)：生产/演练实例的目录布局、发布与回滚规范、席位清单预检与支线说明。
- [Axon 预设部署操作手册](deployment/preset-setup.md)：Ubuntu 上基于 `deploy.sh` 首次部署演练实例的完整操作步骤。
- [运行维护、配置与数据迁移手册](deployment/operations-and-migrations.md)：数据目录结构、账号与管理员维护、后台/多源/连接器配置、历史版本 Schema 迁移与回滚命令。

### 研发治理与测试（`development/`）
- [主线与支线版本规范](development/versioning.md)：版本号规则、主线标签发布流程与支线同步规范。
- [Issue 管理规范](development/issue-management.md)：GitHub Issues 分类、记录与关闭约定。
- [本地测试与真实探针验收指南](development/testing-and-probes.md)：常规自动化测试、Docker 执行验证及各项 `probe:*` 真实模型探针说明。

## 历史归档（`archive/`）

以下目录为早期阶段规划与专项设计存档，仅作背景追溯，不再维护实时进度或验收状态：

- [能力中心阶段规划（2026-11 归档）](archive/capability-center/README.md)：R1–R7 能力中心阶段规划原件与需求增量。
- [MVP 早期规划与专项设计（2026-09～2026-11 归档）](archive/mvp/README.md)：M0–M4 早期立项 PRD、设计边界、验收场景、席位重设计与多平台模型接入方案。
