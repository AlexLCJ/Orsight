# 个股详情行情工作台改造 · 2026-11-05

> 分支：`dev/chandli`（工作区，未提交未推送）。本记录由开发会话填写；独立验收另由固定验收会话执行，本记录不代替独立验收。
> 范围：`/stock/:code` 真实个股详情页。行情看板、首页、全站横向导航、自选清单、选股、Agent、策略/回测均未改动。
> 状态：开发自检完成，浏览器门禁 85/85、后端 30/30、全量 Python 294/294、全量 JS 121/121 通过。

## 一、任务范围与计划（开发前记录）

### 本次做

1. 把 `market-live.js` 里覆盖 `market.js` 的真实个股页（`P.stock`）迁出为独立页面模块，新增个股专属 Canvas 图表模块与样式；`charts.js` 的看板图表不动，避免影响总看板。
2. 顶栏：名称/代码、最新价、涨跌额/幅、行情状态与报价/抓取时间；开高低收、成交量/额、换手、振幅、市值、PE 紧凑摘要；保留加入自选与返回入口。
3. 主图：K 线/分时 + MA、成交量副图、可开关 MACD 副图；三窗共享时间窗口与十字光标；右侧价格刻度、底部时间轴、最新价线；光标联动数据条（开高低收、量、MA/MACD 值）。MA/MACD 参数可调并有有效性检查。
4. 交互：Canvas 单画布 + rAF 合并更新；连续拖动、滚轮/触控板缩放（指针日期为锚）、双指缩放、回到最新、重置；拖动不选中文字、不丢指针；指标预计算。
5. 周期：保留真实日/周/月/分钟；分钟频率按来源真实能力标注（1/5/15/30/60 分钟），分时另走真实分时接口；失败即提示，不退化为模拟行情。
6. 右侧五档盘口：真实单只报价源可稳定接入，展示并标注时间/状态；不可用时显示简洁“未接入”提示，不编造。资金/事件/新闻不填随机数。
7. 个股页内部可选“自选速览”左侧栏，可收起；窄屏默认隐藏，图表优先。
8. 来源/复权/成交量单位语义保留；顶部最新报价与悬停历史 K 线数据分开显示。
9. 新增测试、浏览器自检截图与证据；PRD 仅增量记录个股页能力。

### 不做

- 不改行情看板/首页/全站横向导航/自选清单/选股/Agent/策略与回测；不实施策略编辑器。
- 不登录或继续联网拆解竞品；不引入外网 CDN 依赖；不引入策略/回测/登录相关架构。
- 不调用付费模型；不清理用户缓存/会话/回测；不结束用户正在运行的服务；不提交、不推送、不合并 main。
- 本次未做：逐笔成交、资金流、事件、新闻、财务/公告区（无真实接入来源，保持未接入提示）；无画线工具；无键盘操作快捷键；不覆盖交易所节假日日历。

### 数据与接口契约（前后端约定，已实现）

新增/扩展（真实公开行情源，失败返回 503/400，不生成数据）：

| 接口 | 说明 |
| --- | --- |
| `GET /api/market/intraday?code=600519` | 真实分时价格 + 真实均价（累计额/累计量成交额加权，京市无累计额时 `avg=null` 且 `hasAverage:false`）+ 分钟成交量。`{code,date,prevClose,source,retrievedAt,adjustment:"实时分时成交价（不复权）",volumeUnit:"手",frequency:"分时",hasAverage,bars:[{t,d,p,avg,v}]}`。 |
| `GET /api/market/kline?code=&period=minute&freq=1\|5\|15\|30\|60` | 分钟 K 线，原有 bars 结构并增加 `frequency:"N分钟"`；`period=day/week/month` 结构不变；缺省 `freq=1` 保持旧调用兼容。 |
| `GET /api/market/quote?code=` | 单只真实报价：`price,change,pct,open,high,low,prev,volumeHands,amount,turnover,amplitude,pe,pb,mktcap,quoteStatus,quoteTime,source,retrievedAt`；`orderBook{bids[0..4]=买一..买五, asks[0..4]=卖一..卖五, time}`；五档源失败返回 `orderBook:null + orderBookNote`（不编造）。 |
| 环境变量 `TA_MARKET_CACHE_DIR` | 仅覆盖行情快照磁盘缓存目录，便于隔离 `.cache`；缺省行为不变。 |

