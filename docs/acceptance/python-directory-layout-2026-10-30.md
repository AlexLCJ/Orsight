# Python 目录整理开发自检与验收清单（2026-10-30）

> 执行：固定 DSH 开发会话 `3964691a-db8a-4b0f-8a0a-e700292c6984`。基线 `dev/chandli` / `d5b9283`。本记录只覆盖开发自检；独立验证由固定测试会话 `6d573c95-4122-4600-be0a-912eef921f04` 执行。改动未提交、未推送、未合并。

## 1. 本包完成内容

按 [实施计划](../plans/2026-10-30-python-directory-layout.md) 与 [ADR 0003](../adr/0003-python-backend-package-layout.md) 完成目录迁移：

- Python 实现集中到 `backend/`：`assistant/`、`backtest/`、`research/`、`data/`、`runtime/`；HTTP 入口为 `backend/server.py`。
- `backend/paths.py` 统一 `ROOT`；配置、会话、草案、研究缓存、Lab 环境、回测产物与静态资源仍指向原仓库位置。
- 环境准备实现移至 `scripts/setup_env.py`；根目录 `main.py`、`setup_env.py` 只保留短入口。
- Web 子进程改为 `sys.executable -u -m backend.server`（cwd 仓库根）；研究 worker 改为研究环境 Python `-u -m backend.research.worker`（cwd 仓库根，保留原环境白名单、stdin job 协议、隔离 workdir 与取消行为）。
- 新 Notebook 按 `backend/backtest/engine.py` 定位仓库并导入 `backend.backtest.engine`；根目录 `backtest_engine.py` 仅为旧 Notebook 固定导入/查找逻辑保留兼容转发。
- 测试、浏览器夹具、旧 e2e 脚本中的导入、patch 目标、源码路径和子进程命令同步更新；新增新/旧 Notebook 回归。
- README 增加真实目录树和职责；新增 [项目目录](../项目目录.md)；PRD、AI Solution、JupyterLab 方案、前端接口说明的当前实现引用同步。

未改：业务规则、HTTP 接口字段与状态机、前端交互、模型/数据源调用逻辑；未新增框架或依赖；未重写既有 `.cache` 中的任务、Notebook、manifest、数据或结果。

## 2. 开发自检结果

| 检查 | 命令/方式 | 结果 |
|---|---|---|
| Python 全量 | `python3 -m unittest discover -s tests -t tests` | **Ran 222 tests ... OK**（62.8s） |
| 前端 Node | `node --test tests/test_*.js` | **100 pass, 0 fail** |
| 助手运行时 Node | `node --test agent/test/*.test.mjs` | **42 pass, 0 fail** |
| Python/JS 语法 | `python3 -m py_compile`（backend、scripts、根入口、tests）；Node `new Function` 抽查 | 通过 |
| 新 Notebook 入口 | `tests/test_backtest_jobs.py` 生成任务后执行 Notebook 第 1、2 单元格 | 通过；模板含 `backend/backtest/engine.py` 与 `from backend.backtest import engine`，`resultHash` 与后端一致 |
| 旧 Notebook 兼容 | 将测试任务 Notebook 替换为旧模板，在任务目录中执行 `import backtest_engine` 重算 | 通过；`matches=true`，结果 hash 一致，`result.json` 字节未变 |
| 引擎实现唯一性 | 比较迁移前 `HEAD:backtest_engine.py` 与新 `backend/backtest/engine.py` 的 sha256 | 均为 `d8547d65e076c523ec5a7d6211f330ec...`，内容未变 |
| Web 模块入口 | `python3 -m backend.server --help`；从仓库根启动 `python3 -m backend.server --port 8799` | 帮助正常；`/api/health`、`/`、`/assets/js/pages/agent.js` 均 200 |
| 根入口帮助 | 在非项目 cwd `/tmp` 执行 `python3 /.../main.py --help`、`python3 /.../setup_env.py --help` | 正常；模块入口 `python3 -m scripts.setup_env --help` 正常 |
| 根启动器 | 在非项目 cwd 运行 `python3 /.../main.py --web-only --port 18765 --agent-port 18766 --no-lab` | Web 就绪、静态页与 `/api/health` 200；SIGINT/SIGTERM 后本次启动的 Web 子进程关闭，终端输出 `[Stopped]` |
| 研究 worker | Python 全量中的 `tests.test_research_runs`（含 fake worker、超时/取消、原生图离线 12 角色、dotenv 隔离） | 通过；worker 以模块入口运行，`PYTHONPATH` 仅为内部包路径，不要求用户设置 |
| 浏览器夹具导入 | 以隔离目录启动 `python3 -m tests.market_browser_fixture` | 输出 `{"port": ..., "mock": true}`；正常停止，未运行 Playwright 流程 |
| 数据位置 | 迁移前后 `backend/paths.py` 的 `ROOT` 与 `.cache` 子路径核对；未移动/删除 `.cache` | 一致；本记录未改写任何既有任务产物 |
| 凭证隔离 | 未读取、打印或写入模型密钥、NeoData 凭证；自检不调用付费模型 | 通过 |

