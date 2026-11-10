## Single active project

- 负责人已于 2026-11-10 要求统一为一个项目：日常开发、测试和产品启动都在 `/Users/changjunli/Documents/Proj/TradingAssistant`，使用 `dev/chandli`。
- 助手启动与用户启动均使用该目录的 `python main.py`，默认 `http://127.0.0.1:8765/`；已有实例直接复用。不要再在旧 `backtest-workbench` 工作树启动另一套产品预览。
- 自动化夹具可以使用临时端口和临时数据，但不能把夹具或其他工作树预览当作用户实际服务的验收结果；交付前核对实际 8765 入口。

# Repository workflow

- 日常开发在 `dev/chandli` 分支进行，提交和推送到该开发分支。
- `main` 保持稳定；功能完成并通过相关测试后，再按用户的合并任务集成到 `main`。普通开发、提交或推送请求不包含合并操作。
- 开发提交保留相应测试与验收记录，说明已验证范围和未完成项。
- API 密钥、模型提供方配置、会话、运行缓存和本机工具记忆不得提交。使用已忽略的 `.cache/` 与 `.workbuddy/`；推送前检查暂存区，避免包含凭证。

# Project layout

- Python 业务代码放在 `backend/`，按 `assistant/`、`backtest/`、`research/`、`data/`、`runtime/` 的现有职责归类；不要再把新业务模块散放在根目录。
- 根目录 `main.py`、`setup_env.py` 只保留简短入口，环境准备实现在 `scripts/`。根目录 `backtest_engine.py` 仅兼容旧 Notebook，不承载计算实现。
- 仓库资源路径统一使用 `backend/paths.py` 的 `ROOT`；配置、会话和回测产物继续保存在原 `.cache/` 路径。调整目录时同步导入、进程命令、Notebook 模板、测试夹具与当前文档，保留历史验收证据。
- 当前目录职责和迁移映射见 `docs/项目目录.md`；前端代码在 `src/`，Node 助手运行时在 `agent/`。
