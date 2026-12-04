# 实施计划

> 严格按阶段推进，每个阶段均可独立通过类型检查、单测与回归验证。已根据用户审阅将完整组件的流式预览列入本次实施。

## Phase 1：P0 底层缺陷修复（工具 Schema + `bash` 纠错反馈）

1. **扁平化顶层 `Type.Union` 工具 Schema**
   - 修改 `experiments/harness-lab/src/pi/task-resource-tools.ts` 的模型注册契约（`task_resource_query`），服务与历史继续使用 `contracts/resource-results.ts` 中的原始严格结构；
   - 修改 `experiments/harness-lab/src/pi/annotation-tools.ts`（`annotation_read`、`annotation_action`）；
   - 修改 `experiments/harness-lab/src/pi/spatial-tools.ts`（`spatial_analyze`）；
   - 核对其余全部已注册工具（含 `collaboration-tools.ts`、`authoring-tools.ts`、`command-tools.ts`、`task-information-tools.ts`）确认无其他顶层 `Type.Union`；
   - 执行入口保留原严格业务校验并输出清晰的字段错误。
2. **修复 `bash` 数据集校验静默吞错与行 ID 规则**
   - 修改 `experiments/harness-lab/src/contracts/result-dataset.ts`：放宽 `rows[].id` 支持非空唯一短字符串（含中文），新增 `validateResultDataset()` 返回精确字段错误列表；
   - 修改 `experiments/harness-lab/src/pi/result-dataset-receipt.ts` 与 `src/pi/file-tools.ts`：识别带 `"format": "result-dataset.v1"` 的失败输出并向模型返回字段级报错提示（普通命令输出保持原样）。
3. **Phase 1 验证**
   - 新增双协议（`anthropic-messages` + `openai-completions`）工具 Schema 出包单测；
   - 扩充 `tests/pi/result-dataset.test.ts` 覆盖中文行 ID 成功捕获、畸形数据集返回具体字段错误、以及原 `task-resource.test.ts` / `annotations` / `spatial` 回归。

## Phase 2：`ui_render` 协议契约、目录 DSL 与服务端工具实现

1. **定义共享契约与单源目录**
   - 新增 `experiments/harness-lab/src/contracts/ui-render.ts`：`UiRenderArtifact` 类型、来源与结构校验；摘要和原生回执配对放在 Pi 工具层；
   - 新增 `experiments/harness-lab/src/presentation/ui-catalog.ts`：组件白名单、单源 props DSL、按同一组结构生成工具说明、以及 `validateUiRender()`（含内联数据规范化、`resultRef` 与内联互斥检查、复用 `prepareDatasetChart` 做图表前置校验）。
2. **实现并注册 `ui_render` 工具**
   - 新增 `experiments/harness-lab/src/pi/ui-render-tool.ts`：`execute()` 查验同会话 `resultRef` 存在性与授权、执行完整校验、返回 `ok: false` 字段报错或写入 `toolResult.details.uiRender`；
   - 修改 `experiments/harness-lab/src/contracts/index.ts` 与 `src/pi/lab.ts`：在有效前台调用的参数流中提取完整组件、校验依赖并发送临时 `ui.preview`，在 `PublicMessage` 和 `tool.completed` 投影已定稿的 `uiRender`，向所有符合前台准入条件的会话默认注册 `ui_render`（放行不受 `expert.allowedTools` 裁剪，不依赖 `bash` / `task_resource_query`）。
3. **Phase 2 验证**
   - 新增 `tests/ui-render-catalog.test.ts` 与 `tests/pi/ui-render.test.ts`：覆盖内联表格/五类图表、引用模式、`resultRef` 与内联混用拒绝、字段错误返回与模型当轮自纠、无 `bash` 专家出图、重启历史恢复及跨会话/撤权拦截。

## Phase 3：前端升格渲染、彻底下线 `berserk-ui-v1` 与提示词收敛