前端字段口径：价格单位元；`volumeHands`/K 线 `v` 单位手；`amount`/`mktcap` 单位元；`turnover`/`amplitude`/`pct` 为百分数；`adjustment` 原样展示；分时/实时价标注“实时/不复权”，历史 K 线按来源复权口径展示，两类数值不互相覆盖。

### 新增资源

- `src/assets/js/stock-chart.js`（新，约 1,420 行）：个股专属多窗 Canvas 行情图 + 主图/副图指标预计算（无外部依赖，无 CDN）。
- `src/assets/js/pages/stock-detail.js`（新，约 1,120 行）：真实个股详情页（指标选择、更多口径、周期/盘口/失败态）。
- `src/assets/css/pages-stock-detail.css`（新，约 594 行）：个股详情样式。
- `backend/data/market_detail.py`（新，约 475 行）：分时/分钟频率/单只报价+五档+12 个扩展口径真实源适配。
- `tests/check_stock_detail_browser.cjs`（新，1,561 行）：个股页 Playwright 开发自检。
- 扩展：`backend/server.py`（+115/−12）、`tests/test_market_server.py`（+465，30 用例）、`tests/market_browser_fixture.py`（+245/−3，纯追加确定性行情 mock）、`src/assets/js/pages/market-live.js`（移除旧 `P.stock`，保留看板；kline 适配器透传 `freq`；导出 `error/timeLabel`）、`src/index.html`（新增 1 个 CSS + 2 个 JS 引用）、`docs/PRD.md`（V1.28 增量记录个股页能力）。

打开方式：`python main.py --web-only --port 8899` 后访问 `http://127.0.0.1:8899/#/stock/600519`；从行情看板表格/自选行点击任一股票同样进入。开发自检使用隔离端口与隔离行情缓存，不占用/停止用户已运行服务。

## 二、实施记录

### 前端结构

- 个股页：`pages/stock-detail.js` 定义 `TA.pages.stock`，由 `app.js` 在加载时注册到 `/stock/:code`（新增脚本位于 `market-live.js` 之后、`app.js` 之前，保证路由捕获新实现）。旧简化页从 `market-live.js` 整体移除。
- 图表：`TA.StockChart` 单 Canvas 多窗绘制，视图模型为 `{count 可见根数（浮点）, right 右边界}`；主图/成交量/MACD 共用同一 `view` 与十字光标索引。数据或指标参数变化时一次性预计算 MA/VOL MA/MACD；拖动、缩放、悬停只排 requestAnimationFrame 合并重绘，不重建 DOM、不重算全量指标、不发网络请求。
- 缩放：滚轮连续因子，以指针处连续索引为锚；方向与常见行情软件/触控板一致：**向上滚或双指外扩（deltaY<0）放大，向下滚（deltaY>0）缩小**；按钮以中心为锚；缩放动画用 rAF 逐帧逼近目标值。
- 触控板横滑：横向 `deltaX` 占主导时**平移时间轴**（不改变可见根数），方向与页面横向滚动一致（左滑看更早、右滑看更晚）；Shift+滚轮同样横向平移；横向与纵向滚轮按主导轴区分，互不误触。触屏：`touch-action: pan-y`，单指横拖平移、纵向滑动交给页面滚动，双指捏合缩放。拖动使用 Pointer Events + pointer capture + `preventDefault`，Canvas `user-select:none`，拖动后 `window.getSelection()` 为空。
- 十字光标：跨三窗竖线、悬停窗横线、右侧值标签、底部时间标签、MA/MACD 交点圆点；DOM 数据条同步显示悬停 K 线的开高低收、涨跌幅、成交量、MA/VOL/MACD 值；无悬停时显示“最新”一根。顶部最新报价与悬停历史值分开节点，悬停不覆盖顶部报价。
- 周期：分时 / 1分 / 5分 / 15分 / 30分 / 60分 / 日K / 周K / 月K；分钟频率严格校验来源返回的 `frequency`，不匹配即报错（不把 1 分钟冒充 5 分钟）；`period=day` 等旧接口结构保持兼容。
- 失败态：K 线/分时请求失败显示 `.sd-chart-error` + 错误原因 + 重试按钮，不用模拟数据；“分时”在真实接口不可用时显示错误而不是自动降级。
- 五档盘口：真实报价返回有效 `orderBook` 时展示 卖五→卖一、买一→买五，并显示盘口时间/来源/状态；停牌/涨停无卖单/来源不提供时**整块收起盘口区域，不渲染“未接入”占位提示**，图表自动占满宽度（实测 952→1174px）；逐笔、资金、事件、新闻不填数。
- 辅助栏：个股页内部“自选速览”复用已有自选清单 + 真实快照股票；默认收起、可展开；≤1280 隐藏，≤1200 隐藏盘口，图表优先。
- 主题：颜色读取 CSS 变量（红涨绿跌、品牌铜色、中性灰阶），`data-theme` 变化时重绘 Canvas；不改全局主题机制。

