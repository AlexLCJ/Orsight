# 真实回测 → 结果展示 → JupyterLab 代码查看：独立验收记录

- 日期：2026-10-27（北京时间，会话时区 Asia/Shanghai）
- 验收角色：独立测试会话；只执行测试与记录证据，未修改实现、测试或产品文档
- 基线分支：`dev/chandli`；HEAD：`866170f7eeb4d99dcf3e1754d7a1371779d492dc`
- 工作区范围：15 个已修改文件（README、PRD/AI Solution/JupyterLab 文档、`main.py`、`server.py`、`setup_env.py`、`lab_demo.py`、前端 `services.js`/`backtest.js`/`index.html`、3 个测试文件），6 个未跟踪文件（`backtest_engine.py`、`backtest_jobs.py`、ADR 0002、`requirements/lab.macos.lock.txt`、两个回测测试）；暂存区为空。范围内文件与测试前后的 `git diff --stat` 一致。
- 结论：**有条件通过，不建议直接提交合并**。真实数据、任务、结果、Notebook 与 Lab 的主链路可复现且无合成/随机回退；但存在 1 个阻塞级数据口径问题（长区间被腾讯 640 条上限静默截断）和 1 个与 ADR 明文冲突的 token 下发问题，另有 4 个不阻塞的契约/展示偏差。详见“失败与偏差”。

## 环境与启动方式

| 项 | 值 |
|---|---|
| 机器 | macOS 15.6.1 / Darwin 24.6.0 / arm64 |
| Python | 3.12.7（`/opt/anaconda3/bin/python3`）；项目 Lab 环境 `.cache/venvs/lab`（CPython 3.12.7） |
| Node | v24.21.0 |
| Lab 依赖 | jupyterlab 4.6.4、jupyter_server 2.21.1、ipykernel 7.4.0、nbclient 0.11.0、nbconvert 7.17.2 |
| 浏览器工具 | Playwright 1.64.1 + 自带 Chromium 156.0.8078.4（`/Users/changjunli/.workbuddy/binaries/node/workspace/node_modules/playwright`） |
| 测试服务 | 本会话启动：`127.0.0.1:18765`（Web）/`18766`（Assistant）；另起隔离无 Lab 实例 `18767/18768`；未停止开发会话原有的 `127.0.0.1:8765` 服务 |
| 沙箱限制 | 本会话文件沙箱拒绝写入 `~/Library/Jupyter/runtime`，未设置 `JUPYTER_RUNTIME_DIR` 时 `python main.py` 的 Lab 启动会因 `PermissionError` 直接失败（见 O2）；测试时把 `JUPYTER_RUNTIME_DIR`/`JUPYTER_CONFIG_DIR`/`IPYTHONDIR` 指向 `.cache/acceptance-2026-10-27/jupyter/` 后正常启动。未重建全局或项目 Python 环境 |

## 实际数据源与口径

- 标的：`600519`（贵州茅台），日线，前复权（`qfq`）。
- 端点：`https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?param=sh600519,day,<start-400d>,<end>,2000,qfq`，取 `qfqday` 的 `日期,开,收,高,低,量` 字段；来源标注 `腾讯财经（前复权日线）`，`sourceUrl=https://gu.qq.com/`。
- 交叉核对：同一日期与东方财富前复权日线一致（2023-12-29 收盘 1591.661，2024-01-02 收盘 1550.671）；测试时重新抓取腾讯接口，633/633 条 bar 与任务快照逐字段完全一致；无 fixture 标记、非随机量、非旧缓存回退。
- 规则与费用：`ma_cross_v1`，MA5/MA20，收盘确认、下一交易日开盘成交，整手 100 股；佣金 3bp（每边最低 5 元）、印花税 5bp（仅卖出）、滑点 2bp（双边）；初始资金 1,000,000 元。
- 数据上限：腾讯该端点无论传入 2000 都只返回 640 条日线（已用 4 个窗口复现），这是 F1 的直接原因。

## A. 自动化回归

