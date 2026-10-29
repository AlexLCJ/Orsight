# 助手策略草案 → 确认 → 真实回测 → 原对话解释结果：独立验收记录

- 日期：2026-10-29（北京时间，Asia/Shanghai）
- 角色：独立测试会话；只执行测试与记录证据，未修改实现、既有测试或产品文档
- 基线：`dev/chandli` / `c43bf124b5e4cba09d6aad68048fe08d27ed375e`；工作区 17 个已修改文件 + 5 个未跟踪文件（`strategy_drafts.py`、`strategy-draft.js`、两个新测试、开发验收记录），共 22 项，暂存区为空。测试前后 `git diff --stat` 一致。
- 结论：**通过**。从“对话提出 → 草案/缺参 → 卡片改参 → 明确确认 → 真实腾讯日线任务 → 报告/代码 → 刷新恢复 → 重复确认复用 → 改参新版本保留旧结果 → 结果追问 → 我的策略送回测 → 390px”主流程均可用，数据、任务、hash 与 Notebook 一致；仅发现 1 个非阻塞的卡片展示问题（旧草案卡未在原位更新，见 I1），不产生错误任务或错误结果。**I1 后经开发修复，2026-10-29 16:43 独立复测已关闭，见“I1 复测”小节。**

## 环境与方法

| 项 | 值 |
|---|---|
| 机器 | macOS 15.6.1 / Darwin 24.6.0 / arm64 |
| Python / Node | CPython 3.12.7；Node v24.21.0 |
| 浏览器 | Playwright 1.64.1 + 自带 Chromium 156.0.8078.4（headless） |
| 隔离服务 | 本会话自建 `.cache/strategy-handoff-independent/handoff_fixture.py`，监听 `127.0.0.1:18865`，Lab 随机端口（本次 63719） |
| 真实部分 | 腾讯前复权日线（真实网络）、`backtest_jobs.Store` 真实任务/快照/结果、真实 JupyterLab（项目 `.cache/venvs/lab`，jupyterlab 4.6.4 / ipykernel 7.4.0） |
| 受控假模型 | 仅替换 `forward_agent_message`：记录完整 prompt，返回固定测试文本；provider 为本地假配置（`http://127.0.0.1:9/v1`），未读取/使用任何真实 provider 密钥，未发出付费模型请求 |
| 会话归属 | 草案/会话/任务均写入 `.cache/strategy-handoff-independent/` 隔离目录，不污染开发会话的 `.cache/backtests` 与 `.cache/strategy_drafts` |

## 真实数据与任务

- 数据源：腾讯 `fqkline/get` 前复权日线（`qfqday`），标的 600519；快照 633 条，覆盖 `2021-05-27 ~ 2023-12-29`，区间内 367 个交易日，抓取 `2026-10-29T06:45:46Z`，`asOf=2023-12-29`。
- 数据 hash：`81f3898477ffe80943723f2ee73393cbdf3f5bb80b50d05332703ecaccca623a`；测试时重新抓取腾讯接口，633/633 条逐字段一致，hash 可重算。
- 任务来源均含 `draftId`、`draftVersion`、`confirmationId`；聊天草案另有 `sessionId`。

| jobId | 来源草案/版本 | 参数 | 结果 |
|---|---|---|---|
| `bt_061035df7021` | `sd_6789b3fd3443` v3 / `sess-0f1137e8b8c7ea67` | 100 万，MA5/20，3/5/2bp | 11 笔，总收益 **-7.00%**，最大回撤 18.47%，期末 929,999.59；`resultHash=6546e1349b73422b…` |
| `bt_c7acfc9dca17` | 同草案 v4（改资金 90 万） | 90 万 | 11 笔，-7.73%，期末 830,440.72；`resultHash=231d1a780f4cf516…`；Notebook 已运行 |
| `bt_72b38aea040b` | `sd_729b7cf36ba1` v3 / `sess-06060be9e02ae5f5` | 100 万 | 11 笔，-7.00%，`resultHash=6546e134…`（390px 流程） |
| `bt_94404e985f24` | 同移动草案 v4（改资金 95 万） | 95 万 | 11 笔，-6.18%，`resultHash=5eb4d324…`（状态捕获） |
| `bt_122a84727f03` | `sd_a8f55b31b793` v6（来自我的策略 st_5） | 100 万 | 11 笔，-7.00%，`resultHash=6546e134…`；任务 source 含 `strategyId=st_5`、`strategyVersion=2026-10-29` |