1. **前端独立呈现与组件复用**
   - 修改 `experiments/harness-lab/src/web/useChat.ts`：在模型选用 `ui_render` 时预加载图表模块，在 `ui.preview` 事件中展示本次调用的临时卡，在 `tool.completed` 原位定稿，撤销失败、取消和失效预览；
   - 修改 `experiments/harness-lab/src/web/processGroups.ts` 与 `src/web/ChatPresentation.tsx`：将成功的 `ui_render` 结果升格为顶层可见块 `kind: 'ui-render'`，不被折叠进「处理过程」，失败/重试尝试保持在过程记录内；
   - 新增纯 React 渲染组件 `experiments/harness-lab/src/web/result-ui/UiRenderCard.tsx`：复用 `ResourceMetrics`、`ResourceBar`、`ResourceResultView`、`ResultDatasetTable`、`ResultDatasetChart`，为内联数据渲染清晰来源徽标。
2. **彻底移除 `berserk-ui-v1` 与 `@json-render/*` 依赖**
   - 从 `experiments/harness-lab/package.json` 卸载 `@json-render/core` 与 `@json-render/react` 并更新锁文件；
   - 删除 `src/presentation/resource-ui.ts`、`src/presentation/dataset-ui.ts`、`src/web/result-ui/markdown-fence.ts`、`src/web/result-ui/spec-stream.ts`、`src/web/result-ui/ResultUiBlock.tsx`；
   - 彻底清理 `ChatMessage.tsx` 中的 `ReplyPre` 围栏拦截，不做任何特殊降级包装（历史残留 `berserk-ui-v1` 直接按普通 Markdown 代码块显示）；
   - 删除旧围栏单测（`tests/result-ui-stream.test.ts`、`tests/web/result-ui-markdown.test.ts`）并同步更新 `scripts/measure-chat-input.mjs`。
3. **精简 `systemPrompt` 与同步规范**
   - 精简 `experiments/harness-lab/src/presentation/result-ui-instructions.ts` 与 `src/pi/lab.ts`：新请求不再注入任何 `berserk-ui-v1` 围栏语法，只保留精简表达边界、`bash` 大数据计算约定及对齐后的资源正文规则；
   - 更新 `.trellis/spec/frontend/chat-result-ui.md`。

## Phase 4：全套质量门禁与真实模型复验

1. 运行 `experiments/harness-lab` 质量检查：
   - `npm run typecheck`
   - `npm run lint`（含 `scripts/check-boundaries.mjs`）
   - 全量受影响 Vitest（协议 Schema、资源查询、标注/空间回归、`bash` 数据集、`ui_render` 校验与回放）
   - `npm run build`（核对浏览器产物已去除旧渲染器和其引入的依赖）
2. 桌面端 Playwright E2E：
   - 全面改写/更新三项 E2E（`result-ui.spec.ts`、`result-dataset.spec.ts`、`resource-result-details.spec.ts`），覆盖：无 `bash` 专家内联出图与来源徽标、暂停模型参数流观察真实柱图（包含按 1 / 2 分片的 12）并核实放行表格与刷新去重、`ui_render` 参数报错后模型当轮自纠成功、`task_resource_query` 与 `bash` 引用模式出图及刷新/重启/撤权恢复、桌面窄栏与键盘展开。
3. 在部署机独立临时数据根进行真实模型复验，包括无 `bash` 的 `synthesis-expert`、资源查询与五图组合，记录首调有效率、同轮重试、预览及定稿时序。生产切换另行安排。

## 2026-12-04 实施与验收记录

`codex/fix-result-ui` 基于 `7446d92`。本次改动在工作树中实施，部署机仅运行候选代码的隔离副本。模型设置沿用 4316 实例，验收全部使用合成文件、标注、账号与独立新会话。Bash 在部署机的 `berserk-file-runtime:w01-5` Docker 镜像中实际执行。Chrome 通过回环 SSH 隧道访问独立构建。模型原始结果、进程终态、浏览器实际画出 SVG 分别核对。

### 实现与回放

