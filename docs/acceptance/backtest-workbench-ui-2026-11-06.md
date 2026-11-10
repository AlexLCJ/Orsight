# 回测工作台界面调整 · 2026-11-06

分支：`chandli/backtest-workbench`。在原隔离工作树上直接调整前端；未提交、未推送、未合并。

后续增量：2026-11-09 已按负责人要求恢复原业务前端，只接后台存储并保留原模拟记录；已确认工作台继续保留，最新回归见[恢复与存储验收](./frontend-restore-storage-2026-11-09.md)。本文件保留 11-06 界面证据。

## 本轮调整

- 顶部“回测”默认进入历史列表，点击一条记录才进入选中运行的工作台。工作台提供返回历史列表入口；历史列表正确显示代码策略名称、版本、成交/往返口径。
- 按负责人要求删除整个“策略对比”功能：侧栏项、历史列表按钮、对比页面、合成示例选择逻辑与专属样式均移除。旧 `#/backtest/compare`（含查询参数）跳回历史列表；工作台的本策略运行选择和单次运行基准曲线比较继续保留。
- 顶部重做为统一对象栏：返回按钮、策略名称与轻量展开箭头、独立版本标签、保存状态；说明与高级研究使用右侧图标入口。策略菜单为带搜索、版本/回测数量、选中标记的自绘弹层。保存/运行仍位于左侧参数页签栏。
- 右侧改为“本策略回测”自绘选择器：选中态分两行展示时间/版本与区间，收益独立右对齐；弹层支持搜索、状态标记和键盘操作。只按 `strategyId` 列出当前策略的运行，不按名称归组；没有回测时清空上一策略结果并显示空态。无策略关联的旧任务只在其深链下展示“本次回测”，不混入策略记录，也不展示技术来源分组。
- 桌面执行参数压至两行（1440px 实测 58px），默认仅显示日期、初始资金、标的与基准；佣金、印花税、滑点和代码策略参数移到“更多参数”浮层，可直接编辑。长口径说明改为可展开详情；失败、旧账本缺失仍直接显示。
- 结果总览优先展示总收益、年化、最大回撤、夏普、成交笔数、最终权益；两列三行横向标签/数字布局，参数、代码、重跑、导出在次级位置；费用、往返和运行编号放在详情。四类结果入口保留。
- 净值图改用 Canvas，并继承行情大屏 `TA.StockChart` 的连续视窗、指针锚定缩放、缓动、平移与双指交互；不更改行情引擎。右侧坐标和时间轴跟随视窗，支持加减按钮、滚轮、拖动、触控板横滑、双指缩放、重置和全屏展开。图表高度适配首屏，图例完整可见。策略主线采用中性色，成交点使用小三角。
- 新增标的买卖复盘：从净值图的“标的买卖”按钮或标的收益表代码入口打开弹层。展示前复权日 K、MA5/10/20、成交量及逐笔成交，红色向上三角买入、绿色向下三角卖出；成交日期对应真实 K 线，标记与表格互相定位。
- 买卖图支持滚轮缩放、拖动平移、加减号/方向键、双击或“全部”重置、十字线读数、Escape 关闭及焦点恢复。悬停只更新读数与十字线，不重建全图。

## 行情来源

`GET /api/backtest/jobs/:jobId/market` 按需读取本次任务的 `data/daily.json`；校验文件 hash 与任务记录，过滤至实际执行区间，不重新请求当前行情。缺快照或 hash 不一致时说明原因，保留真实成交表；不补造 OHLC 或买卖点。此接口不改变历史结果、账本与 hash。

当前引擎仍为单标的日线。四类结果及旧任务兼容沿用现有合同。

## 验证记录

