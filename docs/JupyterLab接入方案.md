# 回测代码查看与原生 JupyterLab

> 本次核对：2026-10-17。Windows 项目 Lab 环境已有安装和自动发现，Demo 页面/内核接口有就绪证据；不代表真实策略回测、实际单元格执行或 macOS 已验收。统一勾选见[智能问答完成度核对](./acceptance/AI-status-audit.md)。
>
> 名称说明：“助手”指 PRD 7.2.4 的投研智能助手；2026-10-08 的 Anaconda 演示记录保留为历史，不作为当前环境或跨平台证明。

2026-10-08：回测列表每行右侧增加「代码查看」，进入 `/backtest/code/:id`。此页查询本次回测对应的 Lab 地址；接入成功后在产品内打开完整原生 JupyterLab，自动打开关联 `.ipynb` Notebook。等待、未接入和错误状态采用现有产品设计。当前 Demo 回测没有实际执行记录；本地体验使用单独标注的合成数据 Notebook，不将其当作列表回测的代码或收益。

## 官方调研与选型

- JupyterLab 是开源完整研究工作台，原生支持 Notebook、文件编辑、终端与 Python 内核；`.ipynb` 与 Jupyter Notebook 使用相同文档格式。[Notebook 官方说明](https://jupyterlab.readthedocs.io/en/stable/user/notebook.html)
- 官方文件地址为 `/lab/tree/<path>.ipynb`，也可用 `/lab/workspaces/<workspace>/tree/<path>.ipynb` 将回测映射到独立工作区。工作区保存布局；同一工作区不宜同时打开多个标签页。[官方 URL 文档](https://jupyterlab.readthedocs.io/en/stable/user/urls.html)
- 使用原生完整 Lab 页面，固定版本、默认主题和配置，保留官方菜单、文件栏、单元格、快捷键与布局。产品 CSS 不注入 Lab。正式接入后按所锁定版本的官方界面核对一致性。
- 官方仓库是 [jupyterlab/jupyterlab](https://github.com/jupyterlab/jupyterlab)，使用 BSD 3-Clause 许可证；fork 时保留许可证和版权声明。[许可证](https://github.com/jupyterlab/jupyterlab/blob/main/LICENSE)
- 后续以单独仓库 fork，锁定稳定 release tag 与 commit，添加 upstream remote 并记录更新步骤。回测文件定位、结果回传和返回产品的能力优先做成 JupyterLab 扩展；确需修改核心时，维护小范围补丁与视觉回归。官方提供 fork 和开发环境流程。[开发文档](https://jupyterlab.readthedocs.io/en/stable/developer/contributing.html)

## 本地原生 Lab Demo

按用户最终确认，当前与未来统一使用 `.ipynb` Notebook 形式，不提供 `.py` 文件编辑器入口。产品工作台保留「返回我的回测」及「独立窗口打开」，Lab 作为完整原生页面嵌入。默认工作区收起文件栏，Notebook 使用完整可用宽度；用户可用 Lab 原生侧栏按钮再次展开文件栏。回测列表中的「代码查看／报告／对比」始终显示，可反复进入。

当前 Windows 环境已按锁文件准备 `.cache/venvs/lab`；安装后 `python main.py` 自动发现并启用，访问 `http://127.0.0.1:8765/` 后从回测列表点「代码查看」。`--no-lab` 关闭，`--lab-demo` 要求 Lab 必须可用，`--lab-demo --lab-python ...` 可选其他环境；启动本身不自动安装依赖，也不需要 Docker。首次准备步骤见 README，当前 Windows 锁不能当作 macOS 安装已通过。

历史 Anaconda/JupyterLab 4.2.5 的运行记录与当前环境分开；当前 HTTP 就绪证据见 [M4](./acceptance/M4-TradingAgents.md)，不能只据页面或 kernelspecs 200 勾选实际计算、保存及真实回测。

启动时准备 bt_1～bt_5 的独立演示 Notebook，文件保存在 `.cache/lab-demo/notebooks/`，已有文件不覆盖。使用原生 Lab 默认界面与独立工作区，隔离第三方 Lab 扩展和全局用户设置。HTTP 与内核 WebSocket 由本地产品服务代理，Jupyter token 仅保存在后端，服务只监听回环地址。关闭产品服务时关闭 Lab。

演示包含合成价格、简化均线计算和 SVG 曲线；没有接入真实回测引擎，也不代表列表中的模拟回测结果。尚未创建 GitHub fork；正式扩展开发仍按下述方案实施。

## 已预留的启动契约

前端服务：`backtest.lab.open({ backtestId })`。

HTTP：`GET /api/backtest/lab?backtestId=bt_1`。该 GET 只读取可用入口，不创建服务或启动内核。需要创建环境时另用显式 POST 接口，前端根据 `preparing` 状态轮询。

正式回测成功响应契约（示例；Demo 返回 demo=true 和演示文件路径）：

```json
{
  "status": "ready",
  "backtestId": "bt_1",
  "launchUrl": "/jupyter/lab/workspaces/backtest-bt_1/tree/backtests/bt_1/strategy.ipynb",
  "notebook": {
    "id": "nb_1",
    "path": "backtests/bt_1/strategy.ipynb",
    "version": "v1"
  },
  "environmentId": "env_1"
}
```

后端负责将回测 ID 映射到真实 Notebook、版本与环境；URL 由后端生成。前端仅接受当前站点下 `/jupyter/lab/` 或 `/lab/` 地址，接入时用同源代理转发 HTTP 与 WebSocket，保留 Jupyter 认证。认证凭证使用会话机制，不把长期 token 放进启动 URL。

没有可用 Lab（未安装项目环境、显式 `--no-lab` 或独立启动 Web 时未启用 Lab）则返回 HTTP 501、`JUPYTERLAB_NOT_CONNECTED`、`unavailable`，附回测 ID 和说明。缺回测 ID 400；已启用 Lab 但没有该映射时返回 404 / `NOTEBOOK_NOT_FOUND`。前端提供重新连接和返回列表；正式环境创建/排队仍是计划，不因 Demo 存在而完成。

## 已核对的本地工程项

以下勾选统一于 2026-10-17 核对，范围为 Windows 本机及受控假代理/自动化，见[完成度记录](./acceptance/AI-status-audit.md)：

- [x] 项目 Lab 环境存在时主入口自动启动，`--no-lab` 可跳过；缺依赖给出说明，不自动安装。
- [x] Demo 的 `backtest.lab.open` 返回相应演示文件入口；既有本机探测确认 Lab 页面和 kernelspecs 可达，不把合成数据当作真实回测。
- [x] Notebook 页面可往返；迟到的 Lab 入口成功/失败不会覆盖最新页面。（前端竞态回归）
- [x] 令牌注入代理在转发前校验回环 Host、实际端口和本站 Origin；伪造外部 Host/Origin 的 GET、写请求和 HEAD 不会进入代理。（本轮假代理回归，不操作真实内核）
- [ ] 当前环境实际单元格执行、中断、保存并重新打开的人工验证。
- [ ] macOS 对应锁、Lab/内核与进程树清理的实机验证。

## 后端实施验收

以下是原有**正式回测**门槛，Demo 启动成功不抵扣：

- [ ] 点击某一行「代码查看」必须打开该次回测所用的真实 `.ipynb`，不能打开其他任务或凭空生成与报告无关的代码。
- [ ] 同一 Notebook、参数、数据快照、代码和环境版本可复跑；助手原始版本与用户修改版本分别保存。
- [ ] Jupyter Server 管理文件、会话与内核；Python 回测引擎计算交易和指标，Lab 展示实际输出。单元格运行、中断、保存和重新打开均可用。
- [ ] 服务失败保留日志并显示失败；当前 Demo 与真实回测结果持续区分。
- [ ] 固定版本的原生 Lab 在布局、菜单、快捷键、默认主题上与官方保持一致。
