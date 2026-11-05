# 能力菜单右侧浮层与真实回测示例：开发自检（2026-11-03）

> 执行：固定 DSH 开发会话 `3964691a-db8a-4b0f-8a0a-e700292c6984`，分支 `dev/chandli`。本轮不提交、不推送、不合并 `main`。独立复测仍交 `6d573c95-4122-4600-be0a-912eef921f04`。未调用付费模型。

## 1. 输入区能力菜单

**行为：**

- 一级菜单固定展示“专家团 / Agent / Skills / MCP / 工具”五项，宽度固定 248px；点击某项只高亮该行，右侧显示独立二级浮层，左侧不增高、不替换成下方列表、不跳页面。
- 二级浮层相对选中行顶部锚定（实测行顶 685px，浮层顶 678px，留 7px 光学间距），右侧空间不足时翻到左侧；内容过长时浮层内部滚动。
- 切换分类只替换右侧内容，仍复用现有真实加载/选用/开关/不可用状态；模型与 Agent 不因浏览菜单运行。
- 外点或 Esc 关闭；分类按钮带 `aria-expanded`/`aria-controls`，支持 Tab、方向键进入/返回、Backspace 式返回按钮（移动端）。桌面外点由现有 `.ag-menu-anchor` 逻辑处理。
- 390px 不退回“向下展开”：菜单变为 360px 宽的同层面板，隐藏左侧五项，显示选中分类内容与“返回能力分类”按钮，右侧内容宽度 342px，无横向溢出。

**落点：**

- [src/assets/js/core/agent-picker.js](../src/assets/js/core/agent-picker.js)：两栏渲染、锚定/翻转、紧凑模式、键盘与外点关闭、返回。
- [src/assets/css/pages-agent.css](../src/assets/css/pages-agent.css)：固定菜单、二级浮层、阴影/圆角/行高、窄屏钻取。
- [src/assets/js/pages/agent.js](../src/assets/js/pages/agent.js)：沿用既有 trigger、菜单锚点与真实选择逻辑，无新增页面。
- [tests/test_agent_picker.js](../tests/test_agent_picker.js)：新增“五类行保持、右侧面板、切类只换右侧内容”回归。

## 2. 默认回测列表清理

- 前端 [pages/backtest.js](../src/assets/js/pages/backtest.js) 删除列表下方“演示数据 · 合成”卡片及 `demoRow/demoReport/getBacktest` 回退；旧 `bt_1~bt_5` 直达报告/代码/可信度页会明确显示“示例已移除”，不再伪装真实结果。
- 旧任务连同产物移到 Git 忽略目录：`.cache/backtests-archive/2026-11-03T22-21-11/`，清单：
  `.cache/backtests-archive/2026-11-03T22-21-11/manifest.json`；可恢复，不清理凭证/会话/草案或历史验收证据。
- 归档的旧 ID：`_demo`、`bt_040b6c638c91`、`bt_06cf13f836ff`、`bt_0802503ef12e`、`bt_1de3d5da1b97`、`bt_3798db731eaa`、`bt_3e91f05e61c1`、`bt_3f29e5c18137`、`bt_54aab7177478`、`bt_5651161728eb`、`bt_a6d517b605f3`、`bt_aa256e7ec5d0`、`bt_b612263c1a29`、`bt_c929b16c2c2b`、`bt_cdc1849c40fd`、`bt_cf1338216f43`、`bt_d9d4c6373388`。
- `index.json` 已过滤不存在的归档任务；运行中的 8765/64518 服务通过磁盘扫描返回 5 条，无旧记录回弹。没有设置新任务数量上限，也没有用前端 `slice(0,5)` 掩盖数据。

## 3. 五个真实历史示例

一次性准备命令（不会在启动/刷新时自动执行）：

```bash
python -m scripts.prepare_backtest_examples
```

旧样本中虽有可用的 600519 成功任务，但没有本轮统一的沪深300指数快照；为保持 5 个示例同区间、同规则、同基准且不改写旧结果，旧任务归档，5 个示例均由既有真实取数与确定性引擎重新计算。脚本按固定 `clientRequestId` 复用示例；重复执行不会重复建任务，也不会把 5 个示例当旧测试归档。旧测试首次归档、摘要写入 `manifest.json`；若数据源失败会如实失败，不使用 Mock/随机数补成功。

