# 普通对话取数与输入区选择体验独立复测（2026-11-04）

- 执行：固定独立测试会话 `session-6d573c95-4122-4600-be0a-912eef921f04`
- 基线：`dev/chandli` / `dfbe93d7f244b01538b468e8999c114046c053e0`；开发改动未提交，保留既有启动器、5 个真实回测示例、专家团总览等。本轮只新增本记录与隔离测试产物，**未修改业务代码**。
- 已读：`AGENTS.md`、`docs/acceptance/chat-composer-evidence-2026-11-04.md`、`backend/assistant/evidence.py`、`backend/server.py`、`backend/data/cn_research.py`、`src/assets/js/core/agent-picker.js`、`src/assets/js/pages/agent.js`、相关测试。
- 结论：**通过**。未发现明确功能缺陷；真实取数、真实模型普通问答、桌面/手机选择器、草稿、历史、失败/无数据/禁用区分、资源版本均符合预期。以下“真实”和“模拟”范围分开记录。

## 1. 自动化结果（独立执行）

| 检查 | 命令 | 结果 |
|---|---|---|
| Node 全量（开发声称 107） | `node --test tests/test_*.js` | **107 pass，0 fail**（985ms） |
| Node 定向选择器/对话/传输 | `node --test tests/test_agent_picker.js tests/test_agent_chat.js tests/test_agent_transport.js` | **74 pass，0 fail** |
| Python 取数/流式/功能定向 | `python3 -m unittest tests.test_chat_evidence tests.test_cn_research tests.test_agent_stream tests.test_agent_features -v` | **31 tests OK**（15.856s） |
| NDJSON 顺序专项 | `python3 -m unittest tests.test_agent_stream -v` | **4 tests OK**（3.604s），含“取数前先发 start/status”“正文 delta 早于完成”“部分正文后失败仍是错误” |

**未独立重跑** Python 全量 270（开发自测值）和浏览器全量 gate；本轮按用户要求只做定向复测。开发方最终浏览器 gate 33 流程 + 12 布局通过为用户/Codex 提供的信息，不作为我的独立执行结果。

## 2. 真实联网取数（独立，未调用模型）

问题：`帮我研究宁德时代最近的财报和公告，列出主要风险`

- `chat_evidence.collect` 直接调用真实 `backend.data.cn_research`，耗时 **0.6 秒**；3 个资料块，2 个来源：
  - 公司与财务：报告期 **2026-09-30**，公告日 **2026-10-21**，营收 4,421.37 亿元、归母净利 645.30 亿元等；来源“东方财富 · 公司与财务”。
  - 现金流：2026Q3/2026Q2/2026Q1/2025 年报等；来源同上。
  - 公告与资讯：窗口 2026-10-21~2026-11-04，返回 **13 条**（含 11-03 公告及链接）；来源“东方财富 · 公告与资讯”。
- 工具状态：`company-facts=ok`、`search-documents=ok`；无模型调用。
- 独立产物：`evidence/live-evidence.json`、`evidence/live-evidence-summary.json`。

## 3. 一次真实模型普通问答（唯一一次）

- 隔离 harness 复用本机**已保存默认模型**（复制配置到隔离目录，测试结束删除，未回显密钥），真实 Node 助手 + Python 后端，隔离会话/草案/回测路径和静态行情快照；不使用 Lab、不运行 12 角色专家团。
- 调用：`deepseek-flash`，问题 23 个汉字（<150），耗时 **34.86 秒**；用量 **输入 3,060 / 输出 5,610 tokens**；Node 日志显示 **1 次 session created、1 次 completed**，无重试；浏览器只发送一次。
- 进度：真实页面捕获 `onStatus` 文案 **“正在查找财报与公告…” → “正在整理回答…”**；正文流式完成后页面出现报告；无页面错误/console error。
- 回答：明确写出 **“2026 年三季报（2026-01-01 至 2026-09-30），公告日 2026-10-21”**，并引用东方财富财务/公告来源；回答含风险章节。
- 工具记录：`market-snapshot`、`company-facts`、`search-documents` 均 `ok`；方法 Skill `earnings-analysis`（财报业绩解读）；来源 4 条（含行情、两个东方财富来源、模型回答）。
- “资料与方法”默认 **折叠**（`detailsOpenByDefault=[false]`）；刷新/历史恢复后仍折叠，回答、问题、来源均恢复。
- 证据：`evidence/real-model-final.json`、`evidence/real-model-reply.json`、`evidence/model-call-count.json`、截图 `shots/01-real-answer-1440.png`、`02-real-answer-used-open.png`、`03-real-answer-restored.png`。
- **说明**：浏览器流式响应体未能由 Playwright 回收（`response.text()` 为空），因此真实调用的原始 NDJSON 行没有保存；`start/status/delta/result` 顺序由第 1 节 `tests.test_agent_stream` 的 mock Pi 测试独立验证，真实页面已单独验证 `onStatus` 标签和正文报告。