## 1. 自动化回归

| 检查 | 命令 | 结果 |
|---|---|---|
| 新增草案 | `python3 -m unittest tests.test_strategy_drafts -v` | **23 tests, OK**（6.153s） |
| 新增交接前端 | `node --test tests/test_strategy_handoff.js` | **2 pass, 0 fail** |
| 相关 Python（回测/草案/会话/网关/功能） | `python3 -m unittest tests.test_backtest_engine tests.test_backtest_jobs tests.test_strategy_drafts tests.test_agent_sessions tests.test_agent_gateway tests.test_agent_features` | **Ran 100 tests, OK**（41.438s） |
| 相关 Node（助手/交接/路由/选择器） | `node --test tests/test_agent_chat.js tests/test_strategy_handoff.js tests/test_router.js tests/test_agent_picker.js` | **66 pass, 0 fail** |
| Python 全量 | `python3 -m unittest discover -s tests -t tests` | **Ran 221 tests, OK**（61.897s） |
| Node 全量 | `node --test tests/*.js` | **96 pass, 0 fail** |
| 既有浏览器回归 | `TA_PLAYWRIGHT_MODULE=…/playwright TA_TEST_PYTHON=python3 node tests/check_agent_market_browser.cjs` | **33 组流程 + 12 组布局通过**；0 页面错误、0 外部请求、0 付费调用 |

说明：浏览器 gate 使用自身 fixture（非本报告的真实腾讯任务），覆盖助手/回测既有回归，不覆盖草案卡；草案卡由本报告第 2～7 节的真实浏览器流程覆盖。

## 2. 草案创建、缺参与改参

- 在 1440×1000 输入“用 600519 的 MA5/20 回测 2022-07-01 到 2023-12-29”：
  - 卡片状态“待确认”，代码/起止/MA 为 600519、2022-07-01、2023-12-29、5/20；
  - 初始资金 1,000,000，佣金 3bp、印花税 5bp、滑点 2bp；明确显示“未指定的初始资金、佣金、印花税、滑点使用了可修改的默认值”；
  - 卡片无任务区，`/api/backtest/jobs` 数量仍为 **0**，确认前不创建任务。
- 缺参：新会话发送“帮我回测 600519” → 草案 v1 `collecting`，缺开始/结束/快线/慢线，确认按钮禁用；同会话补充“2022-07-01 到 2023-12-29，MA5/20” → **同一 draftId `sd_308a2841db66`** 变为 v2 `ready`，值正确，仍无任务。
- 卡片改参：在已确认前的草案中把资金改为 900,000 保存 → v2；改回 1,000,000 → v3；每次保存后无任务；随后确认 v3 创建 `bt_061035df7021`。
- 假模型调用计数在草案创建/编辑期间保持不变；另以独立 HTTP 请求验证草案路径：POST `/api/agent/message` 返回 `model=本机策略草案`、`strategyDraft`，fake calls 前后均为 3（未新增），`paidModelCalls=0`。

## 3. 确认、任务、恢复与版本

