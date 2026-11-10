# 回测工作台改造 · 开发记录（2026-11-05）

> 工作树：`/Users/changjunli/.codex/worktrees/backtest-workbench/TradingAssistant`
> 分支：`chandli/backtest-workbench`（由 `codex/backtest-workbench` 重命名；目录名不变）
> 基线：`86c41e0`（dev/chandli + 11 份已核对的未提交设计/导航文件）
> 状态：**开发完成，已做开发侧自检与真实端到端验证；独立验收另记**。未提交、未推送、未合并。
> 本文只记录本次实际实现与证据；“已实现”不等于正式验收通过。

## 一、范围与交付

本轮把回测改造成“代码/参数 → 保存不可变策略版本 → 明确确认 → 受控运行 → 同页四类结果”的工作台；Jupyter 退出主流程，Notebook 导出与高级研究入口保留。已有个股/行情/选股/因子/策略/模拟账户入口与 7 项一级导航不变，首包仍为单只 A 股日线与既有真实历史数据。

两个工作包都已完成开发：

| 工作包 | 交付 | 状态 |
|---|---|---|
| A：同页查看与结果账本 | 真实代码与参数、回测历史、净值曲线/持仓与标的收益/交易时间线/策略日志、旧结果兼容、助手结果卡按需打开同一面板 | 已开发 |
| B：直接编辑与重跑 | 可编辑 Python、语法/接口校验、不可变版本、确认摘要、Web 进程外受控子进程执行、错误定位、Notebook 导出与高级 Lab 入口 | 已开发 |

## 二·视觉重构（2026-11-05 晚，按用户反馈）

用户提供了竞品回测页截图，要求“参考竞品样式并调用 frontend-design 重新设计”。本轮在功能不变的前提下重做了工作台视觉与信息层级：

- **总体方向**：安静的量化研究台（quiet quant desk）。暖灰画布、白色研究卡片、墨黑主操作、克制的品牌铜色标记；大号等宽数字 + 中文无衬线；不照搬竞品侧栏，保留 Orsight 7 项一级导航。
- **布局**：策略名直接作为可切换标题；顶部保留“保存新版本 / 运行回测 / 高级研究”。左侧一张研究卡：胶囊页签、紧凑执行参数条（股票/时间/资金/基准/费率）、策略参数、代码区与只读“本次运行代码”信息条；右侧历史改为横向运行卡轨 + 运行摘要卡（状态/大指标/操作 pills）+ 净值/持仓/成交/日志结果卡。默认左右约 58:42，可拖动，1280/1440 可读，390px 页签切换。
- **细节**：无衬线中文 + 等宽数字的层级对比；细线分隔、柔和投影、卡内边距 14–18px；历史卡选中黑色描边；指标按 A 股红涨绿跌着色；状态、可用性、失败信息降噪为小标签/小条；卡片入场与抽屉使用克制动效，并尊重 prefers-reduced-motion。保留了代码编辑器的行号/高亮/查找、结果组件的四分区/联动/CSV/日志契约与旧结果“未记录”语义。

## 二、实际实现

### 后端（Python）

| 文件 | 职责 |
|---|---|
| `backend/backtest/strategy_store.py`（新增 631 行） | 策略聚合与只追加不可变源代码版本、`STRATEGY_PARAMS` 解析/同步、静态校验（compile 行列、`on_bar(ctx)` 接口、导入/调用白名单、102400 字节上限）、默认模板 |
| `backend/backtest/ledger.py`（新增 989 行） | 日线单标的账本引擎：逐笔 `fills`、每日 `positions`/现金/权益、`symbolSummary`、`decisions`、完成往返交易、费用/滑点、指标与对账；买入持有与可选沪深300基准序列 |
| `backend/backtest/program_runner.py`（新增 513 行） | 在 Web 服务之外的子进程加载冻结源代码；`ctx` 只读行情/仓位与下单接口；裁剪 builtins/import；输出账本或带行号的错误 JSON |
| `backend/runtime/execution.py`（新增 245 行） | 受控子进程：独立进程组、环境变量白名单、cwd=任务目录、超时/取消、POSIX CPU/内存/文件大小限制、stdout/stderr 落日志 |
| `backend/backtest/jobs.py`（+1033 行） | 新增 `kind="workbench"` 任务分支：确认摘要校验、冻结版本源码、真实数据快照、子进程执行、账本发布前校验、四类 CSV、Notebook 导出；旧固定 `ma_cross_v1` 任务与旧产物语义不变 |
| `backend/server.py`（+104 行） | 策略/校验/工作台任务/上下文/CSV 路由；`/result` 对新任务附带账本与可用性，旧任务返回 `legacy_availability` |