## 4. 数据失败、无披露、禁用工具（模拟上游，不调模型）

独立脚本用 `unittest.mock.patch` 替换 `cn_research` 函数，结果在 `evidence/failure-disabled-statuses.json`：

| 场景 | 工具状态 | 资料/来源 | 结果 |
|---|---|---|---|
| 全部上游连接失败 | `company-facts=unavailable`、`search-documents=unavailable` | 明确“暂时未能取得、不能据此推断没有披露”；来源 0 | 不伪装成功 |
| 上游返回 `NO_DATA_AVAILABLE` / `NO_DISCLOSURE_IN_SOURCE` | 两者均 `no_data` | 保留明确未返回标记；来源 0 | 不写成“无事件”或成功 |
| `company-facts` / `search-documents` 禁用 | 无工具记录、无资料块、无来源 | `collect` 返回空 | 不误报成功 |
| 部分失败（facts ok、cashflow 失败、news ok） | `company-facts=partial`、`search-documents=ok` | 仅保留成功来源 | 明确部分缺口 |
| 未识别公司 / 非沪深代码 | `no_data` + 明确原因 | 无来源 | 不调用上游 |

另测：`market_quote_block("你好")`、`market_quote_block("复利")` 返回 `(None, None)`，静态缓存 `get_snapshot` 调用次数 **0**；不因普通闲聊刷新全市场。

## 5. 输入区选择体验（真实后端/真实目录，浏览器）

截图：`04`~`13`；汇总：`evidence/picker-ui.json`（结果 `pass`，无失败项）。

### 桌面 1440

- “+”菜单专家团分类仅有 **完整投研专家团**（1 项）；内部 `analysts/researchers/trading/risk` 与 `ta-bull` 等成员均不出现。
- Agent 分类仅有 **投研智能助手**；内部 `ta-fundamentals/ta-*` 不出现。
- 选中完整投研专家团：菜单收起，左下 `#agModeName` 与标题均为 **“完整投研专家团”**；已输入草稿 `草稿保留测试：不要丢掉我` 保持不变。
- 重开：专家团分类保持 active，显示“普通问答”切回入口；Esc 关闭、点击菜单外关闭均正常，焦点回到“+”。
- 点击“普通问答”：回到普通问答，草稿仍保留。
- 键盘：打开菜单后 ArrowRight 展开专家团、ArrowDown 聚焦完整投研专家团、Escape 关闭并把焦点还给 `#agAdd`（`evidence/keyboard.json`）。
- 能力市场：`ta-bull` 等内部成员仍出现在 Agent 列表和完整团队 `members` 中（`picker-ui.json.marketMeta`；页面可看到“多头研究员”）。
- 既有 Skill：Skills 分类显示 NeoData（未配置）、财报业绩解读、可比公司分析；选择财报业绩解读后 `#agHarnessLabel` 显示“方法：财报业绩解读”，重开后该条为 `selected`（`evidence/skills-ui-final.json`）。

### 手机 390

- 专家团仅 1 项完整投研专家团；内部团队/成员不出现；页面无横向溢出。
- 选中后菜单收起，`#agModeName=完整投研专家团`，草稿 `手机草稿保留` 保留；重开仍为专家团分类并显示“普通问答”入口。
- 点击“普通问答”切回，草稿保留，无横向溢出。
- 历史：刷新后从服务端恢复单条真实对话，问题、模型回答、来源记录均存在（移动端通过历史项 URL 打开；侧栏收起时未把该项作为可点击入口）。

