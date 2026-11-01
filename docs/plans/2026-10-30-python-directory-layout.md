# Python 目录整理实施计划

> 执行：固定 DSH 开发会话 `3964691a-db8a-4b0f-8a0a-e700292c6984`。独立测试：`6d573c95-4122-4600-be0a-912eef921f04`。Codex 仅负责方案和调度。
>
> 执行状态（2026-10-30）：开发会话已完成代码迁移、导入/路径/入口/测试/文档同步及开发自检，改动留在 `dev/chandli` 工作区未提交；独立验证待测试会话执行。

**目标：** 将根目录 Python 业务模块集中到有明确职责的后端包，保持启动、接口、数据位置和新旧 Notebook 可用。

**架构：** 采用 `backend/` 普通 Python 包和业务子包，统一仓库路径；环境准备归入 `scripts/`。保留两个简短启动入口和一个旧 Notebook 引擎兼容入口。详见 ADR 0003。

**技术栈：** 现有 Python 标准库 HTTP 服务、Node 助手、原生 JupyterLab；不引入新框架或依赖。

## 执行状态（2026-10-30）

- [x] 后端分包、统一路径、启动与研究子进程入口迁移。
- [x] 新 Notebook 包内导入与旧 Notebook 兼容转发。
- [x] 测试夹具、前端提示、资源版本和当前文档同步。
- [x] 固定 DSH 开发会话完成开发自检，见[开发记录](../acceptance/python-directory-layout-2026-10-30.md)。
- [x] 固定 DSH 测试会话独立验证完整启动、真实回测、Lab、新旧 Notebook 和数据读取，见[独立记录](../acceptance/python-directory-layout-independent-2026-10-30.md)。

独立结论为迁移与正常运行兼容通过；首轮并发测试中的退出清理偶发失败 F1 尚未复现，保留在独立记录中，不宣称已修复。实现与记录均保留在 `dev/chandli` 工作区，未提交、未推送、未合并。

## 1. 目标目录与迁移映射

```text
TradingAssistant/
├── backend/
│   ├── __init__.py
│   ├── paths.py
│   ├── server.py
│   ├── assistant/
│   │   ├── __init__.py
│   │   ├── catalog.py        # agent_catalog.py
│   │   ├── sessions.py       # agent_sessions.py
│   │   ├── skills.py         # agent_skills.py
│   │   └── stream.py         # agent_stream.py
│   ├── backtest/
│   │   ├── __init__.py
│   │   ├── engine.py         # backtest_engine.py 实现
│   │   ├── jobs.py           # backtest_jobs.py
│   │   └── drafts.py         # strategy_drafts.py
│   ├── research/
│   │   ├── __init__.py
│   │   ├── runs.py           # research_runs.py
│   │   └── worker.py         # research_worker.py
│   ├── data/
│   │   ├── __init__.py
│   │   ├── neodata.py        # neodata_skill.py
│   │   └── cn_market.py      # ta_cn_data.py
│   └── runtime/
│       ├── __init__.py
│       ├── launcher.py      # main.py 实现
│       ├── process.py       # launcher_process.py
│       └── lab.py           # lab_demo.py
├── scripts/
│   ├── __init__.py
│   └── setup_env.py         # 环境准备实现
├── src/                    # 现有 Web 前端
├── agent/                  # 现有 Node 助手运行时与能力清单
├── tests/                  # 保持现有回归入口
├── tools/                  # 现有开发审计工具
├── docs/
├── config/
├── requirements/
├── vendor/
├── main.py                 # 极简启动入口
├── setup_env.py            # 极简环境准备入口
└── backtest_engine.py      # 仅兼容已有 Notebook
```

## 2. 移动实现与统一路径

1. 先确认分支 `dev/chandli` 和现有改动；保留本计划与 ADR，不回退用户改动。基线提交 `d5b9283`。
2. 创建上述包，移动实现，使用显式包导入；调用方可用语义清晰的本地别名，避免无关大改。
3. `backend/paths.py` 定义 `ROOT = Path(__file__).resolve().parents[1]`；模块复用此值。所有原配置、凭证、会话、草案、缓存、研究环境、Lab 环境、能力 manifest 与源码资源仍指向原仓库位置。
4. 根目录 `main.py`、`setup_env.py` 仅调用包内 `main()`；不保留一堆根目录兼容模块、不修改 `sys.modules` 做别名、不依赖用户设置 `PYTHONPATH`。

