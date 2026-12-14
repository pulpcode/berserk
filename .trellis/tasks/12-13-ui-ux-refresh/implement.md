# 实施计划（父任务）

父任务不直接改代码，负责任务图、跨子任务验收与最终集成审阅。

## 顺序与门禁

1. 用户批准最终规划摘要 → 对父任务及三个子任务执行 `task.py start`（逐个子任务开始时再 start 对应子任务）。
2. worktree 准备：`apps/axon/node_modules` 与根 `node_modules` 软链到主检出（不联网安装）；确认 `npm run typecheck` 在 worktree 中可运行。
3. **12-13-ui-foundation** 实施 → 质量检查 → 前后截图 → **用户审阅门禁 G1**（确认基调）→ 中文提交。
4. **12-13-workbench-ux** 实施 → 质量检查 → 截图 → **用户审阅门禁 G2** → 中文提交。
5. **12-13-situation-map-ux** 实施 → 质量检查 → 截图 → **用户审阅门禁 G3** → 中文提交。
6. 父任务集成审阅：在 worktree 全量运行验证命令，对照 `research/baseline/` 全部页面重新截图；更新受影响 spec（Phase 3.3）；向用户汇报，等待是否 push/合并/部署的明确指示。

## 验证命令（在 worktree `apps/axon` 下）

```bash
npm run typecheck
npm run lint
npm test
npm run build
npm run test:e2e            # 需本地回环，沙盒外运行
```

前后截图：`research/baseline-script/`（见 design.md §4）。

## 风险点与回滚

- 高风险文件：`styles.css`、`annotations.css`（大量 `!important`）、`AnnotationWorkspace.tsx`、`main.tsx`、`SituationView.tsx`。
- 每个子任务独立提交，可单独 `git revert`；子任务内部按“令牌 → 元件 → 页面”分步，每步跑相关 e2e。
- 若某项交互（如标签避让）在验证中引入回归且短期无法解决，可单独回退该项而保留其余视觉改动，并在子任务记录中注明。