- 六种展示组件共用一个原生 `ui_render`。全体正式前台专家都能直接展示有来源的用户数据、演示数据和估算。资源引用延用同会话的原始授权；文件汇总通过本请求的 Bash 回执引用固定值。数据集行 ID 支持中文。
- 参数按原始 JSON 的闭合边界扫描。工具名或调用 ID 后到时按 Pi 的内容索引补齐，服务端只下发已授权且校验通过的组件。选择工具时浏览器即可预加载图表模块。成功的整卡原位定稿，失效、失败、取消和断线均可撤回预览。
- 历史摘要绑定原始参数、当次回执文字、展示结果和会话/请求/调用。修改回执措辞不影响旧卡。历史 `berserk-ui-v1` 按普通 Markdown 代码块显示，既有工具记录仍可读取。移除了旧解析器和两个 `@json-render` 直接依赖。
- `task_resource_query`、`annotation_read`、`annotation_action`、`spatial_analyze` 的线协议发送标准对象和可解析的字段引用，宿主执行仍按原操作严格校验。明确声明的非法 Bash 数据集给模型提供字段错误，普通 stdout 继续使用原通道。

### 桌面浏览器的实际时序

以下为真实 `kimi-for-coding`，以点击发送为起点，单位为秒。每次使用独立会话和冷启动 Chromium，综合专家没有 Bash 权限。柱图时间以 SVG 中两根柱的实际高度比等于 12∶8 为准，表格时间以两行文本都可见为准。每次刷新均恢复一张成功卡片，显示“用户提供”。

| 观测 | 首次服务端预览 | 柱图可见 | 表格可见 | 卡片定稿 | 回复结束 |
| --- | ---: | ---: | ---: | ---: | ---: |
| 开发中首次观测 | 6.896，只含柱图 | 8.485 | 9.174 | 9.182 | 12.188 |
| 冷加载复测 | 6.467，只含柱图 | 7.738 | 7.659 | 7.659 | 11.594 |
| 按需预加载后，第 1 次 | 5.799，图表同批 | 5.827 | 5.799 | 5.801 | 8.538 |
| 按需预加载后，第 2 次 | 4.431，图表同批 | 4.742 | 4.431 | 4.431 | 8.439 |
| 按需预加载后，第 3 次 | 3.847，图表同批 | 3.870 | 3.847 | 3.870 | 6.890 |

首次观察到同一张卡先出柱图再添表格。冷加载复测时，服务端提前送到柱图，浏览器下载绘图库的时间超过了两批数据之间的间隔，因此增加按需预加载。提供方成批给出有效组件，或根布局较晚抵达时，浏览器仍可能在同一帧收到图表与表格。不能由 SSE 先后推断 SVG 已绘制。可控浏览器回归在数字 `1|2` 和柱图/表格之间分别暂停，验证预加载不会提前显示残缺值、柱图可早于表格和工具完成、原 DOM 节点及已展开明细在定稿后保留。

### 独立模型用例的输入

- 内联用例使用无 Bash 的 `synthesis-expert`，发送“甲班12件、乙班8件，请把我提供的两项数值放进聊天里同一张卡，先画柱图再显示核对表，标明数据来源。”演示对照要求模型虚构三个班组的订单数并标为演示。
- 资源用例选中固定标注版本，包含检修车甲、保障车乙和服务站丙，三项均有任务分配声明，实体总数和可用状态未知。要求查询该版本、共用一份结果显示指标/分类柱图/可展开明细，并用一句话说明范围。文字对照只要求核对名单、数量、状态及限制。
- 工单用例上传 `工单.csv`，甲班三行分别为 5、4、3，乙班两行分别为 2、6。要求以 Bash 实际读取，用 Python 标准库按班组汇总工单数，共用计算回执画柱图和表格。常规脚本对照只要求 Bash 读前三行并以文字返回。
- 五图用例上传 `班组表现.csv`，三队工单数为 12、8、10，耗时为 35、25、30 分钟。要求一次 Bash 数据集支撑柱、饼、日期折线、三个百分制指标的雷达、耗时与工单数散点及核对表，保留带时区日期及雷达量程。普通文字对照只问“一句话解释什么是中位数”。

### 纠错与限制的实测证据

