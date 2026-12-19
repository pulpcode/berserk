# 统一引用与批注 · 实施验证

2026-12-18，基线 main@f4ba5176，分支 codex/axon-quote-references。已按审阅稿进入实施。本记录反映本地工作树，未发布。

## 结果

- 在 apps/axon 执行 npm ci、npm run typecheck、npm run lint、npm run build。类型和依赖边界通过。InteractionCard.tsx 中 2 个既有 React ref 警告、Vite 大分块提示仍存在。
- 全量 npm test -- --maxWorkers=7 通过 2523 项，跳过 7 项。首次并行开发中启动的全量测试加载了尚未导出 checkQuoteBudget 的模块，最终重跑通过。全量后对前端整条消息入口、文件详情和测试样本做了优化，另做针对性浏览器回归与静态检查。
- Playwright 按用例名去重共 148 项通过，含 6 项新增引用专项。范围包括 quote-references、files、chat、chat-streaming-render、message-queue、chat-reconnect-http、situation-map、annotations 和 connectors。测试采用合成资料。首次出现的附件重复列表及首发导航问题已修复。并发时出现的标绘回放超时、标题轮询及手动展开检查在单独串行复测通过。连接器两个流式用例因端口 4310 已占用，使用临时副本将测试监听和 Vite 代理一起切到 45319 后通过，临时文件已清理。最终文件与引用专项合计 20 项通过。
- 实际 Pi 会话与模拟提供方验证了两种路由、回执冲突、证据与用户意图分离、首次用户消息绑定、篡改拒绝、仅批注标题、压缩后引文和重启回显。未改 Pi SDK。无 LLM_API_KEY 或 .env.local，未向真实模型发送请求，A7 的模型回答质量仍待验收。

## 验收与证据

| 场景 | 证据与边界 |
| --- | --- |
| A1、A2 | 鼠标真实选择、跨消息拒绝、整条消息排除思考、代码缩进、Markdown 放大预览及文件删除后历史回显通过。其他预览扩展名复用纯文本路径。未逐一手测全部格式、工具错误和子专家选区。 |
| A3、A5、A6 | 批注编辑、取消、清空、仅批注提交、失败恢复、切换、纯文字排队和断线回执均有回归覆盖。 |
| A4 | 2 条纯引文、1 个文件、1 个态势对象与 3 条批注。1440、1280 宽度下并排。1024 下沿用文件抽屉覆盖策略，引用后关闭抽屉并验证发送按钮实际可点击。未单独做浏览器 125% 缩放人工验收。 |
| A7、A8 | 见上方 Pi 验证。已有地图、文件、标绘、连接器、旧版历史及模型输入预算均有测试。没有将真实外部模型与所有资源组合联测。 |

[1440 三栏](research/mixed-1440.png) · [1280 三栏](research/mixed-1280.png) · [1024 返回输入](research/mixed-1024.png) · [展开](research/expanded.png) · [编辑](research/editor.png) · [历史](research/history.png)

## 兼容与回退

含引文的请求写入 composer v10。回退时保留新版读取能力，先停止写入新版。旧版 v1 至 v9 不迁移。文件路径、引用来源均为用户提供的数据，不具备业务授权效力。历史快照不会因源文件变更而被重写。


## 2026-12-19 · B+ 决策与增量

B+ 前端增量通过 npm run typecheck、npm run lint（InteractionCard.tsx 仍有两条既有警告）和 Playwright quote-references、files、message-queue 共 24 项。未重跑全库。三栏 [折叠](research/bplus-mixed-1280.png) 和 [展开](research/bplus-review-1280.png) 为浏览器测试数据截图。未调整 Pi 和引文说明。

## 2026-12-19 · 本期收口

以本节覆盖早期规划和待验状态。交付范围冻结在 B+ 紧凑卡片、选区胶囊批注、混合引用审阅、草稿及只读快照。最后一轮引用专项 9/9，类型及依赖边界检查通过，保留既有 InteractionCard 两条警告。见 [单条引用](research/bplus-single.png)、[单条批注](research/bplus-single-comment.png)、[新建批注](research/bplus-quick.png)。上述为历次实测，未在本次文档整理时重跑全库。

[模型消融结果](research/quote-ablation-report.md) 已记录。D 仍为候选，正式实现保留现有 v10 说明，不再调优。[输出偏差 #25](https://github.com/pulpcode/berserk/issues/25) 独立跟踪。原文定位、原位编辑和历史跳转独立交给 12-19-axon-quote-anchors。当前实现未合并、未发布。
