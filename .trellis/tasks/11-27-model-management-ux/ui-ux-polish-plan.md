# 实施定稿：模型管理界面二轮 UI/UX 优化、受控自动探测与零门槛配置

> 状态：**已获用户批准并定稿**（2026-11-30，分支 `feat/model-management-ux`）
> 范围：`/models` 模型管理全链路（总览条、平台栏、平台卡片、模型列表及 5 个 `ModelSubpage` 页内子视图），以及后端受控模型发现、Pi 内置规格预填与 `usageConfirmed` 减负改造。

---

## 一、已锁定决策总览

| 维度 | 定稿结论 |
| --- | --- |
| **UI/UX 优化清单（#1～#10）** | **全部实施**（P0 布局防碎字 + P1 视觉/交互修复 + P2 连续性与细节打磨） |
| **自定义平台模型发现与测试连接** | **采用选项 A（参考 `cc-switch`）**：服务端同源受控标准路径自动探测（显式 `modelsPath` 优先；未填时按确定性候选最多 2 步、仅 `404/405` 降级、复用 `createPinnedMcpFetch`、零 token、回传实际命中路径） |
| **用途确认（`usageConfirmed`）** | **采用选项 U1**：前端移除逐模型强制勾选门槛（新建与批量导入默认 `usageConfirmed: true`，仅在填写 API Key 处保留一句静态合规提示）；后端字段保留兼容 schema 8 与既有测试 |
| **上下文窗口与最大输出配置** | **3 级自动预填 + 完整保留手动填写与覆盖**：接口自报（`context_length`/`max_output_tokens`）→ Pi SDK 内置模型规格库与本项目实测预设 → 安全保守档 `128K / 8K`；所有输入框与快捷档位保留手动修改，已保存值永远优先；校验收紧为严格 `maxOutputTokens < contextWindow` |

---

## 二、后端与共享契约改造设计

### 1. 受控同源模型目录自动探测（`src/server/model-discovery.ts` & `src/contracts/index.ts`）
- **候选路径推导（严格同源、有界、零 SSRF）**：
  - 若 `platform.modelsPath` 已显式配置：仅请求 `${origin}${platform.modelsPath}`（1 步，完全保持既有精确覆盖能力）。
  - 若 `platform.modelsPath` 未配置：设 `basePath = new URL(platform.baseUrl).pathname.replace(/\/+$/, '')`，生成去重后最多 2 个同源路径：
    1. `basePath` 非空（如 `/v1`、`/api/v3`、`/api/plan/v3`、`/coding`）：
       - 优先 `${basePath}/models`；
       - 若为 `anthropic-messages` 且 `basePath` 不以 `/v1` 结尾，第二候选为 `${basePath}/v1/models`（否则 `/v1/models`）；若为 `openai-completions`，第二候选为 `/v1/models`（若与第一候选相同则不再发第二请求）。
    2. `basePath` 为空（如 `https://api.deepseek.com`、`https://api.example.com`）：
       - 优先 `/v1/models`；
       - 第二候选为 `/models`。
  - **严格止损**：仅当响应状态为 `404` 或 `405` 时才尝试下一候选；遇到 `200`、`401/403`、`402/429`、`5xx` 或网络超时**立即停止**，绝不放大限流或重复探测。
  - **全部走 `createPinnedMcpFetch`**：固定公网 DNS、禁重定向、10s 超时、512KB 上限、仅使用已保存平台凭证、响应正文脱敏。
- **契约与响应增强**：
  - `DiscoveredModel` 增加可选元数据：`contextWindow?: number`、`maxOutputTokens?: number`（仅当上游 `/v1/models` 返回合法整数 `context_length` / `context_window` / `max_output_tokens` / `max_completion_tokens` 且满足 `maxOutputTokens < contextWindow` 时附带，或按 Pi 规格库补充推荐值，另附可选 `specSource?: 'directory' | 'pi'`）；
  - `GET /api/settings/platforms/:id/models` 返回增加可选 `resolvedPath?: string`（展示实际命中的同源目录路径）；
  - `PlatformConnectionTestResult` 增加可选 `resolvedPath?: string`（命中时文案示例：`通过 /v1/models 连接正常，发现 12 个模型。`；全部 404 时返回 `category: 'not_found'` 并提示可在高级设置自定义路径或手动添加模型）。