- 开发中的资源用例有一次将 Stack 写成空布局，模型收到 `components[0].children` 后第二次调用成功。五图用例有一次把量程写进引用组件的 `props.scales`，修正后又因数据集缺雷达量程被拒，模型重新生成 Bash 回执，第三次 `ui_render` 才成功。历史只保留一张成功卡，失败工具记录可复核。
- 一次 Bash 将 `cat 工单.csv` 和数据集打印放在同一命令里，stdout 含额外正文，模型随后重新运行并取得正确的 12/8。另有两次工单探测分别因验收脚本拒绝命令或等待人工批准超时而没有执行 Bash。这些样本单列，均未算作 stdout 格式错误。脚本在隔离范围内核对只读命令后重跑。
- 一次工单用例绕过计算回执，使用 `read` 后取 `sourceKind: user_provided`、`source: 工单.csv` 内联复述。尽管数值恰好正确，该次权威数据验收失败。据此为明确指向本轮附件的观察值补上预览和执行校验；错误定位到 `props.provenance.source` 并要求改用本轮 Bash 回执。直接给在聊天里的数值以及明确的演示与估算仍可内联。宿主可以核对明确引用的文件身份，无法独立证明模型自由书写的任意来源描述真实。
- 部署机配置同时列出 `kimi-for-coding`（默认，Anthropic Messages）和 `deepseek-v4.1-flash`（OpenAI Completions）。后一模型的独立“只回复收到”请求在工具调用前失败。相同配置的最小请求返回 HTTP 401，上游原文如下。所有正向实测由 Kimi 完成。

```json
{"error":{"code":"AuthenticationError","message":"The API key doesn't exist. Request id: 0217963665968124734107e4eb0a0b12bf77ca328af219870eec4","param":"","type":"Unauthorized"}}
```

### 带附件来源校验的九个独立会话

下表列出 Kimi 在部署机的原生工具链。三列时间分别为首次非空预览、成功的工具定稿和请求终态，从该次请求开始计秒。这里测到的是宿主事件，实际绘制时间见上方 Chrome 表。普通 Bash 探查与模型重试分别计数。

| 输入 | 实际工具与重试 | 预览 / 定稿 / 终态（秒） | 最终核对 |
| --- | --- | --- | --- |
| 综合专家，正文给 12/8 | `ui_render` 1，重试 0；执行清单无 Bash | 5.079 / 5.105 / 7.844 | 同卡柱图和表格，标为用户提供。 |
| 虚构三个班组 | `ui_render` 1，重试 0 | 4.790 / 4.812 / 6.968 | 演示柱图为 12、18、9，来源类别为 `demo`。 |
| 固定资源版本 | `task_resource_query` 2 次均成功，`ui_render` 1，失败 0 | 8.102 / 8.202 / 10.903 | 指标、分类柱图、折叠明细共用一条固定引用。两车一设施，实体总数未知。正文没有重列分类小计，但以“三项”重复了记录总数。其他独立复测还出现过重复 2/1 和名单，严格正文标准部分通过。 |
| 工单求和，第 1 次 | `bash` 1、`ui_render` 1，重试 0 | 7.996 / 8.017 / 10.035 | 固定回执为甲班 12、乙班 8，柱图/表格同源。改写 CSV 并重启后原数据及卡片相同。 |
| 工单求和，第 2 次 | `bash` 2、`ui_render` 2。首次 stdout 混杂，首次卡片标成附件内联被拦；两工具各补 1 次 | 13.376 / 13.384 / 15.845 | 后续正确绑定固定回执，但脚本按行计数得 3、2。改写和重启仍保留 3、2。回执链通过，题目要求的求和失败。 |
| 五种图和表 | `bash` 2（探查、计算），`ui_render` 1，重试 0 | 9.852 / 12.522 / 15.912 | 一次调用依次预览柱、饼、折线、雷达、散点、表格。同一回执、源文件改写及重启回放通过。 |
| 中位数纯文字 | 无工具 | — / — / 2.214 | 普通中文答案，无结果卡。 |
| 只读 CSV 前三行 | `bash` 1，重试 0 | — / — / 4.711 | 返回表头及前两条记录，普通 stdout，无数据集或结果卡。 |
| 固定资源纯文字核对 | `annotation_read` 3，中间 1 次字段错误后同轮修正 | — / — / 12.742 | Markdown 列出三项名称、类别、数量、任务分配声明及无法认定可用的限制，无结果卡。另一次对照直接使用 `task_resource_query` 1 次，结果相同。 |

