# 扩展内框架对照实验

2026-12-20 · [技术选型报告](framework-selection.md) · [原始场景与限制](input-results.md)

## 结果

Chrome for Testing 153.0.8010.12，macOS arm64，无头，1200×850，Node 24.22.3，Playwright 1.63.0 管理测试，esbuild 0.28.2 打包。3 个独立临时配置各加载一个实验扩展，每项独立页面重复 5 次。校验通过 225 条主记录，另有 15 条目标替换诊断。未复跑上一轮仅用于 scripting 的三个 DOM 补救项。

| 场景 | playwright-crx | Puppeteer | Nanobrowser |
| --- | ---: | ---: | ---: |
| 水情时次与巡检加载，2 项 | 10/10 | 10/10 | 10/10 |
| React 自定义站点与受控日期查询 | 5/5 | 5/5 | 5/5 |
| 同源 iframe 填写与点击 | 5/5 | 5/5 | 5/5 |
| Selenium 文本、勾选、下拉组合 | 5/5 | 5/5 | 5/5 |
| Selenium 日期控件选择 16 日 | 5/5 | 5/5 | 0/5 |
| Selenium 滑块方向键 | 5/5 | 5/5 | 5/5 |
| The Internet 首张头像悬停 | 5/5 | 5/5 | 0/5 |
| TodoMVC 新建与完成，2 项 | 10/10 | 10/10 | 10/10 |
| 延迟查询，结果值相同时验证时次 | 5/5 | 5/5 | 5/5 |
| Tab 焦点、Enter 隐式提交，2 项 | 10/10 | 10/10 | 10/10 |
| 中文可编辑区域 | 5/5 | 5/5 | 5/5 |
| 可信点击控制项 | 5/5 | 5/5 | 5/5 |
| 总计 | 75/75 | 75/75 | 65/75 |
| 扣除控制项，与上轮主口径一致 | 70/70 | 70/70 | 60/70 |
| 三个公开样本的六项子集 | 30/30 | 30/30 | 20/30 |

[playwright-crx 记录](framework-lab/main-crx.json) · [Puppeteer 记录](framework-lab/main-pp.json) · [Nanobrowser 记录](framework-lab/main-nano.json)

### 判定规则与可比性

[脚本](framework-lab/lab.cjs)复用 22 个资源摘要和上轮每一项期望值。公开样本来自 [Selenium](https://www.selenium.dev/selenium/web/web-form.html)、[The Internet](https://the-internet.herokuapp.com/hovers)、[TodoMVC](https://demo.playwright.dev/todomvc/)，使用本地副本。无生产写入，无模型。框架从服务工作线程接管已存在页，Playwright 宿主不代点。页面实际结果由外部断言核验。225 次没有页面异常或清理报错，结束后扩展再发只读 CDP 命令均收到未附加错误。

前两者按已知 CSS 定位。Nanobrowser 用角色、名称、序号定位，额外读取首份快照。只能比较这三种集成方式做完同一任务的表现，不能将差异归因于底层 CDP，也不能直接外推陌生站点成功率。Nanobrowser 实验会话仅在隔离样本中关闭交互确认，未使用其完整应用。前两者实验权限为 debugger、storage，Nanobrowser 另需 webNavigation。站点范围为回环主机。

### 失败复核和预试调整

- 日期弹层已经打开。失败快照中整个月历是可点击容器，行内含 16，但没有单日可操作引用。按 cell 和日期名查找得到 NO_MATCH。没有改用文本填值代替点击。
- 头像有 image 名称，未分配可操作引用。按名称、角色和序号仍找不到目标。两类错误各 5 次，均在对应动作派发前失败。不能推断底层不能点击或悬停。
- 预跑中 Playwright 严格模式拒绝三项匹配，按原任务指定第一张后全量重测。Nanobrowser 需要 webNavigation 才能注册监听，且站点选项实际被识别为按钮。按观察结果修正控件角色及同名文本框序号后重新测试。预跑不计入总数。构建遇到的外部模块处理见选型报告。

## 开销

| 指标 | playwright-crx | Puppeteer | Nanobrowser |
| --- | ---: | ---: | ---: |
| 实验 worker 压缩标识符后字节数，未 gzip | 3,025,679 | 696,151 | 1,334,129 |
| 共同通过 65 项的接入中位数 ms | 4 | 4 | 9 |
| 共同通过 65 项的动作序列返回中位数 ms | 39 | 57 | 1,269 |

接入含框架初始化与附加，Nanobrowser 还含 snapshot。动作序列从第一条指令发出到最后一条返回，包括步骤间通信，排除外部断言与断开。Nanobrowser 包含页面稳定等待和证据采集，见[实现](https://github.com/nanobrowser/nanobrowser/blob/09ffdf47e53b1f2b35ccc815fbc83c56f266965f/src/browser-control/core/interaction/evidence.ts#L15-L20)。三进程并行运行，工作量不同，数字不能当作同一 API 的速度排名或用户端响应时间。构建体积也只对应本次导入的功能。

## 审批后目标替换诊断

[诊断脚本](framework-lab/identity.cjs)在同一水情站先读取无障碍或框架快照，确认“切换至下一时次”。随后用外观和名称相同的新按钮替换原节点。新按钮仅记录是否被点击。每格一次，不并入成功率。

| 动作策略 | [crx](framework-lab/identity-crx.json) | [Puppeteer](framework-lab/identity-pp.json) | [Nanobrowser](framework-lab/identity-nano.json) |
| --- | --- | --- | --- |
| 不替换，按名称点击 | 6.83 | 6.83 | 6.83 |
| 保存原句柄或 ref，替换后立即点击 | 拒绝 | 拒绝 | 拒绝 |
| 保存原句柄或 ref，替换后等待 2.5 秒 | 拒绝 | 拒绝 | 拒绝 |
| 按角色与名称重新定位，立即点击 | 点到新按钮 | 点到新按钮 | 拒绝 |
| 按角色与名称重新定位，等待 2.5 秒 | 点到新按钮 | 点到新按钮 | 点到新按钮 |

Nanobrowser 的差异与该版本两秒观察复用窗口一致。审批若只绑定角色与名称，旧决定就可能作用到新对象。建议具体对象失效时重新观察并按需重审。实验只覆盖节点替换，未覆盖同一节点内业务数据变更。

## 复核与复跑

在 apps/axon 下运行。第一条只核验现有记录，第二条需要网络、Git、npm、现有工作树依赖和测试浏览器。复跑脚本下载固定提交与带摘要的公开样本，在临时目录使用[实验锁文件](framework-lab/npm-lock.json)安装依赖并禁用安装脚本。使用全新输出目录。首次采集分步执行，复跑入口已做语法检查，未重复执行整套联网流程。

~~~sh
python3 ../../.trellis/tasks/12-19-axon-browser-r2/research/framework-lab/check.py
python3 ../../.trellis/tasks/12-19-axon-browser-r2/research/framework-lab/rerun.py /private/tmp/axon-framework-repeat
~~~
