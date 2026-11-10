# 回测工作台迁移与原生 JupyterLab 兼容说明

> 2026-11-06 更新：Jupyter 已退出新工作台主流程，保留 Notebook 导出与高级研究。内嵌代码编辑、版本保存、受控执行与四类结果账本已在隔离分支 `chandli/backtest-workbench` 开发；待独立验收。第 0 节说明迁移状态，后续带日期的 Lab 说明保留原固定任务行为与历史证据；启动器本轮未改为按需启动。

## 0. 工作台迁移状态（已开发，待独立验收）

顶部回测先进入历史列表，再打开所选运行的工作台。策略/运行菜单、总览、Canvas 净值图及冻结 K 线买卖复盘均在产品内完成；独立策略对比已移除。高级研究入口与 Notebook 导出位于次级菜单，最新界面与范围见[11-06 记录](./acceptance/backtest-workbench-ui-2026-11-06.md)。

- 新主流程：在产品工作台直接查看/编辑 Python 和参数 → 保存新版本 → 确认运行 → 查看回测历史与四类结果。用户不必进入 Lab。
- Jupyter 置于“高级研究”次级入口；Notebook 导出对应实际代码、参数与数据描述，不要求先启动 Lab。逐单元格实验仍可在 Lab 进行。
- 新工作台已使用 Web 进程之外的受控 Python 子进程；不依赖 Lab 内核。原生 Lab UI、Notebook 格式与执行服务分别保留职责，实际约束见 ADR 0004。
- 旧 `strategy.ipynb`、原始结果/hash、工作副本和导入实验版本继续可读；高级实验的导入仍显式进行，不覆盖工作台运行。
- 新界面及执行路径验收后，再调整为 Lab 按需准备/启动。当前 `python main.py` 检测到环境自动启动 Lab 的行为仍然存在，本轮没有修改启动器。
- 完整设计见[回测工作台草案](./plans/2026-11-05-backtest-workbench-design.md)、[ADR 0004 提议](./adr/0004-backtest-workbench-and-run-artifacts.md)。旧 Lab 接口仍见第 3 节，新工作台实际接口见[前端接口说明](./前端接口接入说明.md)。
- **开发进展（2026-11-05，隔离分支）**：工作台主流程与受控执行已在隔离工作树实现（未提交/未合并/待验收）；Jupyter 仍是可选高级入口，Notebook 导出不要求先启动 Lab，工作台主流程不依赖 Lab。`python main.py` 检测到 Lab 环境自动启动的现行启动器行为本轮未修改；Lab 改为按需准备/启动仍留待正式验收后处理。详见[开发记录](./acceptance/backtest-workbench-2026-11-05.md)。

> 本次更新：2026-11-01，开发基线 `d5b9283`，目录整理与指数基准改动尚未提交；Python 实现位置见[项目目录](./项目目录.md)。手工均线真实回测、任务产物、Lab 映射及助手草案确认/交接已开发。Notebook 由后端按同一请求和固定快照生成，Lab 可运行并校验结果；任务成功不等于后端曾用 Jupyter 内核执行整份 Notebook。旧 `bt_1~bt_5` 合成演示隔离到 `_demo/` 并持续标识。契约见 [ADR 0002](./adr/0002-backtest-notebook-artifact-contract.md)，开发清单见 PRD 第 7.2 节。

名称说明：“助手”指 PRD 7.2.4 的投研智能助手；2026-10-08 的 Anaconda 演示记录保留为历史，不作为当前环境或跨平台证明。

## 开发完成清单（2026-10-29）

此处 `[x]` 只表示实现完成；第 5 节和 acceptance 文档单独记录验证范围。