- 点击“确认并创建真实回测”弹出明确确认框；确认后：
  - 确认 HTTP 响应中的 job 为 **queued**；轮询在 84ms 观察到 **running**、343ms 观察到 **succeeded**（卡片先显示“排队中/正在取数”，完成后显示结果）；
  - 结果卡显示已完成、600519/2022-07-01~2023-12-29、总收益 -7.00%、最大回撤 18.47%、基准 -12.92%、11 笔、胜率 27.3%、期末权益；
  - 报告/代码按钮 href 分别为 `#/backtest/report/bt_061035df7021`、`#/backtest/code/bt_061035df7021`；
  - job source：`draftId=sd_6789b3fd3443`、`draftVersion=3`、`confirmationId=cf_137254161c5b`、`sessionId=sess-0f1137e8b8c7ea67`。
- 刷新：刷新会话 URL `#/agent?run=srv-sess-0f1137e8b8c7ea67` 后自动恢复同一草案 `sd_6789b3fd3443` 与任务 `bt_c7acfc9dca17`（该会话最新版本），状态“已确认”；不带 `run` 的空白 `#/agent` 需从历史对话进入，属正常导航行为。
- 重复确认：在同一版本点“修改参数并重新确认”后不改变参数直接再次确认，提示“已复用同一确认任务”，任务仍为 `bt_061035df7021`，任务总数不增加。
- 改参新版本：改资金为 900,000 保存（v4）后确认：
  - 新任务 `bt_c7acfc9dca17`，source `draftVersion=4`、`confirmationId=cf_b7c717ea78df`；
  - 旧任务 `bt_061035df7021` 仍 succeeded，结果 hash 仍为 `6546e134…`，旧报告可独立打开并显示 11 笔、-7.00%；
  - 新报告 hash `231d1a78…`、-7.73%；旧结果没有被覆盖。
- 策略来源：st_5 送回测生成 `sd_a8f55b31b793`，带入 MA5/20、策略名和版本 `2026-10-29`；补齐代码/区间后确认得到 `bt_122a84727f03`，job source 含 `strategyId=st_5`、`strategyVersion=2026-10-29`（策略草案没有对话 session，故该 job 无 sessionId，属当前设计）。

## 4. 报告与 JupyterLab

- 报告页显示数据来源“腾讯财经（前复权日线）”、qfq、起始 2021-05-27、截止 2023-12-29、条数、数据/结果 hash、11 行成交、运行日志；页面结果 hash 与 API 一致。
- 从结果卡点击“代码查看”打开 `/jupyter/lab/tree/bt_c7acfc9dca17/strategy.ipynb`：
  - Notebook 标题、`JOB_ID=bt_c7acfc9dca17`、数据 hash `81f3898477ff…`、原始结果 hash `231d1a780f4c…`、资金 900,000 与当前 job 完全对应；
  - 在真实 Lab UI 用 **Run → Run All Cells** 执行全部代码，输出“一致性校验通过”；**File → Save Notebook** 保存；
  - 生成 `notebook_run.json`：`resultHash=231d1a780f4cf516…`、`dataHash=81f3898477…`、`matches=true`，与后端一致；
  - 原始 Notebook sha `099e401c0846acb4…`，工作副本 sha `a8575bdf0dd054a6…`；Lab descriptor `modified=true`；
  - 重开同一 URL 仍能看到已保存输出；后端 `result.json` 未变；报告页在 Lab 运行后显示“工作副本已修改，结果仍对应原始版本”，结果 hash 仍为原始 `231d1a…`。
- 从旧任务报告打开 `#/backtest/code/bt_061035df7021`，iframe 指向旧 job 的 `bt_061035df7021/strategy.ipynb`，旧结果/代码仍可访问。

## 5. 结果追问（受控假模型）

- 点击结果卡“基于这次结果追问”后出现“已引用这次真实回测”，输入“这次为什么亏损？”发送：
  - 假模型仅被调用 1 次；prompt 长度 2009，含 `本机真实回测任务 bt_c7acfc9dca17`、标的/区间/资金/费用、数据来源与 hash、指标（-7.73%、最大回撤 17.71%、11 笔、期末 830,440.718942）、逐笔交易、运行日志末尾、回答要求；
  - 页面显示假模型标记和来源“本机真实回测 · bt_c7acfc9dca17（确定性引擎计算，非模型生成）”。
