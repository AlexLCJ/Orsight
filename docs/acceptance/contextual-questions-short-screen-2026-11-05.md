# 欢迎页短屏推荐问题修复（2026-11-05）

> 修复对象：独立复测 [contextual-questions-independent-2026-11-04.md](./contextual-questions-independent-2026-11-04.md) 的唯一失败项 F1。保留原独立记录不改。
>
> 基线：`dev/chandli` / `b495e89`。全部改动保留在工作区，未提交、未推送、未合并；未修改用户报告、会话、凭证或回测数据。

## 1. 根因

问题不在推荐生成，也不在欢迎页整体布局，而在 [pages-agent.css](../src/assets/css/pages-agent.css) 的短屏规则叠加：

1. `@media (max-height: 680px)` 把 `.ag-prompt-list .ag-prompt-question` 强制为 `white-space: nowrap; overflow: hidden; text-overflow: ellipsis`，长问题只显示一行并被截断。
2. `@media (max-height: 680px) and (max-width: 760px)` 使用 `.ag-prompt-list small { display: none; }`，把问题正文 `.ag-prompt-question` 和推荐依据 `.ag-prompt-reason` 整类隐藏；这是 390×600 正文不可读的直接原因。
3. `@media (max-height: 620px) and (min-width: 761px)` 也隐藏 `.ag-prompt-list small`，所以 1280×620、1024×468 等桌面短屏同样不可读。
4. 欢迎区短屏仍使用居中/较大间距，三条完整正文容易超出可视区域；旧浏览器断言还要求 1024×468 以上“必须一屏放下”，与实际可读需求冲突。

`b495e89` 的浏览器 gate 当时没有断言问题正文的 `display`、高度和完整文本，所以只检查最后一条 `isVisible` 时没有拦住该缺陷。

## 2. 先红：修复前断言

在 [tests/check_agent_market_browser.cjs](../tests/check_agent_market_browser.cjs) 先加入真实浏览器断言，再跑未修复代码：

```bash
TA_PLAYWRIGHT_MODULE=…/playwright TA_TEST_PYTHON=python3 \
  node tests/check_agent_market_browser.cjs --layout-only
```

结果（`red-layout.log`）：

```text
AssertionError [ERR_ASSERTION]: recommendation question 0 must not be display:none
```

断言检查每条 `.ag-prompt-question`：`display !== none`、高度 > 0、`white-space: normal`、无水平/垂直裁切、显示文本与按钮 `data-example` 完整一致；修复前在短屏视口直接失败。

## 3. 修复

[pages-agent.css](../src/assets/css/pages-agent.css)：

- 移除短屏 `white-space: nowrap / ellipsis`，问题正文所有视口保持自然换行；增加 `overflow-wrap:anywhere; word-break:break-word`。
- 短屏只隐藏推荐依据 `.ag-prompt-reason`，不再隐藏 `.ag-prompt-question`。
- 短屏欢迎区改为 `justify-content:flex-start`，收紧顶部/底部 padding、品牌行间距、标题与问题区间距，减少无意义留白。
- 保留现有三条推荐、换一组、点击填入逻辑，未改推荐算法。
- 320×568 等极短屏允许 `#agFeed` 内部滚动；末条问题可滚到可见区，固定输入框 `ag-compose-dock` 不遮挡。

[browser gate](../tests/check_agent_market_browser.cjs)：

- 删除旧 `width >= 1024 && height >= 468 → lastPrompt 必须一屏内` 的强制断言，改为可读 + 可滚动断言。
- 新断言覆盖 `.ag-prompt-question` 的 display/visibility/height/white-space/scrollWidth/scrollHeight/完整文本；最后一条 `scrollIntoViewIfNeeded` 后必须位于 feed 内、输入框上方。
- 增加 390×600、1440×960 深色模式检查与截图。
- 覆盖 1536×702、1440×960、1440×720、1280×620、1024×468、1100×560、960×640、768×600、844×390、390×844、390×600、320×568。

资源版本：`pages-agent.css` 与 `pages/agent.js` 同步为 `20261105.1`（agent.js 仅为与既有同版本测试保持一致；推荐算法未改）。

## 4. 绿：修复后结果

