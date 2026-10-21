# Vendored TradingAgents

- Upstream: https://github.com/TauricResearch/TradingAgents
- Commit: `e8f5503e9b86d5c2710b0c76b1f686703968c9df` (package version 0.7.0)
- License: Apache-2.0, see `LICENSE` in this folder (kept unchanged).
- Contents: `tradingagents/`, `LICENSE`, `pyproject.toml`, `README.md` exported with `git archive` from the clean checkout above. The CLI, tests, Docker files and examples are not included.
- Modifications: none. TradingAssistant adapts behaviour only at runtime in `research_worker.py` and `ta_cn_data.py` (model provider mapping, per-run directories, China-market data vendors, usage limit), never by editing these files.
- Runtime dependencies: `requirements/research.in` copies this commit's `pyproject.toml` dependency list; exact hash-locked versions are in `requirements/research.lock.txt` (`python setup_env.py research`).

To upgrade, export a newer commit the same way, update this file and the lock, and re-run `python -m unittest tests.test_research_runs`.