- [x] macOS arm64 / CPython 3.12 的 Lab 哈希锁与项目内环境准备入口。
- [x] 根目录 `main.py`（实现为 `backend/runtime/launcher.py`）发现项目 Lab 后自动启动；缺环境时给准备命令，支持显式关闭。
- [x] 回测任务 ID 映射真实 `strategy.ipynb`，代码页同源嵌入原生 Lab。
- [x] Notebook 与数据快照、计算引擎、原始结果 hash 关联；提供重算校验单元格。
- [x] 可选沪深300指数基准快照（`data/benchmark.json`）与股票快照一起复算；旧 Notebook/旧任务不受影响。
- [x] HTTP/WebSocket 代理、后端认证注入、HTML token 剥离和路径边界校验。
- [x] 下载原始/当前 Notebook、另存版本、工作副本修改标识；旧 Demo 独立目录与标识。
- [x] 助手草案与确认版本交接至本套回测/Notebook 服务；确认创建的 job 仍按本方案生成 Notebook，并保留草案/版本/会话关联。
- [x] 用户在 Lab 修改并运行 Notebook 后，可通过报告页“保存 Lab 运行结果”导入为同一任务的独立实验版本（`versions/vN`）；原始 Notebook/结果/hash 不被覆盖，报告可切换版本。后端不自动执行用户代码。
- [ ] 更多策略、指数基准及有数据支撑的真实成交约束。

## 1. 启动与环境

- **一次性准备**：`python setup_env.py lab`。它按平台锁文件安装到项目内 `.cache/venvs/lab`，不改全局 Python；`--relock` 由维护者在本机重新解析并生成当前平台锁。
- **平台锁**：`requirements/lab.macos.lock.txt` 供 macOS arm64 / CPython 3.12（hash lock、wheel only）；`requirements/lab.lock.txt` 为 Windows 生成，其他平台不会拿它冒充已验收。缺少当前平台锁时 `python setup_env.py <name> --relock` 生成，不覆盖其他平台的锁。
- **日常启动**：`python main.py`。检测到 `.cache/venvs/lab` 可用时自动启动 Lab，无需额外参数；`--no-lab` 关闭，`--lab-demo` 要求 Lab 必须可用，`--lab-python` 指定其他解释器。
- **缺少依赖时**：终端与「代码查看」页面给出唯一一次准备命令 `python setup_env.py lab`，以及“重新启动 `python main.py`”“启动不会自动联网安装”。不把“重连”当作解决办法，不在普通启动里静默安装。

## 2. Lab 根目录与文件映射

Lab 的 `root_dir` 是 `.cache/backtests`：

```
.cache/backtests/
├── <jobId>/                 # 真实回测任务（由 Python 服务写入）
│   ├── strategy.ipynb       # 工作副本：Lab 中查看/编辑/保存的就是它
│   ├── original/strategy.ipynb
│   ├── data/daily.json      # 固定数据快照
│   ├── data/benchmark.json  # 可选指数基准快照
│   ├── result.json          # 原始结果，只读；导入自定义版本也不会覆盖
│   ├── notebook_result.json # 用户在 Lab 运行后捕获的本次结果（用于导入版本）
│   └── versions/vN/         # 另存 Notebook 或导入的自定义实验版本
├── _demo/bt_1..bt_5/        # 旧合成演示，始终 demo=true
└── .lab/                    # Jupyter 运行时：config、kernels、settings、workspaces、日志
```

- 只暴露任务产物与演示 Notebook；`.cache/agent_providers.json` 等密钥文件不在 Lab 根目录内。
- 真实任务入口由后端生成：`/jupyter/lab/tree/<jobId>/strategy.ipynb`；浏览器只接受同源 `/jupyter/lab/` 地址。
- 演示入口：`/jupyter/lab/workspaces/notebook-bt_N/tree/_demo/bt_N/demo.ipynb`，响应带 `demo: true`。

## 3. 后端契约

`backtest.lab.open({ backtestId })` → `GET /api/backtest/lab?backtestId=...`

```json
{
  "status": "ready",
  "backtestId": "bt_ab12cd34ef56",
  "demo": false,
  "launchUrl": "/jupyter/lab/tree/bt_ab12cd34ef56/strategy.ipynb",
  "notebook": {
    "path": "bt_ab12cd34ef56/strategy.ipynb",
    "format": "ipynb",
    "version": "original",
    "sha256": "…",
    "workingSha256": "…",
    "modified": false,
    "expectedResultHash": "…"
  },
  "dataHash": "…",
  "resultHash": "…",
  "environmentId": "project-lab-v1"
}
```

失败语义：

| 情况 | 响应 |
|---|---|
| 未安装/未启动 Lab | `501 JUPYTERLAB_NOT_CONNECTED` + `hint`（含一次性准备命令） |
| 缺回测 ID | `400 INVALID_INPUT` |
| 任务存在但还没有 Notebook（排队中/失败） | `404 NOTEBOOK_NOT_FOUND` |
| 旧演示 ID | `200`，`demo: true` |

