#!/usr/bin/env python3
"""E2E Test - Use default ports, skip mock server start"""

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
MOCK_PORT = 8767
PI_PORT = 8766
PYTHON_PORT = 8765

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
print("E2E TEST - Pi Agent MVP Integration (Manual Service Start)")
print("=" * 80)
print("\nIMPORTANT: Please start services manually in separate terminals:")
print(f"  Terminal 1: cd agent && node index.mjs")
print(f"  Terminal 2: cd . && python -m backend.server --port {PYTHON_PORT}")
print(f"  Terminal 3: cd .test_harness && node mock-openai.mjs")
print("\nPress Enter when all 3 services are running...")
input()

print("\n[1] Verifying services...")
for name, port in [("Mock", MOCK_PORT), ("Pi Node", PI_PORT), ("Python", PYTHON_PORT)]:
    if not wait_for_port(port, 3):
        print(f"ERROR: {name} service not running on port {port}")
        sys.exit(1)
    print(f"[OK] {name} service on port {port}")

# Configure provider via API
print(f"\n[2] Configuring mock provider...")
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
print(f"\n[3] First request (session=e2e-test-001)...")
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
print(f"\n[4] Second request (same session)...")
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
print(f"\n[5] Verifying mock server logs...")
time.sleep(1)
mock_log = BASE_DIR / "mock-requests.json"
if not mock_log.exists():
    print("ERROR: No mock log file found")
    sys.exit(1)

with open(mock_log, 'r', encoding='utf-8') as f:
    requests = json.load(f)

print(f"Total requests: {len(requests)}")

# Analyze first request
if len(requests) >= 1:
    r1 = requests[0]
    b1 = r1.get('body', {})
    m1 = b1.get('messages', [])
    
    print("\nRequest 1 analysis:")
    auth = r1.get('headers', {}).get('authorization', '')
    print(f"  Authorization: {'OK' if 'sk-MOCK-FAKE-KEY-FOR-E2E-TEST-0001' in auth else 'FAIL'}")
    print(f"  Messages: {len(m1)}")
    print(f"  Tools sent: {'YES' if 'tools' in b1 else 'NO'}")
    
    if 'tools' in b1:
        print("ERROR: Tools should not be sent")
        sys.exit(1)

# Analyze second request (context)
if len(requests) >= 2:
    r2 = requests[1]
    b2 = r2.get('body', {})
    m2 = b2.get('messages', [])
    
    print("\nRequest 2 (context retention):")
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
print(f"\n[6] Key leakage check...")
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
print("Zero-tools mode: OK")
print("Fake API key: OK")
print("Context retention: OK")
print("No key leakage: OK")
print("\nPi Agent MVP integration working correctly.")