| 检查 | 命令 | 结果 |
|---|---|---|
| Python 全量 | `python3 -m unittest discover -s tests -t tests -v` | `Ran 188 tests`，`OK`，53.098s；0 FAIL / 0 ERROR |
| Node 全量 | `node --test tests/*.js` | `tests 89 / pass 89 / fail 0`，约 0.98s |
| 浏览器全量 | `TA_PLAYWRIGHT_MODULE=/Users/changjunli/.workbuddy/binaries/node/workspace/node_modules/playwright TA_TEST_PYTHON=python3 node tests/check_agent_market_browser.cjs` | 33 组流程 + 12 组布局全部通过；`errors=[]`、`externalRequests=[]`、`paidModelCalls=0`。证据 `.cache/agent-market-browser/report.json`、`layout-*.json/png` |
| 回测相关定向 | `cd tests && PYTHONPATH=.. python3 -m unittest test_backtest_engine test_backtest_jobs test_launcher test_launcher_process test_lab_proxy_security` | `Ran 48 tests`，`OK`，7.511s；引擎 9、任务/HTTP 14、启动器 22、Lab 代理安全 3 |
| Lab 竞态 | 包含在 Node 全量内（`tests/test_backtest_lab_race.js`） | 通过，输出 `PASS: only latest Notebook mounts; stale success and failure ignored` |
| 前端回测浏览器流程 | 包含在浏览器全量的 `checkBacktest(1440)` / `checkBacktest(390)` | 两个宽度均通过，覆盖新建→报告→刷新→列表→缺 Lab 提示→数据失败→旧 Demo 隔离 |

说明：首次浏览器回归误用系统 Chrome + Playwright 1.56，12 个布局中的 `1536×702` 因系统 Chrome 的 6px 顶部偏移失败（`stage.top=62` 而自带 Chromium 为 `56`）；换用项目既往使用的 Playwright 1.64.1 + 自带 Chromium 后 12/12 通过。该差异发生在与被测改动无关的 Agent 页面，判为工具链差异，非本批改动回归。

## B. 正常启动与 Lab

| 检查 | 结果 |
|---|---|
| B1 正常模式自动启动 Lab | 通过（带上述沙箱环境变量）。启动日志含 `原生 JupyterLab Demo 已就绪`、`[Notebook] JupyterLab ready`；`/api/health` 200、`/api/backtest/status` 返回 `{"lab":{"available":true}}`、`/jupyter/` 302 → `/jupyter/lab`；Lab 实际加载 job Notebook |
| B2 缺少 Lab | 通过。隔离副本 `.cache/acceptance-2026-10-27/no-lab-repo`（`.cache` 为空）启动后终端只提示一次 `python setup_env.py lab`；`/api/backtest/status` 返回 `available:false` + 同一提示；`/api/backtest/lab` 返回 501 `JUPYTERLAB_NOT_CONNECTED`；代码页显示“项目 Lab 环境未就绪”和同一条命令，不创建 iframe；启动后副本 `.cache` 仅新增空 `backtests/`，无 pip 调用、无联网安装 |
| B3 macOS 锁 | 通过。`requirements/lab.macos.lock.txt`：91 个包全部 `==` 固定版本且带 `--hash=sha256:`；`setup_env.platform_tag()` 在 darwin 返回 `macos`，`lock_of('lab')` 选择该文件；`pip install --dry-run --ignore-installed --require-hashes --only-binary=:all: --no-deps -r requirements/lab.macos.lock.txt` 解析出 91 个 wheel 且全部含 sha256（报告 `.cache/acceptance-2026-10-27/lock-dryrun-report.json`），未安装任何包 |

## C. 真实数据端到端

### C1. 真实任务与数据

| jobId | 请求区间 | 数据 | 结果 |
|---|---|---|---|
| `bt_d9d4c6373388` | 2022-07-01 ~ 2023-12-29 | 633 条（2021-05-27 起，区间内 367 条），`dataHash=81f3898477ffe809…`，抓取 `2026-10-27T06:23:43Z` | 11 笔交易，总收益 -7.00%，期末 929,999.59，`resultHash=6546e1349b73422b…` |
| `bt_aa256e7ec5d0` | 同上（浏览器新建） | 与上完全相同的 dataHash | 与上完全相同的 resultHash；11 行成交 |
| `bt_040b6c638c91` | 2020-01-02 ~ 2023-12-29 | **仅返回 640 条，实际从 2021-05-18 开始**，`dataHash=40f6983af84f9d88…` | 17 笔，+18.31%，`resultHash=20604db6d66e217a…`；报告仍标 2020-01-02 ~ 2023-12-29（F1） |

