# 实施计划：设计令牌与通用元件

开始前：父任务 implement.md 第 2 步（worktree 软链 node_modules）；阅读 `trellis-before-dev` 指引与 `.trellis/spec/frontend/index.md`、`harness-lab.md`、`map-symbols.md` 中与样式相关的约束。

## 步骤

1. **令牌**：重写 `styles.css:1-28` `:root`（design §1），补齐未定义变量；`index.html` theme-color。跑 typecheck/build 确认无语法问题。
2. **字面量替换**：按文件处理 `styles.css` → `annotations.css` → `situation.css` → `canvas-workspace.css` → `model-settings.css` → `overlap.css`/`layer-tree.css`/`capabilities.css`/`resource-result.css`/`scenario-director.css`/`composer-experts.css`/`work-activity.css`；TSX：`LayerTree.tsx:27`（UI 回退色块→中性）、`FeatureEditor.tsx:116`（检查属 UI 还是数据；`:65`、`:129` 默认标注色保持）。每个文件完成后检索残留。
3. **元件**：按钮（合并 `.icon-button`）、两类页签、状态标签映射、字段基线、卡片、对话框、提示/错误、空态（design §2）。
4. **应用框架**：侧栏、页头、页面底色、欢迎页（design §3）。
5. **字体与字号**：字体栈；把 10/11/11.5/10.5px 主体文字提升到 ≥12px（地图标签与计数徽标除外）；计数/时间加 `font-variant-numeric: tabular-nums`。
6. **图表色板**：`ResultDatasetChart.tsx:32`。
7. **测试同步**：`capabilities.spec.ts:178-187` 对比度断言按下划线页签更新；其余 e2e 若因纯外观失败，逐项判断是否为有意变化后更新。
8. **截图**：用父任务 baseline-script 输出到 `research/after/`，与 baseline 逐张对比，记录差异与问题。
9. **门禁 G1**：向用户展示前后对比，按反馈微调后中文提交（例：`样式：建立浅色青蓝设计令牌并统一通用元件`）。

## 验证

```bash
cd /Users/lau/workspace/berserk-ui-ux-refresh/apps/axon
npm run typecheck && npm run lint && npm test && npm run build
npm run test:e2e   # 沙盒外
rg -n "#426354|#2d5f4d|#2e5244|#244032|#254434|#2b4d3b|#e6ebe8|#edf3ef|#eff2f0|#e4eeea|#c5d6ca|#bac8bf|#7b9384|#6f8d7a|#789785|#182e24|#17231a" src/web
```

最后一条应只剩地图业务色相关（若有）且已在记录中逐条说明。

## 风险与回滚

- `annotations.css` 大量 `!important` 与高密度规则：只替换颜色值与阴影，不改选择器结构。
- 全局字段基线可能影响未预期位置：使用 `:where()` 零特异性；截图逐页核查设置、能力中心、导演页、标绘属性表单。
- 控件默认高度 40→36px 可能影响几何断言：若 e2e 失败且属布局依赖，评估后保留 40px 或局部覆盖。
- 回滚：单提交 `git revert`。