`--layout-only` 最终结果：**12/12 布局检查通过**，`errors=[]`、`externalRequests=[]`、`paidModelCalls=0`。

指定视口实测：

| 视口 | 三条正文 display | 高度 | 完整文本一致 | 末条在 feed 内 | 末条未被输入框遮挡 |
|---|---|---|---|---|---|
| 320×568 | block ×3 | 35.2px ×3 | 是 | 是 | 是 |
| 390×600 | block ×3 | 35.2px ×3 | 是 | 是 | 是 |
| 390×844 | block ×3 | 35.2px ×3 | 是 | 是 | 是 |
| 844×390 | block ×3 | 52.8 / 35.2 / 35.2px | 是 | 是 | 是 |
| 1024×468 | block ×3 | 52.8 / 35.2 / 35.2px | 是 | 是 | 是 |
| 1280×620 | block ×3 | 52.8 / 35.2 / 35.2px | 是 | 是 | 是 |
| 1440×960 | block ×3 | 17.6px ×3 | 是 | 是 | 是 |

其中“未被遮挡”使用 `lastPrompt.bottom <= dock.top + 1px` 的亚像素容差；几何值见 `summary.json`。深色验证截图：

- `.cache/contextual-questions-short-screen-2026-11-05/shots/layout-dark-390x600.png`
- `.cache/contextual-questions-short-screen-2026-11-05/shots/layout-dark-1440x960.png`

浅色截图（各指定视口）：

- `.cache/contextual-questions-short-screen-2026-11-05/shots/layout-320x568.png`
- `.cache/contextual-questions-short-screen-2026-11-05/shots/layout-390x600.png`
- `.cache/contextual-questions-short-screen-2026-11-05/shots/layout-390x844.png`
- `.cache/contextual-questions-short-screen-2026-11-05/shots/layout-844x390.png`
- `.cache/contextual-questions-short-screen-2026-11-05/shots/layout-1024x468.png`
- `.cache/contextual-questions-short-screen-2026-11-05/shots/layout-1280x620.png`
- `.cache/contextual-questions-short-screen-2026-11-05/shots/layout-1440x960.png`

证据：`.cache/contextual-questions-short-screen-2026-11-05/summary.json`、`green-layout-final.log`、`red-layout.log`。

## 5. 自动化

| 检查 | 命令 | 结果 |
|---|---|---|
| Node 全量 | `node --test tests/test_*.js` | **121 pass, 0 fail** |
| 推荐专项 | `node --test tests/test_agent_suggestions.js` | **5 pass, 0 fail** |
| 针对性浏览器布局 | `TA_PLAYWRIGHT_MODULE=…/playwright TA_TEST_PYTHON=python3 node tests/check_agent_market_browser.cjs --layout-only` | **12/12 布局通过**，0 错误、0 外部请求、0 付费调用 |
| Python | 未重跑 | 本轮仅 CSS/浏览器断言/文档，未改 Python；功能为前端生成 |

浏览器使用隔离 fixture 端口，不改用户数据，不调用模型/专家团/回测，不停止或修改 8765/8766。本轮实际检查时本机 8765 未运行，因此未另做真实 8765 页面复核；独立测试会话需在真实页面复测。

## 6. 文档

- [PRD V1.27](../PRD.md)：短屏问题正文/滚动/输入框边界与浏览器视口覆盖；原 V1.26 推荐算法范围不变。
- 原独立失败记录 [contextual-questions-independent-2026-11-04.md](./contextual-questions-independent-2026-11-04.md) 保留，不改写其 F1 结论。

## 7. 未验证 / 交独立复测

- [ ] 真实 8765/8766 页面在 390×600 及独立报告截图中复测：三条正文完整可读、末条滚动后不被输入框遮挡。
- [ ] 真实用户本地自选/会话触发的推荐问题长文本（本 fixture 使用静态推荐问题，覆盖通用三条）。
- [ ] 触屏滚动与物理手势、多浏览器兼容；本轮只做 Chromium 桌面/移动 viewport。
- [ ] 深色只在 390×600、1440×960 截图验证，其他短屏未逐一截图。
- [ ] 未重跑 Python 全量、未调用模型/专家团/回测。
