# F1 短屏推荐问题独立复测（2026-11-05）

- 执行：固定测试会话 `session-6d573c95-4122-4600-be0a-912eef921f04`
- 基线：`dev/chandli` / `b495e89677ca227f2079c02fb16e29dd950aa25b`；CSS/index/测试/PRD 修复在工作区，未提交。保留原失败报告 [contextual-questions-independent-2026-11-04.md](./contextual-questions-independent-2026-11-04.md) 及其截图。
- 已读：本轮修复记录 `docs/acceptance/contextual-questions-short-screen-2026-11-05.md`、原 F1 独立报告、当前 `src/assets/css/pages-agent.css`、浏览器 gate 与资源版本。
- **结论：通过，F1 已关闭，未发现新缺陷。** 390x600 三条推荐正文均完整可读、自然换行，最后一条可滚动到输入框上方且不被遮挡；指定 320x568、390x600、390x844、844x390、1024x468、1440x960 及浅深色均通过。未修改业务代码、PRD 或用户数据，未提交/推送/合并。

## 1. 环境说明（真实但隔离）

测试前本机 **8765/8766 未运行**。按用户允许方式启动临时真实应用：

- 端口：Web **19365**、Node 助手 **19366**；仅本机。
- 实际用户 `.cache/agent/sessions`、`.cache/backtests` 以**只读**方式挂载；实际快照使用本机 `.cache/market_snapshot.json` 的静态副本，不刷新、不写用户缓存。
- 实际历史 **22** 条会话；页面推荐包含真实历史标题“继续研究 · 宁德时代”“继续研究 · 新能源”。
- 实际快照：腾讯财经公开网页行情，抓取 **2026-11-04T15:01:39Z（北京时间 23:01）**，静态读取，未重新联网刷新。因此这是真实应用代码/真实本机历史 + 实际缓存快照，但**不是用户当前 8765 进程**，也不是实时行情。
- 未调用模型/专家团/回测；页面只发 GET。

## 2. 自动化结果（独立执行）

| 检查 | 命令 | 结果 |
|---|---|---|
| Node 全量 | `node --test tests/test_*.js` | **121 pass，0 fail**（`logs/node-full.log`） |
| 布局 gate | `TA_PLAYWRIGHT_MODULE=…/playwright TA_TEST_PYTHON=/opt/anaconda3/bin/python node tests/check_agent_market_browser.cjs --layout-only` | **12/12 布局通过**；errors=0、externalRequests=0、paidModelCalls=0（`logs/browser-layout.log`） |
| 真实隔离应用 | `.cache/.../actual_real_app.js` | **19/19** 检查通过（6 个浅色视口、390x600/1440x960 深色、滚动/交互/无模型） |
| 额外深色视口 | `.cache/.../actual_dark_extra.js` | **4/4** 通过（320x568、390x844、844x390、1024x468） |
| 受控长文本 | `.cache/.../controlled_long_text.js` | **3/3** 通过（320x568、390x600、390x844） |

## 3. F1 关闭证据（390x600）

真实隔离应用 390x600 实测：

- 3 条 `.ag-prompt-question` 均为 **`display:block`、`visibility:visible`、高度 35.1875px、`white-space:normal`**。
- 每条显示文本与按钮 `data-example` **完整一致**；`scrollWidth == clientWidth`（312/312），`scrollHeight == clientHeight`（35/35），**无水平/垂直裁切**。
- 页面无横向溢出（`scrollWidth=390`）；输入框 dock top=**492px**。
- 最后一条问题相对位置 bottom=**462.53px**，推荐按钮 bottom=**471.53px**，均 **< dock top 492px**；滚动至最后一条后仍在 feed 内、输入框上方。
- 390x600 深色同样 display=block、完整文本、无溢出。
- 截图：`shots/actual-390x600-light.png`、`shots/actual-390x600-dark.png`；几何 JSON：`evidence/actual-real-app.json`。修复前原失败截图保留在 `contextual-questions-independent-2026-11-04/shots/07-layout-390x600.png`、`09-actual-390x600.png`。

**结论：原 F1（390x600 正文 display:none）已关闭。**

## 4. 指定视口与浅深色

真实隔离应用均通过（问题完整、换行、最后一条滚动后不被输入框遮挡、无横向溢出）：

