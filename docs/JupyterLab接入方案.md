# 回测代码查看与原生 JupyterLab

> 本次更新：2026-10-27。首个真实纵向切片已实现：`python main.py` 自动启动项目 Lab，真实回测任务的「代码查看」打开该任务实际执行、实际保存的 `.ipynb`；旧 `bt_1~bt_5` 合成演示隔离到 `_demo/` 并持续标识。契约见 [ADR 0002](./adr/0002-backtest-notebook-artifact-contract.md)，产品口径见 [PRD 7.2.5](./PRD.md)。

名称说明：“助手”指 PRD 7.2.4 的投研智能助手；2026-10-08 的 Anaconda 演示记录保留为历史，不作为当前环境或跨平台证明。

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
│   └── result.json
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
- Notebook 代码用 `sys.path` 找到仓库并 `import backtest_engine`，调用与后端相同的确定性函数，不复制算法。
- 运行后重算 `resultHash` 并比对；一致才写 `notebook_run.json`（`matches: true`、时间、哈希），不一致抛错。
- 用户编辑保存的是工作副本；报告页标注“工作副本已修改，结果仍对应原始版本”。“另存新版本”写入 `versions/vN/`，原始 Notebook、`manifest`、`result.json` 不被覆盖。
- 首版不自动执行用户修改后的代码，也不把 Lab 里的运行结果回写产品结果；页面明确提示“另存新版本后在 Lab 运行”。

## 5. 当前证据与边界

已验证（2026-10-27，本机 macOS）：

- 生成并使用 `requirements/lab.macos.lock.txt` 安装 `.cache/venvs/lab`（91 个包，JupyterLab 4.6.4 / ipykernel 7.4.0）。
- `python main.py` 无参数自动启动 Lab，`/api/backtest/status` 返回 `available: true`。
- 真实任务（600519，腾讯前复权日线）生成 Notebook；在项目 Python 中执行 Notebook 的取数与校验单元格，`resultHash` 与后端一致并写出 `notebook_run.json`。
- 通过 Lab 代理请求任务 Notebook 与 `_demo` 演示 Notebook 均返回 200。
- **长区间分窗口合并**：2020-01-02~2023-12-29 请求得到 1237 条日线（2018-11-28 预热起点、区间内 970 条），不再截断；前端“近 3 年”同样通过（988 条、区间内 725 条，数据截止 2026-10-26）。
- **覆盖不足即失败**：688981 请求 2019 年起（该股 2020-07-16 上市）返回 `DATA_INSUFFICIENT`，消息给出实际最早日期，任务无结果、`/result` 409。
- **token 不下发**：`/jupyter/lab` 与 tree 页面 HTML 中 token 出现 0 次、`"token":""`；用真实浏览器打开 Lab，dock 面板正常加载、`/jupyter/api/status` 200、无页面错误（代理为上游请求注入认证）。

未完成/未验证：

- 未在 Lab 页面中手动运行内核、中断、保存后重新打开（需要人工操作）。
- 未验证 Lab 进程树在异常退出场景下的清理（现有 `--no-lab`/正常退出回归保留）。
- 原生界面一致性（布局、快捷键、默认主题）仍按锁定版本另行核对。

## 6. 后续（不属于本次交付）

- 固定 10 个策略案例与两次复跑一致性验收。
- 涨跌停、停牌、除权除息的成交约束建模。
- 用户修改后的 Notebook 在受控沙箱中执行并把结果回写（当前明确不做）。