真实数据确认：
- 任务运行日志有“开始取数：600519 …”，`snapshot.json` 记录 `source=腾讯财经（前复权日线）`、`adjustment=qfq`、`retrievedAt`、`asOf=2023-12-29`、`returned.first/last/inRangeBars`；`data/daily.json` 与测试时重新抓取的腾讯数据 633/633 条逐字段一致，且 `hash` 可由 bars 重算复现。
- 与东方财富前复权同日收盘价交叉一致；无合成/随机/fixture 回退（失败路径见 D2）。
- 独立重写 MA5/20 规则（不调用 `backtest_engine`）对 `bt_d9d4c6373388` 复算：11 笔交易的日期/股数/逐笔盈亏与 `trades.csv` 完全一致，期末权益一致。

### C2. 产物与 hash 一致性

`.cache/backtests/<jobId>/` 中 `request.json`、`manifest.json`、`data/snapshot.json`、`data/daily.json`、`result.json`、`equity.csv`、`trades.csv`、`run.log`、`original/strategy.ipynb`、`strategy.ipynb` 全部存在。对 `bt_aa256e7ec5d0` 做 16 项文件级、12 项 API 级检查，全部通过：

- `jobId` 在 request / manifest / 原始 Notebook metadata / 工作 Notebook metadata / `notebook_run.json` / API 完全一致；
- `requestDigest` 可由 `params` 重算，request = manifest = Notebook metadata；
- `dataHash` 在 snapshot、`snapshot.json`、manifest、manifest.versions、Notebook metadata、`notebook_run.json`、`result.input.dataHash` 一致，且等于 bars 的规范化 sha256；
- `resultHash` 在 manifest、Notebook `expectedResultHash`、`notebook_run.json`、`result.json` 一致，且可由 `result.json`（去掉 resultHash 后）重算；
- 原始 Notebook 的 sha256 = manifest `originalSha256` = `versions[0].sha256`；Lab 运行后工作副本 hash 变化但原始 Notebook/`result.json` 字节不变；
- `equity.csv`/`trades.csv` 行数与 `result.json` 的 equity/trades 数量一致；`asOf` 等于最后一条 bar 日期；`createdAt ≤ retrievedAt ≤ finishedAt`。

### C3. Notebook 真实内核执行

两条独立路径均通过：

1. **nbclient/nbconvert**：在 job 目录用 `.cache/venvs/lab/bin/jupyter nbconvert --to notebook --execute --inplace strategy.ipynb --ExecutePreprocessor.timeout=180` 执行 5 个单元格中的 4 个代码单元格，退出码 0；输出含预期/实际 resultHash 与“一致性校验通过”；生成 `notebook_run.json`（`resultHash=6546e134…`、`dataHash=81f38984…`、`matches=true`）。
2. **浏览器操作真实 Lab UI**：在 `bt_aa256e7ec5d0` 的 `/jupyter/lab/tree/<jobId>/strategy.ipynb` 中，通过 Run 菜单执行“Run All Cells”，等待内核输出“一致性校验通过”，再通过 File → Save Notebook 保存；重开同一 URL 后输出仍在。`strategy.ipynb` 被写入执行结果，`notebook_run.json` 生成且 `resultHash` 与后端一致；`original/strategy.ipynb` 与 `result.json` 未被覆盖。

页面报告在 Lab 运行后仍显示原始 `resultHash`，但“本次运行”标签仍为“原始版本”，未显示 ADR 要求的“工作副本已修改，未重新运行”（F2）。

### C4. 浏览器端到端

