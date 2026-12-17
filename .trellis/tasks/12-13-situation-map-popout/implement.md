# 分阶段实施与验证计划（Execution Plan）

> 对应需求：[prd.md](./prd.md) · 技术设计：[design.md](./design.md)
> 分支：`feat/situation-map-popout`（Base: `main`）
> 提交规范：所有 Git commit message 以中文为主体，技术标识符可保留英文；Trellis 自动提交保持关闭，阶段验证通过后手动审阅提交。

---

## 1. 一期实施顺序

每个阶段在 `apps/axon` 下运行 `npm run typecheck` 和 `npm run lint`。阶段一先用真实桌面浏览器验证窗口关系。各阶段测试随功能落地，第四阶段集中验证异常时序。

### 阶段一 · 最小双窗口闭环（AC1、AC5、AC6）

- `situation/popout-protocol.ts` 定义消息判别联合、方向与运行时校验、配对及绑定标识、快照版本和请求去重。用纯函数处理状态转移，区分首次加载失败和已配对后的暂时失联。普通 `/situation` 仍走原路由。
- `main.tsx` 在 Seats 鉴权后增加副屏分流。`SituationPopoutPage.tsx` 和 `popout.ts` 先接通最小页面、专属窗口名、同源 opener 配对、BroadcastChannel、就绪确认、重连与收回。原型使用现有入口和测试夹具，交付时移除临时占位内容。
- `Seats.tsx` 校验测试席位。只让活跃席位挂载控制器，清理隐藏实例的监听、心跳和句柄。验证正式登录身份变更清理。
- 新增 `tests/web/situation-popout-protocol.test.ts` 和 `tests/e2e/situation-popout.spec.ts`。点击前注册 `context.waitForEvent('page')`，在打开窗口之前为整个 BrowserContext 安装本地瓦片拦截，复用 `basemap-fixtures.ts`，必要时扩展夹具支持 context。禁止请求公网瓦片。
- **通过条件**：浏览器验证正常弹出、阻止弹窗、主动收回、直接关闭、主屏刷新重新获取句柄、副屏延迟刷新、复制主标签页和两个主屏各自弹出。确认旧实例无法接管。若浏览器无法恢复句柄，覆盖未知关闭状态的手动恢复路径。

### 阶段二 · 地图视图交接（AC1、AC2）

1. `map-transfer.tsx` 定义共享上下文。`MapCanvas.tsx` 用 initial.camera 初始化，并在 moveend 上报视野，恢复时跳过首次自动定位。
2. `SituationView.tsx` 恢复来源范围、显隐、选中对象及面板。保留显式定位行为。
3. `AnnotationWorkspace.tsx` 按固定参考版本恢复图层、选中和独显状态，等待画布与标绘就绪，报告编辑及保存状态。
4. `MapContext.tsx` 汇总来源、标绘、分析和相机状态，接入主屏顶栏及副屏工具栏，交接成功后释放旧画布与轮询。`situation.css`、`canvas-workspace.css` 覆盖桌面窄面板和全窗口布局，提供键盘操作、焦点恢复、状态提示及按钮无障碍名称。
5. **通过条件**：真实地图完成弹出、移动、切换底图与图层、选中、收回、再次弹出。比较两端相机四参数、参考版本与分析详情，验证延迟数据不会导致二次缩放。失败时保留原地图。

### 阶段三 · 编辑保护及业务联动（AC3、AC4、AC6）

- `AnnotationWorkspace.tsx` 暴露实时 dirty、pending、editVersion 与准备、取消、提交能力。禁止仅依赖远端 dirty 缓存。确认期间再次编辑须重新复核，只有提交才可放弃输入。
- `main.tsx` 统一接入 `selectSession`、`newChat`、`chooseDraftSpace`、`enterWorkspace`、`startTaskConversation`、`switchSeat` 及 `axon:before-route-pop`。先验证目标权限与编辑状态，再提交导航。非对话页面保留绑定。测试席位先收回再切换。
- `MapContext.tsx` 转发 `open / openAnnotations / openAnalysis` 与同绑定 refreshKey。副屏引用、派生会话和导航复用主屏入口。提交引用前核对实际草稿归属，处理重复请求、忙碌、超限和失败回执。旧绑定的异步加载和回执不得更改新上下文。
- **通过条件**：真实双窗口覆盖主屏定位、副屏引用、模型刷新、临时离开对话再引用、保存冲突、取消和明确放弃。验证主屏失联时副屏保留现场、暂停写入，恢复原连接后继续。

