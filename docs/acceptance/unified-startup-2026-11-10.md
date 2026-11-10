# 单一项目与回测工作台整合验收（2026-11-10）

## 活动项目

唯一活动开发目录：`/Users/changjunli/Documents/Proj/TradingAssistant`，分支 `dev/chandli`。助手与用户均执行此处 `python main.py`，产品为 `http://127.0.0.1:8765/`，助手为 8766。

原日常目录此前未整合 `chandli/backtest-workbench` 的代码，导致 8765 与 8897 前端和 API 不同。本次将已确认工作台、SQLite 用户状态及全站文案清理整合到日常目录，并更新资源版本 `20261110.unified1`。不改变其他已恢复页面的主体布局；原有未提交改动先备份，未提交、未推送、未合并 main。

## 功能与记录

- 顶部回测先到历史列表，点行进入对应运行工作台；内联编辑器、自绘策略/运行下拉、紧凑参数、六项总览、四类结果、Canvas 净值交互、冻结 K 线及买卖标记恢复。
- 原目录 5 项真实历史任务全部保留，预览的 4 项任务补入，共 9 项，其中 3 项使用工作台账本；按 ID 检查冲突后仅复制缺失记录。
- 62 个冻结文件逐一验证字节 hash 不变。三个 `workbench/run.json` 仅调整 5 个绝对执行路径；冻结代码、请求、行情、结果、账本和原始 Notebook 不修改。迁移后三项工作台运行各用新目录数据重新核算，账本 hash 均与原发布 hash 一致，验证输出另存备份目录，不覆盖原结果。
- SQLite 通过在线备份保存原预览用户状态；原 5 个模拟策略与 5 条模拟回测仍保留原样和模拟语义。用户模型配置、凭证及会话不做源文件同步，不加入 Git。

## 启动统一

- 经检查没有运行/排队中的历史任务后，重载原 `main.py` 管理的 8765/8766，原目录代码与 API 同时生效。
- 8897 旧预览以及同项目遗留的 64518 孤立 Web 进程已停止；检查相关端口只剩 8765/8766。
- 再次执行日常目录 `python main.py` 复用现有实例；旧工作树 `main.py` 已转发到日常目录，同样复用该实例（验收 PID 67121，PID 仅作本次证据）。启动路径与服务工作目录一致。
- 桌面归档工具拒绝移除当前聊天的主工作树，错误为 `The task's primary checkout cannot be removed.`；未绕过保护手动删除。旧目录仅保留恢复用途，`AGENTS.md` 明确禁止继续开发/启动独立后端，启动入口是活动目录别名。
- 备份位于活动目录 `.cache/unified-startup-20261110/`，包括覆盖前源文件、原 Git 状态、退休目录的忽略状态、记录迁移清单及 hash 复算结果。忽略目录不提交。

## 验证结果

1. 后端与启动：`python3 -m unittest tests.test_backtest_jobs tests.test_backtest_workbench tests.test_backtest_runner tests.test_real_workspace tests.test_real_factors tests.test_market_server tests.test_launcher tests.test_launcher_process`：167/167 通过。日志 `.cache/unified-startup-python.log`。
2. JavaScript：`node --test tests/test_*.js`：121/121 通过；35 个非 vendor JS 文件语法通过；`git diff --check` 通过。
3. 原工作台完整浏览器回归：49/49 通过，使用真实受控运行器与离线行情夹具；`.cache/backtest-workbench-browser/run-2026-11-10T08-09-48/report.json`，页面异常 0、外部请求 0。
4. 原页面与 SQLite 浏览器回归：12/12 通过；`.cache/workspace-storage-browser/run-2026-11-10T08-10-31-977Z/report.json`，包含编辑、刷新/服务重启后保存和五条原样例。
5. 实际 8765：`node tests/check_unified_startup_browser.cjs`：7/7 通过。报告 `.cache/unified-startup-browser/2026-11-10T08-24-09-922Z/report.json`；确认历史→工作台、内联代码、自绘下拉、默认折叠参数、Canvas 复用/缩放、K 线/真实买卖点、5 张策略卡与紧凑更新时间。保存/下单/模型调用为 0（代码静态校验 POST 不写用户状态），页面异常 0。
6. 三项迁移运行使用真实程序运行器从活动目录冻结文件复算，全部账本 hash 一致；`.cache/unified-startup-20261110/recompute/report.json`。

## 截图

![历史回测](../assets/acceptance/unified-startup-2026-11-10/history.png)

![回测工作台](../assets/acceptance/unified-startup-2026-11-10/workbench.png)

![标的买卖复盘](../assets/acceptance/unified-startup-2026-11-10/trades.png)

本轮是活动项目整合与启动验收，不代表扩展到多标的、实盘或任意第三方代码执行。旧固定引擎没有记录的账本信息仍明确缺失，不补造。