- 从“新建回测”提交 600519 / 2022-07-01 ~ 2023-12-29 / MA5/20 / 1,000,000 / 3-5-2bp：POST 返回 201 且 job 状态 `queued`；轮询观察到 `running → succeeded`；弹窗显示“正在取数并计算”，成功后自动跳转报告。
- 报告页实际显示：来源“腾讯财经（前复权日线）”、qfq、截止日、抓取时间、条数、数据/结果 hash 前缀、引擎、参数、核心指标、净值/基准 SVG、11 行成交、完整运行日志；无“合成数据演示”提示。
- “代码查看”打开 `/jupyter/lab/tree/bt_aa256e7ec5d0/strategy.ipynb`，iframe 内为真实 Notebook（标题、`request.json`、`data/`、`original/`、`manifest.json`、`result.json` 等文件均可见）；刷新报告页与列表后仍能找到同一任务，hash 不变。
- 另一次 UI 任务 `bt_cf1338216f43`（2023-01-03 ~ 2023-12-29）复现了创建响应 `queued`、观察 `running`、`succeeded`，报告 242 个交易日、7 笔成交、总收益 -11.12%；刷新后结果一致。

### C5. 停止/重启

- 用 `SIGTERM` 只停止本会话启动的 `main.py`（pid 79442）；确认 18765/18766 释放后重启同一命令。
- 重启后对 `bt_aa256e7ec5d0` 的 14 个文件逐一 sha256 比对：**全部字节一致**；`resultHash`/指标/列表数量不变；`launchUrl` 不变；Lab descriptor 仍为 `modified:true`，工作 Notebook 仍含已保存输出；`/jupyter/` 仍 302 可用。
- 重启后浏览器重新打开报告与代码页，Lab 中仍可见“一致性校验通过”的已保存输出。
- 立即重启时曾出现 `check_port` 误报端口不可用（F7）；等待约 5 秒后同一命令成功。

## D. 一致性、失败与安全

| 检查 | 结果 |
|---|---|
| D1 幂等/冲突 | 相同 `clientRequestId` + 相同请求：201，返回同一 `bt_3e91f05e61c1`，`replayed=true`，未生成第二个目录；相同 ID + 不同资金：409 `REQUEST_CONFLICT`，`.cache/backtests` 中该 client ID 仍只有 1 个目录 |
| D2 失败语义 | `000000` → 201 + `failed/DATA_UNAVAILABLE`“该代码没有可用的前复权日线”；2030 年区间 → `failed/DATA_UNAVAILABLE`；2023-12-29~2023-12-30（区间内仅 1 个交易日）→ `failed/DATA_INSUFFICIENT`“所选区间内交易日不足”。三者均无 `result.json`、`/result` 返回 409、列表总收益/回撤/交易为 “—”、报告无指标卡与净值图。非法参数（fast≥slow、5 位代码、end≤start、负费率）均在创建前 400 `INVALID_INPUT`，不产生任务 |
| D3 取消/恢复 | 隔离 HTTP 实例（慢取数）：取消后 `cancelled`，无 `result.json`/Notebook，`/result` 409；已完成任务再取消保持 `succeeded`、hash 不变。重启恢复：隔离 Store 与真实启动的隔离无 Lab 实例中，伪造的 `queued`/`running` 遗留任务均变为 `failed/INTERRUPTED`，`/result` 409，原日志保留并追加“服务重启…”；已成功任务不被改写 |
| D4 安全 | 通过：跨站 Origin、非法/带凭据/重复 Host、无端口 Host、`Origin: null` 均 403；`localhost:<port>` + 匹配 Origin 可用；`/jupyter/../../.cache/...`、`/jupyter/api/contents/..%2F..%2F...` 均 404 且无密钥内容；Notebook `version=original|current` 200，`version=../...` 400，未知 job 404，job id 穿越 400。**不通过**：`/jupyter/lab` 与 tree 页面 HTML 的 Jupyter page-config 中嵌入了 Lab token（1 处，43 字符），与 ADR“不下发 Jupyter token”冲突（F3）；`/api/backtest/lab`、`/api/backtest/status`、`/jupyter/api/status` 不含 token |
| D5 旧 Demo 隔离 | 任务列表 API 不含 demo；页面“真实回测任务”与“演示数据 · 合成”分区；`bt_1` 报告标题“演示报告”并显示“这是合成数据演示，不是真实回测”；`bt_1` 代码页打开 `_demo/bt_1/demo.ipynb`，Notebook 正文明确写“合成价格…不是该回测的实际代码”。代码页页头未显示“演示”徽标（F6） |
| D6 复跑确定性 | 相同参数、不同 `clientRequestId`：`bt_3e91f05e61c1` 与 `bt_a6d517b605f3` 独立运行，`dataHash`、`resultHash`、全部指标一致；快照抓取时间不同但数据内容相同 |

