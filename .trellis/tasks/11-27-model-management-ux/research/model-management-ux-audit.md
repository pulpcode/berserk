# 管理员模型管理界面体验审计与 `cc-switch` 参考调研

日期：2026-11-27  
任务：`11-27-model-management-ux`

## 1. 现状代码审计与 7 大核心痛点

### 痛点 1：窄弹窗单栏钻取 + 列表底部堆叠长表单
* 锚点：`experiments/harness-lab/src/web/styles.css:369-375`、`experiments/harness-lab/src/web/ModelCatalogSettings.tsx:195-263`
* `.settings-panel` 总宽 `820px`，左侧设置导航已占 `156px`，右侧仅剩 `664px`；右侧又采用“平台列表 → 平台详情 → 顶部连接卡片 → 中间导入候选区 → 模型列表 → 最底部展开模型编辑大表单”的深层单栏堆叠。
* 点顶部模型行的「编辑」，表单出现在页面最底部，且编辑已有模型保存后不自动收起（`ModelCatalogSettings.tsx:97` 仅在 `editor.id === 'new' || moved` 时关闭编辑器）。

### 痛点 2：新增平台到模型可用的链路冗长（5~6 步），缺少行内启停开关
* 锚点：`experiments/harness-lab/src/web/PlatformSettings.tsx:31`、`experiments/harness-lab/src/server/model-settings.ts:281-290`、`experiments/harness-lab/src/web/ModelCatalogSettings.tsx:238-254`
* 选择平台预设时硬编码 `enabled: false`，导致保存平台并填 Key 后常遗漏启用平台。
* 批量导入的模型默认全为 `enabled: false` 且 `usageConfirmed: false` 且无容量参数，需逐个点开编辑表单勾选用途确认、填容量、勾选启用、保存、取消编辑。
* 平台与模型行均无直接启停 Toggle，日常开关必须进表单提交。

### 痛点 3：缺少全局模型视角与系统默认快捷切换
* 锚点：`experiments/harness-lab/src/web/ModelCatalogSettings.tsx:196-209`
* 模型管理首页只列平台，不直接呈现“当前系统默认模型是谁”和“全站已开放几个模型”，切换系统默认需先猜平台、点进详情再操作。

### 痛点 4：预设选择弱、主次字段未分层
* 锚点：`experiments/harness-lab/src/web/PlatformSettings.tsx:63-78`、`experiments/harness-lab/src/contracts/model-presets.ts:3-7`
* 用孤立的原生 `<select>` 选预设；选完预设后，已预填好的 `provider`、`baseUrl`、`api` 依然与核心必填项 `API Key` 平级平铺，干扰焦点。

### 痛点 5：不支持删除单个模型、无容量快捷预设、身份微调静默清空参数
* 锚点：`experiments/harness-lab/src/web/ModelSettings.tsx:74-78, 130-133`、`experiments/harness-lab/src/server/model-settings.ts:320-330`
* 当前只支持 `DELETE /api/settings/platforms/:id`，不支持删除单个非默认模型；配错或误导入的模型无法清理。
* 上下文容量和最大输出需手敲整数，无常见档位一键填入；在编辑表单里稍微改动模型 ID 或平台，前端立即静默清空容量/压缩/思考模式字段。

### 痛点 6：缺少配置页内连通性自检
* 锚点：`experiments/harness-lab/src/server/model-discovery.ts:17-51`
* 当前仅依据静态字段展示“可供席位选择”，管理员无法在配置页验证端点与 API Key 是否真的有效、是否存在 401/402/429 或网络超时，只能切回对话发消息试错。

### 痛点 7（发现的真实 Bug）：切走系统默认后，编辑旧 `id === 'default'` 模型会误改新默认模型
* 锚点：`experiments/harness-lab/src/web/ModelSettings.tsx:45, 106` 与 `experiments/harness-lab/src/pi/lab.ts:425, 473-476`
* 上一轮已将 `GET/PUT /api/settings/model` 改为指向 `this.settings.defaultModelId()`，但前端 `ModelSettings.tsx` 仍写着 `profileId === 'default' ? '/api/settings/model' : '/api/settings/models/' + profileId`。
* 当管理员把系统默认切到平台 B 的 UUID 模型 B1 后，再去点击平台 A 下旧 `id === 'default'` 模型的「编辑」，实际加载与覆盖保存的是 B1！必须统一改为走 `/api/settings/models/:id`。

## 2. `cc-switch` 设计借鉴与取舍

* **值得借鉴**：
  1. **宽屏主工作区 + 顶部状态总览**：状态一眼清晰，核心切换前置。
  2. **搜索 + 分类卡片宫格选预设**：自定义配置清晰置顶/并列，选预设后自动填入技术字段并聚焦 API Key。
  3. **独立抽屉/浮层编辑 + 未保存退出拦截**：列表与表单不互相挤压。
  4. **显式连通性/延迟自检**：配置完当场验证 Key 与端点可达性。
* **明确不照搬（遵循本系统定位）**：
  * 不引入本地 Proxy 代理路由、聚合分流或系统托盘（本系统为服务端多席位 Web 架构，沿用现有 `ModelSettingsStore` + Pi SDK）。
  * 不做后台轮询拉取余额（所有网络探测必须由管理员显式点击触发，走既有 `createPinnedMcpFetch` 安全传输）。

## 3. 信息架构决策（路线 2）

* 左下角「设置」弹窗对管理员和普通用户**保持统一轻量载体**（账户、个人偏好、管理员另含后台作业开关），彻底消除“同一设置入口两副面孔”的割裂感。
* 管理员「模型管理」参照「能力中心（`/capabilities`）」的成熟定位，升格为独立的一级桌面工作区（推荐侧栏独立一级菜单 `/models`，备选并入能力中心顶栏 Tab），释放完整宽屏空间承接双栏布局与抽屉编辑。
