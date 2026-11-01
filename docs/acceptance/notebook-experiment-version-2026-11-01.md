# 修改 Notebook 后保存为新实验版本：开发自检（2026-11-01）

> 执行：固定 DSH 开发会话 `3964691a-db8a-4b0f-8a0a-e700292c6984`。基线 `dev/chandli` / `d5b9283`；目录整理、指数基准与本轮改动均保留在工作区，未提交、未推送、未合并。独立验证仍由 `6d573c95-4122-4600-be0a-912eef921f04` 执行。

## 1. 用户流程

1. 打开某次真实回测的报告 →「代码查看」，在 Lab 修改 `strategy.ipynb`。
2. 在 Lab 运行 Notebook。生成 Notebook 的校验单元格会把本次结果写入任务目录 `notebook_result.json`；即使结果与原始 hash 不同，也会先保存本次结果，再提示不一致。
3. 回到报告页点「保存 Lab 运行结果」：后端读取当前工作副本和 `notebook_result.json`，保存为同一任务的 `versions/vN/`（工作副本、本次结果、运行元数据），原始 `result.json`、原始 Notebook 与 hash 不变。
4. 报告页版本下拉切换“原始版本 / 自定义代码 vN”；自定义版本显示“自定义代码”提示，指标/曲线/交易来自本次 Lab 运行；参数栏仍显示原始任务参数，并明确提示参数以 Notebook 为准。
5. 同一 Notebook + 同一次运行重复导入时复用已有 vN；再次运行后导入才会生成新版本。没有 `notebook_result.json` 的旧任务会明确提示先在 Lab 运行/重新创建任务，不会伪造版本。

## 2. 实现

- `backend/backtest/jobs.py`
  - Notebook 校验单元格始终写 `notebook_run.json`（含 matches）和 `notebook_result.json`（完整结果、dataHash、benchmarkHash、ranAt、matchesOriginal）。
  - `Store.import_experiment(job_id)`：校验任务/结果结构与数据/指数快照 hash；复制当前工作 Notebook 和结果到 `versions/vN/`，写 `run.json`；在 job 中记录 `experiments`。
  - `Store.result(job_id, version)`：按版本读取原始 `result.json` 或 `versions/vN/result.json`；`public_job` 返回 `experiments` 与 `selectedVersion`。
  - 不覆盖 `result.json`、`original/strategy.ipynb`、manifest 原始 hash；后端不执行用户代码。
- `backend/server.py`：`POST /api/backtest/jobs/:id/experiments`、`GET .../result?version=vN`。
- `src/assets/js/core/services.js`：新增 `backtest.experiment.import`，`backtest.experiment.get` 支持 version。
- `src/assets/js/pages/backtest.js`：报告页版本切换、保存按钮、自定义版本提示。
- `src/index.html`：相关资源版本更新。
- 旧任务/旧 Notebook 保持原语义；旧任务没有捕获文件时只展示原始版本。

## 3. 开发自检

| 检查 | 命令 | 结果 |
|---|---|---|
| 任务/版本导入与 HTTP | `python3 -m unittest tests.test_backtest_jobs -v` | **26 项通过**；含导入实验版本、无运行文件、HTTP version 查询 |
| 相关后端合计 | `python3 -m unittest tests.test_benchmarks tests.test_backtest_engine tests.test_backtest_jobs tests.test_strategy_drafts` | **73 tests, OK** |
| 前端/助手相关 | `node --test tests/test_agent_chat.js tests/test_strategy_handoff.js tests/test_router.js tests/test_agent_picker.js` | **71 pass, 0 fail** |
| Python 全量 | `python3 -m unittest discover -s tests -t tests` | **Ran 241 tests；1 项已知非阻塞 F1（launcher 退出清理偶发）**；该用例单独复跑通过；本功能相关 73 项通过 |
| Node 全量 | `node --test tests/test_*.js` | **101 pass, 0 fail** |
| 语法 | `py_compile` / `new Function` | 通过 |

开发端到端模拟（隔离 `.cache/notebook-experiment-2026-11-01/`）：生成任务 Notebook 后修改 setup 单元格代码，使自定义结果 `totalReturn=0.42`、`resultHash=custom-user-code`，执行 setup+verify；verify 捕获到 `matchesOriginal=false` 并报不一致，`notebook_result.json` 完整保存；导入生成 v2，报告 summary 为 0.42，原 `result.json` 字节未变。样本见 `.cache/notebook-experiment-2026-11-01/sample.json`。这不替代真实 Lab 人工复测，但验证了“修改代码 → 新结果 → 新版本”的产品链路。

真实 Lab 端到端仍待独立测试会话执行：修改 Notebook → Run All → 报告导入 → 切换版本。开发会话不自动启动 Lab、不自动执行用户代码。

## 4. 交独立测试与剩余项

- [ ] 真实 Lab：修改代码/Run All → `notebook_result.json` 生成 → 报告导入 v2 → 原结果与原始 Notebook 未变。
- [ ] 修改后结果与原始不同（含指数基准版本）时，报告显示自定义指标/曲线；原始版本仍可切换。
- [ ] 未运行、旧 Notebook、同一运行重复导入、导出 Notebook 版本交互。
- [ ] 390px/桌面布局与助手追问（当前追问仍指原始结果；自定义版本进入助手上下文未在本轮范围）。
- [ ] 后端自动执行用户修改代码仍不开放；此功能只回传用户在 Lab 手动运行的结果。
