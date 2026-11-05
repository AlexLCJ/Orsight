/**
 * 托管模式父子存活管道：启动器设置 TA_AGENT_PARENT_STDIN=1 并通过 stdin 管道监视父进程。
 * 父进程消失（写端关闭）后本服务收到 EOF 并自行退出、释放端口；独立启动不受影响。
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import net from "node:net";
import path from "node:path";

const AGENT_DIR = path.resolve(import.meta.dirname, "..");
const ENTRY = path.join(AGENT_DIR, "index.mjs");

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

function healthUrl(port) {
  return `http://127.0.0.1:${port}/health`;
}

async function waitReady(port) {
  const deadline = Date.now() + 45_000;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(healthUrl(port));
      if (response.ok) {
        const body = await response.json();
        if (body.service === "tradingassistant-agent") return body;
      }
    } catch {
      /* 尚未开始监听 */
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("agent did not become ready");
}

function startAgent(port, extraEnv) {
  const env = { ...process.env, TA_AGENT_HOST: "127.0.0.1", TA_AGENT_PORT: String(port) };
  delete env.TA_AGENT_PARENT_STDIN;
  Object.assign(env, extraEnv);
  return spawn(process.execPath, [ENTRY], {
    cwd: AGENT_DIR,
    env,
    stdio: ["pipe", "ignore", "ignore"],
  });
}

function waitExit(child, timeoutMs) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("agent did not exit in time")), timeoutMs);
    child.once("exit", (code, signal) => {
      clearTimeout(timer);
      resolve({ code, signal });
    });
  });
}

function portFree(port) {
  return new Promise((resolve) => {
    const socket = net.createConnection({ host: "127.0.0.1", port });
    socket.once("connect", () => {
      socket.destroy();
      resolve(false);
    });
    socket.once("error", () => resolve(true));
  });
}

function killIfRunning(child) {
  if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
}

test("托管模式：父进程 stdin 管道 EOF 后助手自行退出并释放端口", async () => {
  const port = await freePort();
  const child = startAgent(port, { TA_AGENT_PARENT_STDIN: "1" });
  try {
    const health = await waitReady(port);
    assert.equal(health.pid, child.pid);
    child.stdin.end(); // 启动器端写端关闭 -> Node 收到 EOF
    const result = await waitExit(child, 10_000);
    assert.equal(result.code, 0);
    assert.ok(await portFree(port));
  } finally {
    killIfRunning(child);
  }
});

test("独立启动：不设托管变量时 stdin EOF 不影响服务", async () => {
  const port = await freePort();
  const child = startAgent(port, {});
  try {
    await waitReady(port);
    child.stdin.end();
    await new Promise((resolve) => setTimeout(resolve, 500));
    assert.equal(child.exitCode, null, "standalone agent must not watch stdin");
    const response = await fetch(healthUrl(port));
    assert.equal(response.status, 200);
    child.kill("SIGTERM");
    await waitExit(child, 10_000);
    assert.ok(await portFree(port));
  } finally {
    killIfRunning(child);
  }
});