## 3. 处理进程与 Notebook 入口

1. 启动器 Web 子进程改为 `sys.executable -u -m backend.server`，cwd 为仓库根目录，保留原参数。
2. 研究子进程改为研究 venv Python 的 `-u -m backend.research.worker`，cwd 为仓库根目录；保留环境白名单、stdin job 协议、隔离 workdir 与取消行为，不扩大凭证或环境读取。
3. Lab 类移到 runtime 后更新延迟导入；Lab artifact 根仍为 `.cache/backtests`。
4. 更新 `jobs.py` 内 Notebook 模板：通过 `backend/backtest/engine.py` 定位仓库、导入 `backend.backtest.engine`，模板 fallback 指向真正仓库根目录。
5. 根目录 `backtest_engine.py` 保留极薄兼容导出，让旧 Notebook 的 `find_repo` 和 `import backtest_engine` 仍然成功；新后端及新 Notebook 都直接使用包内引擎，计算实现只有一份。
6. 不修改既有 `.cache/backtests` 的 Notebook、manifest、request、数据和结果，不重算/重写旧 hash；旧会话、草案、配置位置不变。

## 4. 同步使用方与文档

1. 更新所有 tests 的导入、mock patch 字符串、源码读取路径、子进程命令；覆盖 `tests/market_browser_fixture.py` 及任何 Node 里调用 Python 的夹具。
2. 保留已有用例的断言强度，只改与模块路径迁移有关的内容；补必要的入口/路径/新旧 Notebook 回归，不写为目录树本身背书的空测试。
3. README 增加真实目录树和各目录职责；启动命令仍 `python main.py`，准备仍 `python setup_env.py lab/research`；单独 Web 入口改为 `python -m backend.server`。
4. 新建 `docs/项目目录.md` 写新路径、旧→新映射、开发与测试命令、唯一兼容文件的原因；更新 PRD、AI Solution、Lab 方案和接口说明的当前实现引用，历史记录不机械改写。
5. 开发记录写 `docs/acceptance/python-directory-layout-2026-10-30.md`，记录实际自检及尚待独立测试项。完成清单只勾实际完成的内容。

## 5. 固定 DSH 测试会话独立验证

开发自检完成后再由测试会话独立执行，不与移动文件并行运行。

- Python 全量：`python3 -m unittest discover -s tests -t tests`。
- 前端 Node：`node --test tests/test_*.js`；助手运行时：`node --test agent/test/*.test.mjs`（环境命令据既有项目安装路径选择并记录）。
- 既有浏览器 gate：`tests/check_agent_market_browser.cjs`，沿用已安装 Playwright 与可用 Python；不另装全局工具。
- 从项目根 `python main.py` 启动：Web/助手就绪、既有配置/会话/草案仍能读到，静态资源和 API 正常；只读观察原数据，不覆盖或清理用户任务。
- 非项目 cwd 通过绝对路径运行根 `main.py`；`python main.py --help`、`python setup_env.py --help` 和模块 Web 入口可用。
- 隔离目录中新建一个真实均线任务，报告与 Notebook 对应；新 Notebook 导入包内引擎重算一致。
- 使用旧模板的 Notebook 在副本/隔离目录中重算，确认兼容导出和旧查找逻辑仍可用；原用户 Notebook 与原结果文件字节不变。
- 研究 worker 模块入口与既有离线任务/取消回归正常，无真实付费调用；Lab 正常打开/运行/保存、退出清理行为正常。
- 独立记录写 `docs/acceptance/python-directory-layout-independent-2026-10-30.md`，问题回固定开发会话修复，再定向复测。Codex 不自行测试审核验收。

## 约束

正常务实开发，不扩展新框架、通用插件层、业务规则或防御机制。目录整理不包含提交、推送或合并 main；实现与独立记录留在 `dev/chandli` 工作区交用户查看。模型配置、密钥、会话、运行缓存和工具记忆不进 Git。
