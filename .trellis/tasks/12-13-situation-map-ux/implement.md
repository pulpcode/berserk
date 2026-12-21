# 实施计划：态势地图布局与组件

前置：12-13-ui-foundation 已提交。开始前加载 `trellis-before-dev`，阅读 `.trellis/spec/backend/situation-map.md`、`map-annotations.md`、`.trellis/spec/frontend/map-symbols.md`。

## 步骤

1. 浮层表面令牌与样式（M7、M8）：`situation.css`、`canvas-workspace.css`、`annotations.css`、`layer-tree.css`、`overlap.css` 统一浮层表面；画布占位底色。跑 situation-map/annotations e2e。
2. `MapChrome` 区域容器 + 全局地图布局（M1）：SituationView 图层入口移入左上；NavigationControl 右下；跑 `situation-map.spec.ts`。
3. 任务/会话地图布局（M1）：`annotation-heading` 左右分组；跑 `annotations.spec.ts`、`spatial.spec.ts`。
4. 图层面板（M2）：LayerTree/SourceTree 行样式与面板滚动；跑 situation-map/annotations。
5. 详情卡（M3）：`.map-detail-card` 统一两处详情；新增几何断言（署名/导航未遮挡）。
6. 提示（M5）：`.map-toast`；核对底图失败、来源错误、缩放上限、图标失败各路径。
7. 标绘工具条（M6）：悬浮工具条、HUD、草稿提示细分；跑 `annotations.spec.ts`、`map-symbols.spec.ts`；更新 `map-symbols.md`。
8. 标签避让（M4）：`label-declutter.ts` + 单测；接入两处 Marker 更新；新增 e2e（重叠收起、悬停展开、选中展开、成员可选）。
9. 截图对比（09–18、20，含 1100 宽）输出到 `research/after/`。
10. 门禁 G3：用户审阅后中文提交（例：`功能：统一态势地图控件布局与浮层组件并加入标签避让`）。

## 验证

```bash
cd /Users/lau/workspace/berserk-ui-ux-refresh/apps/axon
npm run typecheck && npm run lint && npm test && npm run build
npx playwright test tests/e2e/situation-map.spec.ts tests/e2e/annotations.spec.ts tests/e2e/map-symbols.spec.ts tests/e2e/spatial.spec.ts
npx vitest run tests/map-basemaps.test.ts tests/spatial-map-ui.test.ts tests/annotation-ux-r2.test.ts
npm run test:e2e   # 收尾全量，沙盒外
```

## 风险与回滚

- `AnnotationWorkspace.tsx`（1579 行）与 SituationView 的 portal/`contentPanelTarget` 关系：只移动渲染位置，不改状态归属；每步跑 annotations e2e。
- `annotations.css` 的 `!important`：新增区域容器样式需确认优先级，必要时在同一选择器上修改而不是叠加。
- 标签避让性能：53 个对象规模下每帧批量读写；若出现卡顿或回归，单独回退步骤 8（独立文件与接入点），其余保留。
- 回滚：单提交 revert，或按步骤拆分的提交单独回退。
