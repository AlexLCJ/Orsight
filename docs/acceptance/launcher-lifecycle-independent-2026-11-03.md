# 启动器端口残留修复独立定向复测（2026-11-03）

- 执行：固定独立测试会话 `6d573c95-4122-4600-be0a-912eef921f04`
- 基线：`dev/chandli` / `dfbe93d7f244b01538b468e8999c114046c053e0`；本轮 6 个修改文件 + 新增 `agent/test/parent-exit.test.mjs` + 开发记录，未提交。本轮只新增本记录，未修改实现或既有测试。
- 结论：**通过**。15 项真实启动器定向检查全部通过；SIGHUP、Ctrl+C、同端口立即重启、SIGKILL 后助手释放端口、重复完整实例、外部占端口不被停、独立 Node 不受 stdin EOF 影响均有实际端口/PID 证据。SIGKILL 后 Web 仍可能存活是开发记录已声明的边界，本轮复现并明确未写入“全部进程受控”；测试自行清理了本次 Web。

## 1. 阅读范围

已读 `docs/acceptance/launcher-lifecycle-2026-11-03.md` 第 8 节，以及 `backend/runtime/launcher.py`、`backend/runtime/process.py`、`agent/index.mjs`、`agent/test/parent-exit.test.mjs` 和新增的启动器测试。实现要点与开发记录一致：SIGHUP 进入既有清理；仅托管 Node 设置 `TA_AGENT_PARENT_STDIN=1` 并接 stdin 管道；完整实例探测只认本项目 health；不按端口杀进程、不自动换端口。

## 2. 自动化回归（实际执行）

| 检查 | 命令 | 结果 |
|---|---|---|
| 启动器单元 + 进程集成 | `python3 -m unittest tests.test_launcher tests.test_launcher_process -v` | **Ran 33 tests，OK**（5.721s） |
| Node 父子存活管道 | `cd agent && node --test test/parent-exit.test.mjs` | **2 pass，0 fail**（1.505s） |

日志：`.cache/launcher-lifecycle-independent/logs/python-launcher-tests.log`、`logs/node-parent-exit.log`。

## 3. 真实启动器定向场景（隔离端口 19165/19166、19175/19176、19185/19186、19196）

脚本：`.cache/launcher-lifecycle-independent/manual_lifecycle.py`；逐项结果 JSON：`manual-lifecycle.json`，控制台日志：`logs/manual-lifecycle.log`。全部使用真实 `python main.py --no-lab`、真实 Node 助手、真实 Web；未启动 Lab，未触 8765/8766。

| 编号 | 场景 | 实测结果 |
|---|---|---|
| A1 | 完整实例就绪 | Web 44274、Agent 44268；`/api/health`、`/health` 均 200 |
| A2 | 对启动器发 **SIGHUP** | 启动器 rc=**0**，输出 `[Stopped]` |
| A3 | SIGHUP 后端口/进程 | Web 44274、Agent 44268 **均结束**；19165/19166 **均释放** |
| A4 | 同一端口立即重启 | 新实例 Web 44281、Agent 44280，正常就绪（未人工清理） |
| A5 | **Ctrl+C / SIGINT** | 启动器 rc=**0**；Web/Agent 结束；19165/19166 释放 |
| B1 | 第一个完整实例 | Web 44296、Agent 44295 |
| B2 | **重复完整实例**（同端口） | 第二个进程 rc=**0**；输出 `[Ready] http://127.0.0.1:19165/ 已有完整实例在运行…`；Web/Agent PID 仍为 44296/44295，未新增服务 |
| B3 | 停止第一个实例 | rc=0；端口释放 |
| C1 | SIGKILL 前实例 | Web 44311、Agent 44305 |
| C2 | **对启动器 SIGKILL** | 启动器 rc=**-9**；Agent 44305 退出、19186 释放；**Web 44311 仍存活（边界）** |
| C3 | 测试清理自己的 Web | 对 44311 发 SIGTERM 后 19185 释放；未接管/杀其他程序 |
| D1 | **外部 socket 占用助手端口 19176** | 启动器 rc=**1**，输出 `Assistant port 19176 is unavailable … No existing process was stopped.`；占用 socket 仍监听，Web 19175 未启动 |
| E1 | 独立 `node agent/index.mjs`（无托管变量，19196） | `/health` 200，PID 44345 |
| E2 | 关闭独立 Node 的 stdin | 进程仍存活，`/health` 仍 200（EOF 不影响独立启动） |
| E3 | SIGTERM 独立 Node | rc=0，19196 释放 |

关键端口证据：全部 19165/19166/19175/19176/19185/19186/19196 在测试结束后均无监听；测试前后 8765/8766 均无监听，未被占用或触碰。

## 4. 历史残留观察（非本轮创建，未清理）

测试前后发现 5 个更早的 PPID=1 Node 助手进程，均监听临时端口，不是 8766：

| PID | 启动时间 | 端口 |
|---|---|---|
| 44552 | 2026-10-30 01:41 | 64448 |
| 75447 | 2026-11-01 22:37 | 53426 |
| 75891 | 2026-11-01 22:38 | 54709 |
| 91209 | 2026-10-27 15:42 | 60704 |
| 95413 | 2026-10-27 15:56 | 56588 |

它们早于本次 11-03 修复，其中 44552 的 64448 与 10-30 旧启动器测试失败时使用的临时端口一致，属历史残留，不是本轮启动器创建。为遵守“不杀其他程序/保留环境”，本轮**未清理**这些进程；本轮启动器/单元测试产生的 44268、44280、44295、44305、44345 均已退出。若需清理历史 PID，请由用户/开发明确决定；它们当前不占 8765/8766。

## 5. 边界、局限与结论

- **已复现并明确记录**：启动器被 SIGKILL 时，助手通过托管 stdin EOF 退出并释放端口；Web 仍可能存活，符合开发记录边界。本轮只清理了自己启动的 Web，没有声称 SIGKILL 下全部子进程受控。
- SIGHUP 通过向启动器 PID 注入信号验证；本环境没有 pty，未复刻真实终端窗口关闭，但 SIGHUP 即内核关闭终端时发送的信号。
- Ctrl+C 使用 SIGINT 注入，未在交互式 pty 内按键。
- 未跑浏览器、Lab、真实付费模型、全仓大回归或压力循环；未改业务代码、未提交/推送/合并。
- 未触碰 8765/8766 和用户数据；所有测试产物在 `.cache/launcher-lifecycle-independent/`。
- **失败项：无。** 历史残留孤儿 Node 是既有环境观察，不是本轮修复失败；如实列出供后续清理决策。

## 6. 证据索引

- `.cache/launcher-lifecycle-independent/`
  - `manual-lifecycle.json`（15 项检查、PID、端口、SIGKILL Web 边界）
  - `logs/manual-lifecycle.log`、`logs/python-launcher-tests.log`、`logs/node-parent-exit.log`
  - `manual_lifecycle.py`、`environment.txt`
- 开发记录：[launcher-lifecycle-2026-11-03.md](./launcher-lifecycle-2026-11-03.md)（第 8 节复测要求）

本记录只新增本文件；工作区保留开发改动，未暂存、未提交、未推送。