### 指标选择与更多真实口径（第二轮补充，用户反馈）

- 主图指标：紧凑弹层选择 MA（默认）/EMA/BOLL/BBI/SMA；MA、EMA 复用三周期输入，BOLL 可调周期/倍数，SMA 可调周期/权重，BBI 使用固定 3/6/12/24；参数校验（整数范围、MA 互不相同、BOLL/SMA 边界）不合法时标红并在工具条提示，不应用脏参数。
- 副图指标：弹层多选，最多 3 个，支持 MACD（默认）/KDJ/RSI/BIAS/CCI/WR/OBV/ROC；全部基于真实 OHLCV 在前端一次性预计算，不请求新数据；副图增加时图表高度自适应（`.sd-panes-2/3`），每个副图有独立右侧刻度、零轴、柱/线绘制，十字光标在图例中联动显示指标值；MACD 参数仍可编辑，其他指标使用标准参数并在图例标题标注。
- 分时模式禁用主图/副图指标选择并隐藏图例；切回 K 线恢复。
- 更多口径：顶栏“更多口径（N/12）”可展开真实报价字段：均价、量比、涨停价、跌停价、总股本、流通股、每股净资产、PE(动/静/TTM)、PB、ROE；页内注明来源未提供的口径（市销率、股息/股息率、实际换手、自由流通股/市值、EPS），不推算、不伪造；PE 标题按来源口径分别显示，顶部摘要的 PE 在实时报价与快照回退时分别标注“市盈率(动)”/“市盈率TTM”。
- 未提供 AVP/SAR：AVP 需要逐 bar 成交额（当前 K 线来源不返回逐日成交额），SAR 本轮未实现；不提供假按钮。

### 数据源口径确认（回应用户图四）

- 图四的“5 分钟频率不符/五档未接入”先核对运行中的服务：用户当前 64518 端口的后端进程仍是旧版本（实测 `/api/market/quote` 返回 `{"message":"接口不存在"}`，`period=minute&freq=5` 被旧路由忽略返回 1 分钟口径），而新代码在隔离端口 8899 返回正常。**重启服务（如重新执行 `python main.py --web-only`）后即可获得新接口**；不是行情源缺少 5 分钟或五档。
- 五档：新后端用东财报价 + 腾讯五档；涨停/停牌/无有效挂单的股票会返回 `orderBook:null + 明示 note`（真实源没有有效盘口），此时页面显示“五档盘口未接入真实源”提示，不编造。福石控股截图中的提示对应真实盘口缺失，不是前端伪造。
- 东财 `push2 stock/get` 实测可用口径（已接入）：均价 f71、量比 f50、涨停 f51、跌停 f52、成交量 f47、成交额 f48、外盘 f49、昨收 f60、总股本 f84（股）、流通股 f85（股）、每股净资产 f92、PE 动 f162、PE 静 f163、PE TTM f164、PB f167、换手 f168、总市值 f116、流通市值 f117、ROE f173。PE 三口径已用腾讯 qt 同一时刻数值交叉核对。
- 该接口不返回、页面明确标注“来源未提供”的口径：市销率(PS)、股息/股息率、实际换手率、自由流通股/自由流通市值、每股收益(EPS)。需要额外基本面/分红接口，本轮不扩建数据平台、不推算。

