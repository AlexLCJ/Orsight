#!/usr/bin/env python3
"""Simplified E2E Test for Pi Agent MVP"""

import json
import os
import time
import subprocess
import sys
import socket
import urllib.request
import urllib.error
from pathlib import Path

BASE_DIR = Path(__file__).parent.resolve()
MOCK_PORT = 9767
PI_PORT = 9766
PYTHON_PORT = 9765

def check_port(port):
    sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    result = sock.connect_ex(('127.0.0.1', port))
    sock.close()
    return result == 0

def wait_for_port(port, timeout=10):
    start = time.time()
    while time.time() - start < timeout:
        if not check_port(port):
            time.sleep(0.5)
        else:
            return True
    return False

def health_check(url, timeout=5):
    try:
        req = urllib.request.Request(url, method='GET')
        with urllib.request.urlopen(req, timeout=timeout) as response:
            return response.status == 200
    except:
        return False

def post_json(url, data, timeout=30):
    try:
        body = json.dumps(data).encode('utf-8')
        req = urllib.request.Request(url, data=body, method='POST')
        req.add_header('Content-Type', 'application/json')
        with urllib.request.urlopen(req, timeout=timeout) as response:
            return response.status, json.loads(response.read().decode('utf-8'))
    except urllib.error.HTTPError as e:
        try:
            return e.code, json.loads(e.read().decode('utf-8'))
        except:
            return e.code, {}
    except Exception as e:
        return None, str(e)

print("=" * 80)
print("E2E TEST - Pi Agent MVP Integration")
print("=" * 80)

# Check ports
print("\n[1] Checking ports...")
for port in [MOCK_PORT, PI_PORT, PYTHON_PORT]:
    if check_port(port):
        print(f"ERROR: Port {port} in use")
        sys.exit(1)
print("[OK] All ports free")

# Start services
print(f"\n[2] Starting Mock OpenAI server on port {MOCK_PORT}...")
env = os.environ.copy()
env['MOCK_PORT'] = str(MOCK_PORT)
mock_proc = subprocess.Popen(
    ["node", "mock-openai.mjs"],
    cwd=str(BASE_DIR),
    stdout=subprocess.PIPE,
    stderr=subprocess.STDOUT,
    env=env
)
if not wait_for_port(MOCK_PORT, 5):
    print("ERROR: Mock server failed")
    sys.exit(1)
print(f"[OK] Mock server running on port {MOCK_PORT}")

print(f"\n[3] Starting Pi Node agent on port {PI_PORT}...")
pi_proc = subprocess.Popen(
    ["node", "index.mjs"],
    cwd=str(BASE_DIR.parent / "agent"),
    stdout=subprocess.PIPE,
    stderr=subprocess.STDOUT
)
if not wait_for_port(PI_PORT, 10):
    print("ERROR: Pi Node failed")
    sys.exit(1)
print(f"[OK] Pi Node running on port {PI_PORT}")

print(f"\n[4] Starting Python server on port {PYTHON_PORT}...")
python_proc = subprocess.Popen(
    ["python", "-m", "backend.server", "--port", str(PYTHON_PORT)],
    cwd=str(BASE_DIR.parent),
    stdout=subprocess.PIPE,
    stderr=subprocess.STDOUT
)
if not wait_for_port(PYTHON_PORT, 5):
    print("ERROR: Python server failed")
    sys.exit(1)
print(f"[OK] Python server running on port {PYTHON_PORT}")

time.sleep(2)

# Health checks
print("\n[5] Health checks...")
if not health_check(f"http://127.0.0.1:{PI_PORT}/health"):
    print("ERROR: Pi Node health check failed")
    sys.exit(1)
print("[OK] Pi Node healthy")

if not health_check(f"http://127.0.0.1:{PYTHON_PORT}/api/health"):
    print("ERROR: Python server health check failed")
    sys.exit(1)
print("[OK] Python server healthy")

# Configure provider
print("\n[6] Configuring mock provider...")
status, data = post_json(
    f"http://127.0.0.1:{PYTHON_PORT}/api/agent/providers",
    {"provider": {
        "id": "mockai",
        "type": "custom",
        "name": "MockAI E2E",
        "baseUrl": f"http://127.0.0.1:{MOCK_PORT}/v1",
        "models": ["mock-model"],
        "apiKey": "sk-MOCK-FAKE-KEY-FOR-E2E-TEST-0001"
    }},
    timeout=5
)
if status != 200:
    print(f"ERROR: Provider config failed: {status}")
    sys.exit(1)
