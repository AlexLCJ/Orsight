# 真实数据与本机存储 Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

> 已被负责人后续纠正替代：前端恢复原样，只做后台存储；不再按本计划执行页面替换。见[当前范围](./2026-11-09-storage-only-restore.md)。

**Goal:** 默认产品路径移除所有合成报价、示例业绩、虚构账户/通知/用量，接现有真实数据与真实用户记录；不能取数或尚不能计算的能力明确缺失。

**Architecture:** 本机单用户使用 Python 标准库 SQLite 保存用户工作区与纸面账户账本；市场与回测沿用现有真实适配器、不可变任务文件和来源 hash。所有浏览器业务页面经真实 HTTP 或服务端工作区读取，浏览器仅保留界面偏好/恢复草稿。旧浏览器数据不自动冒充真实记录导入，不删除原始缓存。

**Tech Stack:** 现有原生 JavaScript/Canvas、Python HTTP 服务、sqlite3、既有腾讯/东方财富适配器；不引入新付费数据源、不调用模型、不接券商。

---

## 决策与边界

- 用户已确认先本机单用户，之后再考虑多人部署；继续当前 `chandli/backtest-workbench` 隔离分支，不切换其他工作区。
- SQLite 为当前业务数据库；当前 Python 链接 SQLite 3.43.2，使用 rollback journal + FULL 同步和短事务，不启用存在已知修复要求的旧版 WAL；未来升级后另评估。
- PostgreSQL 为多人/多服务端写入时的迁移目标，本轮不安装服务。
- DuckDB/Parquet 是批量日线/因子面板分析的后续存储工具，不承担账户并发事务。
- 旧任务/Notebook/结果/hash 和会话/提供方文件保持原位置；不借本轮重写历史或复制密钥进数据库。
- 虚拟本金是用户配置，不是市场数据；不把纸面模拟成交称为实际交易所/券商成交。行情过期、休市或缺报价时拒绝即时下单，记录真实报价来源与时间；不伪造交易时间。
- 本轮真实选股支持全来源覆盖的报价字段；财务、行业及需要全市场历史面板的条件，在具备数据前不开放。因子先使用真实单标的日线计算，不造 IC/年化/胜率。

## Task 1: 数据盘点与数据库 ADR

**Files:** `docs/adr/0005-local-real-data-storage.md`、本计划。

1. 检索默认 HTML 加载链和所有 `TA.mock`/随机绩效/默认种子。
2. 分清真实行情、真实计算、用户业务记录、未接入数据；记录模块替换表。
3. 基于 SQLite/PostgreSQL/DuckDB 官方文档写取舍、升级条件与备份方法。

## Task 2: SQLite 工作区和纸面账户

**Files:** 新建 `backend/data/workspace.py`、`backend/backtest/paper_account.py`、`tests/test_real_workspace.py`；修改 `backend/server.py`。

1. 写持久化、版本冲突、并发扣款/回滚、缺失估值、来源校验与重复请求测试，先运行确认失败。
2. 建立 SQLite schema/version、用户文档与账户/成交关系表；使用事务、外键、整数分金额、短连接和锁等待。
3. 提供同源本机 API；不接收价格/收益作为客户端权威值，服务端取真实报价并核验可交易时段、更新时间、T+1 与整手规则。
4. 使用隔离临时库完成回归；原缓存不改写。

## Task 3: 默认页面移除合成数据

**Files:** `src/assets/js/core/store.js`、`core/services.js`、`pages/screener.js`、`pages/strategies.js`、`pages/factors.js`、`pages/trading.js`、`pages/system.js`、`pages/market.js`、`components/shell.js`、`pages/backtest.js`、`src/index.html`。

1. 服务端工作区加载完成后再启动路由；默认用户对象为空，偏好可本地恢复；存储失败有可恢复反馈。
2. 选股读同一真实行情快照，明确覆盖数、时间、空值；策略页读现有代码策略/版本与真实回测汇总，不显示假“运行中”。
3. 因子按选中股票真实 K 线计算并保存计算来源；未计算的业绩显示未计算。旧自定义/组合深链说明支持范围，不造结果。
4. 模拟账户从用户指定本金及空仓开始，估值来自真实行情，记录仅含实际纸面操作；不生成历史净值曲线。未发生的通知/用量为空。
5. 设置/帮助/账户去除过期“行情与回测未接入”描述、示例账号/额度和重置种子入口。
6. 默认 HTML 不加载 mock.js；删除所有生产调用，随机 ID 生成不属于财务造数。

## Task 4: 浏览器与真实来源核验

**Files:** 新建 `tests/check_real_data_browser.cjs`，更新必要现有测试夹具。

1. 隔离库/固定行情夹具验证没有演示业绩、跨页面报价一致、空态、保存重启、冲突、错误恢复、键盘与窄屏。
2. 运行现有回测浏览器 gate，核对代码版本/冻结快照不受影响。
3. 手动真实网络读取一份来源快照、单股报价/日线，记录时间/hash/覆盖，绝不将测试夹具称为线上真实数据验证。
4. 核对 `git diff --check`、JS/Python 语法，更新验收记录、PRD 和接口文档；本轮不提交/推送/合并。

## 数据库调查来源（2026-11-09）

- [SQLite 使用场景](https://www.sqlite.org/whentouse.html)：本机存储/低写并发适用；多节点/大量并发写入使用客户端服务端数据库。
- [SQLite WAL](https://www.sqlite.org/wal.html)：读写并发与同机限制；2026 WAL-reset 修复版本要求，当前默认不用 WAL。
- [PostgreSQL 并发控制](https://www.postgresql.org/docs/current/mvcc.html)：事务隔离与锁。
- [DuckDB 并发](https://duckdb.org/docs/stable/connect/concurrency)、[Parquet](https://duckdb.org/docs/stable/data/parquet/overview)：分析型查询与列式文件，不能据此替代账户事务库。

## 验收状态

Task 1–4 已按本轮范围实现，未提交或合并。Python 131/131、JavaScript 121/121、浏览器 17/17 + 回测回归 49/49 通过；真实网络抽样与未完成能力见[开发验收](../acceptance/real-data-storage-2026-11-09.md)。计划不代替验收证据。
