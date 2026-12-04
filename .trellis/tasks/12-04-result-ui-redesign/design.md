# 技术设计方案

> 基于 `codex/fix-result-ui`（`7446d92`）。目标：以最小增量完成 P0 底层缺陷修复，并引入借鉴 `deepseek-harness-intelligent-ui` 核心机制的轻量 `ui_render` 工具，100% 复用现有前端图表/表格/资源组件与 Pi 原生持久化链路。

---

## 一、总体架构与数据流

```mermaid
flowchart LR
    subgraph Upstream["数据产生层（按场景分工）"]
        RQ["task_resource_query<br/>（资源查询固定回执）"]
        Bash["bash Python/脚本<br/>（大文件/真计算零复述）"]
        Inline["模型轻量内联数据<br/>（用户提供 / 演示 / 估算）"]
    end

    subgraph Tool["ui_render 工具（面向所有前台专家）"]
        Val["validateUiRender()<br/>扁平 parameters + 单源 DSL 校验"]
        Err["ok: false + 字段级错误/修复建议<br/>（模型当轮自纠）"]
        Ok["ok: true + details.uiRender<br/>（自动落盘 Pi .jsonl）"]
    end

    subgraph Runtime["宿主运行时（PiLab）"]
        SSE["实时 SSE：ui.preview → tool.completed<br/>携带 resourceResult / resultDataset / uiRender"]
        Snap["历史快照：GET /api/sessions/:id<br/>重检权限与摘要后投影"]
    end

    subgraph Web["桌面浏览器前端"]
        Promo["processGroups.ts<br/>成功 ui_render 升格为顶层可见块"]
        Comp["纯 React 直渲 UiRenderCard<br/>复用 ResourceMetrics/Bar/Details + ResultTable/Chart"]
    end

    RQ -->|resultRef + details.resourceResult| Val
    Bash -->|resultRef + details.resultDataset| Val
    Inline -->|inline + sourceKind| Val
    Val -->|校验失败| Err
    Err -.->|当轮重试| Val
    Val -->|校验通过| Ok
    Val -->|可达、闭合且获准的组件| SSE
    Ok --> SSE
    Ok --> Snap
    SSE --> Promo
    Snap --> Promo
    Promo --> Comp
```

核心设计取舍：
1. **彻底下线 `berserk-ui-v1` 与 `@json-render/*`，渲染组件全量复用**：用显式 `ui_render` 工具 + 纯 React 节点渲染器替代正文 `berserk-ui-v1` 围栏、SpecStream 补丁编译器和 `@json-render/core` / `@json-render/react`，并复用 `ResultDatasetChart.tsx`、`ResultDatasetTable.tsx`、`ResourceBar.tsx`、`ResourceResultDetails.tsx` 与授权复查 Hook。
2. **不碰 `Type.Union` 顶层雷区**：`ui_render` 与所有修复后的业务工具均采用标准扁平 `type: "object"` 顶层 Schema；`ui_render` 的组件级 props 由单源 DSL（`src/presentation/ui-catalog.ts`）驱动“工具 description 摘要 + 服务端强校验 + 前端防御校验”，不向 JSON Schema 塞巨型 `anyOf`。
3. **无新表、无新接口**：规范化后的 `UiRenderArtifact` 随 `ui_render` 的原生 `toolResult.details` 写入 Pi `.jsonl`，实时经 `tool.completed` SSE 下发，刷新/重进经现有 `GET /api/sessions/:id` 投影恢复。

---

## 二、模块 A（P0）：工具 Schema 兼容与 `bash` 校验反馈修复

### 2.1 修复所有顶层 `Type.Union` 工具 Schema

在 Pi `0.85.1` 的 Anthropic Messages 适配路径下，顶层 `Type.Union([...], { type: 'object' })` 缺少顶层 `properties` 会被转换为 `{ type: "object", properties: {}, required: [] }`，导致模型看不到任何参数字段。

**全库受影响工具清单（基于 `7446d92` 核查）**：

