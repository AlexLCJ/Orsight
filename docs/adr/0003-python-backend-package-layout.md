# ADR 0003：按业务职责集中 Python 后端目录

## 状态

已采纳，2026-10-30；本次只调整组织与导入路径，不增加业务功能。

## 背景

Python 启动、HTTP 服务、助手、研究、回测和数据适配文件都散在仓库根目录。随着功能增加，入口难以识别；各模块又通过 `__file__` 推导配置和缓存路径，直接移动文件会改变运行数据位置。

## 决策

- 使用可直接从仓库导入的 `backend` Python 包，按 `assistant`、`backtest`、`research`、`data`、`runtime` 分组；HTTP 入口放 `backend/server.py`。
- 使用 `backend/paths.py` 统一仓库根目录。`src/`、`agent/`、`vendor/`、`requirements/`、`config/` 和 `.cache/` 仍相对于仓库根目录。
- 环境准备实现移到 `scripts/setup_env.py`；保留根目录 `main.py`、`setup_env.py` 为短启动入口，维持现有命令。
- Web 与研究子进程使用模块入口：`python -m backend.server`、`python -m backend.research.worker`，工作目录显式为仓库根目录。
- 新 Notebook 引用 `backend.backtest.engine`。根目录 `backtest_engine.py` 仅为旧 Notebook 的固定导入和查找逻辑保留兼容转发，不复制计算逻辑，不修改既有任务产物或 hash。
- 其他旧业务模块不留根目录转发文件；测试、浏览器夹具和活动文档改用新路径。历史验收记录保留原命令和原路径作为当时证据，并通过当前目录文档说明映射。

## 取舍

- 只把所有文件搬入一个平目录最省改动，但仍混合不同业务职责；本次按现有职责分组。
- 使用 `backend/src/tradingassistant` 安装型布局可用于独立发布，但当前本机项目不需要新增安装或打包步骤；暂不增加 `PYTHONPATH` 启动要求或构建系统。
- 前端继续使用已有 `src/`，不同时更名为 `frontend/`；本次也不拆解 HTTP 服务内部路由、修改接口或交易规则。
- 保留一个旧引擎兼容文件是为了已有 Notebook 可继续执行；其业务实现只有一份。不能为了清理目录而重写旧 Notebook 或丢弃本机缓存。

## 验证与分工

固定 DSH 开发会话执行移动、导入与路径调整及开发自检；固定 DSH 测试会话独立验证启动、HTTP、研究 worker、旧数据恢复、新旧 Notebook 与现有回归。Codex 负责方案和调度，不自行测试验收。

## 参考

- [目录整理实施计划](../plans/2026-10-30-python-directory-layout.md)
- [Notebook 产物契约](./0002-backtest-notebook-artifact-contract.md)