### 2. 复用 Pi SDK 内置模型规格库与 3 级自动预填（`src/pi/model-specs.ts` / `src/server/model-discovery.ts` / `src/contracts/model-presets.ts`）
- **复用 `@earendil-works/pi-ai` 内置目录（遵循 Pi 集成约定，不另建平行大表）**：
  - 服务端按 `(provider / baseUrl, modelId)` 查询 Pi 内置模型目录（以及 `modelPlatformPresets` 中已实测预设如 `火山引擎方舟 deepseek-v4.1-flash`：`128K / 8K` 或对应已核实值、`Kimi Code kimi-for-coding`：`262144 / 32768`），提取 `contextWindow` 与 `maxOutputTokens` 作为推荐预填值；
  - 新增只读查询或随 `GET /api/settings/platforms/:id/models` 与 `GET /api/settings/models` 提供预填参考，不修改已保存的显式值，也不绕过严格校验；
  - 未知/自定义模型在前端新建与批量导入时，默认预填安全保守档 **`131072 (128K) / 8192 (8K)`**，同时**完整保留手动数字输入框与快捷档位芯片**供随时修改覆盖。
- **底线校验收紧**（`src/server/config.ts`）：
  - 将 `maxOutputTokens > contextWindow` 收紧为 `maxOutputTokens >= contextWindow`（确保严格 `maxOutputTokens < contextWindow`，防止输入预算归零，与 `cc-switch` 校验规则一致）。

### 3. `usageConfirmed` 交互减负（选项 U1）
- **后端兼容保持**（`src/server/model-settings.ts`）：
  - 保持 schema 8 结构与 `usageConfirmed` 字段向后兼容；
  - `prepare` 创建或修改模型、以及 `prepareImport` 批量导入时，若调用方未显式传 `usageConfirmed: false`，仍保持 API 契约兼容（前端新建/编辑/批量导入默认提交 `usageConfirmed: true`；对历史已存在的 `usageConfirmed: false` 模型，用户点击启用开关或编辑保存时自动完成确认，不再阻断为单独的“待确认用途”复选框）。
- **前端精简**：
  - 移除 `ModelSettings.tsx` 与 `PlatformModelDiscovery.tsx` 中的逐模型「已确认该凭证可用于本系统的使用方式」强制复选框；
  - 在 `PlatformSettings.tsx` 填写 API Key 的帮助文案中保留一句静态合规提示（如「请确保所填凭证符合服务商条款并可用于本系统调用」）。

---

## 三、前端 UI 与交互全盘优化明细（#1～#10）

### P0｜布局破坏修复
- **#1 容器查询自适应 + 模型行防碎字重构**（`model-settings.css`、`ModelCatalogSettings.tsx`）：
  - `.model-management-page` 启用 `container-type: inline-size`，容器宽 `< 860px` 时将双栏折叠为「顶部平台横向切换条 + 下方全宽工作区」；
  - `.model-list-card` 启用容器自适应，模型行在窄宽下自动切为「上：名称 / ID / 规格 / 状态；下：开关 + 行内操作」两行布局，所有操作按钮强制 `white-space: nowrap`。

### P1｜视觉与交互修复
- **#2 全局提示横幅样式补齐**：`.model-banner-row` 成功态配浅墨绿底（`var(--accent-soft)`）、边框与勾选图标；错误态配浅红底（`var(--danger-soft)`）、边框与告警图标。
- **#3 行内操作紧凑化与视觉分层**：
  - 平台卡片与模型行动作按钮统一紧凑尺寸（`min-height: 32px; padding: 4px 10px`）；
  - 平台卡片头部将启停 Switch 紧贴平台标题/协议胶囊右侧，右侧操作区仅放 `测试连接` / `编辑连接` / `删除平台`；
  - 模型行「设为系统默认」精简为 `设为默认`（`title="设为系统默认模型"`）。