Lab 的 HTTP 与内核 WebSocket 由产品服务代理，Jupyter token 只保存在后端，不写入启动 URL；代理前校验回环 Host、实际端口与本站 Origin。

## 4. Notebook 与结果一致性

- 后端按同一 `request.json` 与 `data/daily.json` 生成 Notebook，metadata 记录 `jobId`、`requestDigest`、`dataHash`、`engineSha256`、`expectedResultHash`。
- 新 Notebook 代码用 `sys.path` 找到仓库并 `from backend.backtest import engine`，调用与后端相同的确定性函数，不复制算法；选择指数基准时同时读取任务目录 `data/benchmark.json` 的冻结指数快照并复算三条曲线，校验股票/指数快照 hash。2026-10-30 之前生成的旧 Notebook 仍用根目录 `backtest_engine.py` 兼容转发，旧任务继续按原语义运行。
- 运行后重算 `resultHash` 并比对；一致才写 `notebook_run.json`（`matches: true`、时间、哈希），不一致抛错。
- 用户编辑保存的是工作副本；报告页标注“工作副本已修改，结果仍对应原始版本”。“另存新版本”写入 `versions/vN/`，原始 Notebook、`manifest`、`result.json` 不被覆盖。
- 后端不自动执行用户修改后的代码；用户在 Lab 手动运行后，报告页可把当前工作副本与 `notebook_result.json` 中的本次运行结果保存为新的实验版本，原始结果文件与 hash 不动。页面明确提示“先修改并在 Lab 运行，再保存为新实验版本”。旧版本 Notebook 未捕获运行结果时不能导入，会提示重新创建任务。

## 5. 当前证据与边界

已验证（2026-10-27，本机 macOS）：

- 生成并使用 `requirements/lab.macos.lock.txt` 安装 `.cache/venvs/lab`（91 个包，JupyterLab 4.6.4 / ipykernel 7.4.0）。
- `python main.py` 无参数自动启动 Lab，`/api/backtest/status` 返回 `available: true`。
- 真实任务（600519，腾讯前复权日线）生成 Notebook；在项目 Python 中执行 Notebook 的取数与校验单元格，`resultHash` 与后端一致并写出 `notebook_run.json`。
- 通过 Lab 代理请求任务 Notebook 与 `_demo` 演示 Notebook 均返回 200。
- **长区间分窗口合并**：2020-01-02~2023-12-29 请求得到 1237 条日线（2018-11-28 预热起点、区间内 970 条），不再截断；前端“近 3 年”同样通过（988 条、区间内 725 条，数据截止 2026-10-26）。
- **覆盖不足即失败**：688981 请求 2019 年起（该股 2020-07-16 上市）返回 `DATA_INSUFFICIENT`，消息给出实际最早日期，任务无结果、`/result` 409。
- **token 不下发**：`/jupyter/lab` 与 tree 页面 HTML 中 token 出现 0 次、`"token":""`；用真实浏览器打开 Lab，dock 面板正常加载、`/jupyter/api/status` 200、无页面错误（代理为上游请求注入认证）。

验证事项（不作为未开发功能）：

- [DSH 独立测试记录](./acceptance/strategy-draft-handoff-independent-2026-10-29.md)已包含 Lab Run All、保存和重新打开；修复后复测及中断场景仍按独立记录维护，不据此把现有运行/保存功能列为未开发。
- 未验证 Lab 进程树在异常退出场景下的清理（现有 `--no-lab`/正常退出回归保留）。
- 原生界面一致性（布局、快捷键、默认主题）仍按锁定版本另行核对。

## 6. 后续（不属于本次交付）

- 助手策略草案、确认和既有回测任务交接已于 2026-10-29 开发，范围见 AI Solution 第 9.0 节；草案确认创建的任务与手工任务共用同一 Notebook 产物。
- 涨跌停、停牌、除权除息的成交约束建模。
- 工作台直接修改代码并通过受控运行器执行已在隔离分支开发，待独立验收；实际代码版本、确认和运行合同见 ADR 0004，不与 Lab 手动运行/导入混称。

固定 10 个策略案例及复跑属于后续验收安排，不计入本节待开发功能。
