# 重构聊天结果展示为轻量 `ui_render` 工具并修复工具 Schema 与校验反馈

## 背景与问题

2026-12-02 线上 `4316` 真实模型验收与后续独立会话复核暴露出三类导致聊天出图成功率偏低的深层问题：

1. **展示能力与 `bash` 执行权限强耦合**
   - 现有通用图表（`dataset-v1`）只能经 `bash` stdout 捕获 `result-dataset.v1` 后再通过 `resultRef` 渲染。
   - 不具备 `bash` 权限的前台专家（如 `synthesis-expert`）面对“把这三个数画成柱状图”或“用虚构数据演示”等请求时完全无法出图，只能退化为文本字符条。
2. **协议隐式且缺少模型自纠闭环**
   - `bash` 数据集捕获失败（例如中文行 ID 未满足内部 ASCII 正则、雷达图漏填量程）时，宿主静默退回普通文本输出，模型不知道具体失败字段，无法在当轮自纠；
   - 正文内 `berserk-ui-v1` 围栏属于单向输出，模型一旦拼错 JSON、填错列名或违反图型规则，前端直接暴露“格式有误”，模型没有修正机会。
3. **顶层 `Type.Union` 工具 Schema 在 Anthropic 协议下被擦空**
   - 离线抓包已证实：在 Pi `0.85.1` + Anthropic Messages 适配路径（当前线上默认 `kimi-for-coding`）下，顶层使用 `Type.Union([...], { type: 'object' })` 的工具参数定义会被擦为空对象 `{"type":"object","properties":{},"required":[]}`，导致模型盲传 `{}` 并反复撞宿主校验。
   - 全库排查发现受影响的不止 `task_resource_query`，还包括 `annotation_read`、`annotation_action` 与 `spatial_analyze`。

## 目标与产品原则

1. **画图成为前台 Agent 的通用表达能力，数据来源透明分级**
   - 一个前台专家在正文里合理表达的内容（用户直接给出的数值、明确标注的演示数据、分析预测与上下文整理），原则上都可以用交互式图表和表格表达，不再依赖 `bash` 权限；
   - **权威数据零复述底线不变**：涉及真实业务查询（`task_resource_query`）或文件/脚本大表计算（`bash`）时，继续强制优先绑定宿主固定回执 `resultRef`，防止抄错并保留授权复查与刷新回看；
   - **来源可见**：内联数据必须显式标明来源分类（用户提供 / 演示数据 / 估算预测 / 上下文整理），严禁把未知/缺数伪造成 0，也严禁在单个组件里混用 `resultRef` 与内联数值。
2. **建立工具级校验与模型自纠闭环**
   - 引入显式 `ui_render` 工具承接新请求的展示编排，校验失败时返回字段级错误与修复建议（`ok: false`），让模型在同一回合内自动修正，提高同轮纠错后的出图成功率，分别记录首次参数合法率、最终出图率和数值正确性；
   - 同步修复 `bash` 捕获 `result-dataset.v1` 失败时的静默吞错问题，并消除中文行 ID 误杀。
3. **修复顶层 `Type.Union` 工具 Schema 兼容缺陷**
   - 将受影响工具的顶层参数改造为标准扁平 `type: "object"`，并用双协议（Anthropic Messages / OpenAI Completions）出包单测锁死回归。
4. **复用现有前端业务组件，彻底下线 `berserk-ui-v1` 围栏与 `json-render` 依赖**
   - 保留并复用现有 ECharts 五类图表、分页表格及资源指标/柱图/详情组件；
   - **彻底移除** `berserk-ui-v1` Markdown 围栏解析、SpecStream 补丁编译器以及 `@json-render/core` / `@json-render/react` 依赖，消除双轨维护负担与前端冗余包体积；
   - 不新增数据库表，旧会话正文与原工具回执（如 `ResourceResultCard`、`bash` 日志）不受影响。

## 范围边界

