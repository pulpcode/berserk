# 实施记录：设计令牌与通用元件

## 实施内容（2026-12-14）

- `styles.css` 顶部重写令牌（中性、青蓝主色族、语义色调、字号/圆角/阴影/层级、控件、字体栈），补齐 `--ink`、`--border`、`--bg`、`--surface-hover`、`--surface-subtle`、`--font-mono`、`--text-secondary`、`--subtle`、`--focus-ring`。
- 一次性迁移脚本（会话 scratch `migrate_tokens.py`）将全部 CSS 中的旧绿色系字面量、绿调阴影/遮罩改为令牌或中性色，并去掉 `var(--x, #绿色)` 回退。核查：CSS 中色相 80–170°、饱和度 >6% 的字面量为 0。
- TSX：图表色板替换（`ResultDatasetChart.tsx`）；`MapCanvas.tsx` 画布占位底色改中性；`index.html` theme-color 改白。地图业务色、`FeatureEditor.tsx`/`LayerTree.tsx`/`map-runtime.ts` 中的默认标注色 `#416858`（数据）保持不变。
- 页签：`capability-tabs`、`management-tabs`、`connector-editor-tabs`、`director-record-tabs`、`information-tabs`、`task-page-tabs` 统一为下划线；选中的 `capability-tabs` 保留不透明白底以满足对比度断言（测试未改）。
- 分段控件：`work-filters`、`activity-filters`、`information-view-toggle`；细指针桌面下 32px 高，粗指针/窄屏 44px 规则不受影响。
- 状态标签统一形态与色调；字段零特异性基线；`p.resource-error` 浅底 + 左色条；卡片/对话框圆角与阴影。
- 字号：88 条规则中的 10–11.5px 提升为 12px；豁免地图标签、计数徽标、文件卡片元数据（规范 11px）、泳道（留给 workbench 子任务）等。
- 工作页（工作待办、工作总览、能力中心）使用 `--bg` 冷灰底，列表/详情为白卡；对话页保持白底。

## 与设计的差异

- 控件默认高度保持 40px（`harness-lab.md:87` 契约），未降到 36px。
- 侧栏分组标题维持规范的 14px 常规字重（`harness-lab.md:368`）。
- `select` 未加自定义箭头，保留原生外观以降低风险。
- `expert-status-filters` 保持筛选胶囊形态（带计数的状态筛选），仅跟随令牌。

## 验证

- `npm run typecheck`、`npm run lint`（仅 2 条既有 warning）、`npm run build`、`npx vitest run`（240 文件 / 2451 通过）通过。
- 全量 e2e：393 通过、22 失败。复跑 22 条：5 条通过（并发负载下的偶发失败）；其余 17 条在**未修改的 main** 上以相同方式失败（端口 4310 占用、缺少 ffmpeg、导演页路由、模型设置用例等既有问题），与本改动无关。
- 前后截图：`research/after/`（与父任务 `research/baseline/` 同名对照）。
