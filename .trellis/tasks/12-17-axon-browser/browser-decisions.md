# Browser 技术方案调研与设计决策

[总规划](prd.md) · [阅读能力规划](reading-roadmap.md) · [R1 设计](../archive/2026-12/12-17-axon-browser-r1/design.md) · [T12 评测](../archive/2026-12/12-17-axon-browser-r1/research/water-ops.md)

## 当前决定

R1 只向模型提供一个网页读取工具 `browser_read`。快照是某一时刻采集的页面信息，可以作为读取或操作工具的返回值。截图是像素图像。三个概念分别描述调用入口、状态数据和图像。

[Pi 工具](../../../apps/axon/src/pi/browser-read.ts)首次被调用时请求[扩展采集器](../../../apps/axon/extension/extract.js)读取授权范围，返回来源、采集时间、内容块和覆盖情况。同一轮同段重复调用复用结果。新一轮首次调用重新采集。用户手动更改页面后，询问现状需要再次调用工具。提示词引导模型作出这一判断，不能保证每次都调用。仅划词提问走摘录路径，不附带整页读取权限。

| 要解决的问题 | 需要看到的信息 | 示例 |
| --- | --- | --- |
| 当前水位是否超警 | 阅读快照保留表头、单位、数值和缺失信息 | 南桥 6.42 米，警戒值 6.50 米 |
| 怎样查昨天的水位 | 操作快照提供可见控件、状态和仅在目标文档有效的元素引用 | 日期输入框、查询按钮、加载提示 |

两种视图可以共用采集逻辑。R2 借鉴操作后自动观察，默认随操作结果返回轻量状态。查询仍在加载时明确报告，不能将点击已发出当作查询成功。可能改变页面的操作发生后，旧的同轮读取缓存失效。引用过期则重新观察，页面或授权变化时先复核权限。详细正文按需读取。

## 模块边界

扩展负责目标文档验证、页面感知和结构化采集，Web 只在活动会话内转发授权请求。Pi 适配层校验结果、组织工具输出，模型负责业务理解。浏览器侧不引入独立 Agent 循环、持久快照库或多驱动框架。复用成熟方案时先核对行为和权限成本，可按需采用接口或算法。

## 设计依据

以下为公开文档和项目设计，未对各项目做同场景性能排名。借鉴设计不要求引入整套依赖。

| 来源 | 可核对的做法 | Axon 取舍 |
| --- | --- | --- |
| [Anthropic Browser Use](https://platform.claude.com/docs/en/agents-and-tools/tool-use/browser-use-tool) | get_page_text 获取正文，read_page 可按引用读取局部结构 | 区分阅读和定位需求。长页优先验证局部读取 |
| [Playwright MCP](https://playwright.dev/mcp/snapshots) | 无障碍树包含元素引用，多数操作自动返回快照，也可显式观察 | R2 默认随操作返回轻量状态，避免每次重发全文 |
| [Chrome DevTools MCP](https://github.com/ChromeDevTools/chrome-devtools-mcp/blob/main/docs/tool-reference.md) | 部分操作的 includeSnapshot 默认关闭 | 作为操作后返回成本的对照 |
| [Nanobrowser](https://github.com/nanobrowser/nanobrowser/blob/master/AGENTS.md) | 分离浏览器控制与 Agent，元素引用绑定文档，敏感操作受限 | 沿用 Pi、现有授权和审批，验证本地驱动的权限及部署成本 |
| [Playwright Frames](https://playwright.dev/docs/frames) | 独立定位子文档 | 先评估授权范围内的同源子文档，跨域访问另议 |
| [OpenAI Computer Use](https://developers.openai.com/api/docs/guides/tools-computer-use) | 截图用于视觉观察 | 后续具备视觉能力且获得截图授权时再补充，当前明确报告画布缺失 |
| [agent-browser](https://agent-browser.dev/diffing) | 支持显式比较两份快照 | 暂缓跨轮 Diff、Hash 和持续监听 |

## 轮次边界与选型

R1 剩余阅读增强限定在[已有 T12](../archive/2026-12/12-17-axon-browser-r1/implement.md#t12-阅读增强验收)，限标准 HTML 合并表格、超长页续读或局部读取、同源 iframe。三项已完成[合成页面验证](../archive/2026-12/12-17-axon-browser-r1/research/water-ops.md#t12-阅读增强复测)，生产试点待定。R3 保留托管浏览器规划。

R2 开发前用同一个水情查询场景比较两种接口。一个读取工具带视图参数，或保留 browser_read 并单设 browser_snapshot。先让模型回答当前水位，再选择日期、查询、等待结果、读取新表格。加入用户手动切换时次和旧引用失效两种情况。记录误用工具次数、额外模型往返、上下文用量、是否误用旧值，以及驱动权限与部署成本。若单工具满足两类任务，优先保留单入口。该比较属于 R2 选型，不新增建设轮次。