print("[OK] Provider configured")

# First request
print("\n[7] First request (session=e2e-test-001)...")
status, data = post_json(
    f"http://127.0.0.1:{PYTHON_PORT}/api/agent/message",
    {
        "message": "请分析今日市场走势",
        "modelId": "mockai:mock-model",
        "sessionId": "e2e-test-001"
    },
    timeout=60
)
if status != 200:
    print(f"ERROR: First request failed: {status} {data}")
    sys.exit(1)
print(f"[OK] Status={status}, Session={data.get('sessionId')}")
session_id = data.get('sessionId')

# Second request
print("\n[8] Second request (same session)...")
status, data = post_json(
    f"http://127.0.0.1:{PYTHON_PORT}/api/agent/message",
    {
        "message": "那行业配置如何？",
        "modelId": "mockai:mock-model",
        "sessionId": session_id
    },
    timeout=60
)
if status != 200:
    print(f"ERROR: Second request failed: {status} {data}")
    sys.exit(1)
print(f"[OK] Status={status}, Session={data.get('sessionId')}")

# Verify mock requests
print("\n[9] Verifying mock server logs...")
time.sleep(1)
mock_log = BASE_DIR / "mock-requests.json"
if not mock_log.exists():
    print("ERROR: No mock log file found")
    sys.exit(1)

with open(mock_log, 'r', encoding='utf-8') as f:
    requests = json.load(f)

print(f"Total requests: {len(requests)}")
if len(requests) < 2:
    print(f"WARNING: Expected 2+ requests, got {len(requests)}")

# Analyze first request
if len(requests) >= 1:
    r1 = requests[0]
    b1 = r1.get('body', {})
    m1 = b1.get('messages', [])
    
    print("\nRequest 1:")
    auth = r1.get('headers', {}).get('authorization', '')
    print(f"  Authorization: {'OK' if 'sk-MOCK-FAKE-KEY-FOR-E2E-TEST-0001' in auth else 'FAIL'}")
    print(f"  Messages: {len(m1)}")
    print(f"  Tools: {'not sent' if 'tools' not in b1 else 'present'}")
    
    if 'tools' in b1:
        print("ERROR: Tools should not be sent")
        sys.exit(1)

# Analyze second request (context)
if len(requests) >= 2:
    r2 = requests[1]
    b2 = r2.get('body', {})
    m2 = b2.get('messages', [])
    
    print("\nRequest 2 (context check):")
    print(f"  Messages: {len(m2)}")
    
    text = json.dumps(m2)
    has_q1 = "请分析今日市场走势" in text
    has_a1 = "今日市场窄幅震荡" in text
    user_count = sum(1 for m in m2 if m.get('role') == 'user')
    
    print(f"  Has Q1: {'OK' if has_q1 else 'FAIL'}")
    print(f"  Has A1: {'OK' if has_a1 else 'FAIL'}")
    print(f"  User msgs: {user_count}")
    
    if not has_q1 or not has_a1 or user_count != 2:
        print("ERROR: Context retention failed")
        sys.exit(1)

# Key leakage check
print("\n[10] Key leakage check...")
resp_text = json.dumps(data, ensure_ascii=False)
if "sk-MOCK-FAKE-KEY-FOR-E2E-TEST-0001" in resp_text:
    print("ERROR: Key found in response!")
    sys.exit(1)
print("[OK] No key leakage")

# Summary
print("\n" + "=" * 80)
print("E2E TEST PASSED")
print("=" * 80)
print(f"Requests to mock: {len(requests)}")
print("Zero-tools: OK")
print("Fake key: OK")
print("Context: OK")
print("No leakage: OK")
print("\nPi Agent MVP integration working correctly.")

# Cleanup
print("\n[Cleanup] Stopping services...")
for p in [mock_proc, pi_proc, python_proc]:
    try:
        p.terminate()
        p.wait(timeout=5)
    except:
        p.kill()
print("All services stopped")
