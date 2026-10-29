# M4: TradingAgents Four-Team Research, Isolated Environments And Notebook Startup

- Date: 2026-10-17. Uncommitted work on `dev/chandli`.
- Status: implementation verified offline/with stubbed workers; **no approved real-model/NeoData acceptance evidence is recorded here**. The saved provider observed at initial delivery was the test `MockAI E2E`; this audit does not inspect or assume the user's current credentials.
- User approval: network access and isolated dependency installation were explicitly approved; paid model calls were not part of development/tests. Current checked scopes and unresolved gates are consolidated in [AI status audit](./AI-status-audit.md).
- Follow-up, 2026-10-20: the silence-safe deadline and request limits are now implemented; current regression evidence and remaining billing gaps are in [runtime guards](./M4-runtime-guards.md). Initial dependency/network evidence and counts below remain dated stage evidence.

## Delivered

| Area | Implementation |
|---|---|
| Lab startup | Root cause: `python main.py` never started Lab without `--lab-demo`, and `jupyterlab`/`ipykernel` were not installed anywhere. Docker is not required. `python setup_env.py lab` creates `.cache/venvs/lab`; `main.py` now detects it and starts Lab automatically (`--no-lab` to skip, `--lab-demo` to require it). |
| Isolated environments | `setup_env.py` creates `.cache/venvs/{lab,research}` from `requirements/*.lock.txt` with `--require-hashes`, wheels only, `--no-deps`, then `pip check`. Global Python is untouched. `--relock` re-resolves only releases uploaded at least 7 days earlier (`--uploaded-prior-to P7D`, official PyPI). |
| Dependency vetting | 151 pinned packages (90 Lab, 86 research, overlapping) checked against OSV via `tools/audit_locks.py`: 0 known advisories. Licenses scanned from installed metadata: no GPL/AGPL/SSPL; `peewee` (no classifier) confirmed MIT from its LICENSE file. |
| Vendored source | TradingAgents `e8f5503` (Apache-2.0) exported unchanged to `vendor/TradingAgents/` with `UPSTREAM.md`; not pip-installed. |
| Worker | Native `TradingAgentsGraph`, four analysts and 12 role outputs; selected provider/model mapped to quick/deep tiers; configured results/data/memory directories and HOME are per-run. There is a 60-logical-call callback limit, 6 tool rounds and 1 debate/risk round. This does not prove all vendor caches, SDK retries, cost or timeout boundaries. |
| China data | `ta_cn_data.py` (worker only): A-share price history for TradingAgents' own `get_stock_data`, indicators and verified snapshot comes from Tencent forward-adjusted daily K-line; company identity from Tencent's quote name. When NeoData is enabled, configured and the trade date is within 7 days, fundamentals/news/insider tools query NeoData first. |
| Server | `research_runs.py`: one run at a time, `POST /api/agent/research/runs` (requires `confirmed: true`, normalized ticker/date, registered model with key, ready environment), `GET .../runs/<id>`, `POST .../runs/<id>/cancel` (kills the worker tree via the Windows job object). Same-origin enforced. The worker gets an allowlisted environment only; the model key is sent on stdin and scrubbed from every stored or returned text. Run snapshots persist to `.cache/research/runs/<id>/run.json` without secrets. |
| Catalog | The full team becomes “可使用” only when the research environment imports cleanly and a model is configured; the four leaf teams and 12 members show “随专家团运行”. Readiness is checked in the background (non-blocking). |
| Chat | Choosing the full team turns the composer into ticker + date input; sending shows a cost confirmation (12 roles, ≤60 model calls, fee notice) and then a live card: per-team/per-role status, expandable reports (escaped), usage, final rating (买入/增持/持有/减持/卖出/需人工复核), data sources, stop button. Polling resumes when the conversation is reopened and stops when the run ends. |
| Bug fix | `TA.ui.confirm` resolved `false` even on “确定” (close() fired onClose first), which also blocked existing confirm actions such as deleting a model provider. Fixed by resolving before closing. |

## Evidence