新增接口（与前端接入说明一致）：

```text
GET  /api/backtest/workbench/status
GET  /api/backtest/strategies
POST /api/backtest/strategies
GET  /api/backtest/strategies/:strategyId
POST /api/backtest/strategies/:strategyId/versions
GET  /api/backtest/strategies/:strategyId/versions/:sourceVersionId
POST /api/backtest/validate
POST /api/backtest/workbench/jobs
GET  /api/backtest/jobs/:jobId/workbench
GET  /api/backtest/jobs/:jobId/export?kind=fills|equity|positions|decisions
```

沿用：`GET /api/backtest/jobs`、`GET /api/backtest/jobs/:id`、`/result`、`/cancel`、`/log`、`/notebook`。不新建队列/数据库，产物仍在 `.cache/backtests/<jobId>/`。

### 前端（原生 JS/CSS，无外部依赖）

| 文件 | 职责 |
|---|---|
| `src/assets/js/pages/backtest-workbench.js`（新增 1252 行） | 工作台主页面：对象栏、可拖动 45:55 分栏、执行参数、策略参数、代码编辑/校验/保存版本/确认运行、回测历史、四类结果、旧结果可用性、取消/重跑、Notebook/Lab 次级入口、助手按需面板、深链与移动端页签 |
| `src/assets/js/components/workbench-editor.js`（新增 1411 行）+ `pages-workbench-editor.css`（550 行） | Python 编辑器：行号、语法高亮、查找、错误行/问题列表、只读、未保存标识、Tab/Enter 缩进、IME 防重影 |
| `src/assets/js/components/backtest-results.js`（新增 2947 行）+ `pages-backtest-results.css`（588 行） | 四类结果组件：SVG 净值曲线（三线/三模式/悬停/缩放/买卖标记联动）、持仓与标的收益、交易时间线（筛选/搜索/分页/CSV/联动）、策略决策/技术日志分离、旧结果与零成交明确状态 |
| `src/assets/css/pages-backtest-workbench.css`（新增 535 行） | 工作台布局、分栏、历史、运行详情、弹层、助手抽屉、1440/1280/390 与浅深色适配 |
| `src/assets/js/core/services.js`、`src/assets/js/app.js`、`src/index.html` | 新增服务适配器、`/backtest/workbench` 路由与静态资源；保留旧 `/backtest` 列表路由 |
| `src/assets/js/components/shell.js` | 一级导航仍为“行情、选股、因子、策略、回测、模拟账户、智能助手”；回测默认入口改为“回测工作台”，“历史回测”保留旧列表 |
| `src/assets/js/pages/strategy-draft.js`、`pages/agent.js` | 助手结果卡新增“查看完整结果/展开工作台”，复用同一结果组件与 `jobId`；保留旧报告入口 |

### 关键产品规则落地

- 代码/参数与历史运行分离：左侧草稿与所选历史运行分开；编辑草稿不改变正在运行或历史结果；“载入本次代码到草稿”显式操作。
- 保存版本不执行；执行必须二次确认，确认卡显示策略、版本、代码 hash、标的/区间、资金、费用/滑点、基准与执行边界。
- 校验状态（语法/接口）与任务状态分开；校验通过只表示语法/接口通过。
- 切历史运行会同步加载该次实际参数快照、代码（新任务）与四类结果；迟到轮询响应不会覆盖新选择（请求令牌）。
- 失败/取消/超时任务不发布成功指标，不覆盖旧结果；页面不编造进度百分比，只显示服务端阶段。
- 旧固定任务缺新账本时显示“此历史版本未记录持仓快照/逐笔成交/策略日志”，不返回空数组冒充零成交；旧净值/完成交易仍可读。
- 日线成交口径明确为“收盘确认、下一交易日开盘成交”，不虚构秒级时间；佣金、印花税、滑点分开记录，滑点包含在成交价中不重复扣现金。
- 金额单位元、数量股、价格前复权；账户权益与标的盈亏口径分开。
- Jupyter/Notebook 只在次级入口；Notebook 导出不要求先打开 Lab，主流程不依赖 Lab。

