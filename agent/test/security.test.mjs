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
} from "./helpers.mjs";

const SECRET = "test-secret-key-0123456789abcdef";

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