- 再次点击同一按钮取消引用后直接发送“这次为什么亏损”：仍自动附带该会话最新草案的 job（同一 `bt_c7acfc9dca17`），prompt 同样含指标/交易/日志；两次调用均为 `handoff-fixture:handoff-mock`，`paidModelCalls=0`。
- **未执行**：真实模型回答质量、真实模型是否正确地“只解释不重写”；本轮只验证了交给模型的数据块和 UI 呈现，假模型回答不代表质量结论。

## 6. 我的策略 → 送回测

- st_5“均线金叉（MA5/20）”点击“送回测” → `#/agent?draft=sd_a8f55b31b793`，卡片标明“来自我的策略「均线金叉（MA5/20）」（版本 2026-10-29）”，快线/慢线带入 5/20，缺股票代码/起止，状态待补充；未自动启动任务。
- st_1“回踩均线买入法”（含成交量、止盈、止损）点击“送回测” → 明确弹窗“当前未支持这个策略的真实回测…不会用默认均线代替，也没有创建回测”；关闭后仍在策略页，草案数量不变（3→3）。
- 正常失败与回到会话：在策略草案补齐代码/区间后，把快线改为 30、慢线 20 保存 → 卡片“参数需要调整：快线周期必须小于慢线周期”，确认按钮禁用，草案仍 invalid，无任务；改回 5/20 保存恢复 ready。随后回到历史对话，既有结果卡仍可加载。
- 确认策略草案后，job source 正确带 `strategyId/strategyVersion/strategyName`；结果为 600519、11 笔、-7.00%。

## 7. 桌面与 390px

- 桌面 1440×1000：卡片表单 9 个字段完整；保存、确认、结果卡、报告/代码/追问按钮均可见可点。
- 390×844（DPR 2）：卡片宽 326，9 个字段均可见且可填写；无横向溢出（`scrollWidth=390`，`innerWidth=390`）；确认弹窗 343.7×282.7 位于视口内；结果卡 6 个指标、4 个操作按钮全部在视口内（最大 right=239）；报告页无横向溢出，净值图宽 328、成交 11 行。
- 390 下已完成一次改参保存、确认、真实回测（`bt_72b38aea040b`）、报告查看、返回会话恢复；控制台/页面错误为空。
- 桌面流程控制台/页面错误同样为空；既有浏览器 gate 0 错误。

## 问题与复现

**I1（非阻塞，体验）：同一草案缺参补充后，旧卡片未在原位更新，出现新旧两张卡**

复现：新对话 → “帮我回测 600519” → 得到 v1“待补充参数”卡 → 同会话发送“2022-07-01 到 2023-12-29，MA5/20” → 新卡 v2“待确认”正确，但上方的 v1 卡仍显示“待补充参数”、日期/MA 为空，且“保存修改”仍可点击。两张卡同一 `draftId`。实测点击旧卡保存不会回退草案（版本仍 v2、参数不变），旧卡“确认并创建”禁用，因此没有错误任务；但同屏状态矛盾、容易误操作。证据：`shots/29-supplemented-desktop.png`、`shots/33-old-card-save.png`。
建议：旧卡在服务端返回同一 draft 新版本时原位替换/置灰并标注“已由下方 v2 取代”，或只保留最新卡。

**观察（不阻塞）**

- 改参并重新确认后，卡片只链接最新任务；旧任务仍可从回测列表/报告 URL 访问（已验证旧报告与旧代码页），未丢失。
- 策略来源的草案没有对话 session，因此其确认任务的 source 不含 `sessionId`；聊天草案任务包含。
- 结果卡“期末权益”按整数元取整显示（如 ¥930,000，实际 929,999.59），属展示取整，不影响结果/hash。

