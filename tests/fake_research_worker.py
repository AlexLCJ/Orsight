"""Stand-in for backend/research/worker.py: speaks the same JSON-lines protocol, no model or network.

The ticker selects the scenario: SILENT* never emits, STALL* hangs after one role,
SLOW* waits to be cancelled, PART* stops after four roles, FAIL* reports an error,
ENV* reports which credential-like variables it can see.
"""

import json
import os
import sys
import time

ROLES = ["ta-fundamentals", "ta-sentiment", "ta-news", "ta-technical", "ta-bull", "ta-bear", "ta-research-manager",
         "ta-trader", "ta-risk-aggressive", "ta-risk-conservative", "ta-risk-neutral", "ta-portfolio-manager"]


def emit(event):
    sys.stdout.write(json.dumps(event, ensure_ascii=False) + "\n")
    sys.stdout.flush()


job = json.loads(sys.stdin.read())
ticker, secret = job["ticker"], job["provider"]["apiKey"]
if ticker.startswith("SILENT"):
    time.sleep(60)
emit({"type": "started", "tradingAgentsVersion": "fixture"})
if ticker.startswith("ENV"):
    leaked = sorted(k for k in os.environ if k.endswith("_API_KEY") or k.endswith("_TOKEN"))
    emit({"type": "role", "role": ROLES[0], "report": "ENV:" + ",".join(leaked)})
    sys.exit(0)
if ticker.startswith("TRACE"):
    emit({"type": "job", "analysts": job.get("analysts"), "maxTotalTokens": job.get("maxTotalTokens")})
    for index in range(450):
        emit({"type": "trace", "kind": "tool", "name": "get_news", "status": "ok", "ms": index,
              "input": "key=" + secret, "outputChars": 10})
    emit({"type": "trace", "kind": "bogus", "name": "", "status": "weird"})
    for _ in range(2):
        emit({"type": "gap", "tool": "get_news", "input": "600519", "reason": "返回为空 " + secret})
if ticker.startswith("FAIL"):
    emit({"type": "error", "code": "AUTH_FAILED", "message": "模型密钥或权限有误", "detail": "upstream said " + secret})
    sys.exit(1)
for index, role in enumerate(ROLES):
    if ticker.startswith("PART") and index == 4:
        sys.exit(0)
    if ticker.startswith("SLOW"):
        time.sleep(0.4)
    emit({"type": "usage", "modelCalls": index + 1, "inputTokens": 10 * (index + 1), "outputTokens": 5 * (index + 1)})
    emit({"type": "role", "role": role, "status": "done", "report": "FIXTURE %s report; key=%s" % (role, secret)})
    if ticker.startswith("STALL") and index == 0:
        time.sleep(60)
emit({"type": "final", "rating": "Hold", "missingRoles": [], "decision": "FIXTURE decision", "dataSources": ["fixture"]})
emit({"type": "done", "elapsedSeconds": 0.1})