## 6. 资源与既有范围

- 隔离 harness 首页 200；39 个带版本号的本地 JS/CSS 资源全部 200；本功能相关版本为 `20261104.2`（agent-picker/services/agent/pages-agent）。证据 `evidence/assets.json`。
- Node 全量 107 通过，Skill/选择器相关既有用例无回归；未跑 12 角色、未调用其它付费模型、未做全站安全审计。

## 7. 真实与模拟范围

**真实**：独立真实网络财务/现金流/公告取数；真实 Node + 真实 Python 后端；真实浏览器 1440/390；一次真实保存默认模型调用；真实资源加载；真实目录中的团队/成员/ Skill；真实历史恢复。

**模拟/受控**：`tests.test_agent_stream` 的 mock Pi（验证 NDJSON 顺序）；`failure-disabled` 用 monkeypatch 模拟上游失败、无数据、禁用；`market_guard` 用计数静态缓存验证不刷新行情；浏览器选择器不调用模型。

## 8. 局限与未完成

- 未独立重跑 Python 全量 270；开发自测 270 仅作参考。
- 未重复运行浏览器全量 gate；Codex 最终 33 流程 + 12 布局通过为外部信息，本轮独立的是定向交互。
- 真实 NDJSON 原始事件体未保存（Playwright 流式响应体回收为空）；顺序由 mock Pi 定向测试验证，真实页面只验证了 `onStatus` 文案、正文报告和最终会话。
- 真实对话只调用一次模型；未重复付费、未运行专家团、未覆盖模型失败/超时 UI；失败/无数据/禁用为受控模拟。
- 无 pty；未在真实终端 Ctrl+C 测试（本次任务不涉及启动器）。
- 移动端历史项在侧栏收起时不在视口内，用历史 URL 验证恢复；未把侧栏展开点击作为必经步骤。
- 测试环境原有 5 个更早的 PPID1 Node 助手（非本轮创建，未占用 8765/8766）未清理；本轮 harness 的 Node/Web 只清理自己。

## 9. 隔离与清理

- 隔离目录：`.cache/chat-composer-independent-2026-11-04/`；会话 `sess-09a2d753b3be4c30` 只在该目录 `sessions/`；用户 `.cache/agent/sessions` 无该会话；用户回测仍为 5 个示例，用户的 `agent_capabilities.json` 未改动。
- 真实模型配置复制到隔离目录，测试后已删除；未打印/提交密钥。
- harness 已停止，19265/19266 无监听；8765/8766 测试前后均无监听、未触碰；用户数据未清理。
- 未提交/推送/合并；工作区只多本记录与 `.cache` 证据，业务代码和既有测试未由本轮修改。

## 10. 结论

**通过**。普通问答财报/公告取数、真实短进度与正文、资料/工具记录、历史恢复、桌面/手机专家团选择与切换、草稿保留、内部成员隐藏但能力市场可见、失败/无披露/禁用区分、普通闲聊不刷新全市场均通过。没有需要交回开发的明确功能缺陷；限制集中在未重跑全量 Python/浏览器 gate、原始真实 NDJSON 未保存和只有一次真实模型调用。

## 11. 证据索引

- `evidence/independent-summary.json`：本轮所有计数与结果汇总
- `evidence/live-evidence.json`、`live-evidence-summary.json`：真实取数
- `evidence/real-model-final.json`、`real-model-reply.json`、`model-call-count.json`：唯一真实模型调用、usage、来源、工具
- `evidence/picker-ui.json`、`keyboard.json`、`skills-ui-final.json`：选择器/键盘/Skill
- `evidence/failure-disabled-statuses.json`：失败/无数据/禁用/行情守卫
- `evidence/stream-tests.json`、`logs/stream-tests.log`：NDJSON 顺序
- `evidence/assets.json`、`cleanup.json`
- `shots/01`~`15`：真实回答、展开资料、恢复、桌面/手机选择器、历史、Skill、键盘
- `logs/node-full.log`、`node-targeted.log`、`python-targeted.log`、`stream-tests.log`、`node-agent.log`