## I1 复测（2026-10-29 16:43，开发修复后）

- 触发：开发会话 `session-3964691a-db8a-4b0f-8a0a-e700292c6984` 修复 I1；本会话读取开发记录的 2.1 节后独立复测。改动为 `src/assets/js/pages/agent.js`、`src/assets/css/pages-agent.css`、`src/index.html`（相关资源版本 `20261029.2`）与助手测试；后端、计算和任务系统未改。工作区仍未提交。
- 方法：复用 `.cache/strategy-handoff-independent/` 的真实腾讯数据/任务 Store 与受控假模型夹具；本轮新截图、日志和 JSON 放在新子目录 `.cache/strategy-handoff-independent/i1-retest-2026-10-29/`，未清理首轮证据。只做 I1 定向场景，未重跑全项目回归、安全审计或真实模型调用。

| 场景 | 独立结果 |
|---|---|
| 1440px 新对话“帮我回测 600519” → 同会话补“2022-07-01 到 2023-12-29，MA5/20” | **通过**。只有 1 个 `.sd-card`（v2，待确认）、9 个输入、1 个保存、1 个确认；旧助手回复文字保留，其下为 1 个 `.sd-history`“这份草案已更新 / 已由下方草案 v2 取代…”，旧卡内 0 个输入/按钮/嵌套卡；顺序为旧说明 → 补充用户消息 → 当前卡。`draftId=sd_0b1b6e016f13`，服务端 v2/ready。截图 `i1-retest-2026-10-29/shots/44-i1-single-card-1440.png` |
| 当前卡改参保存 | **通过**。资金改 900,000 保存后服务端 v3，仍是 1 卡/9 输入/1 保存；旧说明自动变为“已由下方草案 v3 取代”，当前卡标题 v3，输入值 900000。截图 `45-i1-edit-v3-1440.png` |
| 刷新同一会话 | **通过**。刷新 `#/agent?run=research_fjisuqi` 后 1 卡/9 输入/1 旧说明，说明为 v3，资金仍 900000；未出现第二份表单。截图 `46-i1-refresh-1440.png` |
| 390px | **通过**。1 卡/1 旧说明；旧说明宽 326、高 83，当前卡 left=50/right=376；`scrollWidth=innerWidth=390`，无横向溢出。截图 `47-i1-single-card-390.png` |
| 改参后确认当前版本 | **通过**。在 390 点击确认当前 v3，创建 `bt_f1274b1d65ab`，`succeeded`；job source `draftId=sd_0b1b6e016f13`、`draftVersion=3`、`capital=900000`；`resultHash=231d1a780f4cf516…`；假模型调用前后均为 0（草案/确认不调用模型）。截图 `48-i1-confirmed-v3-390.png` |
| 旧结果链接仍可访问 | **通过**。旧任务 `bt_061035df7021` 报告仍可打开，显示 `resultHash=6546e1349b73422b…`、11 笔、-7.00%；旧结果未被新任务覆盖。截图 `49-old-result-link.png` |
| 1440/390 独立重跑场景 1 | **通过**。另起两个全新会话（1440×1000 与 390×844）分别从“帮我回测 600519”到补充“2022-07-01 到 2023-12-29，MA5/20”：两边均 1 个可操作卡、1 个旧说明（v2）、9 个输入、1 个保存/确认；旧卡 0 输入/按钮；参数 600519 / 2022-07-01~2023-12-29 / MA5/20 / 100 万 / 3-5-2bp；无横向溢出；未新增任务，假模型 0 调用。截图 `51-scenario1-1440.png`、`52-scenario1-390.png`，JSON `scenario1-1440-390.json` |
| 1440 独立重跑场景 2（改参→刷新→确认） | **通过**。新会话缺参→补充得到 v2 后：旧说明 0 输入/按钮；当前卡参数 600519/2022-07-01~2023-12-29/5/20/100 万/3-5-2bp；改资金 900,000 保存为 v3，仍单卡且旧说明变 v3；刷新 `?run=` 后仍单卡/v3/900000；确认 v3 创建 `bt_9c02c5815f90` succeeded，source `draftVersion=3`、`resultHash=231d1a78…`，任务数 7→8，假模型 0 调用。旧任务 `bt_061035df7021` 报告仍可打开（`6546e134…`、11 笔）。截图 `53-scenario2-v2-before-edit.png`～`57-scenario2-result-completed.png`，JSON `scenario2-edit-refresh-confirm.json` |
| 同会话混合 `draftId`（A v1→v2 + B v1） | **通过**。隔离 fixture `sess-i1-mixed-drafts`：A 旧消息变为只读说明 v2、A 当前卡 v2、B 当前卡 v1；共 2 卡 / 1 说明 / 18 输入 / 2 保存，A 旧正文保留，说明内 0 输入，未被合并。只改 B 资金为 800,000 → B 升 v2、A 仍 v2 且资金 100 万；刷新后 2 卡/1 说明/参数不变；任务数 8 不变，假模型 0。截图 `58-scenario3-two-draftids.png`～`60-scenario3-refresh.png`，JSON `scenario3-draftids.json`，fixture 已复制到 `fixture/` |
| 相关回归 + 旧结果链接 | **通过**。`node --test tests/test_agent_chat.js tests/test_strategy_handoff.js` **63 pass**、`tests.test_strategy_drafts` + `tests.test_agent_sessions` **31 OK**（本轮日志 `scenario4-node.log` / `scenario4-python.log`）；旧任务 `bt_061035df7021` 报告仍为 `6546e1349b73422b…`、-7.00%、11 笔，新任务 `bt_9c02c5815f90` 报告为 `231d1a780f4cf516…`、-7.73%、11 笔；旧代码页 iframe 仍指向 `bt_061035df7021/strategy.ipynb`；任务数 8、两者 succeeded、假模型 0。截图 `61-scenario4-old-report.png`～`63-scenario4-old-code.png`，JSON `scenario4-regression-old-result.json` |
| 不同 `draftId` 各自保留 | **通过**。用隔离会话 fixture `sess-i1-two-drafts`（两个草案 `sd_aaaaaaaaaaaa` / `sd_bbbbbbbbbbbb`）打开：2 个可操作卡、0 个“已更新”说明、18 个输入、2 个保存；ID 不同，未互相合并。截图 `50-i1-two-different-drafts.png` |