**分钟频率数据源复核（2026-11-05，用户截图追问）**：腾讯与东方财富都真实提供 5/15/30/60 分钟数据，实测如下（600519）：

| 来源 | 频率 | 实测结果 |
| --- | --- | --- |
| 腾讯 `mkline` | m1/m5/m15/m30/m60 | 均返回 320 根，最后 2026-11-05 15:00；首根分别为 11-04 13:42 / 10-28 10:55 / 10-09 09:45 / 09-03 10:00 / 07-09 10:30 |
| 东财 `kline/get` | klt 5/15/30/60 | 分别 1536/512/256/128 根，最后 2026-11-05 15:00，收盘价与腾讯一致（1452.00） |
| 新后端（隔离 8899，工作区代码） | freq=1/5/15/30/60 | `frequency` 分别为 1/5/15/30/60 分钟，各 320 根，来源腾讯 |
| 用户运行中的旧后端（64518） | freq=5/15/30/60 | 路由忽略 `freq`，四次请求首根均 2026-11-04 13:42（1 分钟数据）、无 frequency 字段 |

因此页面提示不是“腾讯/东财没有数据源”，而是**运行中的后端进程仍是旧版本**：重启服务即可获得真实 5/15/30/60 分钟数据。前端同时把该错误文案改为“本地服务返回的是 1 分钟口径……如果本地服务仍在运行旧版本，请重启服务后重试”，避免误判为数据源缺失。真实新后端下 5/15/30/60 分钟页面均正常（截图 `real-m5-source-1440.png`、`real-m60-1440.png`）。

### 后端结构

- `backend/data/market_detail.py`：自包含真实源适配（分时腾讯 `minute/query` 累计量/累计额→分钟量+真实均价；分钟 K 线腾讯 `mkline` 1/5/15/30/60 + 东财 `klt` 兜底；单只报价东财 `push2 stock/get` + 五档腾讯 `qt.gtimg.cn` GBK）；失败统一抛 `DataUnavailable`，不返回模拟值。实测东财 `stock/get` 不返回五档，故五档固定用腾讯源；五档与东财价格交叉校验不一致时丢弃盘口。
- `backend/server.py`：`Cache.get_kline(code,period,freq=None)`（分钟 TTL 60s）、`get_intraday`（60s）、`get_quote`（15s）；`/api/market/kline` 读取 `freq`；新增 `/api/market/intraday`、`/api/market/quote`；ValueError→400、DataUnavailable→503；`TA_MARKET_CACHE_DIR` 仅覆盖 `market_snapshot.json` 缓存目录。
- 既有看板数据链路、字段、`charts.js` 图表未改；`market-live.js` 仍负责快照、看板/自选/分布页面与自动刷新。

## 三、开发自检证据（2026-11-05）

### 自检后修正 1：触控板/滚轮缩放方向（用户反馈）

- 用户反馈触控板缩放方向反了。核对确认原实现为“向下滚（deltaY>0）放大”，与常见行情软件/地图及 macOS 触控板双指逻辑相反。
- 已修正为：**向上滚、双指外扩（deltaY<0）放大（可见根数减少）；向下滚（deltaY>0）缩小**；双指捏合（pointer 手势）方向原本正确，无需改动。
- 已在 Playwright 门禁中加入放大/缩小双向断言（日 K：向上滚 120→56、向下滚回到 120；指针处 K 线索引 103→103 不漂移）。

### 自检后修正 2：触控板双指左右滑动无法平移时间轴（用户反馈）

- 用户反馈触控板双指左右滑动没有在时间轴上滑动。核对确认原实现只读取 `deltaY`，完全忽略横向 `deltaX`，所以横向手势无响应。
- 已补充：横向 `deltaX` 占主导时平移时间轴（不改变缩放根数），与页面横向滚动同方向；左滑查看更早历史、右滑查看更晚；Shift+滚轮作为鼠标横向平移兜底；纵向滚轮仍只负责缩放。
- Playwright 门禁新增断言：日 K 先横向右滑 3 档（deltaX>0）到更晚区间、再左滑 3 档（deltaX<0）回到更早区间，两次 `#sdViewInfo` 可见根数均保持 120（不被误判为缩放）；修正后全量门禁通过（64 项）。