| Check | Result |
|---|---|
| Real app: `python main.py --port 9875 --agent-port 9876` | Lab started automatically; `/api/backtest/lab?backtestId=bt_1` ready, Lab page and kernelspecs 200; process tree cleaned on stop. |
| Native graph offline: `research_worker.py` with an offline fixture model and all sockets blocked | All 12 roles produced, rating Hold, 12 model calls, ~19 s; no network. Also automated in `tests.test_research_runs.NativeGraphTests`. |
| Tencent data through TradingAgents tools (read-only public data, no model) | 600519.SS: 640 daily bars, OHLCV, RSI, verified snapshot, identity “贵州茅台”. |
| Network reachability for upstream defaults | Yahoo 403/429 (rate limited), StockTwits 403, Reddit timeout, SEC EDGAR 200. Hence the China data adapter. |
| `python -m unittest discover -s tests -p 'test_*.py'` | Initial M4 record: 102 pass, including 12 research-run tests. Later security regressions/current totals are in the linked audit; original counts remain stage evidence. |
| Node tests (`agent/test/*.test.mjs`, `tests/test_agent_chat.js`, `tests/test_agent_market.js`) | 93 pass (39 runtime + 39 chat incl. 4 team-flow tests + 15 market). |
| `node tests/check_agent_market_browser.cjs` | 21 flow checks + 12 layout cases pass, including the full-team flow at 1440 and 390 px (confirm modal → 12 expandable role reports → rating → member “随专家团运行”), 0 browser errors, 0 external requests, 0 ordinary-Q&A model calls. |
| `python tools/audit_locks.py` | 151 packages, 0 advisories. |

## Not Verified / Known Limits

- No approved real-model run is recorded. A real run needs a real provider and a separately confirmed budget; actual count, latency and cost are unmeasured. The follow-up disables SDK retries and declares a per-request output cap; input/total Token, provider billing and real compatibility remain unverified.
- Sentiment inputs: StockTwits/Reddit are unreachable here, so the sentiment analyst relies on news (NeoData when enabled). Macro (FRED) needs a key and is optional upstream.
- This adapter uses NeoData for recent tasks and skips it for dates older than 7 days; that is not a verified point-in-time guarantee within the 7-day window. The Tencent probe returned about 640 daily bars; older historical coverage still needs validation.
- Hong Kong/US tickers still use Yahoo, which is rate limited on this network.
- Ratings are model research output, not orders; there is no broker connection.

## Completion Audit: Checked Engineering Scope

- [x] Vendored commit/license, isolated environment preparation and the original lock/audit evidence.
- [x] Shared configured model selection and fail-closed research creation/confirmation checks.
- [x] Native graph actually executes 12 role functions with the offline fixture model.
- [x] Research ID, polling, escaped role-report cards, same-service conversation reopening and terminal snapshots.
- [x] Covered Windows worker cancellation and credential-free public run projection.
- [x] Current dotenv boundary: automatic search/load is disabled before upstream imports; fake working-directory/ancestor files and the native graph have regressions.
- [ ] Real external/local model capability and real NeoData acceptance.
- [ ] Complete data/point-in-time evidence and input-material traceability; role completion alone is not data completeness.
- [ ] Message/task idempotency, durable conversational context and interrupted-run recovery.
- [x] Silence-safe worker termination, per-run limits and offline call-exhaustion regressions: implemented in the 2026-10-20 [follow-up](./M4-runtime-guards.md); current totals are in the linked status audit.
- [ ] Full input/total-Token and fee budget enforcement, including real provider semantics; no currency cap is promised.
- [ ] All Agent/team switches, configuration version freezing and the prescribed earnings/comps methods.
- [ ] Fixed research/company evaluation, human sign-off, macOS verification and first-release readiness.

## Security Audit Follow-Up

Two high-risk boundaries were found during the completion audit and closed before further verification:

1. `research_worker.py` previously let upstream dotenv auto-discover ancestor `.env` files despite filtering parent environment variables. The wrapper now disables dotenv discovery and loading before any upstream import; vendor files remain unchanged.
2. The token-injecting `/jupyter/` proxy previously lacked the assistant API's trusted Host/Origin guard. GET, write methods and HEAD now reject a matching external Host/Origin pair before forwarding to the credentialed Lab; `tests/test_lab_proxy_security.py` uses a fake proxy, not a real kernel.

There is no observed exposure evidence. If an older service was accessed through an untrusted origin or a worker loaded real ambient credentials, rotate affected credentials and review similar auto-discovery/token-proxy paths. This follow-up does not claim a repository-wide audit or public-deployment authentication.
