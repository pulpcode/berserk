# 技术架构设计：对话态势地图双屏独立窗口弹出与收回

> 对应需求：[prd.md](./prd.md) · 实施计划：[implement.md](./implement.md)
> 适用范围：`apps/axon/src/web/{main.tsx, Seats.tsx, situation/*, annotations/*}`
> 边界约束：严格遵守 `apps/axon/scripts/check-boundaries.mjs`（`src/web/` 仅依赖 `src/contracts/` 与纯前端模块，零后端接口与零 Pi 内核改动）。

---

## 1. 总体架构与职责边界

采用 **「同源纯净独立页（`window.open`） + `BroadcastChannel` 专属频道双向同步 + `WindowProxy` 句柄辅助检测」** 架构，放弃跨窗口 `ReactDOM.createPortal`（规避 MapLibre GL 跨 `Window` realm 指针坐标、ResizeObserver、样式同步与主屏刷新连带销毁问题）及 `Document Picture-in-Picture`（规避仅限 Chromium 及置顶小窗无法副屏最大化的问题）。

### 1.1 窗口职责

- 主屏 `BusinessApp` 管理当前会话、任务权限、输入草稿和路由。在活跃席位的 `SituationProvider` 内挂载控制器，独立保存地图绑定，避免 `navigationKey` 随普通页面切换而重置绑定。临时离开对话时冻结原绑定，禁止将其他页面的任务元数据写入副屏。
- 副屏通过 `/situation?popout=1&channel=…` 进入。在 `Seats` 完成登录、席位及地图访问校验后先于普通地图链接解析分流，挂载 `SituationPopoutPage`，复用 `AnnotationWorkspace` 或 `SituationView`。不启动聊天、任务列表、工作动态等工作台副作用。URL 仅用于配对，权限以当前 API 客户端为准。
- 主屏收起地图后持有最近快照，副屏负责渲染与编辑。交接准备期允许两个画布短暂重叠，接收端只读，提交后卸载原画布并停止其轮询。切换失败保持原窗口可用。
- `TestSeats` 会保留隐藏席位。仅 `seatActive` 的控制器可以监听频道、重连和发送心跳。切换测试席位前完成收回并关闭频道、清理定时器与配对记录，再调用 `switchSeat`。副屏首次启动按有效测试席位初始化 API 客户端并核对身份。登录变更沿用 `axon-login` 及私有状态清理流程。

### 1.2 配对与隔离

每次新弹出生成随机 `channelId`。频道名为 `axon-map-popout:<channelId>`，窗口名为 `axon-situation-popout-<channelId>`。主屏按登录视图或测试席位将频道名写到 `sessionStorage`，仅在页面重载时读取。快照驻留内存。

副屏从 URL 读取频道，通过同源 `window.opener.axonMapHost.connect` 注册。主屏检查频道、实际身份、子窗口的 opener 以及已有的窗口句柄。主屏刷新后，由原副屏重新传入窗口句柄和已有场景。复制标签页可能继承存储，普通导航忽略继承的频道。窗口关系断开时暂停操作。

## 2. 实施时确定的通信契约

原有路由守卫要求同步放行或取消。为避免在副屏编辑状态尚未传到主屏时误切换，一期使用同源窗口直接调用完成准备、就绪确认和业务回执。定位及视图变化通过专属 BroadcastChannel 传输。

- `map-transfer.tsx` 定义 `MapTransferContext`。`initial` 是首次挂载快照，`update` 汇总相机、底图、来源筛选与选中、参考版本、可见性、独显、工具面板和目标层。`edit` 报告本地编辑及保存状态，`ready` 在画布和标绘数据就绪后通知接收方。`Snapshot` 额外携带当前分析结果及显隐、选中、定位状态。
- `popout-protocol.ts` 定义 `Address`、`Message`、`Action`、`Binding` 与 `EditGate`。广播消息同时校验 hostId、popupId、bindingId。按 token 过滤重复定位，按 revision 过滤倒序快照。窗口重载重建实例 ID，变更会话、工作区、草稿或任务时更换绑定 ID。主屏发起重试只唤醒原窗口配对。
- `popout.ts` 中的 `MapHost` 管理窗口与绑定。副屏 `Popup.act` 调用主屏 `act(peer, bindingId, action)` 并等待 Promise 回执，同一类型的操作执行期间禁止重复提交。主屏核对实际窗口、绑定和输入归属。离开对话时先返回原对话，等待 React 提交对应视图再引用。忙碌及超限反馈回副屏。
- 任务元数据、只读状态和 refreshKey 随同一绑定更新。检测到另一绑定时重建工作区。跨窗口传递的数据使用结构化克隆，未保存顶点和表单只存在于编辑窗口。

## 3. 关键机制

### 3.1 相机与图层恢复

`MapCanvas` 直接用相机四参数初始化，在 moveend 采集视野。恢复时预置来源和分析定位记录，`AnnotationWorkspace` 跳过首次草稿及发布版本自动缩放，只加载参考版本数据。之后显式定位独立递增请求序号。恢复时读取底图快照，运行中监听已有底图偏好键。单屏地图沿用默认初始化。

### 3.2 弹出、切换和收回

1. **弹出**。点击时检查内嵌地图编辑状态，允许后同步打开独立窗口。原面板冻结，副屏完成加载并确认就绪后卸载原地图。被拦截、窗口提前关闭或首次加载超时则保留主屏现场，迟到握手失效。
2. **切换**。`guardMapNavigation` 同步检查副屏的实时 EditGate。保存中和回执待核实期间禁止放行。未保存时在主屏确认，对照编辑版本复核，已过期或编辑变化时重新检查。浏览器历史取消后恢复原地址。切往非对话页继续保留原绑定。
3. **收回**。主屏获取副屏最终快照，冻结副屏，等待内嵌画布与标绘就绪。复核通过后卸载副屏并关窗。超时或编辑版本变化时解除副屏冻结。非对话页按原草稿归属暂存视图，返回匹配对话再展开。换测试席位时先解除旧窗口绑定再切换客户端。

### 3.3 刷新和关闭

- 主屏检查已持有的窗口句柄，副屏定期验证 opener。`pagehide` 上报最终快照并进入重连，`beforeunload` 只处理浏览器原生提示。确认 `closed` 后自动收回，失去句柄且无法确认时允许重试或明确恢复最近视图。
- 主屏重载从存活副屏恢复已有场景，副屏重载从主屏恢复最近视图。两端同时丢失内存时只能重新加载已保存数据。主屏失联时副屏保留现场并冻结交互。恢复只接受原主屏的有效配对。
- 主屏关闭后的独立编辑、从副屏创建主工作区及跨席位热切换留待二期。

## 4. 验证与回退

协议单测及双窗口 Playwright 用例见 [实施计划](implement.md)。故障回退可关闭弹出入口，保留既有内嵌地图和普通 `/situation` 路由。服务端数据格式沿用现有契约。