## 三、执行边界与如实声明

- 用户源代码只在 Web 进程之外的独立 Python 子进程执行；Web 进程不调用 `exec/eval` 运行用户代码。
- 静态校验拒绝文件、网络、进程、动态执行与双下划线访问；子进程再裁剪 builtins/import 作为纵深防御。
- 环境变量白名单，不传入任何 API 密钥、会话、模型配置或用户凭据；cwd 固定为任务目录；超时/取消/资源限制由父进程与 POSIX rlimit 约束。
- **没有操作系统级文件/网络隔离，也没有容器或虚拟机**；这是本地单用户实用约束，不是敌对代码沙箱。不能宣称已完成安全隔离。
- 首包单标的、日线、整手、全仓/部分仓位；未建模涨跌停、停牌、除权除息、真实盘口与流动性冲击。
- 执行确认中的 `paramsDigest` 由服务端按规范化参数计算并记录；客户端不伪造摘要。

## 四、自检与证据

### 1. 真实数据端到端（开发侧，非正式验收）

隔离开发服务：`http://127.0.0.1:8896`（工作树 `.cache/backtests`，未触碰原目录与用户服务）。使用腾讯前复权真实日线，标的 600519，区间 2023-01-03 ~ 2023-12-28，241 个交易日。

- 默认 MA5/20 模板运行成功：总收益 -11.21%，最大回撤 13.10%，成交 14 笔、完成往返 7 笔，费用 6,926.99 元；账本对账 `reconciliation` 通过；`fills/positions/equity/decisions` CSV 与 Notebook 导出均 200。job：`bt_0c9aeb0b1a50`。
- 在工作台把代码改成“只记录决策、不下单”的 no-trade 策略，保存 v2，确认后运行：新 job `bt_398d43465334` 成交 0 笔、收益 0.00%，与上一运行不同，证明代码真实影响结果。
- 运行期错误代码（`raise ValueError`）生成失败 job `bt_b0e5371b15dd`：错误含 `line: 7`、`ValueError: boom 运行期错误`，无成功指标；旧成功结果未被覆盖。
- 可选沪深300基准运行：job `bt_c57310f65449` 结果含三线（策略/买入持有/沪深300），收益差 +0.79 个百分点；账本每日含 `indexClose/indexEquity`。
- 旧固定引擎任务 `bt_0fd8117232dc`：`/workbench` 返回 `kind=fixed`、`source.available=false`、`availability.ledger=false`；页面显示“未记录”横幅，仍展示旧净值与完成交易，不伪造逐笔成交。
- 一次运行约数秒；页面轮询只读服务端状态，未出现页面错误。

截图（已存 `docs/assets/acceptance/backtest-workbench-2026-11-05/`，均为重构后界面）：

- [workbench-1440.png](../assets/acceptance/backtest-workbench-2026-11-05/workbench-1440.png)：桌面工作台总览（左参数+代码，右历史/摘要/结果）
- [workbench-results.png](../assets/acceptance/backtest-workbench-2026-11-05/workbench-results.png)：净值曲线、三线与买卖标记
- [workbench-1280.png](../assets/acceptance/backtest-workbench-2026-11-05/workbench-1280.png)、[workbench-390-code.png](../assets/acceptance/backtest-workbench-2026-11-05/workbench-390-code.png)、[workbench-390-result.png](../assets/acceptance/backtest-workbench-2026-11-05/workbench-390-result.png)：1280 与 390 代码/结果页签
- [workbench-dark.png](../assets/acceptance/backtest-workbench-2026-11-05/workbench-dark.png)：深色主题
- [confirm-code-version.png](../assets/acceptance/backtest-workbench-2026-11-05/confirm-code-version.png)：保存后运行确认（版本/hash/参数）
- [assistant-panel.png](../assets/acceptance/backtest-workbench-2026-11-05/assistant-panel.png)：助手按需面板与“展开工作台”
- [legacy-not-recorded.png](../assets/acceptance/backtest-workbench-2026-11-05/legacy-not-recorded.png)：旧任务“未记录”兼容
- [failed-run.png](../assets/acceptance/backtest-workbench-2026-11-05/failed-run.png)、[no-trade-result.png](../assets/acceptance/backtest-workbench-2026-11-05/no-trade-result.png)：失败/零成交状态

