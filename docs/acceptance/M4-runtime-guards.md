# M4 Research Runtime Guards

- Date: 2026-10-20; uncommitted work on `dev/chandli`, based on `22c1674`.
- Scope: continue the completion audit and close the silent-worker deadline gap before real-provider acceptance.
- Result: covered Windows runtime controls pass offline. This is not M4/M6 completion or a verified monetary budget.
- No dependencies installed, external services called, user model settings edited, or paid models used in this follow-up.

## Root Cause And Regression

The old supervisor checked its deadline only inside the stdout line loop. A silent worker could therefore occupy the research slot indefinitely. A regression with a 0.5-second limit still failed to finish after 8 seconds on the old implementation; the test then explicitly stopped its own fake worker.

The supervisor now starts an independent daemon timer before delivering the job. The timer requests termination of that run's owned process tree without requiring stdout activity. It never stops a process merely by an untrusted PID. Final state is published only after worker cleanup.

An additional race regression reproduced cancellation during stdin delivery incorrectly reporting `RUN_FAILED`. Intentional cancel/timeout pipe failures no longer become startup failures.

## Implemented And Checked

- [x] Silent worker: deadline triggers termination even before any output.
- [x] Stalled worker after one role: keep the completed report and cumulative usage, return `partial` with `TIMEOUT`; no reports gives `failed`.
- [x] Cancellation takes precedence if requested first; stale watchdog callbacks cannot change completed runs or stop another child.
- [x] Serialize process-stop operations, close the Windows job and stdin/stdout on normal/error/cancel/timeout paths.
- [x] Default 60 logical model calls; the callback rejects the next invocation before it reaches the model.
- [x] Configure `llm_max_retries=0` and declare `max_tokens=4096` in both model tiers.
- [x] Freeze limits at creation and store `limits` plus terminal `elapsedSeconds`; the client cannot raise limits with extra request fields.
- [x] Cumulative usage cannot decrease when callback events arrive out of order.
- [x] Atomically replace the terminal snapshot before polling readers observe terminal state.
- [x] Snapshot failure retains in-memory reports, reports `SAVE_FAILED` and never reissues the model request automatically.
- [x] Confirmation and cards disclose limits and unknown fees; remove the unmeasured 5-15 minute claim.
- [x] Old records without limits remain readable without claiming they had the new protection.

The timer initiates stopping at the deadline. The existing process manager allows a short graceful-stop interval before killing its owned tree; it is not an assertion of zero-delay termination at exactly 1,800 seconds. Requests already sent to a remote provider can still be billed.

## Evidence

| Check | Result |
|---|---|
| `python -m unittest discover -s tests -p 'test_*.py'` | 118 pass, including 25 research tests. |
| Native graph with sockets blocked | All 12 roles still run; separate dotenv isolation and three-call exhaustion checks pass. |
| Native call-limit test | Three logical invocations, then `BUDGET_EXCEEDED`; never a false complete result. |
| Node runtime/chat/market suite | 94 pass: 39 runtime, 40 chat, 15 market. |
| Notebook race check | Pass; stale success/failure cannot replace the latest notebook. |
| Browser matrix | 22 flows and 12 width/height cases pass; 0 browser errors and 0 external requests. |
| New browser timeout flow | Test-only frozen two-second deadline; exactly one role/one reported call survives, public `TIMEOUT`, no internal stop flag or enabled stop button after termination. |

The existing synthetic provider-403 `ResourceWarning` remains visible. No gate or error was suppressed. The earlier package audit is historical evidence only; this follow-up performs no new network/CVE audit.

Browser artifacts are local and ignored by Git: `.cache/agent-market-browser/report.json`, `research-timeout.png`, and the existing desktop/mobile screenshots. They contain fixture data, not real research.

## Remaining Gates

- [ ] Real-provider compatibility and whether the declared output parameter includes reasoning tokens.
- [ ] Input/total Token budgets, real provider usage and currency/tool-service fee limits; logical calls are not a total bill.
- [ ] Complete sources, point-in-time data and data-missing semantics; 12 role outputs do not prove reliable materials.
- [ ] Main-assistant task control, message/task idempotency, durable conversation history and interrupted-run recovery.
- [ ] All Agent/team switches, full configuration/version freezing and the earnings/comps methods.
- [ ] macOS locks and real process-tree tests, human browser acceptance and the prescribed fixed question sets.

See [current status](./AI-status-audit.md), [original M4 evidence](./M4-TradingAgents.md), [PRD](../PRD.md), and [AI Solution](../AI%20Solution.md).