| 工具 | 当前位置 | 改造方式 |
| --- | --- | --- |
| `task_resource_query` | `src/contracts/resource-results.ts:20` | 改为顶层 `Type.Object`：`operation` 设为必填枚举 `'query' \| 'read' \| 'summarize'`，其余分支字段以 `Type.Optional` 平铺并附中文 `description`；`execute()` 入口继续用原严格的 `resourceRequestValid(params)` 分支校验并返回可读报错 |
| `annotation_read` | `src/pi/annotation-tools.ts:122` | 改为顶层 `Type.Object`：`mode` 设为必填枚举 `'draft' \| 'reference' \| 'read' \| 'compare' \| 'receipt'`，其余字段平铺为可选，执行前按 `mode` 走原严格校验 |
| `annotation_action` | `src/pi/annotation-tools.ts:112,171` | 改为顶层 `Type.Object`：`action` 设为必填枚举（按 `canSetCurrent` 动态决定是否含 `'set_current'`），对模型出包展开局部引用以兼容适配器丢弃顶层 `$defs`，执行前保留原 `actionSchema` 严格校验 |
| `spatial_analyze` | `src/pi/spatial-tools.ts:29,45,72` | 改为顶层 `Type.Object`：`operation` 设为必填枚举，其余字段平铺为可选，执行前保留原 `spatialAnalyzeSchema` 严格校验 |

**回归护栏**：
- 在 `tests/pi/` 新增协议出网载荷测试，分别用 `anthropic-messages` 与 `openai-completions` 两种协议构造完整前台请求，拦截发往模型的工具列表，断言：
  - 每个注册工具的顶层 `input_schema.type === 'object'`；
  - 除显式无参工具（如 `source_list`、`work_item_list`）外，每个工具的 `Object.keys(input_schema.properties)` 非空；
  - 上述四个核心工具均包含预期的判别字段（`operation` / `mode` / `action`）及关键业务字段。递归验证出网载荷中的引用可解析，并测试各工具原有的分支、权限与拒绝行为。

### 2.2 修复 `bash` 捕获 `result-dataset.v1` 的静默吞错与行 ID 限制

1. **行 ID 规则调整**（`src/contracts/result-dataset.ts`）：
   - 原实现第 36–38 行对列 ID 与行 ID 共用 `/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/`，导致中文场景下模型把 `"甲班"` 作为 `rows[].id` 时高频失败。
   - **调整**：
     - 列 ID 保留短 ASCII 标识（因图表配置 `x`/`y` 引用列 ID，且提示词将显式注明「列 ID 用英文字母/数字，如 `team`、`orders`」）；
     - **行 ID 放宽为任意非空唯一短字符串**（`1–64` 字符，`trim()` 非空，排除控制字符及 `__proto__`/`constructor`/`prototype`），允许中文如 `"甲班"`。
2. **字段级错误反馈**（`src/pi/result-dataset-receipt.ts` & `src/pi/file-tools.ts`）：
   - 将 `resultDatasetValid` 升级为同时提供 `validateResultDataset(value): { ok: true; dataset } | { ok: false; errors: string[] }`。
   - 当 `bash` 成功执行、未截断、且输出经 JSON 解析后明确带有 `"format": "result-dataset.v1"`（即模型**意图提交数据集**），但校验未通过时：
     - 不再静默退回原始文本让模型蒙在鼓里；
     - 保留普通日志路径，同时在返回给模型的 `toolResult` 文本末尾附加明确的宿主提示（例如：`[数据集未通过校验，未生成 resultRef] 请修正以下字段后重试：1) columns[0].id 必须为 ASCII 标识符；2) ...`）。
   - 普通 `bash` 输出（不带 `"format": "result-dataset.v1"`）行为 100% 不变。

---

## 三、模块 B（P1）：轻量 `ui_render` 工具与双数据模式

### 3.1 准入范围与权限边界

- `ui_render` 作为通用前台表达能力（不执行外部读写、不扩权），在 `openSession` 中对**所有前台正式对话专家**默认注册，排除 `role` 子 Agent、`active.background`、`active.service`、`authoring` 及 `this.executionMode === 'trial'`。
- **不依赖 `bash` 或 `task_resource_query`，也不受旧专家 `allowedTools` 未显式勾选 `ui_render` 的限制**：例如已发布的 `synthesis-expert` 等无沙盒专家无需回能力中心修改配置即可直接调用 `ui_render` 展示内联图表/表格（工具过滤链中对 `ui_render` 显式放行，仅检查前台准入条件）。

### 3.2 工具契约与组件目录（`src/presentation/ui-catalog.ts`）

#### 顶层 JSON Schema（`parameters`，标准扁平 `type: "object"`）
```ts
{
  type: 'object',
  additionalProperties: false,
  required: ['root', 'components'],
  properties: {
    title: { type: 'string', maxLength: 120 },
    root: { type: 'string', minLength: 1, maxLength: 40 },
    components: {
      type: 'array',
      minItems: 1,
      maxItems: 16,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['id', 'type'],
        properties: {
          id: { type: 'string', minLength: 1, maxLength: 40 },
          type: { type: 'string', enum: ['Stack', 'ResourceMetrics', 'ResourceBar', 'ResourceResultView', 'ResultTable', 'ChartView'] },
          props: { type: 'object' },
          children: { type: 'array', maxItems: 8, items: { type: 'string', minLength: 1, maxLength: 40 } },
        },
      },
    },
  },
}
```
> 说明：`components[].props` 在 JSON Schema 中保持 `{ type: 'object' }`，各组件精确字段由 `ui-catalog.ts` 单源声明并自动生成紧凑文字签名附在 `ui_render.description` 尾部，在 `execute()` 中逐字段校验并返回精确报错与修复建议。

