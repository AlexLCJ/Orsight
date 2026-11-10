# ADR 0005：保留原界面的本机业务存储

- 日期：2026-11-09
- 状态：本机单用户方案已确认；负责人后续将范围纠正为“恢复原前端，只在后端存数据库”
- 分支：`chandli/backtest-workbench`，未提交、未推送、未合并
- 关联：[当前实施范围](../plans/2026-11-09-storage-only-restore.md)、[当前验收](../acceptance/frontend-restore-storage-2026-11-09.md)

## 当前决定

使用 **SQLite 保存现有页面的业务状态与原示例**。不把数据库类型、单用户部署方式或模型数量做成前台概览，也不以数据库接入为由重新设计策略、选股、因子或模拟账户页面。之前的真实数据页面替换已撤回，历史检查另存。

| 方案 | 适合本项目的用途 | 决定 |
|---|---|---|
| SQLite | 本机低写并发、用户工作区、原模拟账户对象与示例文档 | Python 标准库自带，当前使用。[官方适用场景](https://www.sqlite.org/whentouse.html) |
| PostgreSQL | 多应用主机、多人鉴权、并发写和集中运维 | 未来按部署需求迁移，当前不安装。[并发控制](https://www.postgresql.org/docs/current/mvcc.html) |
| DuckDB + Parquet | 批量历史行情、因子截面和分析查询 | 历史数据规模需要时引入，不作为当前业务事务主库。[并发](https://duckdb.org/docs/stable/connect/concurrency)、[Parquet](https://duckdb.org/docs/stable/data/parquet/overview) |

迁移依据是多主机/多服务进程、写锁瓶颈和权限/备份要求，不以固定用户数拍定阈值。

## 数据与位置

默认 `.cache/workspace/workspace.sqlite3`；预览用 `TA_WORKSPACE_DB=.cache/preview-real-data/workspace.sqlite3`。数据库被 Git 忽略。

| 内容 | 当前权威位置 |
|---|---|
| 自选、原规则策略、原模拟回测记录、保存条件、因子定义、通知、预警、原模拟账户 | SQLite `documents`，按 owner/key 保存，包含 revision 与更新时间 |
| 示例首次导入标记 | `workspace_seed_versions` |
| 原示例数据源 | `backend/data/workspace_examples.json`：5 个策略、5 条模拟回测与配套对象，明确为原 UI 合成样例 |
| 实际代码策略版本、运行结果、冻结快照、hash | 原 `.cache/backtests/`，不改写或移入样例文档 |
| 会话、提供方配置、密钥、研究 run | 原 `.cache/` 路径，凭证不写入业务文档 |
| 主题/模型选择/未发送输入等界面偏好 | 浏览器偏好存储 |

恢复的模拟账户读写 `documents/account`，沿用原模拟规则；独立的 `paper_accounts/paper_orders/paper_positions` 后端账本仍留存，但原页面不使用它，也不会把两套账本合并成同一记录。真实因子后端接口同理，不作为原因子页已换成真实计算的证明。

## 示例导入与原界面兼容

- 服务端第一次打开工作区，用一个事务导入原 `st_1`–`st_5` 与 `bt_1`–`bt_5` 等记录，保留原 ID、名称、参数和数值。`INSERT OR IGNORE` 不覆盖已有用户文档。
- 导入标记写入后不再重复导入；用户删除/修改记录后，刷新与重启不会恢复原数值。测试可用 `TA_WORKSPACE_EXAMPLES=0` 关闭自动导入。
- 前端 `TA.store` 保留原 get/set/update 及业务便捷方法，开路由前加载数据库文档。排队保存携带 revision；冲突返回 409，保留本机未保存恢复副本，不静默覆盖别页修改。
- HTML 恢复原 `data/mock.js` 供原图表和模板使用；数据库中的样例仍是模拟数据，不因落库而成为真实收益。
- 原重置入口继续要求明确确认；后端仅在 `{confirmed:true}` 时恢复样例文档并递增版本，不删除真实任务、会话、密钥或独立纸面账本。
- 旧浏览器记录不删除，也不自动批量覆盖当前数据库。恢复前的源码与数据库备份位于忽略的 `.cache/frontend-storage-rollback-20261109/`。

## 持久化与备份

使用参数化 SQL、短连接、外键、`BEGIN IMMEDIATE`、10 秒锁等待与 `synchronous=FULL`。当前 SQLite 3.43.2 采用 rollback journal；官方记录旧 WAL-reset 竞态及修复版本，升级并验证后再评估 WAL。[官方 WAL 说明](https://www.sqlite.org/wal.html)

`Workspace.backup(target)` 使用 Online Backup API，避免将写入中的普通文件复制误称一致性备份。[官方备份接口](https://www.sqlite.org/backup.html)

数据库不是完整产品灾备；真实任务、源码版本、冻结行情、会话和配置需要按原路径单独备份。未来迁移 PostgreSQL 时保留 ID、revision 与数据来源，先对账再切换，不长期双写两套权威状态。

## 未完成与验证

本次未新增财务/行业/资金流数据源，未把原模拟策略、因子和账户改为真实金融计算。单股报价与全市场来源抽样的历史证据保留，但不等于旧演示页面已接真实数据。当前回归、界面截图与数据库核对见[恢复与存储验收](../acceptance/frontend-restore-storage-2026-11-09.md)。