- 此前后端回归 `python3 -m unittest tests.test_backtest_workbench tests.test_backtest_runner -v`：59/59 通过，包括快照真实性/篡改拒绝、HTTP 行情接口、受控执行及账本回归；本次删除对比与同步文档未改后端，未重复运行该组。
- `TA_TEST_PYTHON=python3 TA_CHROMIUM="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" node tests/check_backtest_workbench_browser.cjs`：49/49 通过；最新报告 `.cache/backtest-workbench-browser/run-2026-11-06T07-20-53/report.json`。夹具执行真实运行器子进程，零外部网络请求、零页面/控制台错误。
- 本次移除检查纳入现有导航测试：无策略对比链接/页面函数，带旧示例 ID 的旧路由返回真实历史列表、不渲染合成选择卡；随后点行仍正确打开对应运行。另在 8897 实际预览验证跳转和入口移除，零页面异常。
- 浏览器新增检查：历史单行下拉；1440×900 代码与净值图/图例同屏；519 根冻结日 K；每个买卖点横坐标与实际成交日蜡烛一致；成交表行数与账本一致；选中、缩放、重置及关闭。
- 新增选择器检查：搜索无匹配空态、上下键/Enter 选择、Escape 焦点恢复、点外关闭；同名策略按 ID 隔离、空策略清空旧结果、新建运行后仅出现本策略记录、深链自动绑定对应策略；失败/取消收益显示缺失值。
- 新增导航/密度/Canvas 检查：顶部入口先历史列表，点行进入同一运行；默认更多参数关闭；总览先于次级操作；连续缩放至少 5 个中间视窗值；平移/横滑不改变跨度；交互期间 Canvas 节点复用、图表子节点重建为 0、请求为 0；全屏展开和恢复。
- 原浏览器覆盖继续通过：编辑/校验/保存/确认/重跑、版本与历史切换、失败/取消/零成交/旧记录、四类结果、助手抽屉与深链、390px 窄屏和深浅色。
- 对已有 600519 回测记录额外检查列表→工作台、更多参数、Canvas 复用、缩放/拖动/横滑、全屏、390px 深浅色、快速路由切换后旧图表销毁：通过，零页面异常。买卖弹层的既有实测记录保留。
- 额外行情回归：`check_stock_detail_browser.cjs` 的 83 项功能/布局/交互检查通过；两项总看板几何对照未通过。首次缺本地基线，随后复用原开发目录 2026-11-05 09:07 UTC 的历史基线补跑，市场温度区域比旧基线矮 24.5px，后续区块随之上移。当前 `stock-chart.js`、`stock-detail.js`、`market-live.js` 与行情 CSS 均相对 HEAD 无改动；未回退已有市场温度布局，也未重录旧基线掩盖差异。证据分别位于 `.cache/stock-detail-browser/run-2026-11-06T06-36-51/report.json` 与 `run-2026-11-06T06-38-23/report.json`，不计入回测选择器检查。
- JavaScript 语法检查及 `git diff --check` 通过。人工检查下列浅/深色与窄屏截图。

## 文档同步范围

同步 PRD V1.33-dev、工作台设计、前端接口 V0.18-dev、AI Solution V0.27-dev、产品定位 V0.9-dev、项目目录、ADR 0004 与 Jupyter 兼容说明。统一导航名称/顺序、历史列表与本策略运行的职责、紧凑参数与总览优先级、Canvas 交互、冻结行情买卖复盘、自绘选择器、Jupyter 次级入口及对比功能移除。修正当前章节“工作台未开发”的旧表述；历史版本行、11-05 开发证据及独立验收清单保留。

## 标题栏与选择器最新截图

![策略标题栏](../assets/acceptance/backtest-workbench-ui-2026-11-06/pickers-header.png)

![切换策略弹层](../assets/acceptance/backtest-workbench-ui-2026-11-06/pickers-strategy.png)

![本策略回测弹层](../assets/acceptance/backtest-workbench-ui-2026-11-06/pickers-history.png)

![深色回测弹层](../assets/acceptance/backtest-workbench-ui-2026-11-06/pickers-history-dark.png)

![窄屏回测弹层](../assets/acceptance/backtest-workbench-ui-2026-11-06/pickers-mobile.png)

## 预览与截图

本地入口：<http://127.0.0.1:8897/#/backtest>；点击记录进入工作台。已重启同工作树的预览后端以加载行情快照接口；不启动 Jupyter。

![移除策略对比后的历史列表](../assets/acceptance/backtest-workbench-ui-2026-11-06/history-final.png)

早期 `history-v3.png` 等截图作为过程证据保留；历史列表当前入口以上图为准。

![工作台](../assets/acceptance/backtest-workbench-ui-2026-11-06/workbench-v3.png)

![净值图全屏](../assets/acceptance/backtest-workbench-ui-2026-11-06/nav-fullscreen-v3.png)

![窄屏代码](../assets/acceptance/backtest-workbench-ui-2026-11-06/code-mobile-v3.png)

![窄屏结果深色](../assets/acceptance/backtest-workbench-ui-2026-11-06/result-mobile-v3.png)

![标的买卖复盘](../assets/acceptance/backtest-workbench-ui-2026-11-06/symbol-trades-light.png)

![工作台深色](../assets/acceptance/backtest-workbench-ui-2026-11-06/workbench-dark.png)

![窄屏买卖复盘](../assets/acceptance/backtest-workbench-ui-2026-11-06/symbol-trades-mobile.png)

本记录为本轮开发自检，不代替 PRD 的整体验收与用户体验 review。