#### 组件目录与双数据模式

| 组件 | 允许数据源 | `props` 规格 | 复用前端组件 |
| --- | --- | --- | --- |
| `Stack` | 无 | `props: {}`，必填 `children: string[]`（1–8 个互异子 ID，无环） | `.chat-result-ui-stack` |
| `ResourceMetrics` | **仅 `resultRef`** | `{ resultRef: string }`（必须指向本会话授权的成功 `task_resource_query` 回执） | 现有 `ResourceMetrics` |
| `ResourceBar` | **仅 `resultRef`** | `{ resultRef: string }` | 现有 `ResourceBar` |
| `ResourceResultView` | **仅 `resultRef`** | `{ resultRef: string, section: 'sources' \| 'details' }`（单块至多 1 个） | 现有 `ResourceResultView` |
| `ResultTable` | **`resultRef` 或 `inline` 二选一** | **引用**：`{ resultRef: string, title?: string }`<br>**内联**：`{ columns: InlineColumn[], rows: InlineRow[], provenance: InlineProvenance, title?: string }` | 现有 `ResultDatasetTable` |
| `ChartView` | **`resultRef` 或 `inline` 二选一** | **引用**：`{ kind: 'bar'\|'pie'\|'line'\|'radar'\|'scatter', resultRef: string, x: string, y: string[], horizontal?: boolean, donut?: boolean, title?: string }`<br>**内联**：见下方说明 | 现有 `ResultDatasetChart` |

当观察值的内联来源明确指向本轮附件名或工作区路径时，预览和定稿均要求改用计算回执。聊天正文直接给数、明确的估算和演示仍可使用内联。自由文字的来源说明不能独立证明数据真实性。

#### 内联数据格式设计（`inline` 模式）
为大幅降低模型填错率并保持来源透明，内联数据采用极简结构，在 `ui_render.execute()` 校验通过后**由宿主自动规范化为标准 `ResultDatasetV1` + `sourceKind`** 喂给现有 `ResultDatasetChart` / `ResultDatasetTable`：

1. **必填来源标注（`provenance`）**：
   ```ts
   {
     sourceKind: 'user_provided' | 'demo' | 'estimate' | 'context_summary', // 前端渲染清晰徽标
     source: string,   // 例如「用户本轮消息提供」「虚构演示数据」「结合前两月销量的预测」
     scope?: string,   // 可选范围说明（缺省自动补齐）
     method?: string,  // 可选口径/估算依据
   }
   ```
2. **内联表格（`ResultTable`）**：
   - `columns`: `Array<{ id?: string; label: string; type?: 'string' | 'number' | 'boolean' | 'datetime'; unit?: string }>`（允许省略 `id`，宿主自动分配 `col_0`、`col_1`……；`type` 缺省时由宿主按单元格值推断，不再因为漏写 ASCII 列 ID 失败）
   - `rows`: `Array<Array<string | number | boolean | null>>`（按列顺序的二维数组，最多 200 行 × 16 列，免去模型每行重复敲键名和手造行 ID）
3. **内联图表（`ChartView`）**：
   - **常规 4 类图（`bar` / `pie` / `line` / `radar`）**：
     ```json
     {
       "kind": "bar",
       "title": "各班组工单数",
       "labels": ["甲班", "乙班", "丙班"],
       "series": [{ "name": "工单数", "values": [12, 8, 10], "unit": "件" }],
       "horizontal": false,
       "provenance": { "sourceKind": "demo", "source": "虚构演示数据" }
     }
     ```
     - 校验规则：`labels` 非空（`radar` 至少 3 项）；每个 `series[i].values.length === labels.length`；`pie` 恰好 1 个非负系列且总和 > 0；多系列同轴单位一致；**缺失值用 `null` 保留缺口**，不自动转 0。
     - 雷达图量程处理：可选传 `scales?: Array<{ min: number; max: number; direction?: 'higher' | 'lower'; source?: string }>`；未显式传入时，由宿主按各维度的实际数值范围独立确定含零量程，全零轴采用 0 至 1并在图注标明「按本图数据范围归一化」，既支持严谨业务量程，也不再因漏写 4 个 `radarScale` 子字段而高频报错。
   - **散点图（`scatter`）**：
     ```json
     {
       "kind": "scatter",
       "title": "耗时与工单数分布",
       "xLabel": "耗时", "xUnit": "分钟",
       "yLabel": "工单数", "yUnit": "件",
       "points": [{ "label": "甲班", "x": 35, "y": 12 }, { "label": "乙班", "x": 25, "y": 8 }],
       "provenance": { "sourceKind": "user_provided", "source": "用户提供样例" }
     }
     ```