## 失败与偏差

| 编号 | 级别 | 问题 | 证据 | 是否阻塞提交 |
|---|---|---|---|---|
| F1 | 高 | **长区间静默截断**：腾讯端点最多返回 640 条；请求 2020-01-02~2023-12-29 实际只回 2021-05-18 起，报告/列表仍显示请求区间，无警告。前端“近 3 年”预设同样触发（请求 2023-10-27 起，实际数据从 2024-03-05 起） | `bt_040b6c638c91` 报告首屏“区间 2020-01-02 ~ 2023-12-29 / 640 条（区间内 640）”，净值首日 2021-05-18；`.cache/acceptance-2026-10-27/range-truncation.txt`；截图 `shots/20-truncated-range-report.png` | **是**（至少需显式失败或提示实际区间后再谈完成） |
| F2 | 中 | Lab 编辑/运行后，报告页仍显示“原始版本”，未显示 ADR 要求的“工作副本已修改，未重新运行”；manifest 中的 `workingSha256` 不会随文件变化刷新，而 descriptor 能算出 `modified:true` | `bt_aa256e7ec5d0` Lab 保存后：`/api/backtest/lab` 返回 `modified:true`，报告页标签仍为“原始版本”；截图 `shots/09-report-after-edit.png` | 否 |
| F3 | 中（安全契约） | `/jupyter/lab` 与 tree 页面的 HTML 在 `jupyter-config-data` 中下发 Lab token，违反 ADR“不下发 Jupyter token” | 安全脚本检测到 token 在 `/jupyter/lab` 正文出现 1 次；产品 API 不含 token；`.cache/acceptance-2026-10-27/security.json` | **阻塞“按 ADR 完成”声明**；安全影响限于本机同源，建议修复或明确修改 ADR |
| F4 | 低 | `manifest.notebook.versions` 列出 `v1`，但 `GET /notebook?version=v1` 404（`v1` 无实体文件，`original` 才是原始版本）；`v2`/`v3` 正常 | `bt_aa256e7ec5d0`：下载 v1 → 404 `NOTEBOOK_NOT_FOUND`，v2/v3 → 200；manifest versions 与实际文件不一致 | 否 |
| F5 | 中 | 失败任务的报告页不显示运行日志：`failureJob()` 先 `stop()`，随后 `alive()` 因 `stopped=true` 恒为 false，日志响应 200 也被丢弃；而弹窗提示“返回列表 可查看运行日志” | `bt_1de3d5da1b97` 报告只有错误码/文案，无 `#btLog`；网络记录 `/log` 200；截图 `shots/10-failed-report.png` | 否 |
| F6 | 低 | 旧 Demo 的代码页页头没有“演示/合成”徽标（Notebook 内容与报告页有） | `bt_1` 代码页仅显示“回踩均线买入法 · 第 12 次”，iframe 指向 `_demo/bt_1/demo.ipynb`；截图 `shots/13-demo-code.png` | 否 |
| F7 | 低 | 停止后立即重启同一端口，`main.py` 的 `check_port` 因 TIME_WAIT 误报“port unavailable”；实际服务端 `HTTPServer` 允许复用，等待数秒后成功 | 重启日志 `[Startup failed] Web port 18765 is unavailable…`；5 秒后同一命令成功 | 否 |
| O1 | 观察 | 同一仓库启动第二个实例会重写共享的 `.cache/backtests/.lab/config.py`（token/port/workspace），两个实例共用同一 Lab root；产品按单实例假设设计 | 测试期间 18765 实例与开发会话 8765 实例并存，config 被重写；未影响已运行 Lab 的内存态 | 否（需文档化单实例约束） |
| O2 | 环境 | 文件沙箱禁止写 `~/Library/Jupyter/runtime` 时，Lab 启动异常会让整个 `main.py` 退出（未降级为“Web 可用、Lab 不可用”），需手动设置 `JUPYTER_RUNTIME_DIR` 等变量 | 首次启动 traceback：`PermissionError: .../Library/Jupyter/runtime/jpserver-...-open.html`；设置变量后成功 | 否（普通桌面环境可写；沙箱环境建议降级） |

## 未执行 / 未覆盖