- **#4 「测试连接」与「获取模型」随选项 A 全平台可用**：
  - 只要平台已保存 API Key，无论是否显式配置 `modelsPath`，均可直接点击「测试连接」和「获取模型」；卡片事实行中未显式配置目录路径时显示「自动探测（默认）」而非误导性的「未配置」。
- **#5 三档状态色区分**：就绪态墨绿点（`var(--accent)`）、缺配置阻塞态（缺 Key / 待补容量）琥珀警示点（`var(--warning)`）、主动停用态（待启用 / 平台已停用）中性灰（`var(--muted)`）。
- **#6 添加平台子视图去重**：Step 1 移除底部冗余单按钮空底栏；Step 2 将 `更换平台类型` 收进 `.platform-preset-summary` 摘要卡右侧为轻量「更换预设」按钮，消除双左箭头返回。
- **#7 批量导入子视图体验优化**：
  - 勾选 `>= 1` 个候选模型后，下方「导入设置（容量与启用）」**默认展开**（不再藏在折叠 `<details>` 里），支持使用接口/Pi 推荐容量或统一覆盖容量（含默认保守档与手填/快捷芯片），且支持勾选「导入后立即启用」（默认勾选，一步可用）；
  - 单来源时去掉重复的 `<h5>` 小标题；目录拉取失败时在原位展示错误条并提供「重新获取 / 改为手动填写」按钮；候选列表支持展示每项检测到的容量标签（如 `256K / 32K`）。

### P2｜连续性与细节打磨
- **#8 表单实时就绪预判与改目标重填 Key 提前提示**：
  - `ModelSettings.tsx` 底栏左侧动态预告保存后的可用状态（就绪立即可选 / 平台缺 Key / 平台已停用 / 模型未启用 / 容量待核对）；
  - `PlatformSettings.tsx` 编辑已有已配 Key 平台时，一旦修改 `baseUrl` / `provider` / `api`，在 API Key 输入框下方实时提示「接口地址、服务商或协议已变更，保存时须重新填写 API Key」。
- **#9 离开 `/models` 子视图切换主侧栏的未保存守卫**：
  - `ModelCatalogSettings` 向 `main.tsx` 注册未保存检查回调（并监听 `beforeunload`），处于子视图且 `dirty === true` 时点击左侧主导航切换视图前弹出确认。
- **#10 顶栏收紧 + 默认异常直达 + 平台栏就近新建**：
  - `ModelSubpage` 顶栏收紧为紧凑面包屑结构（~68px）；
  - 顶部「当前系统默认模型」总览条在默认模型不可用时提供「去配置」快捷按钮直达其编辑页；
  - 左侧「平台」栏标题右侧增加紧凑 `+` 按钮就近新建平台。

---

## 四、验证清单

1. **后端单测与集成测试**：
   - `tests/model-discovery.test.ts`：覆盖显式 `modelsPath`、无 `modelsPath` 时同源自动探测（`{basePath}/models` → `/v1/models`、`404/405` 降级、`401/429/timeout` 立即止损、全 404 返回清晰错误、目录容量字段解析与过滤、Key 绝不泄露）；
   - `tests/pi/model-catalog.test.ts`、`tests/pi/model-platforms.test.ts`、`tests/pi/model-settings.test.ts`、`tests/access.test.ts`：覆盖 `maxOutputTokens < contextWindow` 严格校验、Pi 内置规格匹配预填与手动覆盖优先级、以及 schema 8 兼容回归；
2. **前端静态检查与桌面端 E2E**：
   - `npm run typecheck`、`npm run lint`、`npm run build`；
   - `tests/e2e/model-selection.spec.ts`、`tests/e2e/access.spec.ts`、`tests/e2e/administrator.spec.ts`：更新并补齐 `1060px` / `1440px` 防碎字断言、自定义平台免填路径自动拉取与测试连接、去 `usageConfirmed` 强门槛一步导入即用、默认容量预填与手动覆盖、主侧栏离开未保存拦截；
   - 截图目视复核 `1060px` 主页、`1440px` 主页、添加平台、批量导入与编辑模型子视图。