六个要求出卡的会话里，首次 `ui_render` 参数有效 **5/6**，最终形成卡片 **6/6**。三条纯文本对照误触发 **0/3**。这些指标仅描述表内样本；固定回执可以忠实保留一段写错口径的计算。

五图细查：同一次调用在 9.852 秒出现柱图，10.750 秒加入饼图，10.774 秒加入日期折线，11.698 秒加入雷达，12.476 秒加入散点，12.494 秒加入表格。原始值复核为 40% / 26.7% / 33.3%，折线 12 / 8 / 10，散点 (35,12) / (25,8) / (30,10)。三个雷达轴的范围均为 0–100、方向 `higher`，注明“本次样例约定”。文件用例均未调用 `file_output`，桌面回归另外核对了键盘、原值明细、分页、资源撤权与窄栏滚动。

### Bash stdout 判断

九会话表内的两次工单、一次五图、一次读前三行共实际执行 Bash **6 次**。4 次试图提交数据集，其中 3 次捕获有效回执（381、532、1,509 字节），另 1 次混入额外文本（579 字节）并重试。其余 2 次是正常文本输出（165、35 字节）。核对了真实执行日志，Python 警告和超 48 KiB 均为 0；表内 3/2 的错误是计算口径问题。开发中另一次独立工单会话也把 CSV 文本和 JSON 打在同一 stdout。

**已达到重新评估独立数据集提交通道的条件，建议建 Issue。** 两次独立混流都导致无法直接获取数据集回执。当前通道仍能承载小型计算并支持模型纠错，设计 Issue 应针对“普通日志与结构化提交共用出口”这一实测问题。计数代替求和、资源正文重复应分别记录。此分支沿用 Bash 通道。

带空格文件名与路径的补充回归后，又用相同提示及原始 CSV 新开一条真实会话：两次 Bash 分别产生 62 字节的探查文本和 413 字节的有效数据集，`ui_render` 首次成功。甲班 12、乙班 8，修改文件并重启仍一致。此条单列于九会话之外。三次相同的工单输入中，两次按数量列求和，一次按行计数。

### 质量检查与环境回执

| 项目 | 结果 |
| --- | --- |
| 本机 TypeScript、ESLint、依赖边界、生产构建 | 全部通过。ESLint 保留 `InteractionCard.tsx` 两条既有 ref 警告；Vite 保留大于 500 kB 的构建块提示。浏览器产物中未检出 `@json-render`、`SpecStream` 或 `zod`。 |
| 全库 Vitest | 2,223 通过，5 跳过，2 失败。相同 Node 与依赖在干净的 `7446d92` 快照上独立重现这两项：`model-config` 的小上下文参数断言和 `pi/transport` 的 HTTP 心跳重试次数断言。 |
| Linux Node 24.14.0 / Pi 0.85.1 | 生产构建通过。9 个受影响 Vitest 文件共 97 项通过；最后的文件名边界修正又在 3 文件、24 项中通过，并重跑生产构建。 |
| 桌面 Chromium | 3 项端到端回归通过。覆盖半个数字、图先表后、原位定稿、失败后重试、取消、恢复、跨会话/撤权、源码文件改写、窄栏和键盘。浏览器中的确定性五图回归执行真实 Python，Docker 控制层使用替身；上表真实模型验收使用部署机本地 Docker。 |
| 隔离清理及线上观测 | 模型和构建使用部署机私有 `/tmp/axon-fix-ui-1CwMcN`。确认 19664 已退出后删除整个目录并核实清理成功。本任务未切换或重启生产。预检时现役目录为 `axon-source-refresh-a6d16b2-DMiv73vF`，收尾时已为 `/home/ubuntu/axon/4316/releases/axon-4316-java17-23d15c6`。现场 `axon-4316.service` 为 active，PID `3144941`，健康接口 HTTP 200。两套现役包锁文件 SHA-256 相同，均为 `024ed31aa3b5a98a6690c2379c17ebcbe3b6f6b4153ca76c3f4cb021582f88d7`，Pi 0.85.1、ECharts 6.1.0、Vite 7.3.6 一致。此次没有生产发布或切换备份。 |
| 源码对应关系 | Linux 和本地最终文件 SHA-256 一致。`src/pi/lab.ts` 为 `ced15af424c9`，`src/pi/ui-render-tool.ts` 为 `e9bc509c9f46`，`src/presentation/ui-catalog.ts` 为 `01c09ed0c40b`（列前 12 位）。 |