### 2. 自动测试

- 后端回测相关：`python3 -m unittest tests.test_backtest_engine tests.test_backtest_jobs tests.test_backtest_workbench tests.test_backtest_runner -v` → **99 项通过**；其中新增工作台测试 58 项，覆盖版本不可变、校验行列、确认/幂等/冲突、真实子进程代码改变成交、手算账本、期末持仓、零成交、超时/取消、错误行号、旧任务兼容、CSV/Notebook 复算。
- 全量 Python：`python3 -m unittest discover -s tests -t tests` → **352 项**（新增 58 项；同一代码在基线提交上为 294 项）。唯一失败为 `test_agent_features.test_method_skill_and_live_quote_are_quoted_into_the_prompt`，在 `86c41e0` 干净基线副本上同样失败（缺“行情快照”），与本轮工作台改造无关。此外，工作树父目录 `/Users/changjunli/.codex/.env` 的 `HTTP(S)_PROXY` 可能在测试进程内被 vendor/TradingAgents 的 `load_dotenv` 载入，导致 `test_research_runs...cross_origin` 的本机 urllib 请求被系统代理拦截；将代理变量在命令前清空后复跑：**352 项仅剩上述基线失败，0 error**。工作台相关定向测试 99 项（含新增 58 项）全部通过。
- 既有回测浏览器 gate：`TA_PLAYWRIGHT_MODULE=…/playwright-core TA_TEST_PYTHON=python3 node tests/check_agent_market_browser.cjs --backtest-only` → 2/2 宽度的旧列表/报告/代码/Lab 提示/数据失败/示例移除检查通过，12/12 布局检查通过，errors=0、externalRequests=0；旧 `/backtest` 页面未被新工作台破坏。
- 前端 JS 单元测试：`tests/test_*.js` 共 10 个文件全部通过（含恢复的“查看完整报告”旧入口、导航 7 项、路由、助手草案交接）。
- 浏览器 gate（真实后端）：`tests/check_backtest_workbench_browser.cjs` + `tests/workbench_browser_fixture.py` → **41/41 通过**（修复对账容差后复跑），零外部请求、零 console error；详见下方“验收 gate”一节。
- 既有回测浏览器 gate（旧列表/报告/代码/Lab 提示）未改动旧路由，`/backtest` 旧页面保留；正式验收时需单独复跑。

### 3. 受控/真实数据说明

- 自动测试使用确定性假数据，不联网；浏览器 gate 的夹具注入确定性日线，工作台任务仍经真实 `program_runner` 子进程执行，不是 API mock 结果。
- 真实数据只用于开发侧人工核对，标的与区间、来源、抓取时间与数据 hash 均由任务快照记录；未复制原目录 `.cache`，未使用用户服务或凭证。
- 演示样例为真实 A 股日线；收益为历史计算结果，不代表未来表现。

## 五、验收 gate（浏览器，真实后端）

命令（在隔离工作树运行；夹具自行启动真实 `backend.server` + 临时 cache + 确定性离线日线，工作台任务真实经过 `program_runner` 子进程，不是 mock API）：

```bash
cd /Users/changjunli/.codex/worktrees/backtest-workbench/TradingAssistant
TA_PLAYWRIGHT_MODULE=/Users/changjunli/.workbuddy/binaries/node/workspace/node_modules/playwright-core \
  node tests/check_backtest_workbench_browser.cjs
```

结果（`run-2026-11-05T14-59-03/report.json`，最终代码、对账容差修复后复跑）：**41/41 通过、0 失败**，`externalRequests=[]`、pageerror=0、console error=0。覆盖：

