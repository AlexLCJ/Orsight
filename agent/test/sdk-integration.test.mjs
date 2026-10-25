/**
 * Pi SDK 集成验证：用本地 mock OpenAI compatible 服务证明 session.prompt 实际经过
 * @earendil-works/pi-coding-agent 的完整链路（模型注册 -> 内存密钥注入 -> 系统提示词
 * 组装 -> OpenAI 流式请求 -> 回复提取），并验证内部契约的成功响应结构。
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  makeRequestBody,
  postMessage,
  startMockOpenAI,
  startTestAgent,
} from "./helpers.mjs";

const SECRET = "test-secret-key-0123456789abcdef";
const SYSTEM_PROMPT = "你是投研助手。回答末尾必须注明：以上内容仅供参考，不构成投资建议。";
const MOCK_REPLY = "今日市场窄幅震荡，量能萎缩。以上内容仅供参考，不构成投资建议。";

function bodyFor(mock, overrides = {}) {
  return makeRequestBody({
    message: "请分析今日市场走势",
    provider: { id: "mockai", name: "MockAI", baseUrl: mock.baseUrl, apiKey: SECRET },
    model: { id: "mock-model", name: "Mock Model" },
    systemPrompt: SYSTEM_PROMPT,
    ...overrides,
  });
}

test("完整链路：经 Pi SDK 的成功请求与响应契约", async () => {
  const mock = await startMockOpenAI({ defaultText: MOCK_REPLY });
  const agent = await startTestAgent();
  try {
    const res = await postMessage(agent, bodyFor(mock, { sessionId: "sdk-e2e" }));
    assert.equal(res.status, 200, res.text);
    const json = res.json;

    // ---- 内部契约：成功响应结构 ----
    assert.equal(json.sessionId, "sdk-e2e");
    assert.equal(json.status, "complete");
    assert.equal(json.type, "report");
    assert.equal(json.report.detail, MOCK_REPLY);
    assert.equal(json.report.summary, "今日市场窄幅震荡，量能萎缩。以上内容仅供参考，不构成投资建议。".slice(0, 100));
    assert.deepEqual(json.report.sources, [
      { title: "模型回答 · MockAI（Mock Model）", type: "model" },
    ]);
    assert.equal(json.model, "mockai:mock-model");

    // ---- mock 侧：证明请求确实由 Pi SDK 发出 ----
    assert.equal(mock.requests.length, 1, "应恰好发出一次模型请求");
    const req = mock.requests[0];
    // OpenAI compatible 端点与鉴权头（内存密钥经 setRuntimeApiKey 注入）
    assert.equal(req.method, "POST");
    assert.equal(req.url, "/v1/chat/completions");
    assert.equal(req.headers.authorization, `Bearer ${SECRET}`);
    // OpenAI 流式参数由 Pi 的 openai-completions 适配器生成
    assert.equal(req.body.model, "mock-model");
    assert.equal(req.body.stream, true);
    assert.deepEqual(req.body.stream_options, { include_usage: true });

    // ---- 系统提示词：经 ResourceLoader 注入 Pi 组合后的 preamble ----
    const messages = req.body.messages;
    assert.ok(Array.isArray(messages) && messages.length >= 2);
    assert.equal(messages[0].role, "system");
    const systemText = typeof messages[0].content === "string"
      ? messages[0].content
      : JSON.stringify(messages[0].content);
    assert.ok(systemText.includes(SYSTEM_PROMPT), "系统提示词必须包含请求中的投研提示词");
    // 用户问题作为 user 消息送达
    const userMsg = messages.find((m) => m.role === "user");
    assert.ok(userMsg, "应包含 user 消息");
    const userText = typeof userMsg.content === "string"
      ? userMsg.content
      : JSON.stringify(userMsg.content);
    assert.ok(userText.includes("请分析今日市场走势"));

    // ---- 零工具：Pi noTools 生效，声明给模型的工具集为空 ----
    assert.equal(req.body.tools, undefined, "不得向模型声明任何工具");
  } finally {
    await agent.close();
    await mock.close();
  }
});

test("同 sessionId 多轮对话保留上下文（历史 user/assistant 消息随请求送出）", async () => {
  const mock = await startMockOpenAI({ defaultText: MOCK_REPLY });
  const agent = await startTestAgent();
  try {
    const r1 = await postMessage(agent, bodyFor(mock, { sessionId: "sdk-ctx", message: "第一问：宏观面如何？" }));
    assert.equal(r1.status, 200, r1.text);
    const r2 = await postMessage(agent, bodyFor(mock, { sessionId: "sdk-ctx", message: "第二问：那行业配置呢？" }));
    assert.equal(r2.status, 200, r2.text);
    assert.equal(r2.json.sessionId, "sdk-ctx");

    assert.equal(mock.requests.length, 2);
    const secondMessages = mock.requests[1].body.messages;
    const allText = JSON.stringify(secondMessages);
    assert.ok(allText.includes("第一问：宏观面如何？"), "第二轮请求应包含第一轮 user 消息");
    assert.ok(allText.includes(MOCK_REPLY), "第二轮请求应包含第一轮 assistant 回复");
    const userCount = secondMessages.filter((m) => m.role === "user").length;
    assert.equal(userCount, 2, "应包含两轮 user 消息");
    assert.equal(r2.json.report.detail, MOCK_REPLY);
  } finally {
    await agent.close();
    await mock.close();
  }
});

test("reasoningEffort=high 时 reasoning_effort 透传给 OpenAI 兼容端点", async () => {
  const mock = await startMockOpenAI({ defaultText: MOCK_REPLY });
  const agent = await startTestAgent();
  try {
    const res = await postMessage(agent, bodyFor(mock, { sessionId: "sdk-effort", reasoningEffort: "high" }));
    assert.equal(res.status, 200, res.text);
    const req = mock.requests[mock.requests.length - 1];
    assert.equal(req.body.reasoning_effort, "high", "Pi 应将 thinking level 映射为 reasoning_effort");
  } finally {
    await agent.close();
    await mock.close();
  }
});

test("上游流异常中断时返回 502 且错误结构完整", async () => {
  const mock = await startMockOpenAI({
    respond: (req, res) => {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write("data: {\"error\":\"boom\"}\n\n");
      res.destroy(); // 模拟流中断
      return true;
    },
  });
  const agent = await startTestAgent();
  try {
    const res = await postMessage(agent, bodyFor(mock, { sessionId: "sdk-broken" }));
    assert.equal(res.status, 502, res.text);
    assert.equal(res.json.code, "PROVIDER_UNAVAILABLE");
    assert.deepEqual(Object.keys(res.json).sort(), ["code", "error", "message"]);
    assert.ok(!res.text.includes(SECRET));
  } finally {
    await agent.close();
    await mock.close();
  }
});

test("新建会话时用服务端历史恢复上下文，已有会话不重复注入", async () => {
  const mock = await startMockOpenAI({ defaultText: MOCK_REPLY });
  const agent = await startTestAgent();
  const history = [{ role: "user", text: "HISTORY_Q_宁德时代" }, { role: "assistant", text: "HISTORY_A_先看财报" }];
  try {
    const r1 = await postMessage(agent, bodyFor(mock, { sessionId: "sdk-restore", message: "继续说风险", history }));
    assert.equal(r1.status, 200, r1.text);
    assert.equal(r1.json.contextRestored, true);
    const first = JSON.stringify(mock.requests[0].body.messages);
    assert.ok(first.includes("HISTORY_Q_宁德时代") && first.includes("HISTORY_A_先看财报"));
    assert.ok(first.includes("继续说风险"));
    const r2 = await postMessage(agent, bodyFor(mock, { sessionId: "sdk-restore", message: "第二问", history }));
    assert.equal(r2.status, 200, r2.text);
    assert.equal(r2.json.contextRestored, false, "live sessions already hold the context");
    const userTexts = mock.requests[1].body.messages.filter((m) => m.role === "user").map((m) => JSON.stringify(m.content));
    assert.equal(userTexts.filter((t) => t.includes("HISTORY_Q_宁德时代")).length, 1, "history is injected only once");
  } finally {
    await agent.close();
    await mock.close();
  }
});
