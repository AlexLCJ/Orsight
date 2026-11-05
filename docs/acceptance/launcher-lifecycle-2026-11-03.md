# 启动器进程残留修复开发自检（2026-11-03）

> 执行：本 DSH 开发会话（只负责“启动与退出修复”）。基线 `dev/chandli` / `dfbe93d`；本轮改动保留在工作区，**未提交、未推送、未合并**。智能问答主开发在 `3964691a-db8a-4b0f-8a0a-e700292c6984`，固定独立测试在 `6d573c95-4122-4600-be0a-912eef921f04`。

## 1. 问题与现场证据

用户连续两次执行 `python main.py` 报 `Assistant port 8766 is unavailable`。Codex 实查：

| 时间 | 助手 Node PID | 状态 |
|---|---|---|
| 10-26 启动 | 60900 | PPID 1、8765 空闲（Web 未运行） |
| 11-03 21:48 启动 | 35134 | PPID 1、启动 21:48、8765 空闲、`/health` 为 `tradingassistant-agent`、`sessions=0` |

即启动器已经结束，但由它启动的 Node 助手成了孤儿进程继续监听 8766，不是 TIME_WAIT。两轮现象一致，说明是启动器退出路径问题，不是偶发端口状态。旧孤儿 35134 由 Codex 清理，本会话未重复处理。

## 2. 根因（按当前实现）

- `ManagedProcess` 在 POSIX 用 `start_new_session=True` 启动 Node 与 Web，两者在独立会话中，收不到终端关闭时的 `SIGHUP`，只能靠启动器主动清理。
- `backend/runtime/launcher.py` 之前只把 `SIGTERM`/`SIGBREAK` 转成 `KeyboardInterrupt` 走 `finally` 清理；**没有处理 `SIGHUP`**。关闭终端窗口时启动器按默认动作立即终止，`finally` 不执行，Node 继续存活并占住 8766。
- 启动器被崩溃/强杀（`SIGKILL`）时同样没有机会执行清理。
- 辅助假设：连续按两次 `Ctrl+C` 可能在清理循环中途再次抛出 `KeyboardInterrupt`，导致后续子进程未被 `stop()`；本机未能稳定复现该时序，本次不依赖它。父进程存活管道保证“无论启动器怎样结束，助手都会退出”，因此两种原因都被覆盖。

## 3. 修复内容（小改，不搭新框架）

- `backend/runtime/launcher.py`
  - 信号清理：把 `SIGHUP` 加入与 `SIGTERM`/`SIGBREAK` 相同的处理，关闭终端时正常走既有 `finally` 清理（Node 与 Web 都会停止）。
  - 托管存活管道：只在启动助手时设置 `TA_AGENT_PARENT_STDIN=1` 并把子进程 `stdin` 接成管道（`subprocess.PIPE`）。启动器进程消失时管道写端关闭，Node 收到 EOF 自行退出。
  - 重复启动提示：启动前探测端口健康。若同一端口上已有**本项目的完整实例**（`/api/health` 为 `tradingassistant-web` 且 `/health` 为 `tradingassistant-agent`），不再启动新服务、不停止已有进程，直接打印可访问 URL 并退出 0。只有一半匹配（例如只剩助手孤儿）仍走原有端口占用报错。
- `backend/runtime/process.py`
  - `ManagedProcess.stop()` 与构造失败路径会关闭父进程持有的 `stdin` 管道；配合上面的管道，节点在收到 `SIGTERM` 之外也多一条确定退出的通道。
- `agent/index.mjs`
  - 仅当 `TA_AGENT_PARENT_STDIN=1`（托管模式）时监听 `stdin` 的 `end`/`close`/`error` 并调用既有 `shutdown()`；独立 `node agent/index.mjs` 不设该变量，不读取也不依赖 stdin，行为不变。
- 未改动：不按端口杀任意进程、不自动换端口、不改变 Web/助手启动命令与参数。`node agent/index.mjs` 独立启动保留。

## 4. 修复前复现（隔离端口，未触用户 8765/8766）

用 `.cache/launcher_lifecycle_repro.py`（Git 忽略）启动隔离端口，记录 PID 后分别发信号：

| 场景 | 修复前 | 修复后 |
|---|---|---|
| `SIGHUP`（关闭终端） | 启动器 rc=-1 退出；5s 后 Node/Web 均仍在监听，孤立无主 | 启动器 rc=0；Node/Web 退出；两个端口释放 |
| `SIGKILL`（启动器被强杀） | 启动器 rc=-9；Node/Web 均残留 | 助手端口在 5s 内释放、Node 进程结束（Web 由既有清理路径负责，见限制） |
| `SIGTERM` / `Ctrl+C` | 正常清理，端口释放 | 保持正常清理 |
| 二次 `SIGINT` | 测试时序内未复现失败 | 正常清理 |

## 5. 自动化回归（实际执行）

| 检查 | 命令 | 结果 |
|---|---|---|
| 启动器单元测试 | `python3 -m unittest tests.test_launcher -v` | **24 tests OK**（新增重复启动 URL 提示、完整实例识别、SIGHUP 处理器、托管 stdin 断言） |
| 启动器进程/集成测试 | `python3 -m unittest tests.test_launcher_process -v` | **9 tests OK**（新增 SIGHUP 清理+立即重启、SIGKILL 后助手经存活管道退出、外部占端口不被停止、独立 Node 启动/不受 stdin EOF 影响）；连续两轮通过 |
| Python 全量 | `python3 -m unittest discover -s tests -t tests` | **251 tests OK，65.7s** |
| Node 助手全量 | `cd agent && node --test "test/*.test.mjs"` | **44 pass，0 fail**（新增 `agent/test/parent-exit.test.mjs` 2 项） |
| 研究 worker 进程回归 | `python3 -m unittest tests.test_research_runs` | **29 tests OK**（其 `ManagedProcess(stdin=PIPE)` 用法未被 stdin 关闭破坏） |

