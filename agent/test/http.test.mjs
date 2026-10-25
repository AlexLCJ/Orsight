/**
 * HTTP 层行为：health、路由、方法、Content-Type、请求体大小、非法 JSON。
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { MAX_BODY_BYTES } from "../index.mjs";
import { makeRequestBody, postMessage, startTestAgent } from "./helpers.mjs";

test("GET /health 返回服务信息", async () => {
  const agent = await startTestAgent();
  try {
    const res = await fetch(`${agent.base}/health`);
    assert.equal(res.status, 200);
    const json = await res.json();
    assert.equal(json.status, "ok");
    assert.equal(json.service, "tradingassistant-agent");
    assert.equal(json.pid, process.pid);
    assert.equal(typeof json.sessions, "number");
    assert.ok(json.uptimeMs >= 0);
  } finally {
    await agent.close();
  }
});

test("未知路径返回 404 且错误结构完整", async () => {
  const agent = await startTestAgent();
  try {
    const res = await fetch(`${agent.base}/nope`);
    assert.equal(res.status, 404);
    const json = await res.json();
    assert.equal(json.code, "NOT_FOUND");
    assert.equal(json.error, json.message);
  } finally {
    await agent.close();
  }
});

test("GET /agent/message 与 POST /health 返回 405 + Allow 头", async () => {
  const agent = await startTestAgent();
  try {
    const get = await fetch(`${agent.base}/agent/message`);
    assert.equal(get.status, 405);
    assert.equal(get.headers.get("allow"), "POST");
    assert.equal((await get.json()).code, "METHOD_NOT_ALLOWED");

    const post = await fetch(`${agent.base}/health`, { method: "POST" });
    assert.equal(post.status, 405);
    assert.equal(post.headers.get("allow"), "GET");
    assert.equal((await post.json()).code, "METHOD_NOT_ALLOWED");
  } finally {
    await agent.close();
  }
});

test("非 application/json 的 Content-Type 返回 415", async () => {
  const agent = await startTestAgent();
  try {
    const res = await postMessage(agent, makeRequestBody(), { contentType: "text/plain" });
    assert.equal(res.status, 415);
    assert.equal(res.json.code, "UNSUPPORTED_MEDIA_TYPE");
    // application/json; charset=utf-8 应被接受（在 body 阶段才会失败）
    const res2 = await postMessage(agent, {}, { contentType: "application/json; charset=utf-8" });
    assert.equal(res2.status, 400); // 合法 JSON 但缺字段 -> INVALID_REQUEST
    assert.equal(res2.json.code, "INVALID_REQUEST");
  } finally {
    await agent.close();
  }
});

test("非法 JSON 返回 400 INVALID_REQUEST", async () => {
  const agent = await startTestAgent();
  try {
    const res = await postMessage(agent, null, { raw: "{not json" });
    assert.equal(res.status, 400);
    assert.equal(res.json.code, "INVALID_REQUEST");
    assert.match(res.json.message, /valid JSON/);
  } finally {
    await agent.close();
  }
});

test("超过大小上限的请求体返回 413", async () => {
  const agent = await startTestAgent();
  try {
    // 发送真实超限 body（512KB+），触发流式大小检测
    const huge = "x".repeat(MAX_BODY_BYTES + 1024);
    const res = await postMessage(agent, null, {
      raw: JSON.stringify({ ...makeRequestBody(), systemPrompt: huge }),
    });
    assert.equal(res.status, 413);
    assert.equal(res.json.code, "PAYLOAD_TOO_LARGE");
  } finally {
    await agent.close();
  }
});

test("校验失败返回 400 且错误结构统一（HTTP 层集成）", async () => {
  const agent = await startTestAgent();
  try {
    const res = await postMessage(agent, { message: "hi" });
    assert.equal(res.status, 400);
    const json = res.json;
    assert.equal(json.code, "INVALID_REQUEST");
    assert.deepEqual(Object.keys(json).sort(), ["code", "error", "message"]);
  } finally {
    await agent.close();
  }
});
