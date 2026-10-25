/**
 * 密钥安全：任何响应与日志都不得回显 apiKey。
 * 使用本地 mock provider 模拟上游在错误消息中回显密钥的最坏情况。
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { MAX_BODY_BYTES } from "../index.mjs";
import {
  makeRequestBody,
  postMessage,
  startMockOpenAI,
  startTestAgent,
  waitFor,
} from "./helpers.mjs";

const SECRET = "test-secret-key-0123456789abcdef";

test("credential rotation refreshes the session and never exposes a stale key", async () => {
  const oldKey = "FAKE-OLD-KEY-FOR-TESTING-0001";
  const newKey = "FAKE-NEW-KEY-FOR-TESTING-0002";
  let calls = 0;
  const mock = await startMockOpenAI({
    respond: (req, res) => {
      if (++calls === 1) return;
      res.writeHead(401, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { message: `invalid api key ${req.headers.authorization}` } }));
      return true;
    },
  });
  const agent = await startTestAgent();
  try {
    const body = makeRequestBody({
      provider: { id: "mockai", name: "MockAI", baseUrl: mock.baseUrl, apiKey: oldKey },
    });
    const first = await postMessage(agent, body);
    assert.equal(first.status, 200);
    const second = await postMessage(agent, {
      ...body, sessionId: first.json.sessionId, provider: { ...body.provider, apiKey: newKey },
    });
    assert.equal(second.status, 502);
    assert.ok(!second.text.includes(oldKey), "rotating credentials must not expose the previous key");
    assert.ok(!second.text.includes(newKey), "the current key must also be redacted");
    assert.equal(mock.requests[1].headers.authorization, `Bearer ${newKey}`);
    assert.ok(!agent.logs.join("\n").includes(oldKey));
    assert.ok(!agent.logs.join("\n").includes(newKey));
  } finally {
    await agent.close();
    await mock.close();
  }
});

test("changing a provider address does not keep sending requests to the old endpoint", async () => {
  const original = await startMockOpenAI({ defaultText: "ORIGINAL_ENDPOINT" });
  const replacement = await startMockOpenAI({ defaultText: "REPLACEMENT_ENDPOINT" });
  const agent = await startTestAgent();
  try {
    const body = makeRequestBody({
      provider: {
        id: "mockai", name: "MockAI", baseUrl: original.baseUrl,
        apiKey: "FAKE-KEY-FOR-ENDPOINT-TESTING-0001",
      },
    });
    const first = await postMessage(agent, body);
    assert.equal(first.status, 200);
    const second = await postMessage(agent, {
      ...body, sessionId: first.json.sessionId,
      provider: { ...body.provider, baseUrl: replacement.baseUrl },
    });
    assert.equal(second.status, 200);
    assert.equal(second.json.sessionId, first.json.sessionId);
    assert.equal(replacement.requests.length, 1, "updated configuration must select the new endpoint");
    assert.equal(original.requests.length, 1);
    assert.equal(second.json.report.detail, "REPLACEMENT_ENDPOINT");
  } finally {
    await agent.close();
    await original.close();
    await replacement.close();
  }
});

test("credential changes cannot replace a session while its previous request is running", async () => {
  const mock = await startMockOpenAI({ defaultDelayMs: 300 });
  const agent = await startTestAgent();
  let pending;
  try {
    const body = makeRequestBody({
      sessionId: "credential-update-busy",
      provider: {
        id: "mockai", name: "MockAI", baseUrl: mock.baseUrl,
        apiKey: "FAKE-OLD-KEY-FOR-BUSY-TESTING-0001",
      },
    });
    pending = postMessage(agent, body);
    assert.ok(await waitFor(() => mock.requests.length === 1), "initial request must be running");
    const updated = {
      ...body, provider: { ...body.provider, apiKey: "FAKE-NEW-KEY-FOR-BUSY-TESTING-0002" },
    };
    const conflict = await postMessage(agent, updated);
    assert.equal(conflict.status, 409);
    assert.equal(conflict.json.code, "SESSION_BUSY");
    assert.equal(mock.requests.length, 1, "busy requests must not start another model call");
    assert.equal((await pending).status, 200);
    const next = await postMessage(agent, updated);
    assert.equal(next.status, 200);
    assert.equal(mock.requests[1].headers.authorization, `Bearer ${updated.provider.apiKey}`);
  } finally {
    if (pending) await pending;
    await agent.close();
    await mock.close();
  }
});

test("上游 401 在错误消息中回显密钥时，响应与日志均被脱敏", async () => {
  const mock = await startMockOpenAI({
    respond: (req, res) => {
      const auth = req.headers.authorization ?? "";
      res.writeHead(401, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { message: `invalid api key ${auth}` } }));
      return true;
    },
  });
  const agent = await startTestAgent();
  try {
    const body = makeRequestBody({ provider: { id: "mockai", name: "MockAI", baseUrl: mock.baseUrl, apiKey: SECRET } });
    const res = await postMessage(agent, body);
    assert.equal(res.status, 502);
    assert.equal(res.json.code, "PROVIDER_UNAVAILABLE");
    // 关键断言：错误响应中不出现密钥
    assert.ok(!res.text.includes(SECRET), "响应体不得包含 apiKey");
    assert.ok(res.text.includes("***"), "应包含脱敏占位符");
    // 日志同样不得包含密钥
    const logText = agent.logs.join("\n");
    assert.ok(!logText.includes(SECRET), "日志不得包含 apiKey");
    // mock 确实收到了内存密钥（证明密钥经 Pi SDK 注入了 Authorization 头）
    assert.equal(mock.requests.length, 1);
    assert.equal(mock.requests[0].headers.authorization, `Bearer ${SECRET}`);
  } finally {
    await agent.close();
    await mock.close();
  }
});

test("校验错误（带合法密钥的请求）不泄露密钥", async () => {
  const agent = await startTestAgent();
  try {
    const body = makeRequestBody({ model: { id: "bad id!" } }); // 非法 model.id -> 400
    const res = await postMessage(agent, body);
    assert.equal(res.status, 400);
    assert.ok(!res.text.includes(SECRET));
    assert.ok(!agent.logs.join("\n").includes(SECRET));
  } finally {
    await agent.close();
  }
});

test("超限请求体（内含密钥）返回 413 且不泄露密钥", async () => {
  const agent = await startTestAgent();
  try {
    const huge = "x".repeat(MAX_BODY_BYTES + 1024);
    const res = await fetch(`${agent.base}/agent/message`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-overflow-body": "1", // 标记：content-length 与实际一致，走流式截断路径
      },
      body: JSON.stringify({ ...makeRequestBody(), systemPrompt: huge }),
    });
    assert.equal(res.status, 413);
    const text = await res.text();
    assert.ok(!text.includes(SECRET));
  } finally {
    await agent.close();
  }
});

test("成功响应中同样不出现密钥字段", async () => {
  const mock = await startMockOpenAI({ defaultText: "市场平稳。以上内容仅供参考，不构成投资建议。" });
  const agent = await startTestAgent();
  try {
    const body = makeRequestBody({ provider: { id: "mockai", name: "MockAI", baseUrl: mock.baseUrl, apiKey: SECRET } });
    const res = await postMessage(agent, body);
    assert.equal(res.status, 200);
    assert.ok(!res.text.includes(SECRET), "成功响应不得包含 apiKey");
    assert.ok(!res.text.includes("apiKey"), "成功响应不得出现 apiKey 字段名");
  } finally {
    await agent.close();
    await mock.close();
  }
});

test("服务关闭后内存注册的 provider 被清除（密钥不残留）", async () => {
  const mock = await startMockOpenAI();
  const agent = await startTestAgent();
  try {
    const body = makeRequestBody({ provider: { id: "mockai", name: "MockAI", baseUrl: mock.baseUrl, apiKey: SECRET } });
    const res = await postMessage(agent, body);
    assert.equal(res.status, 200);
    const sessionId = res.json.sessionId;
    const ids = agent.service.modelRuntime.getRegisteredProviderIds();
    assert.ok(
      ids.some((id) => id.startsWith(`mockai@${sessionId}@`)),
      `应存在 mockai@${sessionId}@* 的内存注册: ${ids.join(", ")}`,
    );

    await agent.service.close();
    assert.equal(agent.service.pool.size, 0);
    const after = agent.service.modelRuntime.getRegisteredProviderIds();
    assert.ok(
      !after.some((id) => id.startsWith("mockai@")),
      `关闭后不应残留内存注册的 provider: ${after.join(", ")}`,
    );
  } finally {
    await agent.close();
    await mock.close();
  }
});
