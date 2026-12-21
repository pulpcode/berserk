# v2 增量（基于 main 9b743c8f，分支 feat/ui-ux-refresh-v2）

- 地图业务图例：底部控件组新增「图例」，向上展开，说明道路通行、业务区域/资源点位/位置待确认、执行轨迹的颜色含义；颜色常量抽到 `situation/business-colors.ts`，MapLibre 绘制与图例共用同一来源，业务色值不变。图例不遮挡缩放、底图切换和署名（e2e 覆盖 1440/1100 宽）；窄地图（≤560px）移到底图切换上方；Esc 关闭并归还焦点。
- 工作总览列表更新时间改为相对时间，悬停显示完整时间。
- 工作待办队列中的关联任务改为弱化文本，行内只保留状态这一个徽标。
- 验证：typecheck、lint（2 条既有 warning）、build、tests/web 单测，以及 situation-map / workbench / annotations / map-symbols / spatial / task-overview 共 86 条 e2e 全部通过。