- **无参数 `python main.py`**：`127.0.0.1:8765/8766` 被开发会话已运行的服务占用；为不停止他人进程，使用隔离端口 18765/18766 执行同一正常模式（自动 Lab）路径。无参数分支本身未单独执行。
- **真实任务的 UI 取消**：任务约 1 秒完成，浏览器来不及点取消；取消语义改由隔离慢取数 HTTP 实例验证，取消按钮的页面跳转/提示未做真实任务端到端点击。
- **离线/网络中断**：未拔网线或注入 DNS 失败；数据失败用未知代码、未来区间、区间不足覆盖。真实网络错误的错误码由单元测试与代码路径覆盖。
- **浏览器兼容**：只跑 Chromium 156（Playwright 自带）；未跑 Safari/Firefox。Lab UI 自动化在 headless 下完成，未验证真实显示器下的键盘快捷键（使用菜单 Run All / Save Notebook）。
- **付费模型与投研功能**：本会话 0 次付费模型调用，未读取/输出 provider 密钥；研究/对话链路不在本批验收范围。
- **安全边界**：未做端口扫描、提权、DNS rebinding 或同源 iframe 深度利用验证；Jupyter token 暴露（F3）仅验证“是否下发”，未评估进一步利用链。

## 证据索引（均在 Git 忽略目录）

- 运行日志与机器可读结果：`.cache/acceptance-2026-10-27/`
  - `environment.txt`、`logs/python-unittest.log`、`logs/node-test.log`、`logs/browser-fixture-2.log`
  - `api-matrix.json`（幂等/冲突/失败/复跑）、`cancel-recovery.json`、`security.json`、`consistency-api.json`
  - `pre-restart.json` / `post-restart.json`、`range-truncation.txt`、`lock-dryrun-report.json`
  - `browser-e2e-part1.json`、`browser-lab-run.json`、`browser-states.json`、`browser-states2.json`、`browser-restart-nolab.json`
  - `shots/01-list.png`、`02-new-form.png`、`03-report.png`、`04-code-lab.png`、`05..08` Lab Run/保存/重开、`09-report-after-edit.png`、`10-failed-report.png`、`11-failed-code.png`、`12/19-demo-report.png`、`13-demo-code.png`、`14-invalid-code.png`、`15-final-list.png`、`16-post-restart-lab.png`、`17-no-lab-code.png`、`18-new-ui-job.png`、`20-truncated-range-report.png`
- 真实任务产物（Git 忽略）：`.cache/backtests/bt_d9d4c6373388/`、`bt_aa256e7ec5d0/`、`bt_040b6c638c91/`、`bt_3e91f05e61c1/`、`bt_a6d517b605f3/`、`bt_cf1338216f43/`，失败任务 `bt_1de3d5da1b97`、`bt_c929b16c2c2b`、`bt_54aab7177478`、`bt_06cf13f836ff`（后者由浏览器提交 000000 产生）
- 隔离实例：`.cache/acceptance-2026-10-27/no-lab-repo/`（缺 Lab 与遗留任务恢复）、`cancel-store/`（取消）
- Lab 启动日志：`.cache/backtests/.lab/jupyter.log`
- 浏览器回归：`.cache/agent-market-browser/report.json` 与 `layout-*.json/png`

## 变更与交接

- 本会话只新增本文件；未修改任何实现、测试或既有产品文档；未提交、未推送、未合并 `main`。
- 未读取或写入 provider API 密钥；未调用付费模型；未重建或升级项目/全局 Python 环境（锁文件只做 `pip --dry-run`）。
- 测试任务与日志留在 `.cache/`（Git 忽略），开发会话可自行查看或清理；上述 12 个真实任务目录（含开发会话原有的 2 个）会出现在本机回测列表，均带明确 jobId，未伪造成功结果。
- 测试结束后已停止本会话启动的 18765/18766/18767/18768 服务与 Lab；开发会话原有的 8765/8766 未动。
- 建议下一轮：先修 F1（长区间拒绝或截断告警，并补回归），再决定 F3 修实现或改 ADR；F2/F5 可在同一轮修；F4/F6/F7 可随后处理。修复后需重新跑本文件的 A/B/C/D 全矩阵，尤其是 F1 的 3 年预设与失败报告日志。
