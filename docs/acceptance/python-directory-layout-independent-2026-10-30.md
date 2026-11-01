# Python 目录整理独立验证（2026-10-30）

- 角色：固定测试会话 `6d573c95-4122-4600-be0a-912eef921f04`；只测试与记录，不修改实现、既有测试或产品文档。
- 基线：`dev/chandli` / `d5b928318547d06f95624fb54503a367f2ca207c`；本轮改动未提交。测试前工作区 50 个文件变更、`backend/`、`scripts/`、计划/ADR/开发验收记录等未跟踪；暂存区为空。
- 结论：**通过（迁移与正常运行兼容）；附 1 个未复现的非阻塞测试稳定性问题 F1**。完整启动、旧接口/资源、旧配置/会话/任务位置、真实回测、新 Notebook、旧模板兼容和研究 worker 均通过。F1 是并发浏览器 gate 同时运行时一次全量 Python 的清理断言失败；随后单独全量及定向重复均通过，未复现，不作为迁移功能阻塞项。

## 1. 自动化回归（实际执行）

| 检查 | 命令 | 结果 |
|---|---|---|
| Python 全量（首次，与浏览器 gate 并发） | `python3 -m unittest discover -s tests -t tests` | `Ran 222 tests in 67.772s`，**1 failure**：`test_launcher_process.LauncherIntegrationTests.test_web_exit_shuts_down_owned_pi` 的 tearDown 在 3s 内仍见 agent 端口监听（详见 F1） |
| Python 全量（重跑） | 同上 | **222 tests，OK，61.692s**；日志 `logs/python-full-rerun.log` |
| Python 全量（全部其他测试与服务停止后最终串行） | 同上 | **222 tests，OK，62.497s**；日志 `logs/python-full-serial.log` |
| 启动器定向复核 | `python3 -m unittest tests.test_launcher_process -v`，连续 3 次 | 每次 **4 tests OK**（2.314s / 2.303s / 2.418s）；日志 `logs/launcher-process-{1,2,3}.log` |
| 前端 Node | `node --test tests/test_*.js` | **100 pass，0 fail** |
| 助手运行时 Node | `node --test agent/test/*.test.mjs` | **42 pass，0 fail** |
| 既有浏览器 gate | `TA_PLAYWRIGHT_MODULE=/Users/changjunli/.workbuddy/binaries/node/workspace/node_modules/playwright TA_TEST_PYTHON=python3 node tests/check_agent_market_browser.cjs` | **33 组流程 + 12 组布局通过**；0 页面错误、0 外部请求、0 付费调用 |
| 研究 worker/离线图/取消 | `python3 -m unittest tests.test_research_runs -v` | **29 tests OK，9.478s**；含 12 角色离线原生图、预算上限、取消/超时、dotenv 隔离；无真实付费调用 |

说明：首次失败时浏览器 gate 正在并行运行；失败后全量重跑通过；最终在全部其他测试和服务停止后再跑一次仍 222 OK；单独启动器用例连续 3 次通过。未把首次失败写成通过，详见 F1。

## 2. 完整启动（项目根与非项目 cwd）

### 2.1 项目根启动

命令（cwd `/Users/changjunli/Documents/Proj/TradingAssistant`）：

```bash
python3 -u main.py --port 18965 --agent-port 18966 --startup-timeout 90
```

- 就绪：Node Assistant `18966/health` 200，Web `/api/health` 200；JupyterLab sidecar 启动成功，`/api/backtest/status` 的 `lab.available=true`，`/jupyter/` 302 → `/jupyter/lab`，`/jupyter/api/status` 200。
- 进程：启动器 44405、Node 44413、Web 44415（命令为 `python3 -u -m backend.server`，cwd 仓库根）、Lab 44434。
- 资源/API：`/` 200；“39 个带 `?v=` 的本地 JS/CSS 资源”逐一 200；`/api/agent/sessions` 200（20 条）、`/api/backtest/jobs` 200（16 个既有任务）、`/api/agent/models` 200（2 个）、`/api/agent/providers` 200（1 个，响应无 `apiKey` 字段）、`/api/agent/research/status` 200。
- 退出：对启动器发 SIGTERM 后 44405/44413/44415/44434 全部结束；18965/18966 无监听；日志末尾 `[Stopped] Services started by this launcher have been closed.`。

### 2.2 非项目 cwd 通过绝对路径启动

命令（cwd `/tmp`）：

```bash
python3 -u /Users/changjunli/Documents/Proj/TradingAssistant/main.py --port 18975 --agent-port 18976 --startup-timeout 90
```

- Web/Node/Lab 均就绪；`/api/health`、`/api/agent/sessions`、`/api/backtest/status`、`/jupyter/` 302、`/jupyter/api/status` 200、页面与 20261030.1 资源 200；Web 子进程 cwd 经 `lsof` 确认为仓库根。
- 退出：启动器 45712、Node 45716、Web 45722 全部结束，18975/18976 无监听，Lab 进程无残留；日志含 `[Stopped]`。
- 入口帮助（cwd `/tmp`）：`python3 /.../main.py --help`、`python3 /.../setup_env.py --help` 均退出 0；仓库根 `python3 -m backend.server --help`、`python3 -m scripts.setup_env --help` 均退出 0。
- 根目录只保留 `main.py`、`setup_env.py`、`backtest_engine.py` 三个 `.py`；其余业务实现均在 `backend/`/`scripts/`。

