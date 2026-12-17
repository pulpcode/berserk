# 第一轮
1. 提取项目上传队列，保留取消、查询后重试和列表刷新。补 files.spec.ts 延迟传输回归。
2. 统一交接操作逻辑，限制抽屉恢复范围，补 handoff.spec.ts 跨项目回归。
3. 在 apps/axon 执行 npm run typecheck、npm run lint、桌面文件、交接和地图 Playwright 回归。失败时按对应模块回退本轮改动，保留原工作树变更。

## 验证记录
- npm run typecheck 通过。npm run lint 通过，InteractionCard.tsx 第 231 行有两条既有 ref 清理警告。npm run build 通过，Vite 提示部分分块超过 500 kB。
- Playwright 使用本地 API、模拟模型或文件接口，覆盖文件、交接、地图、只读工作面板。跨席位消息草稿用例两次并发运行失败，单独重复三次通过。追踪发现停止按钮在创建会话时已可见、首条消息尚未清空。增加首条消息清空断言后再编辑下一条，并单独验证创建中输入、切换项目的现有场景。未修改消息发送逻辑。
- 最终桌面回归 36/36 通过（3 个并发 worker），含首次创建期间的草稿切换。git diff --check 通过。

# 第二轮
1. 根据桌面三栏布局实测剩余宽度控制地图与只读工作面板共存（`MIN_MAP_WORK_COEXIST_CONVERSATION_WIDTH = 360px`）：宽屏分屏（1440 / 1280）下两者共存；窗口缩窄（1024 / 960 侧栏展开）或地图全屏时空间不足，优先保持用户刚打开的面板可操作（地图收起仅隐藏，保留标绘草稿），缩放导致空间不足时自动收起工作面板避免隐藏态按钮残留。
2. 对 `.chat-work-layout` 引入 CSS Container Query（`chat-work`）驱动右侧抽屉响应式宽度：宽容器并排停靠、文件预览子视图自动展宽（`min-width: 960px`）、窄容器（`< 820px`）自动切右停靠浮层，折叠左侧栏后恢复并排。
3. 精修项目文件与分派工作抽屉视觉（52px 对齐头部、类型图标瓦片、降噪行尾操作、上传队列上限与「清空已完成」焦点保持、预览子视图排版），补充地图未保存标绘与后台上传顶栏状态圆点，并精确化 `AnnotationWorkspace` 离页拦截白名单。
4. 补充桌面三栏多分辨率、预览展宽、后台上传圆点、焦点恢复及地图打开时保留消息与分派草稿的 Playwright 回归（`files.spec.ts`、`work-activity.spec.ts`）。

## 第二轮验证记录
- `npm run typecheck`、`npm run lint`（含边界检查，仅剩既有 `InteractionCard.tsx` 两条 warning）、`npm run build`、`git diff --check` 全部通过。
- 单元测试 `npx vitest run tests/web/`：17/17 文件、95/95 通过。
- Playwright 桌面回归（3 workers）：`work-activity.spec.ts`、`files.spec.ts`、`handoff.spec.ts`、`situation-map.spec.ts`、`workbench.spec.ts` **51/51 全部通过**；`annotations.spec.ts` 草稿/未保存回归 **9/9 通过**。

# 第三轮
1. 统一四个抽屉入口和消息内指令入口，保留第二轮地图共存规则。
2. 项目资料拆分标签及详情，支持展开、查找、复制、恢复编辑位置，复用原有保存冲突流程。
3. 更新 chat、files、work-activity 的弹窗断言与桌面回归。执行类型、Lint、构建、Web 单测及受影响的 Playwright 用例。回退时只还原第三轮相关代码。

## 第三轮验证记录
- 已将旧弹窗断言改为抽屉控制关系，修正折叠侧边栏用例遗漏的模型管理入口和焦点次序。桌面截图发现版本对照挤压发送按钮，展开时给对话保留至少 410px（停靠模式），并断言发送按钮不越界。
- npm run typecheck、npm run lint、npm run build、git diff --check 通过。InteractionCard.tsx 有两条既有警告，构建仍有超过 500 kB 的分块提示。
- Web 单测 17 个文件 95/95。桌面 Playwright 最终 57/57，通过 files、handoff、work-activity、situation-map、workbench 的桌面用例，以及 chat 的项目资料与指令、annotations 的布局保稿和地图引用用例。覆盖剪贴板成功路径、快捷键与输入法、迟到 Skill 回包、跨项目标签与选区恢复、切换地图保留未保存标绘。
