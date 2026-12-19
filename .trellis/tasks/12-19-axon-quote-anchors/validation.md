# 引用定位验收记录 · 2026-12-19

基于统一引用提交 9b354a03，在 codex/axon-quote-references 工作树验证。上一阶段已归档，本阶段保留工作区变更供体验。

## 交互验收

- A1–A3。同一回复中两处「40%」分别批注，删除第一处后第二处改为 1，重载后仍高亮西线。测试覆盖取消、保存、清空、删除、Markdown 粗体、emoji、代码空白和多段整条引用。[原位编辑](research/anchor-inline.png) · [三栏](research/mixed-1280.png) · [窄桌面](research/editor.png)
- A4–A5。草稿切换、失败恢复、重新进入、清空浏览器会话存储后按已发送记录定位、只读查看、Esc 返回原位置和保留新草稿。[历史回溯](research/history-return.png)
- A6–A7。右栏重新读取预览，必须等本次读取完成才能定位。已修复旧预览抢先命中和窄窗口取消后未恢复审阅列表。文件变更、原文变更及无定位信息时显示快照。[文件定位](research/file-anchor.png) · [回退](research/file-fallback.png)
- A8。Pi 使用可控模型提供方，流式输出与重启后的助手 presentationId 和文本块 ID 一致，持久化消息 ID 不同。验证两条 POST 路径、重复提交冲突、锚点校验、原文篡改、重启及压缩。定位数据仅存于 v10 details，模型证据文本逐字对比一致。

## 检查结果

在 apps/axon 执行。各轮用例有重叠，计数不相加。

|检查|结果|
|---|---|
|npm test -- --maxWorkers=4|2523 通过，7 跳过。该轮早于新增的 Pi 标识测试|
|Vitest 复跑 chat-submissions、composer-input、compaction、composer-selections|69 通过，含新增的 Pi 标识与压缩验证|
|Playwright 引用、文件、队列、流式渲染与订阅|36 通过。桌面宽度覆盖 1024、1280、1440|
|最后一次样式调整后复跑 quote-references.spec.ts|13 通过|
|npm run typecheck、npm run lint、npm run build|通过。InteractionCard 既有两条 Hooks 警告，Vite 提示部分包超过 500 kB|
|Trellis 上下文及 git diff --check|通过|

## 限制

浏览器使用模拟 API，服务端独立验证真实 Pi 会话与重启。未连接用户本地模型。文本无法无损往返时直接使用快照，不做模糊匹配或跨版本迁移。编号拥挤时横向避让，空间不足的条目可从审阅列表访问。未单独模拟文件权限撤销或验证所有浏览器。

历史引用交互更新：点击引文定位，悬停提示，拖选不跳转，无位置时保留静态文本。Playwright 引用专项 14 项通过，类型检查通过。[展开效果](research/history-expanded.png)

方案 A 验收通过。三栏布局下批注与原文同缩进、间距 4px，普通输入与引用组间距 16px。批注点击不跳转。专项 14 项及类型检查通过。