回归（本轮实际执行，不引用开发方自检）：

- `node --test tests/test_agent_chat.js tests/test_strategy_handoff.js` → **63 pass，0 fail**（agent_chat 61 + 交接 2），日志 `i1-retest-2026-10-29/logs/related-node.log`。
- `node --test tests/test_agent_chat.js tests/test_strategy_handoff.js tests/test_router.js tests/test_agent_picker.js` → **70 pass，0 fail**（与开发记录的 70 项口径一致，但由本轮独立执行），日志 `logs/related-node-70.log`。
- `PYTHONPATH=. python3 -m unittest tests.test_strategy_drafts tests.test_agent_sessions` → **Ran 31 tests, OK**（6.374s），日志 `logs/related-python.log`。
- 独立复核开发记录的 61/70/100 口径：`tests/test_agent_chat.js` **61 pass**、四文件组合 **70 pass**、`tests/test_*.js` **100 pass**；相关 Python **100 OK**；日志 `logs/agent-chat-61.log`、`logs/related-node-70.log`、`logs/full-node-100.log`、`logs/full-python-100.log`。
- 代码路径核对：`latestDraftIndexes()` 按 `draftId` 只让最后一条消息渲染卡片，`draftMessages()` 只轮询最后一条；旧卡不渲染 `cardHtml`，因此没有字段/保存/确认。
- 未单独做“同一 job 轮询请求次数”的计时压测；本轮实际确认/刷新未出现重复表单或重复任务，相关单 job 轮询断言包含在 63 项前端测试中。

