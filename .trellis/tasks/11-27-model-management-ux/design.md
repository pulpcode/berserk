# 技术设计：管理员模型管理界面与交互重构

> 状态：已获用户审阅批准（2026-11-27），锁定侧栏独立一级菜单 `/models` 与零 token 费用目录探测方案。

## 1. 总体架构与边界

* **后端增量扩展**：复用既有 `ModelSettingsStore`（保持 schema 8，不升 schema 版本！）、`PiLab` 写锁与 CAS 契约、`createPinnedMcpFetch` 固定源站 HTTPS 传输；仅新增两个受控管理员端点并小幅扩展批量导入参数：
  1. `DELETE /api/settings/models/:id`：删除单个非默认模型。
  2. `POST /api/settings/platforms/:id/test`：显式测试已保存平台的连接与凭证。
  3. 扩展 `POST /api/settings/platforms/:id/models`（批量导入）：可选支持 `usageConfirmed`、`enabled`、`contextWindow`、`maxOutputTokens`（默认全不传，100% 兼容现有行为）。
* **前端信息架构重构**：
  * 将 `ModelCatalogSettings` 从 `SettingsPanel` 弹窗中迁出，重构为一级桌面工作区 `ModelManagementPage`（路由 `/models`，侧栏独立一级入口，仅管理员及无登录测试模式可见）；
  * `SettingsPanel` 回归轻量弹窗（全员统一：账户 / 个人偏好 / 管理员另含后台作业）。

---

## 2. 后端设计

### 2.1 删除单个模型：`DELETE /api/settings/models/:id`

* **路由与鉴权**（[app.ts](../../../experiments/harness-lab/src/server/app.ts)、[auth.ts](../../../experiments/harness-lab/src/server/auth.ts)）：
  * 路由：`DELETE /api/settings/models/:id`，挂 `requireModelSettings`；
  * `auth.ts` 现有 `modelSettingsPath` 正则 `/^\/api\/settings\/(?:model|models|platforms)(?:\/[^/]+)?$/` 已覆盖该路径；
  * 请求体：`{ expectedVersion: string }`（uuid，严格 `additionalProperties: false`）；
  * 路径参数：`id` 复用 `modelId` 正则 `^(default|<uuid-v4>)$`。
* **Store 与 Lab 执行链路**：
  * `ModelSettingsStore.deleteModel(id: string, expectedVersion: string, authorize?: () => void): Promise<void>`：
    1. `this.checkVersion(expectedVersion)`（冲突抛 `409 MODEL_SETTINGS_CONFLICT`）；
    2. `this.profile(id)`（不存在抛 `404 MODEL_NOT_FOUND`）；
    3. 若 `id === this.defaultModelId()`，抛出 `new RequestError('DEFAULT_MODEL_DELETE_FORBIDDEN', '当前系统默认模型不能删除，请先将其他可用模型设为系统默认。', 409)`；
    4. 复制 `profiles` 并删除 `id`，生成新 `version`，经 `this.write(...)`（含 `beforeRename` 权限与磁盘复检）原子写入 schema 8。
  * `PiLab.deleteModelProfile(id: string, expectedVersion: string, authorize?: () => void): Promise<ModelCatalog>`：
    1. `this.reserveModelSettingsUpdate(authorize)`（全局写锁 + 活跃请求互斥）；
    2. `await this.settings.deleteModel(id, expectedVersion, authorize)`；
    3. 同步 `this.runtimes.delete(id)` 并中止所有会话的 `prediction` / `workAnalysis`；
    4. 返回更新后的 `this.settings.catalog()`。
* **历史会话与个人偏好兼容**：
  * 与平台删除完全一致：历史会话 jsonl 中的 `MODEL_SELECTION` 保留原 ID，历史内容只读可见，发送前拦截并提示改选模型（支持一键「改用默认模型」）；
  * 若某用户个人默认指向被删模型，新建对话按既有 `resolveBaseDefaultModel` 自动降级至当前系统默认并给出温和提示。

### 2.2 显式测试平台连接：`POST /api/settings/platforms/:id/test`

* **共享契约**（[contracts/index.ts](../../../experiments/harness-lab/src/contracts/index.ts)）：
  ```ts
  export interface PlatformConnectionTestResult {
    ok: boolean;
    latencyMs: number;
    httpStatus?: number;
    discoveredCount?: number;
    category?: 'auth' | 'quota' | 'not_found' | 'unsupported' | 'network' | 'upstream';
    message: string;
  }
  ```
* **路由与鉴权**：
  * `POST /api/settings/platforms/:id/test`（空 body 或 `{}`，挂 `requireModelSettings`）；
  * `auth.ts` 的 `modelSettingsPath` 补充 `/^\/api\/settings\/platforms\/[^/]+\/test$/`。