| 视口 | 浅色 | 深色 |
|---|---|---|
| 320x568 | 通过 | 通过（额外） |
| 390x600 | 通过 | 通过 |
| 390x844 | 通过 | 通过（额外） |
| 844x390 | 通过 | 通过（额外） |
| 1024x468 | 通过 | 通过（额外） |
| 1440x960 | 通过 | 通过 |

- 布局 gate 额外覆盖 1536x702、1440x720、1280x620、1100x560、960x640、768x600；12/12 通过。
- 390x600/1440x960 深色截图：`actual-390x600-dark.png`、`actual-1440x960-dark.png`；其余深色截图 `actual-*-dark-extra.png`。

## 5. 受控长文本

用 fixture 静态页 + 受控快照，股票名称替换为 40 字长名称，触发“看看自选 · 长名称”长推荐：

- 320x568：问题高度 **87.97px**，换行后完整显示，scrollWidth=clientWidth、scrollHeight=clientHeight；末条 bottom=447.70 < dock top=460。
- 390x600：问题高度 **70.375px**，完整换行；末条 bottom=491.72 ≤ dock top=492（亚像素容差）。
- 390x844：问题高度 **70.375px**，完整；末条 bottom=686.56 < dock top=716。
- 均无水平溢出、无裁切；截图 `controlled-long-*.png`，证据 `evidence/controlled-long-text.json`。

## 6. 交互回归（真实 390x600）

- **换组**：点击“换一组”后首条问题变化，输入草稿 `短屏草稿保护` 保留。
- **仅填入**：点击推荐只填输入框，不发送、无 `/api/agent/message` 请求。
- **草稿替换**：已有草稿时弹出确认；取消后草稿不变；确认后替换为推荐；全程无模型调用。
- 真实服务端历史/快照推荐：包含 4667/779 依据、宁德时代/新能源历史项；无 Demo 默认。
- 无页面错误、无外部请求；`evidence/actual-real-app.json` 中 `modelRequests=[]`。

## 7. 真实与受控范围、限制

**真实**：真实应用代码（当前 CSS/JS `20261105.1`）、真实用户会话/回测目录只读、实际本机缓存行情快照、真实 22 条历史推荐、真实 Chromium 视口/截图/几何。

**受控**：fixture + Playwright 路由替换行情/会话；长文本股票名用于换行压力；未调用真实模型。布局 gate 使用其隔离 fixture。

**限制**：

- 8765/8766 未运行；本测试用隔离真实应用 19365/19366，与用户实际服务进程不同；未启动/停止用户服务。
- 实际快照为静态缓存（11-04 23:01），未刷新实时行情；只验证推荐展示，不把该时间当交易时间。
- 未做物理触屏手势、多浏览器；仅在 Chromium 视口与截图层面验证。
- 未重跑完整 35 流程 gate，只跑布局 gate 12/12 和本轮定向真实应用；未重跑 Python 全量。
- 未调用模型、专家团、回测，未创建/修改用户记录、凭证、自选或五个默认回测。

## 8. 清理与工作区

- 隔离真实应用 19365/19366（PID 25132/25134）已停止，端口释放；无 fixture 进程残留。
- 8765/8766 测试前后均未监听；用户会话仍 22 条、回测仍 5 个示例；未写入用户数据。
- 未修改业务代码/PRD/用户数据；只新增本记录与 `.cache/contextual-questions-short-screen-independent-2026-11-05/` 证据。
- 未提交/推送/合并；原失败报告与截图保留未改。

## 9. 证据索引

- `evidence/independent-summary.json`：计数、390x600 几何、F1 关闭、环境/清理
- `evidence/actual-real-app.json`：真实隔离应用 19 项、6 视口、深色、交互、无模型
- `evidence/actual-dark-extra.json`：额外 4 个深色视口
- `evidence/controlled-long-text.json`：长文本换行/滚动
- `evidence/layout-gate-report.json`、`logs/browser-layout.log`
- `logs/node-full.log`
- `shots/actual-{320x568,390x600,390x844,844x390,1024x468,1440x960}-light.png`
- `shots/actual-{390x600,1440x960}-dark.png`、`shots/actual-*-dark-extra.png`
- `shots/controlled-long-*.png`、`shots/actual-390x600-interaction.png`
- 原失败证据：`contextual-questions-independent-2026-11-04/shots/07-layout-390x600.png`、`09-actual-390x600.png`
