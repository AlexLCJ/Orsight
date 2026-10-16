# 回测代码查看与原生 JupyterLab

> 名称说明：本方案中的“助手”统一指 PRD 7.2.4 的投研智能助手，框架名称不作为产品名。2026-10-08 的本机演示验证为历史记录，不代表当前环境已安装依赖；当前启动与能力状态见 README 和 AI Solution。

2026-10-08：回测列表每行右侧增加「代码查看」，进入 `/backtest/code/:id`。此页查询本次回测对应的 Lab 地址；接入成功后在产品内打开完整原生 JupyterLab，自动打开关联 `.ipynb` Notebook。等待、未接入和错误状态采用现有产品设计。当前 Demo 回测没有实际执行记录；本地体验使用单独标注的合成数据 Notebook，不将其当作列表回测的代码或收益。

## 官方调研与选型

- JupyterLab 是开源完整研究工作台，原生支持 Notebook、文件编辑、终端与 Python 内核；`.ipynb` 与 Jupyter Notebook 使用相同文档格式。[Notebook 官方说明](https://jupyterlab.readthedocs.io/en/stable/user/notebook.html)
- 官方文件地址为 `/lab/tree/<path>.ipynb`，也可用 `/lab/workspaces/<workspace>/tree/<path>.ipynb` 将回测映射到独立工作区。工作区保存布局；同一工作区不宜同时打开多个标签页。[官方 URL 文档](https://jupyterlab.readthedocs.io/en/stable/user/urls.html)
- 使用原生完整 Lab 页面，固定版本、默认主题和配置，保留官方菜单、文件栏、单元格、快捷键与布局。产品 CSS 不注入 Lab。正式接入后按所锁定版本的官方界面核对一致性。
- 官方仓库是 [jupyterlab/jupyterlab](https://github.com/jupyterlab/jupyterlab)，使用 BSD 3-Clause 许可证；fork 时保留许可证和版权声明。[许可证](https://github.com/jupyterlab/jupyterlab/blob/main/LICENSE)
- 后续以单独仓库 fork，锁定稳定 release tag 与 commit，添加 upstream remote 并记录更新步骤。回测文件定位、结果回传和返回产品的能力优先做成 JupyterLab 扩展；确需修改核心时，维护小范围补丁与视觉回归。官方提供 fork 和开发环境流程。[开发文档](https://jupyterlab.readthedocs.io/en/stable/developer/contributing.html)

## 本地原生 Lab Demo

按用户最终确认，当前与未来统一使用 `.ipynb` Notebook 形式，不提供 `.py` 文件编辑器入口。产品工作台保留「返回我的回测」及「独立窗口打开」，Lab 作为完整原生页面嵌入。默认工作区收起文件栏，Notebook 使用完整可用宽度；用户可用 Lab 原生侧栏按钮再次展开文件栏。回测列表中的「代码查看／报告／对比」始终显示，可反复进入。

通过统一入口运行 `python main.py --lab-demo`，访问 `http://127.0.0.1:8765/`，在回测列表点击「代码查看」。历史记录曾在 Anaconda 的 JupyterLab 4.2.5 验证打开、Python 内核运行和图表输出，不作为当前环境验证。可通过 `--lab-python` 指定安装了 jupyterlab 与 ipykernel 的解释器；依赖准备见 README。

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

未启用 `--lab-demo` 时返回占位响应：HTTP 501，`code: JUPYTERLAB_NOT_CONNECTED`，`status: unavailable`，附回测 ID 与说明。缺少回测 ID 返回 HTTP 400。后续状态包含 `preparing`、`ready`、`unavailable`；不存在真实 Notebook 时返回 HTTP 404 / `NOTEBOOK_NOT_FOUND`。前端错误页提供重新连接和返回列表。

## 后端实施验收

1. 点击某一行「代码查看」必须打开该次回测所用的真实 `.ipynb`，不能打开其他任务或凭空生成与报告无关的代码。
2. 同一 Notebook、参数、数据快照、代码和环境版本可复跑；助手原始版本与用户修改版本分别保存。
3. Jupyter Server 管理文件、会话与内核；Python 回测引擎计算交易和指标，Lab 展示实际输出。单元格运行、中断、保存和重新打开均可用。
4. 服务失败保留日志并显示失败；当前 Demo 与真实回测结果持续区分。
5. 固定版本的原生 Lab 在布局、菜单、快捷键、默认主题上与官方保持一致。