* **实现逻辑**（扩展 [model-discovery.ts](../../../experiments/harness-lab/src/server/model-discovery.ts) 新增 `testPlatformConnection`）：
  1. 仅读取已保存平台与已保存 API Key（不接受临时未保存 URL/Key，防止 SSRF 探测任意地址）；
  2. 若平台未保存 Key，直接返回 `400/503 MODEL_NOT_CONFIGURED`；
  3. 若平台未配置 `modelsPath`（主方案选项 A）：返回 `{ ok: false, latencyMs: 0, category: 'unsupported', message: '该平台未配置模型目录路径，请先在高级设置中补充目录路径后再测试。' }`，零 token 费用；
  4. 复用 `createPinnedMcpFetch`（10s 超时、512KB 上限、固定源站、禁重定向、按协议带 `Authorization` 或 `x-api-key` + `anthropic-version`）请求 `${origin}${modelsPath}` 并计时：
     * HTTP 200 且合法 JSON 含 `data` 数组：`{ ok: true, latencyMs, httpStatus: 200, discoveredCount, message: '连接正常，发现 N 个模型。' }`；
     * HTTP 401/403：`category: 'auth'`，`API Key 无效或没有访问权限（HTTP 401/403）。`；
     * HTTP 402/429：`category: 'quota'`，`账户余额不足或触发限流（HTTP 402/429）。`；
     * HTTP 404：`category: 'not_found'`，`模型目录路径不存在（HTTP 404），请检查 API 地址与目录路径。`；
     * 其他非 2xx / 格式不符 / 网络超时：归类为 `upstream` / `network`，所有错误信息严格剥离任何上游响应正文与 Key。
  5. 响应前复检 `authorizeModelSettings(request)`；不做持久化写入，不影响活跃对话。

### 2.3 批量导入可选参数扩展：`POST /api/settings/platforms/:id/models`

* 扩展 `PlatformModelImport`（所有新增字段可选，完全向后兼容）：
  ```ts
  export interface PlatformModelImport {
    expectedVersion: string;
    modelIds: string[];
    usageConfirmed?: boolean;
    enabled?: boolean;
    contextWindow?: number;
    maxOutputTokens?: number;
  }
  ```
* `ModelSettingsStore.prepareImport`：
  * 未传新字段时，保持既有默认：`enabled: false, usageConfirmed: false`；
  * 传入时经 `this.prepare(...)` 走同一套严格参数与能力校验（如 `maxOutputTokens <= contextWindow`、`contextWindow >= 8192`）；仅当 `enabled: true` 且 `usageConfirmed: true` 且参数完整且平台已启用有 Key 时，导入模型立即 `available: true`。

### 2.4 扩展平台预设（[contracts/model-presets.ts](../../../experiments/harness-lab/src/contracts/model-presets.ts)）

* 在现有 `DeepSeek 官方`、`Kimi Code` 基础上，补充项目中已验证过的 **火山引擎方舟（Coding Plan）**（`https://ark.cn-beijing.volces.com/api/plan/v3`，`openai-completions`，`deepseek-v4.1-flash`）作为内置预设，并给预设补充可选 `description` / `category` 字段用于卡片展示，不影响 `modelPlatformPreset()` 的精确端点匹配逻辑。

---

## 3. 前端信息架构与组件设计

### 3.1 路由与侧栏入口（路线 2，选项 A）