## 3. 只读数据与路径验证

**快照声明：** 本轮只在测试开始时（迁移已完成、测试动作开始前）采集一次 175 个文件的字节摘要；**没有迁移前的逐字节快照**，因此不能声称验证了迁移当时的字节不变性。以下结论仅证明“本轮测试未改动这些文件”，并如实记录范围。

- 范围：`.cache/agent_providers.json`（只算 hash，不打印内容）、`.cache/agent_capabilities.json`、`.cache/agent/sessions/**`、`.cache/agent/message-index.json`、`.cache/strategy_drafts/**`、`.cache/research/**`、`.cache/backtests/**`（排除 `.lab/**` 与本轮隔离目录）。
- 基线：175 个文件，聚合 SHA-256 `013898b034362bcca5ba85c97c6c17c6f41854b7ac512c8b693678ba9d1e9955`。
- 测试后：**175 个文件全部一致，changed=0，missing=0**；证据 `baseline/user-data-digests.json`、`verification-data-digests.json`。
- 既有数据可读：20 个服务端会话（首个消息数 2、`strategyDrafts` 为空）、16 个既有回测任务（11 succeeded / 5 failed，列表与状态可读）、1 个 provider / 2 个模型、2 个既有研究运行；`/api/agent/strategy/drafts?sessionId=...` 返回空数组（`.cache/strategy_drafts` 本来为空）。
- 未改写：既有任务 manifest/request/data/result/Notebook、既有会话、既有研究运行、既有 provider 配置文件均未变化。`.cache/backtests/.lab/{config.py,jupyter.log}` 会随 Lab 启动重写，属运行时 sidecar 状态，明确排除在“用户任务产物”之外。
- 旧数据位置符合文档：`backend/paths.py` 的 `ROOT` 指向仓库根，`CACHE_DIR=.cache`；`backend/backtest/jobs.py`、`draft.py`、`assistant/sessions.py`、`research/runs.py` 仍指向原 `.cache` 路径（会话、草案、研究、回测）。

## 4. 真实回测、报告与新 Notebook（隔离）

所有新增任务/证据位于 `.cache/python-directory-layout-independent/`，未写入用户 `.cache/backtests`。

- 隔离 harness 使用真实腾讯日线、真实 `backend.backtest.jobs.Store` 与真实 JupyterLab；任务 `bt_e5e9788d4d21`：600519，2022-07-01~2023-12-29，MA5/20，100 万，3/5/2bp。
- 数据：633 条（2021-05-27~2023-12-29，区间内 367 日），`dataHash=81f3898477ffe80943723f2ee73393cbdf3f5bb80b50d05332703ecaccca623a`；测试时重新抓取腾讯接口 **633/633 条逐字段一致**，来源“腾讯财经（前复权日线）”。
- 结果：`resultHash=6546e1349b73422b470ad287a3bb4516484877094d9b3547b5aa72509b70f00a`，11 笔，总收益 -7.00%，最大回撤 18.47%，期末 929,999.59。
- 报告页：结果 hash 显示 `6546e1349b73422b`，11 行成交，来源正确（截图 `shots/01-report.png`）。
- 新 Notebook：代码单元格导入 `from backend.backtest import engine`，按仓库内 `backend/backtest/engine.py` 查找；metadata `jobId/dataHash/expectedResultHash/engineSha256` 与任务一致。
- 在真实 Lab iframe 中 **Run → Run All Cells**，输出“一致性校验通过”；**File → Save Notebook** 后 `notebook_run.json`：`resultHash=6546e134…`、`dataHash=81f38984…`、`matches=true`；重开同一 URL 仍能看到保存输出（截图 `02-notebook-open.png`、`03-notebook-run.png`、`04-notebook-reopened.png`；JSON `lab-new-notebook.json`）。

### 旧模板 Notebook 兼容（副本）

- 复制既有旧任务 `bt_d9d4c6373388` 到 `.cache/python-directory-layout-independent/old-notebook-copy/`，不改原任务。
- 该副本 Notebook 的代码仍是旧模板：`find_repo` 查找根目录 `backtest_engine.py`，`import backtest_engine`；根兼容文件转发到 `backend.backtest.engine`。
- 用项目 Lab venv 的真实内核执行 `jupyter nbconvert --to notebook --execute --inplace`：退出 0，生成 `notebook_run.json`，`resultHash=6546e1349b73422b…`，`matches=true`，与副本 `result.json` 一致。
- 原用户任务的所有文件未变化（由第 3 节 175 文件摘要覆盖）。
- 引擎唯一性：`backend/backtest/engine.py` 的 sha256 为 `d8547d65e076c523ec5a7d6211f330ecfccd96235e796f87f10d1cff10f5192c`，与基线提交 `d5b9283:backtest_engine.py` 相同；根 `backtest_engine.py` 是转发文件（sha256 `b650d7428faa00e49eba146d1ae61642d0ff816229d9af2f919efb5357eee187`），`import backtest_engine` 后 `run.__module__` 为 `backend.backtest.engine`。

