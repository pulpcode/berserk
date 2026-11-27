# 执行计划：管理员模型管理界面与交互重构

> 状态：方案已获用户审阅批准（2026-11-27），已提交规划文档并启动实施。

## 1. 有序实施清单

### 阶段 1：共享契约与后端新增能力
- [ ] 更新 `experiments/harness-lab/src/contracts/index.ts` 与 `model-presets.ts`：
  - 新增 `PlatformConnectionTestResult`；扩展 `PlatformModelImport` 可选字段；
  - 在 `modelPlatformPresets` 补充已验证的火山引擎方舟预设及展示描述。
- [ ] 更新 `experiments/harness-lab/src/server/model-settings.ts`：
  - 新增 `deleteModel(id, expectedVersion, authorize)`（保护当前 `defaultModelId`，拒绝返回 `409 DEFAULT_MODEL_DELETE_FORBIDDEN`）；
  - 扩展 `prepareImport` 支持可选 `usageConfirmed`、`enabled`、`contextWindow`、`maxOutputTokens`。
- [ ] 更新 `experiments/harness-lab/src/server/model-discovery.ts`：
  - 新增 `testPlatformConnection(platform, apiKey, transport?)`，复用 `createPinnedMcpFetch` 与错误脱敏，返回耗时、状态分类与中文诊断。
- [ ] 更新 `experiments/harness-lab/src/pi/lab.ts`、`src/server/app.ts`、`src/server/auth.ts`：
  - 新增 `PiLab.deleteModelProfile` 与 `DELETE /api/settings/models/:id`；
  - 新增 `PiLab.testModelPlatform` 与 `POST /api/settings/platforms/:id/test`（`auth.ts` `modelSettingsPath` 放行）；
  - 更新 `POST /api/settings/platforms/:id/models` 请求体 schema 允许可选导入参数。

### 阶段 2：修复 Bug 与架构升格（一级工作区 + 轻量设置弹窗）
- [ ] 修复 `experiments/harness-lab/src/web/ModelSettings.tsx` 中 `profileId === 'default'` 误走 `/api/settings/model` 的 Bug，统一改为按具体 `profileId` 读写 `/api/settings/models/:id`。
- [ ] 更新 `experiments/harness-lab/src/web/main.tsx` 与 `Settings.tsx`：
  - 新增 `/models` 路由与管理员侧栏「模型管理」一级入口（普通业务席位不可见且访问 `/models` 被拦截）；
  - `Settings.tsx` 移除内嵌模型管理，全员统一为轻量设置弹窗。

### 阶段 3：宽屏工作区、行内快捷操作与抽屉编辑器
- [ ] 新增抽屉容器 `SettingsDrawer.tsx` 及主工作区 `ModelManagementPage.tsx`（含顶部系统默认总览条与一键切换、左平台栏、右平台工作区）。
- [ ] 改造 `PlatformSettings.tsx`：卡片式预设选择、默认启用平台、折叠低频协议字段、主表单聚焦 API Key，保存后引导立即获取模型。
- [ ] 改造 `PlatformWorkspace` 与模型列表：
  - 平台行内启停 Switch、测试连接与就地诊断条、编辑连接、删除平台；
  - 模型行展示容量摘要与状态徽标，提供行内启停 Switch（缺条件自动进编辑抽屉）、设为系统默认、编辑、删除（带默认保护与二次确认）。
- [ ] 改造 `ModelSettings.tsx` 与 `PlatformModelDiscovery.tsx`：
  - 放入抽屉，保存后自动关闭抽屉；
  - 新增常用上下文/输出容量快捷按钮；修改模型标识不静默清空已填容量；
  - 批量导入支持可选统一确认用途、统一容量与导入即启用。
- [ ] 完善 `experiments/harness-lab/src/web/model-settings.css`（桌面双栏、窄窗自适应、Switch、抽屉、预设卡片宫格与诊断条样式）。

### 阶段 4：测试、回归与规范同步
- [ ] 后端单测/集成测试：
  - `tests/pi/model-platforms.test.ts` / `tests/pi/model-catalog.test.ts`：`DELETE /api/settings/models/:id`（正常删除、默认保护 409、CAS 冲突、重启持久化、历史会话保留只读）、批量导入可选参数校验；
  - `tests/model-discovery.test.ts`：`testPlatformConnection` 成功/401/402/404/429/超时及 Key 绝不泄露；
  - `tests/access.test.ts`：新增端点的管理员鉴权、业务席位 403、CSRF/Origin 校验。
- [ ] 桌面端 Playwright E2E：
  - 迁移并扩展 `tests/e2e/model-selection.spec.ts` 与 `tests/e2e/access.spec.ts`：侧栏「模型管理」一级页权限隔离、顶部一键切换系统默认、旧 `default` 模型独立编辑回归、卡片式添加平台、行内开关启停、单模型删除、容量快捷填充、批量导入一步启用、测试连接诊断显示。
- [ ] 更新 `.trellis/spec/backend/model-thinking.md` 与 `.trellis/spec/frontend/harness-lab.md`。

---

## 2. 验证命令

```bash
cd experiments/harness-lab
npm run typecheck
npm run lint
npx vitest run tests/pi/model-settings.test.ts tests/pi/model-platforms.test.ts tests/pi/model-catalog.test.ts tests/model-discovery.test.ts tests/access.test.ts
npm run build
npx playwright test tests/e2e/model-selection.spec.ts tests/e2e/access.spec.ts
```

---

## 3. 高风险文件与回滚点

* **高风险文件**：
  * `experiments/harness-lab/src/server/model-settings.ts`（单模型删除保护与批量导入参数校验）
  * `experiments/harness-lab/src/server/model-discovery.ts`（显式连接测试的网络安全边界与错误脱敏）
  * `experiments/harness-lab/src/server/auth.ts`（管理员路径白名单精确放行）
  * `experiments/harness-lab/src/web/main.tsx`（`/models` 路由与管理员/业务席位权限边界）
* **回滚点**：
  * 后端不升 `model-settings.json` schema 版本（维持 schema 8），可无痛回滚代码而不影响线上数据。