### 环境与命令

- 分支 `dev/chandli`，HEAD `b495e89`（未新增提交）；工作区含其他会话未提交改动，本次未 reset/覆盖。
- 定向后端：`python3 -m unittest tests.test_market_server -v` → **Ran 30 tests, OK (0.55s)**。
- 全量 Python：`python3 -m unittest discover -s tests -t tests` → **Ran 294 tests, OK (66.6s)**。
- 全量 JS：`node --test tests/test_*.js` → **tests 121 / pass 121 / fail 0**。
- 浏览器门禁：`TA_PLAYWRIGHT_MODULE=/Users/changjunli/.workbuddy/binaries/node/workspace/node_modules/playwright-core node tests/check_stock_detail_browser.cjs` → **85/85 pass，exit 0**，`consoleErrors=[]`、`pageErrors=[]`、外部请求 0（Lead 在指标选择/更多口径实现后复跑，run-2026-11-05T10-04-22；此前触控板修正 run-2026-11-05T09-36-40 为 64/64）。
- 真实数据人工核对：隔离服务 `TA_MARKET_CACHE_DIR=.cache/stock-detail-dev python3 -m backend.server --port 8899 --agent-port 8898`（自起自停；用户 64518 服务未动，健康检查仍 200）。使用真实公开行情源，不登录竞品、不拆解竞品。

### 浏览器门禁覆盖（85 项，全 pass）

入口与 DOM 契约；触控板横向平移（deltaX 左滑看更早、右滑看更晚且根数不变）；9 个周期（分时、1/5/15/30/60 分、日/周/月）的接口 URL+freq、200、`.active`、`#sdViewInfo` 区间与根数、canvas>0、无错误；分时模式主图/副图指标选择禁用、指标图例隐藏、均价显示；十字光标三位置日期与 OHLC 变化、OHLC 与夹具逐根一致、主图指标/副图指标/成交量图例与 Node 独立全量预计算一致、canvas 像素变化；拖动区间前移 + 0 `/api` 请求 + 无文字选中；滚轮缩放方向双向断言（向上滚 120→56 为放大、向下滚回到 120 为缩小）、指针日期 0 根漂移、按钮缩放生效；回到最新/重置；主图/副图参数生效与非法输入 `aria-invalid`+提示；副图指标增删；503 错误态+重试成功；深浅色；1440x900/1280x800/390x844 无横向溢出、控件不重叠、图表尺寸>0；390 自选速览默认隐藏、移动端 tap 周期 + CDP touch 拖动；看板回归（1440/1280 七选择器几何差异 **max Δ=0.000px**，指数卡 4→4、列表行 3→3）；看板股票行点击进入 `#/stock/600519`；旧页 before 对照截图。第二轮新增 22 项 + 盘口收起 1 项（共 85 项）：主图 5 指标切换与 MA/BOLL 图例逐值对齐 Node 预计算、主图参数校验、副图 8 指标可用/最多 3 个/第 4 个拦截、KDJ/RSI 图例与 Node 预计算一致、副图 pane 十字光标联动、移除/恢复 MACD 参数区显隐、更多口径 12 字段展开收起与夹具一致、指标交互期间 0 `/api` 请求 0 pageerror。

### 性能观察（headless Chromium，如实记录，不宣称 60fps）

- 1.5s 级连续拖动（45 pointermove，实测 2,265ms）：rAF 帧 136，间隔 avg 16.67ms / p95 16.8ms / max 16.8ms；期间 `/api` 请求 **0**；`#sdTerminal` childList 变更 286（悬停/视图文字更新，非图表重建）；0 page error。
- 90 次滚轮（实测 3,215ms）：rAF 帧 193，avg 16.67ms / p95 16.8ms / max 16.8ms；交互期间 `/api` 请求 **0**（期间恰逢 30s 报价轮询 1 次，已单独计数）；childList 变更 231；0 page error。
- 说明：headless Chromium 的 rAF 被显示刷新（约 60Hz）限幅，16.67ms 说明没有掉帧到 20ms+ 或长任务，不据此宣称“60fps 渲染能力”；未观测到 long task。
- 移动端补充（Lead 用 CDP touch 实测，390x844）：图内纵向滑动使页面滚动（scrollTop 300→322，未被图表拦截）；单指横向滑动平移历史且无文字选中；双指捏合可见根数 120→46。