## 5. 研究 worker、HTTP 与前端

- worker 模块入口：`backend/research/runs.py` 默认命令为 `.cache/venvs/research/bin/python -u -m backend.research.worker`，cwd 仓库根，`PYTHONPATH` 仅内部根路径；`tests.test_research_runs` 29 项通过，包含真实 vendored 12 角色离线图、取消、调用上限与 dotenv 隔离，未调用真实付费模型。
- 旧 HTTP 路由字面量对比：`git show d5b9283:server.py` 与新 `backend/server.py` 均 25 条 `/api/...` 字面量，**无缺失、无新增**；健康、会话、回测、状态、Lab 代理、模型/研究状态均实测 200/302。
- 前端：`src/index.html` 200；39 个带版本号的本地 JS/CSS 均 200；变更资源版本为 `20261030.1`（`services.js`、`market-live.js`、`agent.js`、`agent-market.js`），实际加载成功。浏览器 gate 33 流程 + 12 布局通过（fixture，非真实用户数据）。

## 6. 失败项与处理建议

### F1（非阻塞，需关注）：全量 Python 首次运行在并发浏览器 gate 下出现清理断言失败

- 现象：`test_web_exit_shuts_down_owned_pi` 的 tearDown 报 `AssertionError: True is not false`，agent 临时端口在 3s 窗口后仍监听；启动器日志以 `[Startup failed] Could not launch or manage a local service...` 结束，而不是预期的 web 退出路径。
- 上下文：该次全量测试与 `tests/check_agent_market_browser.cjs` 并行运行（浏览器 gate 另起 fixture 和 Chromium）；失败样本日志 `.cache/python-directory-layout-independent/logs/python-full.log`（FAIL 行 120、tearDown 行 138）。
- 复现尝试：同命令重跑 **222 tests OK**（两次；最后一次在全部其他测试/服务停止后 62.497s 通过）；`tests.test_launcher_process` 连续 3 次各 4 项 OK；未能复现。
- 判断：**不阻塞本轮目录迁移/正常使用**；更像并发负载下的退出清理时序或测试 3s 容差问题。建议开发明确测试串行/加诊断日志或加固 `ManagedProcess.stop()` 的错误分支，避免把真实 OSError 汇总为泛化提示。不要将其宣称为已修复。
- 其他：无新增功能问题；旧 Notebook、真实数据、Lab、研究离线图、页面资源均正常。

## 7. 未执行 / 局限

- 没有迁移前的字节快照，只有“本轮测试前”的 175 文件基线；不能证明迁移瞬间未改动用户数据，只能证明本轮测试未改动。
- 浏览器 gate 使用其 fixture 数据；真实腾讯报告/Notebook 用隔离任务单独验证。未对真实用户旧任务做浏览器报告走查（只读 digest 与旧 Notebook 副本已覆盖）。
- 未调用真实付费模型；研究 worker 只跑离线 fixture/12 角色离线图，真实模型质量与真实研究数据不在本轮范围。
- 未在非项目 cwd 下运行新/旧 Notebook（启动与非项目 cwd 的页/Lab 就绪已验证；Notebook 在仓库内 Lab 运行）。
- 未做故障/安全穷举；未重装环境、未运行 `setup_env.py` 安装。
- 首次全量失败未根因定位（F1），本次未扩大故障矩阵。

## 8. 证据索引

- `.cache/python-directory-layout-independent/`
  - 日志：`logs/python-full.log`（首次失败）、`logs/python-full-rerun.log`（222 OK）、`logs/node-frontend.log`、`logs/node-agent.log`、`logs/browser-gate.log`、`logs/research-runs.log`、`logs/launcher-process-{1,2,3}.log`、`logs/launcher-failure-repro1.log`、`logs/main-root.log`、`logs/main-external.log`、`logs/old-notebook-nbconvert.log`、`logs/harness.log`
  - 数据：`baseline/user-data-digests.json`、`verification-data-digests.json`、`job.json`
  - Notebook/Lab：`lab-new-notebook.json`、`backtests/bt_e5e9788d4d21/`、`old-notebook-copy/bt_d9d4c6373388/`、`shots/01-04`
  - harness：`isolated_harness.py`（隔离 Store/Lab，仅测试用）
- 既有浏览器 gate：`.cache/agent-market-browser/report.json` 与布局截图。
- 本轮目录整理验证未提交、未推送、未合并；未修改业务实现或已有测试，只新增本记录并保留既有的目录迁移与文档改动。测试用 18965/18966、18975/18976、18985 及 Lab 均已停止，未清理用户数据或既有证据。