4. **互斥硬校验**：
   - 同一个 `ChartView` 或 `ResultTable` **严禁同时传入 `resultRef` 和内联字段**（`labels`/`series`/`points`/`columns`/`rows`），违者立即报错 `不能同时指定 resultRef 和内联数据，请二选一`。
   - **引用存在性提前校验**：当组件传入 `resultRef` 时，`ui_render.execute()` 直接在当前会话分支中查验该 `resultRef` 是否对应本会话获准的 `task_resource_query` 或 `bash` 回执，并提前用 `prepareDatasetChart` 验完所有列映射、单位、量程与数值规则！有错当场返回具体字段报错和修复建议，**彻底消灭“参数通过了但前端渲染时报错”的割裂**。

### 3.3 预览、定稿与模型自纠

Pi 的 `message_update/toolcall_delta` 提供本次调用的 JSON 文本分片。宿主只在符合准入条件的前台 `ui_render` 调用中观察这些分片，识别真正闭合的组件对象和已知布局。Pi 的容错解析可把数字前缀 1 暂时解析为 1，下一片才补成 12。预览须按原始 JSON 边界提取对象，复用最终组件校验与引用授权。只发布可从已知根访问的有效组件，后续尚未到达的兄弟可以等待。引用 Bash 数据集须匹配本会话、本请求和原工具调用。资源依据按既有授权重新核对。

冷启动实测中，图表模块下载曾晚于表格定稿。确认模型选择前台 `ui_render` 时，宿主随本请求现有的 `assistant.updated` 首次发送 `preparingResultUi`，让浏览器在生成参数期间加载图表模块。此提示没有业务数据；只有通过校验的组件才可上屏。

在原 SSE 连接中用 `ui.preview` 传输已核准的快照，以会话、请求和工具调用 ID 定位临时卡。只有已校验的可见内容发生变化时才更新，晚到的标题也可更新原卡。整次调用继续校验结构、引用和数据；成功的 `tool.completed` 在同一位置定稿。失败、取消、重试替换和断线恢复均清理未提交的预览。历史仅从原生成功回执恢复，提供方一次性发送参数时可直接定稿。

- **校验失败**：返回普通工具失败/非提交回执（`ok: false`），文本清晰列出每条错误与修复建议，例如：
  ```text
  界面未渲染，发现 2 处问题，请修正后重新调用 ui_render：
  - components[1].props.series[0].values：长度（2）与 labels（3）不一致
  - components[1].props.provenance.sourceKind：必填，可选 user_provided / demo / estimate / context_summary
  ```
- **校验成功**：
  - `toolResult.details.uiRender` 保存 `schemaVersion: 1`、`root`、可选 `title` 及按阅读顺序排列的有效叶子 `components`。内联叶子带规范化数据及来源类别，引用叶子仅保存 `resultRef` 和展示参数。兄弟字段 `uiRenderDigest` 绑定会话、请求、调用 ID、原参数、当次回执文字和展示结果；
  - 返回给模型的 `content` 确认标题和组件数，要求正文只补充独立结论、口径与限制，图表和明细里的数值无需复述。

### 3.4 服务端投影与前端呈现升格

1. **契约扩展**（`src/contracts/ui-render.ts` & `src/contracts/index.ts`）：
   - `PublicMessage` 新增可选字段 `uiRender?: UiRenderArtifact`；
   - `StreamEvent` 新增 `ui.preview` 事件以传递或撤回临时卡。
   - `StreamEvent` 的 `tool.completed` 新增可选字段 `uiRender?: UiRenderArtifact`。
2. **PiLab 实时与历史投影**（`src/pi/lab.ts`）：
   - `tool_execution_end` 与 `get(id)` 中统一通过 `extractUiRender(details, isError, text, args, scope)` 校验摘要并投影 `uiRender`；
   - 引用叶子在预览、执行和历史显示时按既有依据核对。资源支持同会话的已授权历史结果，Bash 数据集还须匹配同一请求和原生成功调用。