### 5.1 开发中出现的两个新失败（各取一次明确堆栈后处理，不再展开压力轮次）

**(1) SIGKILL 集成测试首次失败（测试断言时序，已解决）**

```text
FAIL: test_killed_launcher_agent_exits_through_parent_liveness_pipe
  File "tests/test_launcher_process.py", line 199, in test_killed_launcher_agent_exits_...
    self.assertFalse(self._alive(agent_pid), "assistant process survived the launcher")
AssertionError: True is not false : assistant process survived the launcher
```

失败时助手端口已释放、Node 已进入 `process.exit(0)` 前的最后一步，断言在端口释放瞬间就检查进程存活，属于测试时序。处理：该用例改为同时轮询“端口释放 + PID 结束”（最多 5s），未改产品代码；修复后连续 5 次通过。

**(2) `ProcessTreeTests` 偶发 killpg EPERM（环境性竞态，如实标注）**

```text
ERROR: test_owned_tree_cleanup_including_an_exited_parent (mode='exit')
  File "backend/runtime/process.py", line 119, in stop
    self._signal_group(signal.SIGKILL)
  File "backend/runtime/process.py", line 133, in _signal_group
    os.killpg(self.process.pid, sig)
PermissionError: [Errno 1] Operation not permitted
```

分类：基线代码同样可复现（用 `HEAD` 临时 worktree 与改动代码交错复跑：基线 2/60、本改动 1/60），是本机对已退出/回收进程组清理时的环境性竞态，不是本次改动引入。处理：如实标注，不为它改防御逻辑，也不继续压力复跑；最终 Python 全量 251 tests 通过。临时 baseline worktree 已清理（`git worktree list` 仅剩主工作区）。

## 6. 手工端到端自检（真实服务，隔离端口）

`.cache/launcher_manual_check.py`，真实执行 `python main.py --no-lab`（隔离端口），全部 13 项通过：

- 完整启动成功，`[Ready] http://127.0.0.1:<隔离端口>/` 可见。
- 重复启动同一端口：退出码 0，打印 `[Ready] http://127.0.0.1:<端口>/ 已有完整实例在运行；本次启动没有启动新服务，也不会停止已有进程。`，助手 PID 未变化。
- 对启动器发 `SIGHUP`：退出码 0，Node/Web 进程结束，两个端口释放。
- 紧接着直接再次 `python main.py`：正常就绪（无需手工清理）。
- 对启动器发 `SIGINT`（Ctrl+C）：退出码 0，Node/Web 结束，端口释放。
- 用独立 socket 占住助手端口：启动器退出码 1，明确报 `Assistant port ... is unavailable ... No existing process was stopped.`，占用程序仍在监听，Web 未启动。
- 全程未产生模型调用，未触碰用户 8765/8766。

沙箱限制：本环境无法打开 pty（`OSError: out of pty devices`），所以“真实终端窗口关闭”无法在本会话用 pty 复刻；改为对启动器直接注入 `SIGHUP`（内核关闭终端时发出的就是该信号），并有集成测试覆盖。

## 7. 未覆盖与限制（交给独立复测关注）

1. **强制杀启动器（SIGKILL）时只保证助手退出**。Web 子进程仍依赖既有清理路径（正常 Ctrl+C、SIGHUP、启动器正常/异常退出前都会停止 Web）；启动器被 `SIGKILL` 时 Web 可能仍占 8765，下一次启动会在 Web 端口如实报错而不会自动杀进程。用户现场两次都是 8765 空闲、8766 被助手占用，本次按目标只修助手残留；未扩大为给 Web 加新的守护机制，也未做按端口杀进程。
2. **不做端口自动迁移**：其他程序占用仍报错；完整实例提示只认本项目 health 的 `service` 标记，不读取/信任其他来源。
3. 未做任何真实付费模型调用；仅健康检查与进程/端口观察。
4. 未提交、未推送、未合并；未改动智能问答主开发、固定测试会话负责的其他文件（当前工作区仅本轮 6 个修改文件 + 1 个新增测试 + 本记录）。

## 8. 建议的独立定向复测

- `python3 -m unittest tests.test_launcher -v`
- `python3 -m unittest tests.test_launcher_process -v`（含 SIGHUP、SIGKILL、外部占用、独立 Node）
- `cd agent && node --test "test/parent-exit.test.mjs"`
- 隔离端口手工流程：启动 → 重复启动看 URL/未新增进程 → `kill -HUP <launcher>` → 端口释放 → 重新启动 → Ctrl+C → 端口释放；另用 socket 占住助手端口确认报错且占用者未被杀；`node agent/index.mjs` 用隔离 `TA_AGENT_PORT` 独立启动、`/health` 正常、SIGTERM 退出。

## 9. 改动文件

- `backend/runtime/launcher.py`：SIGHUP 清理、托管 stdin 存活管道、完整实例 URL 提示。
- `backend/runtime/process.py`：`stop()`/失败路径关闭父端 stdin。
- `agent/index.mjs`：托管模式 stdin EOF 退出。
- `agent/test/parent-exit.test.mjs`（新增）：托管 EOF 退出、独立启动不受影响。
- `tests/test_launcher.py`、`tests/test_launcher_process.py`：上述行为的定向测试。
- `README.md`：启动/退出说明、重复启动 URL 提示、端口占用边界。

临时调试文件只放在 Git 忽略的 `.cache/`（复现/手工自检脚本）；临时 baseline worktree `/tmp/ta-baseline` 已用 `git worktree remove` 清理，`git worktree list` 仅剩主工作区。