* `main.tsx` 的 `routeView` 新增 `'models'` 视图（路径 `/models`）：
  * 仅当 `modelSettingsAvailable`（`!identity || Boolean(administratorAccount)`）时允许访问 `/models`；
  * 普通业务席位访问 `/models` 时，按既有无权限处理重定向或展示访问受限提示；
  * 左侧侧栏（[main.tsx](../../../experiments/harness-lab/src/web/main.tsx#L654-L660)）在「能力中心」下方为 `modelSettingsAvailable` 渲染一级菜单按钮 **「模型管理」**（`Cpu` 图标，`aria-pressed={view === 'models'}`）。
* `Settings.tsx`：
  * 移除 `ModelCatalogSettings` 分支与左侧「模型管理」分类按钮；
  * 无登录测试模式下，点击「设置」默认展示「个人偏好」（因无账户信息）；正式登录模式下，管理员和业务席位均默认展示「账户」，左侧分类为「账户 / 个人偏好（/ 后台作业）」。

### 3.2 `ModelManagementPage` 页面结构与组件拆分

拆分为职责清晰的小组件（全部样式收敛在 `model-settings.css`）：

1. **`ModelManagementPage.tsx`**（顶层工作区容器，替代旧 `ModelCatalogSettings.tsx`）：
   * 管理 `catalog`、`selectedPlatformId`（默认选中包含系统默认模型的平台）、`drawer`（`null | { kind: 'add-platform' } | { kind: 'edit-platform'; id: string } | { kind: 'add-model'; platformId: string } | { kind: 'edit-model'; id: string } | { kind: 'import-models'; platformId: string }`）、`dirty`（未保存拦截）、`busy`、全局 `notice/error` 与单平台测试结果 `testResults`。
   * **顶部全局总览条（`.model-overview-bar`）**：
     * 展示：`系统默认` 当前模型标签（`平台 · 模型名`）+ 全站统计（`X 个平台 · Y 个可用模型`）；
     * 右侧提供「切换默认」紧凑下拉/选择器（列出全站所有 `available` 模型，选中即触发 `PUT /api/settings/default-model`，切换后自动刷新 `catalog` 与对话页 `models`）。
2. **`PlatformSidebar.tsx`**（左栏，桌面宽 `240–260px`）：
   * 顶部标题「平台」+「+ 添加平台」主按钮；
   * 平台卡片列表：显示平台名、启停圆点、模型数/可用数、以及「含默认」微型徽标；当前选中项浅墨绿高亮。
3. **`PlatformWorkspace.tsx`**（右栏，自适应剩余宽度）：
   * **平台头部卡片**：
     * 标题 + 协议标签（OpenAI / Anthropic）+ **行内启停 Switch**（点击直接调用 `PUT /api/settings/platforms/:id` 切换 `enabled`）；
     * 右侧动作：`测试连接`、`编辑连接`、`删除平台`（含系统默认时禁用并说明）；
     * 紧凑事实行：API 地址、API Key 状态、目录路径；若执行过测试连接，就地展示带状态色图标的诊断条（含延迟与结果文案，可关闭）。
   * **平台模型区域**：
     * 区域头部：「模型 (N)」+「获取目录 / 选择内置模型」主按钮 +「手动添加」次按钮；
     * 模型列表（`.model-table-list`）：每行展示：
       * 模型名 + `code` ID + 规格胶囊（如 `128K / 8K` 或 `待补容量`）；
       * 状态徽标（`系统默认`、`可供席位选择` / 阻塞原因）；
       * 行内动作：**启停 Switch**（若模型 `usageConfirmed && contextReady && platform.configured` 则直接 `PUT /api/settings/models/:id` 切换 `enabled`；若缺容量或未确认用途则自动打开该模型的编辑抽屉并聚焦缺失项提示）、`设为默认`、`编辑`、`删除`（非默认可删，带确认框）。
4. **`ModelSubpage.tsx`**（页内整页子视图容器，替代初版右侧黑幕抽屉）：
   * 仿 `cc-switch` v4.0.3+ 桌面交互：保留左侧主导航栏不动，在 `/models` 主内容区内全宽展开（`max-width: 880px` 居中，零黑幕遮罩、零右侧窄抽屉）；
   * 顶部固定返回条（`← 返回 · 平台名` + 标题，编辑多模型平台时右侧提供「切换模型」快捷下拉），底部表单操作栏吸底固定，`Escape` 与返回按钮均触发未保存修改保护；
   * 承载以下 4 种表单视图：
     * **添加平台（`PlatformSettings.tsx` 改造）**：Step 1 为自适应 2–3 列预设卡片宫格（含「自定义配置」），点击卡片进入 Step 2 表单（预设默认 `enabled: true`，主字段为名称/地址/Key，技术参数折叠至「高级连接设置」）；保存后自动返回列表并切至新平台（若已填 Key 且有 `modelsPath`，在成功提示条附带「立即获取模型」快捷按钮）。
     * **编辑连接（`PlatformSettings.tsx`）**：同页内子视图，保存后自动返回。
     * **编辑/手动添加模型（`ModelSettings.tsx` 改造）**：
       * **修复 Bug**：统一通过 `/api/settings/models`（读取）和 `PUT /api/settings/models/:id`（保存），删除 `profileId === 'default'` 特判；
       * 容量输入框下方增加常用快捷档位按钮组（上下文：`32K / 64K / 128K / 200K / 1M`；输出：`4K / 8K / 16K / 32K`）；
       * 修改 `model` 或 `platformId` 时保留已填容量数值，仅复位 `usageConfirmed = false` 并给出清晰核对提示；
       * 保存后自动返回当前平台列表，编辑态支持顶栏同平台模型快切。
     * **批量导入模型（`PlatformModelDiscovery.tsx` 改造）**：放入页内子视图展示（候选列表高度扩展至 `380px`），顶部支持搜索、全选/取消全选，底部增加折叠/可选区「导入时同时配置」（勾选统一确认用途、可选统一容量预设、以及“导入后立即启用”开关）。

---

## 4. 兼容性、安全与测试迁移

1. **配置与 API 向后兼容**：
   * 不修改 `model-settings.json` schema 版本（保持 schema 8）；
   * 保留原有 `GET/PUT /api/settings/model` 接口兼容既有单测与历史脚本。
2. **既有 E2E 测试迁移**：
   * `tests/e2e/model-selection.spec.ts` 和 `tests/e2e/access.spec.ts` 中通过点击「设置 → 模型管理」进入管理界面的步骤，需要同步更新为点击侧栏「模型管理」（并新增断言：普通业务席位侧栏无「模型管理」且访问 `/models` 被拒）。
3. **无障碍与桌面窄屏**：
   * 桌面窄窗（如 `< 980px`）下，双栏布局自动折叠为“顶部平台横向切换条 + 下方平台工作区”，确保在桌面分屏窗口中零横向溢出；
   * 抽屉具备焦点捕获/归还（关闭后焦点回到触发按钮），行内开关使用标准 `role="switch"` + `aria-checked`。