3. **前端呈现升格**（`src/web/processGroups.ts` & `src/web/ChatPresentation.tsx`）：
   - 借鉴 `file_output` 升格为 `FileGroup` 的既有机制：
     - 当 `message.role === 'tool' && message.toolName === 'ui_render' && !message.isError && message.uiRender` 时，`chatBlocks()` **不把它折叠进 `ProcessGroup`**，而是独立生成 `kind: 'ui-render'` 顶层块，直接展示在对话流中；
     - 失败或重试过程中的 `ui_render` 工具调用仍归入普通工具记录（可折叠在「处理过程」中），用户界面干净只呈现最终成功渲染的图表/表格卡片。
   - 新增纯 React 渲染组件 `src/web/result-ui/UiRenderCard.tsx`（不依赖 `@json-render/react`，直接递归遍历 `root` + `components` Map）：
     - 直接复用 `ResourceMetrics`、`ResourceBar`、`ResourceResultView`、`ResultDatasetTable`、`ResultDatasetChart`；
     - 内联数据卡片头部展示清晰的来源徽标（如「用户提供」「演示数据」「估算预测」「上下文整理」），引用数据卡片沿用既有统计时间/来源/口径头。
4. **彻底下线旧 `berserk-ui-v1` 围栏与 `@json-render/*`**：
   - 从 `experiments/harness-lab/package.json`（及锁文件）移除 `@json-render/core`、`@json-render/react`；
   - 删除 `src/presentation/resource-ui.ts`、`src/presentation/dataset-ui.ts`、`src/web/result-ui/markdown-fence.ts`、`src/web/result-ui/spec-stream.ts`、`src/web/result-ui/ResultUiBlock.tsx`；
   - 清理 `ChatMessage.tsx` 中的 `ReplyPre` 围栏拦截及旧围栏单测（`tests/result-ui-stream.test.ts`、`tests/web/result-ui-markdown.test.ts`），并将 `scripts/measure-chat-input.mjs` 同步切到 `ui_render`；
   - **历史会话中已落盘的旧 `berserk-ui-v1` 围栏处理（已拍板：彻底清理）**：旧会话可正常加载，正文与工具卡（`ResourceResultCard`、`bash` 日志）完整保留；前端对旧 `berserk-ui-v1` 围栏不做任何特殊拦截，直接按普通 Markdown 代码块显示，保持零兼容代码负担；
   - 新请求 `systemPrompt` 移除所有 `berserk-ui-v1` 围栏与 JSON Patch 说明，改为 3–4 行极简指引：
     - 仅在图表、表格或可视化能比纯文本更清晰表达时调用 `ui_render`；普通问答、纯文字核对、常规脚本继续用普通 Markdown/命令输出；
     - 有业务查询（`task_resource_query`）或文件计算（`bash` 输出 `result-dataset.v1`）结果时必须传 `resultRef`，不重新抄写数据；用户直接给数、演示或估算可用内联数据并如实填写 `sourceKind`；
     - 保持 `lab.ts` 资源口径规则一致（不得把相关说成已分配或把未知说成 0；调用 `ui_render` 展示资源后正文给结论/口径/限制，未调用时正文答全名单/数量/状态/限制）。

---

## 四、兼容性与回滚

- **数据影响**：无 SQLite schema 变更；历史会话文件可正常打开，正文、原工具结果卡与 `bash` 日志不受影响；历史会话中的旧 `berserk-ui-v1` 展示块不再渲染为图表（已知并主动接受的清理取舍）。
- **回滚策略**：若需回退，只需回退代码发布目录；历史消息中已保存的 `ui_render` `toolResult` 在旧版前端会退化为普通折叠工具记录，不破坏会话加载与正文阅读。

---

## 五、已确认的架构决策

以下 3 项关键边界已于 2026-12-04 审阅确认：

1. **专家白名单（`allowedTools`）与 `ui_render`**：`ui_render` 作为通用前台表达工具，对**所有前台专家**默认开放（不受 `expert.allowedTools` 裁剪影响，无需修改已发布专家配置），仅排除子 Agent、后台、服务预处理、创作模式与隔离试用。
2. **雷达图量程规则**：内联雷达图允许省略 `scales`（未传时按本图各轴数据范围自动归一化，并在图注标明「按本图数据范围归一化」；若传了 `scales` 则按声明量程严格校验）；`bash` 权威数据集继续保持严格的 `radarScale` 校验。
3. **旧 `berserk-ui-v1` 围栏清理**：彻底移除 `ReplyPre` 围栏拦截、`markdown-fence.ts`、`spec-stream.ts`、`ResultUiBlock.tsx` 与 `@json-render/*` 依赖，不做任何特殊降级包装，历史残留围栏直接按普通 Markdown 代码块显示，零额外代码。