### 真实数据核对（隔离 8899 端口，真实公开源）

- 600519：最新价 1,452.00，+5.56（+0.38%），状态“已收盘”，报价时间 16:11:41，抓取 17:17:46；今开 1,446.70 / 最高 1,466.00 / 最低 1,430.00 / 昨收 1,446.44；成交量 4.67 万手、成交额 67.53 亿、换手 0.37%、振幅 2.49%、总市值 18,151.18 亿、PE 21.12。
- 五档：真实 10 行（卖五 1,452.66 … 买一 1,451.50），盘口时间 16:14:41，来源“东方财富公开网页行情；五档：腾讯财经公开网页行情”，状态“已收盘”；不编造逐笔/资金/事件。
- 日 K：来源腾讯、复权“不复权”、成交量单位“手”、来源时间 2026-11-05 17:17、可见 120/320 根；悬停 2026-08-20 收 1,291.50、MA5 1,306.49、MA10 1,323.53、MA20 1,323.90、DIF+8.7436/DEA+16.2968/MACD−15.1064。
- 分时：真实 242 点（09:30—15:00），来源腾讯、复权“实时分时成交价（不复权）”、单位手；均价线来自真实累计额/量。
- 5 分钟：来源腾讯、frequency“5分钟”、320 根（可见 120 根）。
- 390 手机真实数据：价格 1,452.00、已收盘、canvas 360×380、无横向溢出、盘口按断点隐藏。
- 以上真实截图：`docs/assets/acceptance/stock-detail-2026-11-05/real-day-1440.png`、`real-trend-1440.png`、`real-m5-1440.png`、`real-day-hover-pan-1440.png`、`real-day-390.png`；隔离缓存/日志在 `.cache/stock-detail-dev/`（git 忽略）。

### 截图与报告

证据目录 `docs/assets/acceptance/stock-detail-2026-11-05/`（精选，可直接查看）：

- 改造前：`stock-before-1440.png`（旧个股页）、`dashboard-before-1440x900.png`、`dashboard-before-1280x800.png`。
- 改造后（受控夹具数据，非真实行情）：`desktop-light-1440x900.png`、`desktop-dark-1440x900.png`、`desktop-crosshair.png`、`desktop-after-drag.png`、`zoom-before.png` / `zoom-after.png`、`desktop-main-boll.png`（主图 BOLL）、`desktop-3-subs.png`（3 个副图）、`desktop-more-metrics.png`（更多口径）、`mobile-indicators.png`（移动端指标菜单）、`orderbook.png`、`error-state.png`、`retry-success.png`、`layout-1440x900.png` / `layout-1280x800.png` / `layout-390x844.png`、`mobile-390x844.png`、`before-old-stock-page-1440x900.png`。
- 改造后（真实行情）：`real-day-1440.png`、`real-trend-1440.png`、`real-m5-1440.png`、`real-m5-source-1440.png`（5 分钟来源标注）、`real-m60-1440.png`（60 分钟）、`real-day-hover-pan-1440.png`、`real-day-390.png`、`real-extra-metrics-1440.png`（更多口径展开）、`real-three-sub-1440.png`（3 个副图）、`real-sub-hover-1440.png`（副图光标联动）。
- 看板回归：`dashboard-after-*.png` 与 before 对照；完整几何/报告 JSON 见 `docs/assets/acceptance/stock-detail-2026-11-05/report.json`、`performance.json`（Lead 指标选择/更多口径实现后复跑 `run-2026-11-05T10-04-22`；`run-2026-11-05T09-36-40` 为触控板修正后的 64/64），改造前基线 `.cache/stock-detail-browser/baseline/`。

## 四、已验证范围 / 未完成项

### 已验证（本轮开发自检）