说明：`Ran 222` 是当前工作区测试数；上轮功能提交时基线为 221（含本次新增的新/旧 Notebook 兼容用例）。全量测试中的原生图用例使用既有研究环境与离线假模型，不产生付费调用。

## 3. 独立测试交接与结果

以下已由固定测试会话按计划第 5 节独立验证。2026-10-30 由 Codex 根据[独立记录](./python-directory-layout-independent-2026-10-30.md)同步勾选，Codex 未自行重跑测试。首次并发全量的退出清理偶发失败 F1 保留在独立记录中，未宣称已修复。

- [x] 从项目根 `python main.py` 启动完整 Web + Node 助手 + 已安装 Lab，既有配置/会话/任务可读，草案路径可读（原目录为空），静态资源/API 正常。
- [x] 从非项目 cwd 通过绝对路径启动完整 `main.py`（含助手与 Lab），退出后本次服务关闭。
- [x] 隔离目录中新建真实腾讯日线均线任务，打开报告与 Notebook；新 Notebook 在真实 Lab 中重算一致。
- [x] 旧模板 Notebook 副本由真实内核执行，根兼容导出与旧查找逻辑正常；独立测试前后受保护的用户产物字节不变。
- [x] 研究 worker 模块入口、离线原生图与取消独立回归通过，无真实付费调用。
- [x] Lab 打开/Run All/保存/重开/退出，以及既有浏览器 gate 33 流程 + 12 布局通过。

数据证据范围：独立会话在迁移完成、测试开始前保存 175 个受保护文件的摘要，测试后全部一致；没有迁移前的逐字节快照，因此不能声称已经证明迁移瞬间的字节不变性。详见独立记录第 3 节。

## 4. 修改文件（按 Git 状态）

新增：

- `backend/`：`__init__.py`、`paths.py`、`server.py`、`assistant/{__init__,catalog,sessions,skills,stream}.py`、`backtest/{__init__,engine,jobs,drafts}.py`、`research/{__init__,runs,worker}.py`、`data/{__init__,cn_market,neodata}.py`、`runtime/{__init__,launcher,process,lab}.py`。
- `scripts/{__init__,setup_env}.py`。
- `docs/项目目录.md`、`docs/acceptance/python-directory-layout-2026-10-30.md`。
- 计划与 ADR 由用户/Codex 预先提供：`docs/plans/2026-10-30-python-directory-layout.md`、`docs/adr/0003-python-backend-package-layout.md`（本包保留并补充执行状态）。

移动（旧根路径删除，新路径为唯一实现）：

- `server.py` → `backend/server.py`
- `agent_catalog.py`/`agent_sessions.py`/`agent_skills.py`/`agent_stream.py` → `backend/assistant/{catalog,sessions,skills,stream}.py`
- `backtest_engine.py`/`backtest_jobs.py`/`strategy_drafts.py` → `backend/backtest/{engine,jobs,drafts}.py`
- `research_runs.py`/`research_worker.py` → `backend/research/{runs,worker}.py`
- `neodata_skill.py`/`ta_cn_data.py` → `backend/data/{neodata,cn_market}.py`
- `main.py`/`launcher_process.py`/`lab_demo.py` 实现 → `backend/runtime/{launcher,process,lab}.py`
- `setup_env.py` 实现 → `scripts/setup_env.py`

保留/改写：

- 根目录 `main.py`、`setup_env.py`：短入口，只调用包内 `main()`。
- 根目录 `backtest_engine.py`：旧 Notebook 兼容转发；不承载计算逻辑。
- `tests/`：导入、patch 目标、源码/命令路径同步；新增生成/旧模板 Notebook 回归。
- `tests/market_browser_fixture.py`、`tests/fake_research_worker.py`、`.test_harness/e2e-*.py`：Python 模块路径与命令同步。
- `AGENTS.md`：由用户补充 `backend/` 布局约定（工作区既有改动，保留）。
- `README.md`、`docs/PRD.md`、`docs/AI Solution.md`、`docs/JupyterLab接入方案.md`、`docs/前端接口接入说明.md`：当前实现路径与命令同步；历史验收记录与原日期证据不改写。
- `src/assets/js/{core/services.js,pages/agent.js,pages/agent-market.js,pages/market-live.js}` 与 `src/index.html`、`agent/index.mjs`：仅更新当前实现路径文案/注释与资源版本，不改前端行为。

## 5. 已知边界

- 目录整理不改变业务行为；任何新功能、接口字段或交易规则不在本包范围。
- 根目录兼容文件只为旧 Notebook 存在，不应用于新代码或新 Notebook。
- 迁移前 `research_runs` 的 dotenv 隔离用例改为允许模块入口在非仓库 cwd 下通过内部 `PYTHONPATH` 找到 `backend` 包；用户不需要设置 `PYTHONPATH`。
- 未提交、未推送、未合并；测试与独立记录留在 `dev/chandli` 工作区供用户查看。