- 夹具真实后端就绪；工作台运行时 runner exit=0（真实受控子进程）。
- 旧 fixed 任务标注“旧记录”，选中后“未记录”横幅、不伪造零成交；页面代码区显示“本次运行代码（未记录）”及原因，助手抽屉代码页同样说明。
- 四分区/锚点、净值三模式与悬停/缩放/买卖标记联动、持仓日期切换、成交筛选/搜索/分页/CSV 真实导出、决策/技术日志切换。
- 改代码→未保存→保存 v2→确认（版本/hash/参数）→运行：fills 19 → 59、收益 0.0759 → -0.5535，证明代码真实影响结果；切历史同步四分区/参数/运行代码。
- 语法错误行列 + 缺少 `on_bar` 校验失败均阻止运行且不创建任务；修正后恢复。
- 运行期错误 failed 无成功指标；失败不覆盖上一成功结果（hash 不变）。
- 零成交明确“区间内无成交，不是缺少数据”；运行中取消不发布成功结果。
- 助手结果卡 `data-wb-open` + 深链；点击打开 `.wb-drawer` 四分区、关闭干净；`?job=` 深链选中正确运行。
- 390px 代码/结果页签、无横向溢出、可编辑/保存/确认/查看真实结果；深色主题无报错。

证据：`.cache/backtest-workbench-browser/run-2026-11-05T14-59-03/report.json`、`screenshots/`（10 张，不入库）；测试代码 `tests/workbench_browser_fixture.py`、`tests/check_backtest_workbench_browser.cjs`。

Gate 曾发现一个真实账本问题：`_close` 原容差 1e-6 元过紧，长成交链的 6 位小数舍入可累积 2e-6 元，导致合法策略被 `LEDGER_RECONCILIATION_FAILED` 误杀。已把金额容差改为 1e-4 元下限（相对项保留），并新增 `tests/test_backtest_workbench.py` 的 `ReconciliationToleranceRegressionTests`（MA3/10 长成交链发布成功）作为回归；修复后后端 99 项定向测试与浏览器 gate 均通过。

## 六、未完成 / 本轮明确不做

- 助手仍然只发起既有固定 `ma_cross_v1` 回测；助手草案不会直接产出可编辑工作台源代码（结果卡可打开同一工作台查看旧任务；新工作台代码编辑不反向改写助手草案）。助手侧“自然语言→可编辑 Python→工作台运行”的自动交接仍需后续工作包。
- 首包单标的日线；多标的轮动、财务因子选股、图形规则编排、参数搜索、AI 自动修复、模拟账户/实盘接入不在本轮。
- 执行隔离没有 OS 级文件/网络边界或容器；只覆盖本地单用户可信代码场景，不能宣称敌对代码安全沙箱。
- 未做 PDF 导出；Notebook 导出可复算但 Lab 仍按现行启动器行为（本轮未改为按需启动）。
- 未提交、未推送、未合并；正式验收、跨浏览器/更细的键盘可达性检查未做。
- 页面暂无多策略新建/删除管理 UI（接口支持策略列表；默认模板策略自动创建）。

## 七、预览

- 地址：http://127.0.0.1:8897/ （预览进程保持运行，供用户查看；不是提交/部署）
- 直接入口：http://127.0.0.1:8897/#/backtest/workbench
- 工作树：`/Users/changjunli/.codex/worktrees/backtest-workbench/TradingAssistant`
- 分支：`chandli/backtest-workbench`
- 启动命令（已按此启动；未启动 Lab，不影响工作台）：

```bash
cd /Users/changjunli/.codex/worktrees/backtest-workbench/TradingAssistant
TA_MARKET_CACHE_DIR=.cache/preview-market \
  python3 -m backend.server --port 8897 --agent-port 8898
```

- 预览样例（真实腾讯前复权日线，600519，沪深300基准；创建于隔离 `.cache`）：
  - `bt_35c22029dcf7`：v1 MA5/20，2020-01-02 ~ 2021-12-31，总收益 +91.44%，成交 23 笔，用于首页默认展示。
  - `bt_847d5e2e4f9d` / `bt_3977ab9ae749`：2023-01-03 ~ 2024-12-31 同一区间下 MA5/20 与修改版 MA10/30 的两次运行，成交/收益不同，用于对比代码/版本影响结果。
  - `bt_b653721deb4e`：旧固定 `ma_cross_v1` 任务，用于演示“此历史版本未记录新账本”的兼容路径。
- 预览只写入工作树 `.cache`；未触碰原目录 `/Users/changjunli/Documents/Proj/TradingAssistant`、用户服务 8765/8766/64518 或原 `.cache`。