**I1 状态：关闭（通过）。** 未发现新的功能问题。首次发现记录保留在上一节，未改写。剩余限定：不同 `draftId` 场景使用隔离会话 fixture，不是真实用户历史；真实模型、完整全项目回归和异常矩阵仍按上一节“未执行”范围处理。
- 复测结束后已停止本会话启动的 18865 服务与 Lab；未提交/推送，未修改实现或既有测试，仅更新本验收记录。

## 未执行 / 限制

- 真实模型问答质量、真实模型对结果解释的引用准确性：未执行。本轮只用受控假模型验证数据注入与 UI，未发真实付费请求，未读取真实 provider 密钥。
- 未做异常/安全穷举：只做一条正常失败（MA 快线≥慢线）与未支持策略提示；未展开跨会话抢锁、并发双击、草案版本冲突、任务取数失败、Lab 重启等扩展矩阵。
- 未测试 Safari/Firefox；Lab UI 为 headless Chromium 自动化（Run All/Save/重开），未做人工视觉走查。
- 未改动 Notebook 代码并重跑（用户修改 Notebook 后的受控执行仍不在本包范围）。
- 第一轮自动化脚本曾因发送按钮重渲染、对不存在字段调用 `inputValue`、以及 hash-only 页面跳转读到旧 DOM 而失败/误判；这些是测试脚本问题，不是产品缺陷，修正后对应流程均通过（失败产物保留在 `.cache/strategy-handoff-independent/*failure.json`，未计入产品失败）。

## 证据索引（Git 忽略）

- 主目录：`.cache/strategy-handoff-independent/`
  - 测试日志：`logs/drafts-unittest.log`、`logs/handoff-node.log`、`logs/python-related.log`、`logs/node-related.log`、`logs/python-full.log`、`logs/node-full.log`、`logs/browser-regression.log`
  - 机器可读流程：`confirm-flow.json`、`followup-flow.json`、`direct-flow.json`、`mobile-flow.json`、`strategy-flow2.json`、`missing-flow.json`、`lab-flow.json`、`refresh-run.json`、`state-capture.json`、`api-draft-no-model.json`、`strategy-job.json`、`retained-report.json`
  - 截图：`shots/01..02`（草案/缺参）、`10..12`（确认/结果/两版本）、`13..15`（Lab 打开/运行/重开）、`16..18`（追问/直接问）、`19..22`（策略/不支持/失败/回会话）、`23..27`（390 草案/弹窗/结果/报告/返回）、`29`（重复卡）、`30`（状态捕获）、`31..33`（刷新/旧卡保存）
  - 隔离任务与草案：`backtests/bt_0610…`、`bt_c7ac…`、`bt_72b3…`、`bt_9440…`、`bt_122a…`；`drafts/sd_6789…`、`sd_308a…`、`sd_a8f5…`、`sd_729b…` 等；`sessions/`
  - 测试夹具：`handoff_fixture.py`、`environment.txt`
- 既有浏览器回归：`.cache/agent-market-browser/report.json`、`layout-*.json/png`
- 本会话未提交任何实现/测试改动；只新增本文件。测试结束后停止本会话启动的 18865 与 Lab；未存在或停止其他开发服务。

## 交接

- 功能链路可交付测试；首次发现的 I1 已由开发修复并在 2026-10-29 16:43 独立复测关闭（见“I1 复测”），不影响“可用”结论。
- 若需真实模型质量结论，应在受控 provider 下另跑固定问题集，记录模型名、prompt 用量与引用准确性；本记录不能替代该验收。
- 测试产生的草案/任务/会话均在隔离 `.cache/strategy-handoff-independent/`，开发会话可自行查看或清理，不会与 `.cache/backtests` 的历史任务混淆。
