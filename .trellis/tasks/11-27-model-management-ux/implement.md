# 执行计划：管理员模型管理界面与交互重构

> 状态：全部阶段实施完成并已通过全量验证（2026-11-27）。

## 1. 有序实施清单

### 阶段 1：共享契约与后端新增能力
- [x] 更新 `experiments/harness-lab/src/contracts/index.ts` 与 `model-presets.ts`：
  - 新增 `PlatformConnectionTestResult`；扩展 `PlatformModelImport` 可选字段；
  - 在 `modelPlatformPresets` 补充已验证的火山引擎方舟预设及展示描述。
- [x] 更新 `experiments/harness-lab/src/server/model-settings.ts`：
  - 新增 `deleteModel(id, expectedVersion, authorize)`（保护当前 `defaultModelId`，拒绝返回 `409 DEFAULT_MODEL_DELETE_FORBIDDEN`）；
  - 扩展 `prepareImport` 支持可选 `usageConfirmed`、`enabled`、`contextWindow`、`maxOutputTokens`。
- [x] 更新 `experiments/harness-lab/src/server/model-discovery.ts`：
  - 新增 `testPlatformConnection(platform, apiKey, transport?)`，复用 `createPinnedMcpFetch` 与错误脱敏，返回耗时、状态分类与中文诊断。
- [x] 更新 `experiments/harness-lab/src/pi/lab.ts`、`src/server/app.ts`、`src/server/auth.ts`：
  - 新增 `PiLab.deleteModelProfile` 与 `DELETE /api/settings/models/:id`；
  - 新增 `PiLab.testModelPlatform` 与 `POST /api/settings/platforms/:id/test`（`auth.ts` `modelSettingsPath` 放行）；
  - 更新 `POST /api/settings/platforms/:id/models` 请求体 schema 允许可选导入参数。

### 阶段 2：修复 Bug 与架构升格（一级工作区 + 轻量设置弹窗）
- [x] 修复 `experiments/harness-lab/src/web/ModelSettings.tsx` 中 `profileId === 'default'` 误走 `/api/settings/model` 的 Bug，统一改为按具体 `profileId` 读写 `/api/settings/models/:id`。
- [x] 更新 `experiments/harness-lab/src/web/main.tsx` 与 `Settings.tsx`：
  - 新增 `/models` 路由与管理员侧栏「模型管理」一级入口（普通业务席位不可见且访问 `/models` 被拦截）；
  - `Settings.tsx` 移除内嵌模型管理，全员统一为轻量设置弹窗。

### 阶段 3：宽屏工作区、行内快捷操作与页内整页子视图
- [x] 将初版右侧黑幕抽屉 `SettingsDrawer.tsx` 重构为页内整页子视图 `ModelSubpage.tsx`（仿 `cc-switch` 桌面交互：保留主侧栏不动、顶部固定返回与同平台模型快切、底部表单栏吸底固定、无遮罩无窄抽屉），配套更新主工作区 `ModelCatalogSettings.tsx`（导出 `ModelManagementPage`，含顶部系统默认总览条与一键切换、左平台栏、右平台工作区）。
- [x] 改造 `PlatformSettings.tsx`：卡片式预设选择、默认启用平台、折叠低频协议字段、主表单聚焦 API Key，保存后引导立即获取模型。
- [x] 改造 `PlatformWorkspace` 与模型列表：
  - 平台行内启停 Switch、测试连接与就地诊断条、编辑连接、删除平台；
  - 模型行展示容量摘要与状态徽标，提供行内启停 Switch（缺条件自动进编辑抽屉）、设为系统默认、编辑、删除（带默认保护与二次确认）。
- [x] 改造 `ModelSettings.tsx` 与 `PlatformModelDiscovery.tsx`：
  - 放入抽屉，保存后自动关闭抽屉；
  - 新增常用上下文/输出容量快捷按钮；修改模型标识不静默清空已填容量；
  - 批量导入支持可选统一确认用途、统一容量与导入即启用。
- [x] 完善 `experiments/harness-lab/src/web/model-settings.css`（桌面双栏、窄窗自适应、Switch、抽屉、预设卡片宫格与诊断条样式）。

### 阶段 4：测试、回归与规范同步
- [x] 后端单测/集成测试：
  - `tests/pi/model-platforms.test.ts` / `tests/pi/model-catalog.test.ts`：`DELETE /api/settings/models/:id`（正常删除、默认保护 409、CAS 冲突、重启持久化、历史会话保留只读）、旧 `default` 独立编辑回归、批量导入可选参数校验；
  - `tests/model-discovery.test.ts`：`testPlatformConnection` 成功/未配目录/401/402/404/429/网络错误及 Key 绝不泄露；
  - `tests/access.test.ts`：新增端点的管理员鉴权、业务席位 403、CSRF/Origin 校验。