### 本期包含
- **P0 底座修复**：修复顶层 `Type.Union` 工具 Schema（`task_resource_query`、`annotation_read`、`annotation_action`、`spatial_analyze` 及排查其余全部工具）；修复 `bash` 数据集校验静默吞错与中文行 ID 限制。
- **P1 轻量 `ui_render` 工具**：作为通用前台表达能力对所有前台专家默认开放（不受旧专家 `allowedTools` 未勾选限制，也不依赖 `bash` / `task_resource_query`）；支持资源组件（仅 `resultRef`）与通用表格/五类图表（`resultRef` 或内联数据二选一，不可混用）；内联雷达图允许省略量程并自动按本图数据范围归一化标注（权威 `bash` 数据集保持严格 `radarScale`）；支持字段级错误返回与模型自纠；通过 Pi 原生 `toolResult.details` 持久化并在前端对话区独立呈现（不折叠进处理过程）。
- **彻底清理旧协议与提示词收敛**：彻底移除 `berserk-ui-v1` 围栏协议、`ChatMessage.tsx` 围栏拦截、`markdown-fence.ts`、`spec-stream.ts`、`ResultUiBlock.tsx` 与 `@json-render/*` 依赖（旧会话中残留围栏直接按普通 Markdown 代码块显示，零额外兼容代码）；收口 `systemPrompt` 与 `.trellis/spec/frontend/chat-result-ui.md`。

- **逐组件预览**：同次调用中，已写完、已通过校验且数据可用的组件先出现在卡片中；整次成功时原位定稿。失败或取消的预览不能成为成功历史。

### 本期明确不做
- 不做 `ui_render_widget`（自由 HTML/CSS/JS 沙盒 `<iframe>`）。
- 不做 `ui_patch`（跨轮局部组件更新）、`ui_compose`（长报告混排工具）或前端 `computed` 本地公式引擎。

- 不新增独立的结果数据库表或独立结果下载接口。

## 验收标准

1. **工具 Schema 协议回归**：在 Anthropic Messages 和 OpenAI Completions 两条出网载荷测试中，所有带参数工具（含 `task_resource_query`、`annotation_read`、`annotation_action`、`spatial_analyze`、`ui_render`）的顶层 `input_schema` 均为 `type: "object"` 且 `properties` 非空；每个引用都能解析到已发送的定义。
2. **无 `bash` 专家成功出图**：不具备 `bash` 的前台专家（如 `synthesis-expert`）面对“将用户给出的三个数画柱图”或“生成虚构演示数据画图”请求时，单轮调用 `ui_render` 即可在聊天正文区渲染交互式图表与表格，且清晰标注数据来源；刷新/重启后一致恢复。
3. **权威引用零复述与权限复查**：`task_resource_query` 与 `bash` 文件计算结果通过 `ui_render` 的 `resultRef` 绑定渲染，不经过模型复述原始行数据；原文件被修改或服务重启后仍显示固定版本；撤权或缺少授权证据时给出明确不可用提示。
4. **校验自纠闭环**：当模型向 `ui_render` 提交非法参数（如混用 `resultRef` 与内联数据、饼图多系列、标签与数值长度不齐、引用不存在的列）或向 `bash` 输出损坏的 `result-dataset.v1` 时，宿主返回精确字段报错，模型可据此当轮重试成功；最终界面不把失败尝试暴露为破损组件。
5. **彻底清理旧协议与防过度触发**：代码库不再依赖 `@json-render/core` / `@json-render/react` 及 `berserk-ui-v1` 解析链路；旧会话可正常打开且正文与工具卡可读；普通问答、纯文字资源核对及常规文件脚本不会误触发 `ui_render`。
6. **流式可见性**：在图表组件闭合后、表格参数与工具调用结束前暂停提供方，桌面浏览器已经绘出真实柱图；放行后同一卡片出现表格，刷新后仅保留一张成功卡。半个数字、未授权引用、失败或取消的调用不得成为有效结果。
7. **质量门禁**：`npm run typecheck`、`npm run lint`、`npm run build`、相关 Vitest、桌面 Playwright E2E 及真实模型复验全部通过。
