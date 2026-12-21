# 方案 B · 导航、授权延续与操作来源验证

## 决策

在 R2 T6 内保留方案 B 作为**前台连续观察时的导航校验**。本轮暂不建议申请 webNavigation。没有证据支持只凭点击后的导航自动认定操作者，或在未观察期间仅凭同源落地页静默延续权限。当前正式扩展遇导航仍停止，本次没有修改生产实现。

[已确认规则](../design.md) · [实验脚本](navigation-b.mts) · [计分脚本](navigation-score.py) · [完整事件](navigation-events.json) · [汇总](navigation-summary.json)

## 方法与范围

Chromium 153.0.8010.12、Puppeteer Core 25.16.0、Node 24。两个临时 MV3 扩展，均从 Axon 构建，保留 ExtensionTransport 和原 attach 流程，在临时打包时暴露 Page 并用实验 worker 替换后台。两组均预置回环地址站点权限，只有对照组额外声明 webNavigation，验证了 API 是否可用。未使用 Fetch 拦截、外网业务系统、生产授权或模型。动作固定以剥离推理随机性，实验不验证 Pi 端的授权恢复。

A、B 为 127.0.0.1 两个随机端口，另用 localhost 测主机变化。两个服务器独立记录顶层请求 URL、方法及顺序。每组 20 场景 × 4 轮，新建标签页。预试修正请求数组引用、子框架插入和并发输入时序，正式统计只取最终 160 例。成功到达实验终点仅说明用例执行完成。

| 检查项 | 现有权限 | 加 webNavigation | 含义 |
|---|---:|---:|---|
| CDP 与服务端请求次序及方法一致 | 48/48 | 48/48 | 12 类有顶层请求的持续监听任务，另测历史返回及断开 |
| HTTP 逐跳还原 | 16/16 | 16/16 | 同源、多端口、切主机、POST，涵盖 301/302/303/307/308。核对 requestId、前跳 URL、状态码 |
| Puppeteer 最终响应还原 HTTP 链 | 16/16 | 16/16 | 最终请求的 redirectChain 加当前地址 |
| tabs.onUpdated 可见 HTTP 中间跨源 | 0/12 | 0/12 | 最终 URL 均回到 A |
| webNavigation 能标记 HTTP 重定向 | 无此 API | 16/16 | 中间跨源 URL 可见 0/12 |
| 脚本与 meta 跳转 | 8/8 | 8/8 | 两次独立导航，最后请求的 HTTP 重定向链均为空 |
| SPA pushState、只改 state、锚点 | 12/12 | 12/12 | CDP 同文档事件可见。额外权限提供明确的 History / Fragment 事件 |
| 返回操作及子框架隔离 | 各 4/4 | 各 4/4 | 页面返回可见，子框架未混入主文档。未证明命中 BFCache |
| 迟附加后补回此前 HTTP 链 | 0/8 | 0/8 | 两组各测 4 次纯同源和 4 次经外源返回。加权限能看到 8/8 重定向标志 |
| 空闲跨源提交又回原地址 | 4/4 | 4/4 | tabs 能看到已提交的中间页面，与 HTTP 隐式跳转不同 |
| 两次竞争请求及首个失败可见 | 4/4 | 4/4 | 第一请求未结束时独立点击另一目标 |
| 外部点击与 Agent 的导航特征相同 | 4/4 | 4/4 | 比较事件种类、URL、gesture、initiator、reason、transitionType 和 qualifiers |
| Agent 发出动作后外部点向相同终点，导航特征仍相同 | 4/4 | 4/4 | 即便有派发记录和预期 URL 也可能归因错误 |

汇总值为命中数和样本数，部分项目命中表示出现反例。不同检查可能使用同一条记录。只比较选定字段，未比较随机标识、时间戳及页面采集的测试真值。

## 三个关键反例

1. **最终同源不代表全程同源。** A/post 经 307 到 B/foreign，再经 303 和 308 回 A/end。8/8 次 B 收到 POST，请求方法依次为 POST、POST、GET、GET。提交的是空白测试表单，无业务数据。方案 B 可据此停止后续观察和操作，已经发出的请求无法撤回。遇到必须在传输前阻断的场景，应在派发前禁止不确定的敏感动作，单独评估方案 C 的覆盖面。仅拦截主文档也管不到所有脚本请求。
2. **动作相关性不能证明行为人。** Agent 走扩展 Puppeteer 点击，模拟用户由独立 Playwright 输入通道点击，均可出现 isTrusted=true、hasUserGesture=true、anchorClick 和 link。sameDest 中第一个链接阻止默认行为并延迟跳转，第二次外部点击提前到达同一终点。页面记录两次点击，但所比较的导航字段与一次正常点击一致。typedProxy 用 tabs.update 代理浏览器外部换页，未实测真人鼠标或地址栏。不能据此断言所有物理输入的事件完全一样。
3. **空闲期间存在证据缺口。** 保持扩展事件监听但不附加调试器，分别访问纯同源跳转和跨源返回。两者最终都是 A/end，webNavigation 对两者都给出 server_redirect。新附加的 CDP 无法追溯。未覆盖休眠唤醒、断线丢事件、缓存重定向、真实 SSO、Service Worker 导航和跨版本差异。

## 对 Axon 的建议，待审阅

- 授权与文档分开管理。保留用户、任务、席位、工作区、会话、tabId、精确 Origin 及原期限。空闲不维持调试连接或读取网页正文。R1 与选区不升权。
- 动作前记录目标、页面代次和可验证的导航预期，先建立监听。区分主框架与子框架，按请求、加载和文档事件关联。导航开始冻结新动作，作废旧引用、正文、续读及审批。业务结果未知时不得重放。CDP 可见 URL 等元数据不等于已授权读取页面。
- 连续同源、导航符合预期、无竞争只是候选条件。若产品要求人工干预必停，本实验不能证明候选条件充分。证据不足显示「网页已变化，继续操作？」并复核。已确认越界则原执行停止，不能因返回原地址自动恢复。新来源或新标签须重新授权。
- 对空闲后文档已变且路径不可追溯的情况，建议重新确认当前目标。不能将终点匹配当成许可延续证明。这是相对原设想的保守建议，未作为正式功能落地。
- webNavigation 对空闲时获得 documentId、区分历史事件和标记服务端重定向有增益。若后续明确需要这些信息以减少保守暂停，再评估该权限。单为逐跳还原和操作者识别，目前没有加权限的依据。

## 复跑

在 apps/axon 下执行，保持临时浏览器资料与日常资料隔离。脚本仅请求本地合成页面，原始 JSON 中包含随机回环端口和浏览器临时标识。

```sh
R=../../.trellis/tasks/12-19-axon-browser-r2/research
node --import tsx "$R/navigation-b.mts" 4 > /tmp/axon-nav-replay.json
python3 "$R/navigation-score.py" /tmp/axon-nav-replay.json
```

接口参照 [Chrome webNavigation](https://developer.chrome.com/docs/extensions/reference/api/webNavigation)、[Chrome debugger](https://developer.chrome.com/docs/extensions/reference/api/debugger)、[Puppeteer redirectChain](https://pptr.dev/api/puppeteer.httprequest.redirectchain)、[waitForNavigation](https://pptr.dev/api/puppeteer.page.waitfornavigation)。以上计数均来自本地实验。
