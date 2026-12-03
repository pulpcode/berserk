# 实施顺序与验收方法

当前为方案审阅阶段。以下清单在方案获准后执行。功能基线为 `8b3511f`，新 worktree 从该提交建立。

现有契约可直接按章节核对。[会话与草稿](../../spec/frontend/harness-lab.md#L21)、[消息过程展示](../../spec/frontend/harness-lab.md#L158)、[输入队列](../../spec/frontend/harness-lab.md#L399)、[Pi 接收排队输入](../../spec/backend/harness-lab.md#L105)

## 1. 建立对照（R1、R2）

- [ ] 用现有聊天 E2E 的模拟会话和可控事件源，在生产构建上准备 A、B 两个等长会话。分别使用 20 和 200 条已完成助手回复，包含普通段落与 GFM 表格。复核[已记录的基线](./prd.md)，将解析计数放在测试构建中。
- [ ] 逐项重放空闲、持续正文、Bash 连续进度、Bash 已开始且静默，以及 A 运行时切到 B。给 B 同样的历史，另外保留空 B 作为与原现象一致的对照。固定事件内容、顺序、速率及输入节奏。模型正文测常规流量和同帧突发片段。Bash 按 Pi 的实际节奏重放累计预览，包含最后一次通知，并分别测展开与折叠。
- [ ] 同一台桌面、同一浏览器版本及刷新率，前台 1440 × 960，预热后每个场景三轮，每轮至少 100 个真实键盘事件。记录键盘事件到包含新字符的实际绘制，以 Chromium Performance trace 的输入事件和呈现帧关联为准。DOM 值变化、React 提交、rAF 回调结束不能代替绘制。输入法组词与选词回车另做功能复验。
- [ ] 按场景记录三轮各自的 P95、其中位数、超过 50 ms 的占比、无变化历史解析条数。固定同一浏览器记录设置，时延采样关闭渲染计数插桩。修复前后对照运行场景相对同长度空闲场景的差值。目标见 PRD 的 R2。部署环境复验时复用场景和口径，并记录实际设备、浏览器及刷新率。

## 2. 隔离输入和历史，分别验证工具行与模型正文（R1、R3、R4）

- [ ] 在 `main.tsx`、`ChatPresentation.tsx` 和 `ChatMessage.tsx` 建立稳定边界，核对 `processGroups.ts` 的消息 key、证据前缀与终态字段。分别验证按键不会唤起历史解析、纯正文追加不会唤起输入区。对比滚动测量、当前回复和草稿两次同步存储各自耗时。若输入仍受草稿读写拖累，沿同一草稿来源收窄订阅，复验刷新与失败恢复。
- [ ] 只延后折叠的重内容。验证 Bash 输出、错误和 diff 展开后可读，思考摘要持续更新。工具详情和处理过程支持键盘展开，展开中的焦点留在原处。资源卡分页、子 Agent 展开、已滚离底部的阅读位置及手动折叠分别回归。
- [ ] 在可控帧测试中单独送达一次 Bash 累计预览，暂停动画帧后仍能在本次 React 提交中读到展开工具行的新内容。折叠行的重内容保持未挂载，再展开可见最新预览。两个工具交错时各归原调用，开始和完成即时生效。
- [ ] 在隔离消息行的版本上记录模型正文、思考的事件数、React 实际提交数和按键时延。若同帧多次提交影响输入，再在 `useChat.ts` 合并同会话、同一流的连续正文发布，并用同一负载复测。首次显示、工具开始/完成和终态都能在暂停动画帧时发布，待发布的旧正文帧不可覆盖后到工具进度或终态。
- [ ] 覆盖纯文本流、文本增量后切换结构化消息、单次请求多条助手消息、交互抢占输入区、队列消费插在工具中间、文件引用补入、子 Agent 状态、停止和三个终态。模拟旧 GET 恰在接收与发布之间返回、终态后旧帧触发、断流、标签页隐藏/回前台、A/B 切换及下一请求启动。逐条比较顺序、最新文本、回执和终态快照。
- [ ] 验证首发建会话时切换工作区、任务首页草稿、输入建议、IME、附件和引用、排队后继续键入与撤回、刷新及失败恢复。证据回归覆盖文本相同但回执已变、结果无权限、地图链接的版本、旧会话缺少结构化块、终态历史重载。

## 3. 决定增量 Markdown 的采用范围（R2、R5）

- [ ] 在步骤 2 的产物上逐步增加多段正文、开放代码围栏、单张长表、含 `berserk-ui-v1` 的资源图表或计算数据集四类样本的长度。用相同输入流对照当前回复长度与按键 P95，分别记录解析、布局及绘制耗时。
- [ ] 若当前 Markdown 解析仍主导超标，给相应内容做最小原型，用同一批数据比较完整解析与尾部解析。比较最终表格、链接、脚注、代码围栏及结果回执，并校验结果卡流式补丁、图表出现时机、回退文案、展开和分页。列出哪些样本采用、保留原路径或因其他瓶颈单独记录。
- [ ] 记录前后台会话的实测时延和关键 trace 片段。对照目标未达标的样本，写明剩余耗时及原因。已验证的解析次数和实测输入体验分别报告。

## 4. 回归入口

从 `experiments/harness-lab` 执行。功能套件使用项目既有 Playwright 配置，性能对照单独指向生产构建。

```sh
npm run typecheck
npm run lint
npm run build
npm test -- tests/web/process-groups.test.ts tests/web/chat-tool-presentation.test.ts tests/web/composer-interaction.test.ts tests/web/composer-selections.test.ts tests/web/result-ui-markdown.test.ts tests/result-ui-stream.test.ts
npm run test:e2e -- tests/e2e/chat.spec.ts tests/e2e/message-queue.spec.ts tests/e2e/prompt-suggestion.spec.ts tests/e2e/hitl.spec.ts tests/e2e/recovery.spec.ts tests/e2e/references.spec.ts tests/e2e/files.spec.ts tests/e2e/result-ui.spec.ts tests/e2e/result-dataset.spec.ts tests/e2e/resource-result-details.spec.ts
```

结果记录到本任务，附场景、版本、统计口径与失败项。调度出现丢字、倒退或终态延迟时，优先恢复逐事件发布，可保留已验证的消息行隔离。增量 Markdown 若有语义差异，则单独切回现有完整解析。