- 真实入口 `/stock/:code`（直接访问、看板表格行进入），真实快照 + 真实报价/分时/K 线链路与失败边界。
- 周期切换 9 种；分钟频率按来源真实频率显示并校验；旧 `period=day/week/month/minute` 调用兼容。
- 十字光标三窗联动、右侧刻度/底部时间轴/最新价线、工具条 MA/MACD 参数及校验、MACD 开关。
- 拖动、滚轮锚点缩放、按钮缩放、回到最新/重置、触屏横拖/双指缩放/页面纵向滚动。
- 请求失败错误态 + 重试；旧快照/接口失败提示；不展示模拟五档/资金/事件/新闻。
- 真实五档展示与时间/来源/状态；无有效真实盘口时整块收起、无占位文案且图表占满宽度；真实分时均价；京市分时无均价时不伪造（`avg=null` 明确处理）。
- 1440/1280/390 布局、无横向溢出、控件不遮挡；浅/深色；自选速览可收起与断点隐藏。
- 看板布局与入口回归（几何 Δ=0；表格行点击进入个股页）。
- 既有测试回归（Python 294、JS 121）与新增后端 30 用例。

### 未完成 / 边界

- **独立验收未执行**：按用户要求由固定验收会话另行安排；本记录仅开发自检证据，不宣称通过独立验收。
- 真实行情源为公开网页接口，非正式数据契约：长期稳定性、限频、字段变更需持续观察；京市分时无均价、五档在腾讯源失败时回退为 `orderBook:null` 提示。
- 交易所节假日日历未接入：行情阶段（交易中/午间休市/已收盘等）按北京时间 + 周末判断，盘前/节假日可能显示“未开盘/交易中”而非准确节假日状态；页面标注了该口径。
- 逐笔成交、资金流、事件、新闻、财务/公告区未接入，保持未接入提示；画线工具、键盘快捷键、指标参数跨浏览器刷新持久化未实现（参数在页面内记忆，切股保留，刷新后恢复默认）。
- 主图未提供 AVP/SAR；副图除 MACD 外使用标准参数（不提供逐指标参数编辑）；指标选择状态在页面模块内记忆，未写入用户配置。
- 分时仅展示来源返回的最近一个交易日，不提供多日分时；周/月直接使用来源周期数据（未做本地聚合）。
- 性能数据是本地 headless Chromium 观测，未在真机/低端设备复测；不宣称 60fps。

## 五、真实数据与受控数据说明（分开）

| 类型 | 来源 | 用途 / 证据 |
| --- | --- | --- |
| 真实公开行情 | 腾讯财经、东方财富公开网页接口（经本机后端 8899 隔离端口 + 隔离缓存读取） | 真实数据人工核对；`real-*.png` 截图；示例 600519 价格/五档/分时/分钟线；抓取时间 2026-11-05 17:17–17:18（北京时间）。不代表来源长期可用。 |
| 受控测试数据 | `tests/market_browser_fixture.py` 内置确定性数据（160 根工作日日线、周/月聚合、5 日分钟线、241 点分时、固定 quote+五档） | 浏览器门禁 63 项与绝大多数截图；页面显示来源“Local browser fixture（确定性离线数据）”。仅用于验证交互/布局/计算，不是真实行情，不能当作市场结论。 |
| 用户既有数据 | 用户 `.cache/`、会话、回测、自选（浏览器 localStorage） | 未清理、未覆盖；本次真实核对使用独立 `TA_MARKET_CACHE_DIR=.cache/stock-detail-dev`，用户 64518 服务未重启/未停止。 |

## 六、新增资源与接入说明

- 新前端资源：`src/assets/js/stock-chart.js`、`src/assets/js/pages/stock-detail.js`、`src/assets/css/pages-stock-detail.css`；`src/index.html` 仅新增 3 行资源引用（带 `?v=20261105.1`），未改其他引用。
- 后端：`backend/data/market_detail.py`；`backend/server.py` 新路由与 Cache 方法；`TA_MARKET_CACHE_DIR` 可隔离行情快照。
- 测试：`tests/check_stock_detail_browser.cjs`（新）、`tests/market_browser_fixture.py`（追加）、`tests/test_market_server.py`（追加）。
- 本地开发/自检方式见第三节命令；浏览器门禁支持 `--dashboard-only`、`--skip-perf`。