| jobId | 标的 | 区间 | 规则 | 总收益 | 最大回撤 | 交易 | 数据 | 指数基准 |
|---|---|---|---|---|---|---|---|---|
| `bt_5a088eff6085` | 贵州茅台 `600519` | 2022-07-01 ~ 2023-12-29 | MA5/20 | -7.00% | 18.47% | 11 | 腾讯前复权日线，633 条（区间内 367） | 沪深300 `csi300` |
| `bt_f24458522f04` | 五粮液 `000858` | 同上 | MA5/20 | -19.10% | 37.38% | 10 | 同上 | 沪深300 |
| `bt_c2589b8231cb` | 中国平安 `601318` | 同上 | MA5/20 | -8.37% | 28.61% | 10 | 同上 | 沪深300 |
| `bt_7f4cd501d071` | 招商银行 `600036` | 同上 | MA5/20 | +5.08% | 27.39% | 10 | 同上 | 沪深300 |
| `bt_074398e5c4e6` | 宁德时代 `300750` | 同上 | MA5/20 | -29.16% | 29.16% | 11 | 同上 | 沪深300 |

- 五份报告、净值曲线、成交明细、运行日志和 Notebook 均通过本机 API 逐项读取成功；浏览器逐页打开 5 个报告，`#btEquityChart` 均可见，均含“指数（沪深300）/策略相对指数/成交明细”，0 页面错误；报告含策略/同标的买入持有/沪深300 三曲线。
- 结果 hash 分别见各任务 `result.json`；指数快照 hash 相同（同一冻结区间），未改写旧任务或结果。
- 这 5 个是产品真实示例，不是推荐股票；区间和计算均冻结在任务目录。
- 新建第 6 个任务不受影响：`Store.list` 扫描全部任务目录，前端没有隐藏新任务的逻辑。

## 4. 视觉与对齐

- 桌面列表：表头与单元格同列，名称/代码一行、规则第二行；收益/回撤/交易数字右对齐并使用 tabular-nums；状态、日期、操作垂直居中；操作链接右对齐。
- 390px：表格切换为任务卡片，状态/报告/代码在首行可见，标的与区间、三项指标、创建时间分层显示；无横向溢出、无操作被遮。
- 截图（本地忽略目录）：
  - `.cache/visual-check/backtest-list-1440.png`
  - `.cache/visual-check/backtest-list-1280.png`
  - `.cache/visual-check/backtest-list-390-v2.png`
  - `.cache/visual-check/picker-loaded-1440.png`
  - `.cache/visual-check/picker-loaded-390.png`
  - `.cache/visual-check/report-bt_*.png`（5 个真实报告）
  - `.cache/visual-check/report.json`（几何/溢出检查）
- 关键实测：1440/1280 菜单打开前后高度均 250.5px，二级浮层 left 在菜单 right 右侧 9px；390 菜单宽 360、二级内容宽 342，`scrollWidth` 未超过视口。

## 5. 开发自检

| 检查 | 命令/方式 | 结果 |
|---|---|---|
| 能力菜单与助手回归 | `node --test tests/test_agent_picker.js tests/test_agent_chat.js` | 66 项通过 |
| Node 全量 | `node --test tests/test_*.js` | **102 pass, 0 fail** |
| 回测任务回归 | `python3 -m unittest tests.test_backtest_jobs -q` | 26 项通过 |
| 浏览器 gate（回测+布局） | `TA_PLAYWRIGHT_MODULE=…/playwright TA_TEST_PYTHON=python3 node tests/check_agent_market_browser.cjs --backtest-only` | 2 组回测流程 + 12 组布局通过；`errors=[]`、`externalRequests=[]`、`paidModelCalls=0` |
| 真实列表示例 | 本机 8765/64518 `/api/backtest/jobs?limit=50` | 两端口均返回恰好 5 条 `succeeded`，均带 `csi300` |
| 样例脚本幂等 | 再次执行 `python -m scripts.prepare_backtest_examples` | 归档 none，仍为同 5 个 jobId，无重复 |
| 模板与版本 | `py_compile`、`node --check`、`new Function` | 通过；资源版本已更新为 `20261103.1` |

## 6. 未完成 / 交独立复测

- [ ] 真实浏览器中逐项点击五类菜单，确认每类二级内容、选用/开关、键盘、外点/Esc、390px 返回路径。
- [x] 1440 浏览器逐页打开 5 个真实报告，曲线/指数比较/成交显示且 0 页面错误；Notebook 下载接口 5/5 返回、日志 5/5 返回。
- [ ] 独立复测在 1440/1280/390 下检查本轮截图与真实数据渲染，特别是真实 Lab 打开。
- [ ] 用户实际新建第 6 个任务，确认无需清理/刷新即可显示；确认列表没有前端数量截断。
- [ ] 旧模拟 ID `bt_1~bt_5` 直达各入口都显示“示例已移除”，不出现真实指标或 Notebook。
- [ ] 归档任务恢复演练与产物 hash 抽查（本轮只移动，不删除）。
- [ ] 本轮没有重新跑 Python 全量；共享后端未改，相关 26 项回测测试通过。启动器 F1 仍按既有记录单独跟踪。

## 7. 不涉及

- 未重做全站视觉；仅沿用 Orsight 中性白灰/炭灰与铜橙交互色。
- 未调用付费模型，未新增数据源，未修改凭证/会话/草案，未提交、推送或合并 `main`。