- [x] 桌面端 Playwright E2E：
  - 迁移并扩展 `tests/e2e/model-selection.spec.ts`、`tests/e2e/access.spec.ts`、`tests/e2e/administrator.spec.ts`、`tests/e2e/prompt-suggestion.spec.ts`：侧栏「模型管理」一级页权限隔离、顶部一键切换系统默认、旧 `default` 模型独立编辑回归、卡片式添加平台、行内开关启停、单模型删除、容量快捷填充、批量导入一步启用、测试连接诊断显示。
- [x] 更新 `.trellis/spec/backend/model-thinking.md` 与 `.trellis/spec/frontend/harness-lab.md`。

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

---

## 4. 4316 测试环境部署记录（2026-11-27）

* **现役版本**：`axon-model-management-ux-20261127T092700Z-e0ca9f40`（基于上一版 `axon-model-default-20261127T072100Z-ee09ae5c` 构建，增量归档 SHA-256 `e0ca9f40...`，另补齐 `src/server/app.ts` 生产端 `/models` SPA 直达路由）
* **停服备份与回滚指针**：`/srv/axon-archive/axon-model-management-ux-20261127T092700Z-e0ca9f40`
* **远端 Linux 检查**：通过 `tsc --noEmit`、`eslint . && node scripts/check-boundaries.mjs`、50 项后端 Vitest 测试与 `vite build`（产物 `index-j1cYkp2m.js`、`index-Dg0Ik5pn.css`，`public/` 品牌静态资源字节核验一致）
* **上线后核验**：
  * `axon-4316.service` 为 `active`，`/api/health` 返回 `{"ok":true}`；
  * `/` 与 `/models` 均返回 HTTP 200 并引用新产物，`/assets/index-j1cYkp2m.js`、`/assets/index-Dg0Ik5pn.css` 及 `brand/axon-wordmark.svg`、`brand/axon-app-icon.svg`、`favicon.ico` 均为 HTTP 200；
  * `/api/auth/session` 返回正式登录模式（6 业务席位 + 1 管理员账号）；未鉴权调用 `DELETE /api/settings/models/test` 与 `POST /api/settings/platforms/test/test` 均返回 `401`；
  * `model-settings.json` 切换前后 SHA-256 一致；`collaboration.sqlite` `PRAGMA quick_check=ok`（7 账号、45 任务）。

---

## 5. 二轮 UI/UX 精修、受控自动探测与容量预填实施记录（2026-11-30）

* **方案文档**：[ui-ux-polish-plan.md](ui-ux-polish-plan.md)（独立提交 `0059e3d`）
* **主要变更**：
  * **UI/UX 1–10 项全量落地**：CSS Container Queries 消除 1060px–1280px 窄桌面宽下的纵向挤压（`container-name: model-page` / `model-card`）；顶部成功/错误反馈条视觉升级；平台启停 Switch 紧邻标题并收紧 32px 工具按钮与“设为默认”文案；三层清晰状态色调；精简添加平台步骤与重复返回；单源去重与获取失败就地重试/手动兜底；平台连接变更前置告警与模型页底就绪态实时预览；侧栏与 `beforeunload` 离开拦截守卫；紧凑面包屑页头与系统默认不可用时的“去配置”直达入口。
  * **受控同源自动探测（方案 A）**：未填写 `modelsPath` 时自动按协议最多尝试 2 个标准同源路径（仅 404/405 回退，其余状态立即停止，全程经 `createPinnedMcpFetch` 且零 token 消耗），返回实际命中的 `resolvedPath`。
  * **移除逐模型用途确认门禁（方案 U1）**：合规提示前置在添加平台 API Key 下方，前端移除逐模型勾选并固定提交 `usageConfirmed: true`；后端保留 schema 8 向后兼容。
  * **三级容量预填与严格校验**：目录接口上报 → `@earendil-works/pi-ai/providers/all` 内置目录与项目预设 → 保守兜底 `128K / 8K`，全流程保留人工输入与覆盖；容量校验收紧为严格 `maxOutputTokens < contextWindow`。
* **本地全量验证**：
  * `tsc --noEmit`、`eslint . && node scripts/check-boundaries.mjs`、`vite build` 全部通过；
  * 12 个 Vitest 后端与权限测试集 **119/119** 全部通过；
  * 4 个桌面端 Playwright E2E 测试集 **41/41** 全部通过，并核验 1060px 与 1440px 截图无挤压、无遮挡。
