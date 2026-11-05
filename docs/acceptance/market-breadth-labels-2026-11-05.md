# 市场温度色带文字对齐修复

执行：Codex 直接修复，`dev/chandli`，2026-11-05。未提交、未推送、未合并；保留工作区已有个股页及助手改动。

## 修复

原色带按家数比例渲染，但下方文字使用 `space-between` 固定分布，导致文字与实际区段无关。

- 标签位置取自对应色段的实际浏览器几何中心；`ResizeObserver` 在宽度变化后重算。
- 文字到边缘时限制在色带范围内；相邻区段过窄时换行错开放置，引线仍指向对应色段的中心。
- 零宽区段不显示下方位置标签，上方家数统计仍保留零值。
- 只改市场温度下方标签及对应资源缓存版本，不调整色带比例、行情数据或其他看板布局。

## 验证

浏览器用隔离夹具及受控涨跌家数，不调用模型、不访问外网、不修改用户行情缓存。数据包括截图中的 `4869 / 85 / 624`、`1 / 1 / 9998`、`1 / 1 / 1`、`5000 / 0 / 500`、`0 / 0 / 0`。

命令：

```sh
TA_PLAYWRIGHT_MODULE=/Users/changjunli/.workbuddy/binaries/node/workspace/node_modules/playwright-core TA_CHROMIUM='/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' node tests/check_market_breadth_browser.cjs
node --check src/assets/js/pages/market-live.js
git diff --check
```

- 修复前：浏览器检查失败，1440px 下上涨标签中心为 `272px`，实际色段中心为 `494.0625px`。
- 修复后：五种分布 × 1440 / 390 / 1280px，共 **15 项几何检查通过**，标签正确跟随色段且不重叠、不越界，页面无脚本错误。
- 同一页面连续缩小再放大，覆盖响应式重算。浅色桌面与手机截图已查看。
- 证据：`.cache/market-breadth-browser/geometry.json`、`up-heavy-1440.png`、`up-heavy-390.png`。

未覆盖：真实行情源刷新、全站回归和独立验收；本修复不更改取数与快照逻辑。
