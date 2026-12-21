# Snapshot 采集策略对比 · 评审稿

[架构边界](../design.md) · [Snapshot 契约](../snapshot.md) · [上轮实验](framework-results.md)

**建议以 A 为基线，按 B 设计补充路径，暂缓 C。** 使用同一个 Puppeteer 驱动。A 是 B 未触发补采时的正常路径。只在验证发现可重复的漏检后增加对应的局部采集逻辑。后续已完成 [A 与 B 隔离验证](snapshot-results.md)。C 未测。下文为验证前的设计假设，未实施正式功能。

## 先区分三个问题

1. 采集能否看到目标，例如能否取得头像、日期单元格和所属月份。
2. 工具能否给目标一个可执行引用，例如图片是否有独立节点能被安全悬停。能看到一段文字不等于有对应按钮。
3. 输出是否保留了引用、允许动作和消歧信息。若压缩丢了目标，修输出策略即可。

A、B、C 只区分快照发现候选的方式。三者都需要操作前校验节点、可见性、遮挡和业务前提。校验单个目标不算全页 DOM 补采。三者使用同一套候选语义、预算、权限和动作契约。

## 源码依据

| 来源 | 实际机制 | 可借鉴的边界 |
| --- | --- | --- |
| [Puppeteer 25.16.0 Accessibility.ts](https://github.com/puppeteer/puppeteer/blob/a207faf527ce4305b33a6c0f9706b090c21c115e/packages/puppeteer-core/src/cdp/Accessibility.ts) | snapshot 先取 getFullAXTree，再查 root 和过滤。collectInterestingNodes 结合 isInteresting、isLeafNode、isControl 决定保留哪些节点。serialize 提供延迟解析，文本节点可能解析到父元素 | A 先用默认过滤。诊断时另跑无过滤配置，区分浏览器未暴露与库过滤。root 不能当作局部采集加速器。不要从文本自动提升父节点为动作目标 |
| [Chrome DevTools MCP snapshot.ts](https://github.com/ChromeDevTools/chrome-devtools-mcp/blob/main/src/tools/snapshot.ts) | take_snapshot 对外提供基于无障碍树的文本快照、uid 和 verbose 选项 | 支持以语义和短引用为主的协议，单凭工具声明不能推断内部只有 AX |
| [Playwright ariaSnapshot.ts](https://github.com/microsoft/playwright/blob/main/packages/injected/src/ariaSnapshot.ts) | 在页面内遍历 DOM，处理 slot 与开放 Shadow DOM，按语义生成节点与元素引用，输出可带指针提示 | 借鉴语义、节点映射与交互线索。它直接从 DOM 构建语义树，不是 B 的现成实现。迁移至 playwright-crx 时须验证该版本实际可用接口 |
| [Nanobrowser capture.ts](https://github.com/nanobrowser/nanobrowser/blob/09ffdf47e53b1f2b35ccc815fbc83c56f266965f/src/browser-control/core/perception/capture.ts#L217-L284) | 先发起按会话的 captureLayout，并行按帧取 AX，等待布局结果。布局失败可记录降级 | 更接近 C。并行可重叠等待，仍要传输和处理两份数据 |
| [layout.ts](https://github.com/nanobrowser/nanobrowser/blob/09ffdf47e53b1f2b35ccc815fbc83c56f266965f/src/browser-control/core/perception/layout.ts#L304-L317) 与 [enrich.ts](https://github.com/nanobrowser/nanobrowser/blob/09ffdf47e53b1f2b35ccc815fbc83c56f266965f/src/browser-control/core/perception/enrich.ts) | 用原生控件、可编辑性、tabindex、点击监听、指针变化和滚动能力筛候选。依节点身份与邻近祖先合并，抑制嵌套重复项 | B 借鉴局部去重和信号组合。页面脚本无法通用获取 CDP 的全部监听信息。手型光标、可聚焦或样式变化均不足以证明用途 |
| [CDP DOMSnapshot 协议](https://github.com/ChromeDevTools/devtools-protocol/blob/master/pdl/domains/DOMSnapshot.pdl) | captureSnapshot 返回扁平 DOM、布局和指定样式，可能包含 iframe 内容 | C 需要额外审查采集范围。返回后丢弃子文档无法消除已经采集的事实。主文档许可下不能直接照搬 |

Puppeteer 和 Nanobrowser 按上轮锁定版本复核。Playwright、DevTools MCP 和 CDP 链接为上游移动分支，供设计溯源，不作为当前扩展依赖版本承诺。

## 三种策略的取舍

| 维度 | A 仅 AX | B AX 优先，局部补 DOM | C AX 与全量 DOM、布局融合 |
| --- | --- | --- | --- |
| 常规成本 | 单次主文档 AX，仍与树规模有关 | 无缺口时同 A | 每次处理两类数据，另需索引、匹配与去重 |
| 最坏延迟 | 漏检可能引发无效重试 | 补采增加一次局部处理，用户请求展开还会增加模型往返 | 并行采集有机会减少反复探索，但会增加主线程、扩展内存和协议传输压力 |
| 成功率风险 | 标准语义控件适用。非语义控件或过滤掉的节点可能缺失 | 能补有明确区域的结构缺口。没有区域锚点时仍可能漏掉，误判线索会引入假目标 | 发现全局候选的机会更多。父子重复、事件委托、纯 CSS 悬停和采集时序偏差仍会造成误判 |
| 兼容性与维护 | 依赖浏览器语义质量，驱动替换时复核角色和名称 | 需验证局部 DOM、开放影子树、弹层挂载及原节点绑定，逻辑限定在驱动 | 更依赖协议字段、布局坐标、跨帧权限和节点关联，迁移负担最大 |
| Token | 输出较易控制，漏检后重复观察也可能昂贵 | 只给相关候选，补采原始数据不进入模型 | 本地数据量更大。同一输出预算下单次 Token 未必更大，噪声可能挤掉正确目标 |

## B 如何触发，如何停止

- **普通路径**。优先从 AX 产生候选，检查允许动作、消歧字段和压缩结果。AX 已有可核验的独立目标时直接使用。隐藏输入、被遮挡控件或只读状态不能靠补采绕过。
- **自动补采**。已知展开动作成功、存在可验证的新区域，且预期有选项的菜单或日期网格没有独立候选时，先排除仍在加载的状态，再在本次回执内补一次。仅对有明确结构证据的缺口启用。不能从“用户目标没找到”自动推导全页扫描。
- **显式展开**。概览被裁剪时，browser_snapshot(scope) 优先重新输出指定区域的 AX 候选。若存在结构缺口才补 DOM。区域来自当前观察，不能传任意选择器。弹层挂在 body 下时依据可核验的关联找到弹层本身，禁止将 body 当兜底范围。
- **成本上界**。每次观察最多一次批量局部检查，先限制遍历节点数，再限制候选，避免全量 querySelectorAll 后切片。初始试验上限为走访 500 个元素、保留 200 个候选，沿用 Snapshot 输出预算。只读取必要属性和少量候选样式，禁止逐节点跨进程查询。数量为实验起点，未验证。
- **合并与失败**。同一文档、同一观察代次、同一真实节点才合并。保留 AX 名称和状态，补充分组与动作证据。区域或关键前提变化就丢弃补采结果。节点无法稳定绑定、目标有歧义或到达限制时返回覆盖说明，不猜坐标、不重复补采、不交给另一套驱动。
- **隐私**。只查已获许可主文档中的目标区域，不穿透子文档，不导出 HTML、原始属性、自由输入值或节点句柄。补采前后执行与 AX 相同的授权、失效与脱敏规则。

## 用已有样本定位缺口

[上轮实验](framework-results.md)中 Puppeteer 与 playwright-crx 使用预设 CSS 目标，Nanobrowser 使用快照。结果不能直接视作 A/B/C 排名。

| 样本 | 已有证据 | 下一步判别 |
| --- | --- | --- |
| Selenium 日历 16 日 | Nanobrowser 可见行内数字，缺单日动作引用，0/5 | 比对原始 AX、过滤后候选、动作资格、最终输出。只有整行文字时试局部日历网格。核对年月、相邻月同号、禁用状态和选后日期 |
| The Internet 第一张头像 | 已有命名 image，无可操作引用，0/5 | 先验证原图节点是否可稳定定位，能否仅提供 hover。悬停后核验目标卡片出现。不推导 click，不将图片一律认定为菜单 |
| 替换同名按钮、虚拟列表换行 | 同名重新定位可能误派发 | 三种策略都必须拒绝旧引用，同一节点复用时另查行业务标识，不因候选更多放松检查 |

## 一次有边界的验证

复用[跨框架实验脚本](framework-lab/lab.cjs)、原始断言与目标替换诊断。固定同一驱动、模型、输出预算和页面初态，预设 CSS 仅供外部裁判定位。先测 A，失败按采集、过滤、引用、压缩、模型选择、派发、结果核验归因。只在可由局部结构补足的失败上验证 B，并复测普通样本有无退化。其他框架的旧数据保留作回归参考，不为比较新增第二套驱动。

记录首份可用目标率、最终核验成功率、错派发、补采触发与有效次数、冷热耗时、扩展峰值内存、协议字节、模型往返和总输入输出 Token。每成功任务成本按所有尝试总消耗除以成功任务数，零成功单列。脱敏记录分段计数和失败类型，不记录原始树。

若 A 足够则只交付 A。若 B 稳定补足目标且无新增误操作、常规路径不退化，保留有效规则。只有多个无关站点持续缺少可定位区域且确认布局信息能弥补，才重新评估 C 的权限和成本。暂不建设 C、站点专用规则或持续监控。