确认结构化记录含 10 条模型用例与 5 条浏览器时间线后，已清理本机的验收临时目录和用于重现基线失败的临时源码快照。

完整的合成输入、工具调用、错误回执、组件及数据引用、模型正文、stdout 字节数和浏览器时间线已保存在[真实模型验收数据](real-model-evidence.json)。实现与相关自动化回归通过，真实模型验收判为**部分通过**，保留工单语义口径、资源正文重复及提供方分片差异三项观测。

## 2026-12-04 主线合并与 4316 发布

北京时间 15:28:46，`axon-4316.service` 运行合并版本 `b6d0a46`。修复提交为 `76b1c31`，合并前的本地 `main` 为 `b951ee1`。以下核验使用生产只读入口和停服备份副本。人工使用验收待进行。

| 项目 | 现场核验 |
| --- | --- |
| 版本与进程 | 现役目录为 `/home/ubuntu/axon/4316/releases/axon-result-ui-b6d0a46-uWpAvHlK`，PID `3163186`。前版为 `/home/ubuntu/axon/4316/releases/axon-4316-java17-23d15c6`，原 PID `3144941`。停服至新服务健康共 10.21 秒，复查自动重启次数为 0。 |
| 候选与兼容性 | 对照合并提交核验 861 个文件，749 个实际安装的 Linux 包均匹配锁文件。现役清单沿用过早的版本标签，7 个有差异的文件逐一确认与旧提交 `a6d16b2` 相同。候选使用合并后的源码，保留线上 `launch.mts` 的 0600 权限、`start.sh` 的 0755 权限、模型清单及 67 个现役清单字段，Java 17 镜像摘要一致。 |
| 构建与测试 | 合并后的 TypeScript、ESLint 和依赖边界检查通过。Linux 14 个 Vitest 文件、163 项测试以及生产构建通过。桌面 Chromium 三项端到端回归通过。 |
| 冷备与配置 | 切换前活动前台请求和运行或排队的后台作业均为 0。`/srv/axon-archive/axon-result-ui-b6d0a46-uWpAvHlK/` 保存现役配置、冷停数据、systemd 单元、旧程序与静态文件、回滚指针和运行日志。比对了备份与源文件，旧版依赖随原发布目录保留。席位预检按现役启动器加载环境文件及实例凭证，在一致副本和冷备上均为 0 问题。已核对私有配置逐文件指纹和权限，停用变量 `LAB_RESULT_UI_ENABLED` 缺省。 |
| 服务与登录 | `systemctl is-active` 为 `active`，`/api/health`、`/` 和 `/login` 返回 200。24 个新构建文件，含为已打开标签页保留的旧资源共 48 个文件，HTTP 内容逐字节一致。通过用户本机隧道用 Chrome 打开登录页，确认 6 个业务席位、1 个管理员入口、密码框及页面脚本运行正常。匿名任务接口返回 401。 |
| 数据与历史 | 数据库版本 24，5 个 SQLite 库均通过 `quick_check`。7 个账号、6 个席位、45 个任务、14 条会话关联及既有角色、模型偏好逐行内容一致，共享模型设置指纹一致。56 份历史会话逐文件 SHA-256 一致。使用新版原生读取器在备份副本上重新打开全部 56 份，包含先前给出的两个会话，并核对 2 份含旧资源围栏、3 份含旧数据集围栏的会话。旧围栏在新版按 Markdown 代码块展示。 |

部署机归档中的 `verification.json`、`native-history-read.json` 和 `desktop-login.json` 分别保存切换、历史读取和桌面入口的核验结果。真实模型用例和计算口径的已知限制见上一节。
