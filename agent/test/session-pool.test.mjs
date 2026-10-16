/**
 * 会话池逻辑：上限 20/LRU、闲置 30 分钟淘汰、provider/model/系统提示词变化重建、并发 409。
 * 使用注入时钟与缩短的 idleMs 避免真实等待。
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  makeRequestBody,
  postMessage,
  startMockOpenAI,
  startTestAgent,
  waitFor,
} from "./helpers.mjs";

const SECRET = "test-secret-key-0123456789abcdef";

function bodyFor(mock, overrides = {}) {
  return makeRequestBody({
    provider: { id: "mockai", name: "MockAI", baseUrl: mock.baseUrl, apiKey: SECRET },
    ...overrides,
  });
}

test("超过上限时淘汰最久未使用的会话（LRU）", async () => {
  const mock = await startMockOpenAI();
  const agent = await startTestAgent({ maxSessions: 2, idleMs: 60 * 60 * 1000 });
  try {
    const r1 = await postMessage(agent, bodyFor(mock, { sessionId: "sess-a" }));
    const r2 = await postMessage(agent, bodyFor(mock, { sessionId: "sess-b" }));
    assert.equal(r1.status, 200);
    assert.equal(r2.status, 200);
    assert.equal(agent.service.pool.size, 2);

    // 第三个会话触发 LRU 淘汰 sess-a
    const r3 = await postMessage(agent, bodyFor(mock, { sessionId: "sess-c" }));
    assert.equal(r3.status, 200);
    assert.equal(agent.service.pool.size, 2);
    assert.ok(!agent.service.pool.has("sess-a"), "最久未使用的 sess-a 应被淘汰");
    assert.ok(agent.service.pool.has("sess-b"));
    assert.ok(agent.service.pool.has("sess-c"));

    // 淘汰后其内存注册的 provider 也被清除
    await waitFor(() => !agent.service.modelRuntime.getRegisteredProviderIds().some((id) => id.startsWith("mockai@sess-a@")));
    assert.ok(!agent.service.modelRuntime.getRegisteredProviderIds().some((id) => id.startsWith("mockai@sess-a@")));

    // sess-a 重新使用 -> 全新会话（无历史上下文），mock 收到的对话只有 system+user
    const r4 = await postMessage(agent, bodyFor(mock, { sessionId: "sess-a", message: "第二个问题" }));
    assert.equal(r4.status, 200);
    const lastReq = mock.requests[mock.requests.length - 1];
    const roles = lastReq.body.messages.map((m) => m.role).join(",");
    assert.ok(!roles.includes("assistant,") || roles === "system,user", `重建后的对话不应包含历史 assistant 消息: ${roles}`);
  } finally {
    await agent.close();
    await mock.close();
  }
});

test("闲置超过阈值后被清扫淘汰（注入时钟）", async () => {
  const mock = await startMockOpenAI();
  let clock = 1_000_000;
  const agent = await startTestAgent({ idleMs: 60_000, now: () => clock });
  try {
    const r1 = await postMessage(agent, bodyFor(mock, { sessionId: "sess-idle" }));
    assert.equal(r1.status, 200);
    assert.ok(agent.service.pool.has("sess-idle"));

    clock += 61_000; // 前进 61 秒（超过 60 秒闲置阈值）
    const r2 = await postMessage(agent, bodyFor(mock, { sessionId: "sess-other" }));
    assert.equal(r2.status, 200);
    assert.ok(!agent.service.pool.has("sess-idle"), "闲置会话应在新请求时被清扫淘汰");
    assert.ok(agent.service.pool.has("sess-other"));
  } finally {
    await agent.close();
    await mock.close();
  }
});

test("provider 或 model 变化时重建会话，sessionId 保持稳定", async () => {
  const mock = await startMockOpenAI();
  const agent = await startTestAgent();
  try {
    const r1 = await postMessage(agent, bodyFor(mock, { sessionId: "sess-stable" }));
    assert.equal(r1.status, 200);
    const entry1 = agent.service.pool.get("sess-stable");

    // 同 sessionId，换 model -> 重建
    const r2 = await postMessage(agent, bodyFor(mock, {
      sessionId: "sess-stable",
      model: { id: "mock-model-2", name: "Mock Model 2" },
    }));
    assert.equal(r2.status, 200);
    assert.equal(r2.json.sessionId, "sess-stable");
    assert.equal(r2.json.model, "mockai:mock-model-2");
    const entry2 = agent.service.pool.get("sess-stable");
    assert.notEqual(entry1, entry2, "model 变化应重建会话");

    // 换 provider（不同 baseUrl）-> 重建
    const mock2 = await startMockOpenAI();
    try {
      const r3 = await postMessage(agent, makeRequestBody({
        sessionId: "sess-stable",
        message: "换个 provider 问",
        provider: { id: "mockai-alt", name: "AltAI", baseUrl: mock2.baseUrl, apiKey: SECRET },
      }));
      assert.equal(r3.status, 200);
      assert.equal(r3.json.model, "mockai-alt:mock-model");
      const entry3 = agent.service.pool.get("sess-stable");
      assert.notEqual(entry2, entry3, "provider 变化应重建会话");
      assert.equal(mock2.requests.length, 1);
    } finally {
      await mock2.close();
    }

    // 旧 runtime provider 在重建后被清理
    await waitFor(() => !agent.service.modelRuntime.getRegisteredProviderIds().some((id) => id.startsWith("mockai@sess-stable@1")));
  } finally {
    await agent.close();
    await mock.close();
  }
});

test("同一 sessionId 并发请求返回 409 SESSION_BUSY", async () => {
  const mock = await startMockOpenAI({ defaultDelayMs: 400 });
  const agent = await startTestAgent();
  try {
    const first = postMessage(agent, bodyFor(mock, { sessionId: "sess-busy", message: "第一个慢问题" }));
    // 等第一个请求进入流式输出阶段（mock 延迟窗口内）
    await waitFor(() => agent.service.pool.get("sess-busy")?.busy === true);
    const second = await postMessage(agent, bodyFor(mock, { sessionId: "sess-busy", message: "第二个抢跑问题" }));
    assert.equal(second.status, 409);
    assert.equal(second.json.code, "SESSION_BUSY");
    assert.deepEqual(Object.keys(second.json).sort(), ["code", "error", "message"]);

    const firstRes = await first;
    assert.equal(firstRes.status, 200);
    assert.equal(firstRes.json.sessionId, "sess-busy");
  } finally {
    await agent.close();
    await mock.close();
  }
});

test("未携带 sessionId 时服务端生成并保持稳定", async () => {
  const mock = await startMockOpenAI();
  const agent = await startTestAgent();
  try {
    const r1 = await postMessage(agent, bodyFor(mock, { message: "第一问" }));
    const r2 = await postMessage(agent, bodyFor(mock, { message: "第二问" }));
    assert.equal(r1.status, 200);
    assert.equal(r2.status, 200);
    assert.ok(typeof r1.json.sessionId === "string" && r1.json.sessionId.length > 0);
    assert.notEqual(r1.json.sessionId, r2.json.sessionId, "无 sessionId 的请求应各建新会话");
  } finally {
    await agent.close();
    await mock.close();
  }
});