### 阶段四 · 异常时序与回归（AC1–AC7）

| 场景 | 必须断言 |
|---|---|
| 副屏重载延迟 3 秒、握手迟到、主副屏连续刷新 | 无超时自动接管，仍有一端持有快照时正确恢复，双方内存丢失时提示降级 |
| 主屏刷新后副屏直接关闭、卸载消息缺失 | 已恢复句柄时自动收回，无法确认时显示重试和手动恢复，旧频道失效 |
| 首次弹出被拦截、初始加载失败、撤销后迟到 READY | 原视图与编辑保留，副屏未启用写入 |
| 开始绘制后立即切会话、确认期间再次编辑、保存中收回、保存失败 | 不丢输入，过期确认无效，取消后原地址与会话一致 |
| A → B → C、倒序快照、延迟引用、重复派生请求、提交回执丢失 | 最终绑定 C，旧消息无副作用，业务动作最多执行一次，重连核实提交结果 |
| 两个主屏、复制标签页、切换测试席位及退出登录 | 窗口互不覆盖，隐藏席位无监听，旧身份数据不可见 |
| 主屏关闭、取消副屏原生刷新提示、确认刷新 | 保留或按确认释放编辑，重新握手后编辑状态准确 |

真实浏览器覆盖可观察行为。使用协议单测注入乱序、丢包和重复消息。原生离开提示需先在页面内产生真实用户操作。所有异常用例同时核对两端状态。

## 2. 验证命令清单

在 worktree 的 `apps/axon` 目录（`.local/worktrees/situation-map-popout/apps/axon`）下依次执行：

```bash
# 1. 类型检查与架构边界/Lint 检查
npm run typecheck
npm run lint
npm run build

# 2. 跨窗口协议与关联 Web 单元测试
npx vitest run tests/web/situation-popout-protocol.test.ts

# 3. 双窗口弹出 E2E 与既有地图/标绘/空间分析回归测试
npx playwright test situation-popout.spec.ts situation-map.spec.ts annotations.spec.ts spatial.spec.ts map-symbols.spec.ts
```

---

## 3. 风险点与回退点

- **高关注文件**：
  - `MapCanvas.tsx`（首次 `fitBounds` 抑制仅在显式传入 `initial.camera` 时生效，不传时必须 100% 保持原有自动缩放行为，防止既有 `situation-map.spec.ts` / `annotations.spec.ts` / `spatial.spec.ts` 回归）；
  - `main.tsx`（`isMapPopout` 仅匹配 `pathname === '/situation'` 、`popout === '1'` 且有频道参数，严禁影响常规 `/situation` 与 `/situation?taskId=...` 路由）。
- **回退策略**：所有变更均为纯前端视图与内存通信层，不触碰服务端 API、SQLite 或会话 JSONL；若任一子功能出现回归，可独立回退 `MapHost` 入口而不影响单屏地图与会话标绘功能。

---


## 4. 交付范围

一期按 PRD AC1–AC7 验收。独立编辑与保存、独立刷新恢复、新建主屏接管和跨窗热切席位留待二期。

## 5. Issue #24 · 收回与主屏绘制解耦

1. 在控制器和 MapContext 中移除收回等待，保留弹出握手与编辑校验。同步接收后关窗，焦点请求仅作辅助。
2. 主屏画布或配置失败时可用原快照重试。检查取消、保存中、接收异常及重复收回。
3. 协议单测断言收回同步完成。Playwright 暂停主屏动画帧并阻止聚焦，验证副屏自行关闭，再恢复渲染核对视野。另测加载失败重试、主屏收回和直接关窗。
