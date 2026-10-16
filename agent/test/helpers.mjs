/**
 * 测试共享辅助：测试用 Agent 服务启动器 + 本地 mock OpenAI compatible 服务。
 * 全部仅使用回环地址与伪密钥，不接触任何真实密钥或外部网络。
 */

import http from "node:http";
import { createAgentService, startHttpServer } from "../index.mjs";

/**
 * 启动测试用 Agent 服务（临时端口 + 日志捕获）。
 */
export async function startTestAgent({ maxSessions = 20, idleMs = 30 * 60 * 1000, now } = {}) {
  const logs = [];
  const logger = {
    info: (m) => logs.push(m),
    warn: (m) => logs.push(m),
    error: (m) => logs.push(m),
  };
  const service = await createAgentService({ maxSessions, idleMs, logger, now });
  const server = await startHttpServer(service, { host: "127.0.0.1", port: 0 });
  const address = server.address();
  const base = `http://127.0.0.1:${address.port}`;
  return {
    service,
    server,
    base,
    logs,
    async close() {
      server.closeIdleConnections();
      await new Promise((resolve) => server.close(resolve));
      await service.close();
    },
  };
}

/**
 * 构造一条 OpenAI chat completion SSE 流式响应。
 * 必须包含 finish_reason（否则 Pi 的流解析会抛 "Stream ended without finish_reason"）。
 */
export function writeSseReply(res, { text = "MOCK_REPLY", finishReason = "stop", delayMs = 0 } = {}) {
  const chunks = [
    {
      id: "chatcmpl-mock",
      object: "chat.completion.chunk",
      choices: [{ index: 0, delta: { role: "assistant", content: "" }, finish_reason: null }],
    },
    {
      id: "chatcmpl-mock",
      object: "chat.completion.chunk",
      choices: [{ index: 0, delta: { content: text }, finish_reason: null }],
    },
    {
      id: "chatcmpl-mock",
      object: "chat.completion.chunk",
      choices: [{ index: 0, delta: {}, finish_reason: finishReason }],
    },
    {
      id: "chatcmpl-mock",
      object: "chat.completion.chunk",
      choices: [],
      usage: { prompt_tokens: 12, completion_tokens: 7, total_tokens: 19 },
    },
  ];
  res.writeHead(200, {
    "content-type": "text/event-stream",
    "cache-control": "no-cache",
  });
  if (delayMs > 0) {
    // 延迟发送最后一段，制造"正在流式输出"的窗口期
    for (const chunk of chunks.slice(0, 2)) res.write(`data: ${JSON.stringify(chunk)}\n\n`);
    setTimeout(() => {
      for (const chunk of chunks.slice(2)) res.write(`data: ${JSON.stringify(chunk)}\n\n`);
      res.write("data: [DONE]\n\n");
      res.end();
    }, delayMs);
  } else {
    for (const chunk of chunks) res.write(`data: ${JSON.stringify(chunk)}\n\n`);
    res.write("data: [DONE]\n\n");
    res.end();
  }
}

/**
 * 启动本地 mock OpenAI compatible 服务。
 * @param {object} options
 * @param {(req: {method,url,headers,body}, res: import("node:http").ServerResponse) => boolean|void} options.respond
 *   自定义响应钩子；返回 false 表示回退到默认 SSE 回复。默认回复文本可通过 options.defaultText 调整。
 */
export async function startMockOpenAI({ respond, defaultText = "这是模拟模型回复。以上内容仅供参考，不构成投资建议。", defaultDelayMs = 0 } = {}) {
  const requests = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      let body = null;
      try {
        body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      } catch {
        body = null;
      }
      const record = {
        method: req.method,
        url: req.url,
        headers: req.headers,
        body,
        at: Date.now(),
      };
      requests.push(record);
      const handled = respond ? respond(record, res) : undefined;
      if (handled !== false && handled !== true) {
        writeSseReply(res, { text: defaultText, delayMs: defaultDelayMs });
      }
    });
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });
  const { port } = server.address();
  return {
    server,
    port,
    baseUrl: `http://127.0.0.1:${port}/v1`,
    requests,
    async close() {
      server.closeIdleConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

/** 构造一个合法的 /agent/message 请求体（伪密钥，仅供本地 mock 使用）。 */
export function makeRequestBody(overrides = {}) {
  return {
    message: "请分析今日市场走势",
    provider: {
      id: "mockai",
      name: "MockAI",
      baseUrl: "http://127.0.0.1:9/v1",
      apiKey: "test-secret-key-0123456789abcdef",
    },
    model: { id: "mock-model", name: "Mock Model" },
    systemPrompt: "你是投研助手。回答末尾必须注明：以上内容仅供参考，不构成投资建议。",
    ...overrides,
  };
}

/** 发送 POST /agent/message。 */
export async function postMessage(agent, body, { contentType = "application/json", raw } = {}) {
  const payload = raw ?? JSON.stringify(body);
  const res = await fetch(`${agent.base}/agent/message`, {
    method: "POST",
    headers: { "content-type": contentType },
    body: payload,
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* 保留 null */
  }
  return { status: res.status, headers: res.headers, text, json };
}

/** 等待条件成立或超时（用于流式窗口期同步）。 */
export async function waitFor(predicate, { timeoutMs = 5000, intervalMs = 10 } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  return predicate();
}
