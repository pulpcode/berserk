# R2 技术验证 · 同一操作经 scripting 与扩展内 CDP 的效果

2026-12-19 · 仅实验。关联[源码对比](openbua-vs-nanobrowser.md)、[架构提案](../design.md)、[后续验证](../implement.md)。正式扩展未改动。

## 结论

保留 CDP 作为通用操作优先候选。只要求常规业务目标时，脚本的能力比简单事件模拟的分数更好。若要求通用的悬停、键盘默认动作、浏览器认定的可信点击，脚本不能按同一动作交付。未证明每个站点都需要 CDP，也未证明用户会接受调试提示。R1 阅读继续独立。

| 口径 | scripting | CDP 输入组 |
| --- | ---: | ---: |
| 14 个配对场景，剔除专门判别可信事件的控制项 | 50/70（71.4%） | 70/70（100%） |
| 其中来自三个公开测试页面的 6 个场景 | 20/30（66.7%） | 30/30（100%） |
| 含事件控制项的 15 个场景 | 50/75（66.7%） | 75/75（100%） |
| 额外指定 DOM 方法实现三个等价终态 | 15/15 | 未比较 |

每项固定重复 5 次。分母为任务运行数，不能理解为 70 个网站。案例刻意包含默认键盘行为等分界场景，频率不代表用户任务分布。额外 DOM 路径预先选择，既不合并进主指标，也不代表 Agent 会自动找到替代方法。

## 逐项结果

| 场景与判据 | scripting | CDP | 页面表现 |
| --- | ---: | ---: | --- |
| 水情站切换时次 | 5/5 | 5/5 | 15:00 且南桥 6.83 |
| 水情站巡检列表加载 | 5/5 | 5/5 | 切页并加载后共 13 行含表头 |
| React 受控输入、自定义站点按钮、异步查询 | 5/5 | 5/5 | 结果区匹配 NX、昨天日期与 6.42 |
| 同源 iframe 输入并点按钮 | 5/5 | 5/5 | 子文档显示 River |
| Selenium 表单组合 | 5/5 | 5/5 | 文本、勾选、原生下拉值全部匹配 |
| Selenium Bootstrap 日期控件 | 5/5 | 5/5 | 点击弹层日期后读到 12/16/2026 |
| Selenium 滑块按右键 | 0/5 | 5/5 | 脚本仍为 5，CDP 变为 6 |
| The Internet CSS 悬停菜单 | 0/5 | 5/5 | 脚本发出事件后用户名仍隐藏，CDP 移入后可见 |
| TodoMVC 新建 | 5/5 | 5/5 | 输入 Review 后回车产生条目 |
| TodoMVC 新建并完成 | 5/5 | 5/5 | 恰有 1 项 completed |
| 异步查询且数值未变 | 5/5 | 5/5 | 根据结果时次而非数值差异确认 yesterday 6.42 |
| Tab 切换焦点 | 0/5 | 5/5 | 脚本仍停留在 a，CDP 到 b |
| Enter 隐式提交 | 0/5 | 5/5 | 脚本未产生结果，CDP 显示 Nanjing，仅本地拦截表单 |
| contenteditable 中文文本 | 5/5 | 5/5 | 显示南桥 6.42，未覆盖输入法组合过程 |
| 独立控制项：点击事件 isTrusted | 0/5 | 5/5 | 脚本为 synthetic，CDP 为 accepted。仅反映该事件标志 |

## 三点影响选型的细节

- TodoMVC 对合成 Enter 有响应，普通表单却没有自动提交。应用监听键盘事件和浏览器自行完成默认动作是两个不同条件。
- 指定滑块赋值并触发 input/change、直接 focus 已知目标、对表单 requestSubmit，分别 5/5。它们没有复现方向键、Tab 顺序或 Enter 本身。若任务只要求终态，可将相应方法用于已识别控件。悬停仍未覆盖，不通过改样式伪造成功。
- 首次日期控件预试未在鼠标按下和释放之间主动聚焦，脚本 0/5，找不到日期弹层。补上 OpenBUA 的[通用 focus 步骤](https://github.com/AliSharjeell/OpenBUA/blob/9f92d033f85817b943759b2228a4113fce80ac0d/src/content/content-script.ts#L743-L765)后重新全量对照。故未把此差异算作协议限制。早期预跑还发现页面依赖缺失、脚本资源编码与跨轮存储污染，均修正后重跑。预跑不进入主表。

## 实验协议与可复核材料

- macOS arm64，Chrome for Testing 153.0.8010.12 无头模式，1200×850，Node 24.22.3，Playwright 1.63.0，React 19.3.0，esbuild 0.28.2。两份临时 MV3 扩展和独立临时配置，均限定本机 HTTP 站点。脚本组没有 debugger 权限，另一组声明 debugger。未使用用户 Chrome 配置。
- Playwright 管理环境、装载离线资源和读取结果。两组共用 chrome.scripting 做选择器定位、滚动、可见命中校验、输入前聚焦、原生 select 设置。脚本组用指针事件、click、原生 setter、input/change、键盘事件及可编辑区域插入。CDP 组通过扩展 chrome.debugger 实际附加并发送 Input.dispatchMouseEvent、Input.dispatchKeyEvent 和 Input.insertText。此处的 CDP 组仍使用 DOM，不是纯协议栈对比。
- 每项每轮新建页面，清空本地与会话存储。奇偶轮交换先后。日期控件固定浏览器日期。动作开始后最多约 1.1 秒轮询并延后 100 ms 复核。最终 165 次记录均无页面异常或驱动错误。75 次 CDP 附加后均执行解除，再发送只读命令均被拒绝。此检查不证明用户主动取消、附加竞态或提示条体验。
- 使用仓库 [water-ops](../../../../../../apps/axon/fixtures/water-ops/index.html)、本地构造的受控组件和浏览器行为样例，以及 [Selenium](https://www.selenium.dev/selenium/web/web-form.html)、[The Internet](https://the-internet.herokuapp.com/hovers)、[Playwright TodoMVC](https://demo.playwright.dev/todomvc/) 的公开资源副本。只加载清单列出的资源，其他请求被拦截。没有向第三方服务提交输入。网页选择器预先指定，并非陌生站点端到端或两个开源产品的通过率。
- [原始记录](input-lab/observations.json)含版本、样本与脚本摘要、每次期望和实测值。[实验脚本](input-lab/probe.cjs)和[复核入口](input-lab/replay.py)独立保存在调研目录，不进入正式构建。无需下载第三方源码即可离线复算。重跑需要已安装的仓库依赖、对应测试浏览器和公共样本访问。资源摘要不匹配将停止。重跑输出文件需尚不存在。

从 apps/axon 执行以下命令。第一行只复核，第二行重新下载白名单资源并用隔离浏览器运行。

~~~sh
python3 ../../.trellis/tasks/12-19-axon-browser-r2/research/input-lab/replay.py
python3 ../../.trellis/tasks/12-19-axon-browser-r2/research/input-lab/replay.py --run
~~~

## 决策边界

本次支持的是在需要通用输入时优先评估 CDP，不足以批准正式扩权。未测真实用户选择与授权、调试提示时长、DevTools 冲突、跨域 iframe、生产系统、其他平台、真实模型选点或支付提交。未将脚本失败后自动切换 CDP 作为恢复方案。要决定能否接受这项权限，应以正常有界面 Chrome 的用户体验与企业安装限制为下一项证据。
