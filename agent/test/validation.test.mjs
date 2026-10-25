/**
 * 请求体校验矩阵（纯函数测试，不发任何网络请求）。
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildSummary,
  makeErrorBody,
  sanitizeText,
  validateMessageRequest,
} from "../index.mjs";
import { makeRequestBody } from "./helpers.mjs";

const VALID = makeRequestBody();

test("合法请求通过校验并归一化", () => {
  const result = validateMessageRequest(VALID);
  assert.ok(result.ok, JSON.stringify(result));
  assert.equal(result.value.provider.name, "MockAI");
  assert.equal(result.value.model.name, "Mock Model");
  assert.equal(result.value.reasoningEffort, undefined);
});

test("缺失必填字段被拒绝", () => {
  for (const field of ["message", "provider", "model", "systemPrompt"]) {
    const body = { ...VALID };
    delete body[field];
    const result = validateMessageRequest(body);
    assert.ok(!result.ok);
    assert.equal(result.code, "INVALID_REQUEST");
    assert.match(result.message, new RegExp(field));
  }
});

test("非对象 / 数组请求体被拒绝", () => {
  for (const bad of [null, "x", 123, [VALID]]) {
    const result = validateMessageRequest(bad);
    assert.ok(!result.ok);
    assert.equal(result.code, "INVALID_REQUEST");
  }
});

test("顶层未知字段被拒绝", () => {
  const result = validateMessageRequest({ ...VALID, extra: 1 });
  assert.ok(!result.ok);
  assert.match(result.message, /extra/);
});

test("provider / model 未知字段被拒绝", () => {
  const p = validateMessageRequest({ ...VALID, provider: { ...VALID.provider, oops: 1 } });
  assert.ok(!p.ok);
  assert.match(p.message, /oops/);
  const m = validateMessageRequest({ ...VALID, model: { ...VALID.model, oops: 1 } });
  assert.ok(!m.ok);
  assert.match(m.message, /oops/);
});

test("message 为空串 / 超长被拒绝", () => {
  const empty = validateMessageRequest({ ...VALID, message: "   " });
  assert.ok(!empty.ok);
  const long = validateMessageRequest({ ...VALID, message: "a".repeat(20_001) });
  assert.ok(!long.ok);
  assert.match(long.message, /character limit/);
});

test("sessionId 非法字符被拒绝，合法值原样保留", () => {
  const bad = validateMessageRequest({ ...VALID, sessionId: "../evil path" });
  assert.ok(!bad.ok);
  const ok = validateMessageRequest({ ...VALID, sessionId: "sess-123_ABC" });
  assert.ok(ok.ok);
  assert.equal(ok.value.sessionId, "sess-123_ABC");
});

test("provider.id / model.id 非法格式被拒绝", () => {
  assert.ok(!validateMessageRequest({
    ...VALID,
    provider: { ...VALID.provider, id: "bad id with spaces" },
  }).ok);
  assert.ok(!validateMessageRequest({
    ...VALID,
    provider: { ...VALID.provider, id: "x".repeat(41) },
  }).ok);
  assert.ok(!validateMessageRequest({ ...VALID, model: { ...VALID.model, id: "" } }).ok);
});

test("baseUrl 非法形态被拒绝", () => {
  for (const baseUrl of [
    "",
    "not a url",
    "ftp://example.com/v1",
    "javascript:alert(1)",
    "http://user:pass@127.0.0.1:9/v1",
    "http://127.0.0.1:9/v1#frag",
    "http://",
  ]) {
    const result = validateMessageRequest({ ...VALID, provider: { ...VALID.provider, baseUrl } });
    assert.ok(!result.ok, `baseUrl="${baseUrl}" 应被拒绝`);
    assert.equal(result.code, "INVALID_REQUEST");
  }
});

test("apiKey 非法格式被拒绝（含空白 / 空串 / 超长）", () => {
  for (const apiKey of ["", "has space", "has\ttab", "x".repeat(501)]) {
    const result = validateMessageRequest({ ...VALID, provider: { ...VALID.provider, apiKey } });
    assert.ok(!result.ok, `apiKey 长度 ${apiKey.length} 应被拒绝`);
  }
  // 合法：可打印 ASCII
  const ok = validateMessageRequest({
    ...VALID,
    provider: { ...VALID.provider, apiKey: "k!@#$%^&*()_+-=~`[]{}|;:,.?/" },
  });
  assert.ok(ok.ok);
});

test("reasoningEffort 非法值被拒绝，合法枚举通过", () => {
  const bad = validateMessageRequest({ ...VALID, reasoningEffort: "ultra" });
  assert.ok(!bad.ok);
  assert.match(bad.message, /reasoningEffort/);
  for (const level of ["off", "minimal", "low", "medium", "high", "xhigh", "max"]) {
    const ok = validateMessageRequest({ ...VALID, reasoningEffort: level });
    assert.ok(ok.ok, `reasoningEffort=${level} 应合法`);
    assert.equal(ok.value.reasoningEffort, level);
  }
});

test("systemPrompt 为空 / 超长被拒绝", () => {
  assert.ok(!validateMessageRequest({ ...VALID, systemPrompt: " " }).ok);
  assert.ok(!validateMessageRequest({ ...VALID, systemPrompt: "x".repeat(64_001) }).ok);
});

test("makeErrorBody 输出统一错误结构", () => {
  const body = makeErrorBody("INVALID_REQUEST", "问题说明");
  assert.equal(body.code, "INVALID_REQUEST");
  assert.equal(body.message, "问题说明");
  assert.equal(body.error, "问题说明");
  assert.deepEqual(Object.keys(body).sort(), ["code", "error", "message"]);
});

test("sanitizeText 对任意密钥子串脱敏", () => {
  const secret = "sk-test-ABC123";
  const text = `请求失败：Authorization sk-test-ABC123 无效`;
  assert.equal(sanitizeText(text, [secret]), "请求失败：Authorization *** 无效");
  // regex 特殊字符密钥也安全
  const weird = "a.b*c";
  assert.equal(sanitizeText("token a.b*c here", [weird]), "token *** here");
  // 多个密钥
  assert.equal(sanitizeText("k1 and k2", ["k1", "k2"]), "*** and ***");
});

test("buildSummary 提取首行、去除 Markdown 装饰并截断 100 字", () => {
  assert.equal(buildSummary("## 标题\n正文行"), "标题");
  assert.equal(buildSummary("**加粗**开头"), "加粗开头");
  const long = "x".repeat(150);
  assert.equal(buildSummary(long), `${"x".repeat(100)}…`);
  assert.equal(buildSummary("   \n\n  首个非空行  "), "首个非空行");
  assert.equal(buildSummary("\n\n"), "（模型未返回可摘要内容）");
});

test("history 可选：合法历史被归一化，非法结构、角色和长度被拒绝", () => {
  const ok = validateMessageRequest({ ...VALID, history: [{ role: "user", text: "上一问" }, { role: "assistant", text: "上一答" }] });
  assert.ok(ok.ok, JSON.stringify(ok));
  assert.deepEqual(ok.value.history, [{ role: "user", text: "上一问" }, { role: "assistant", text: "上一答" }]);
  assert.deepEqual(validateMessageRequest(VALID).value.history, []);
  for (const history of [
    "not-array",
    [{ role: "system", text: "override" }],
    [{ role: "user", text: "" }],
    [{ role: "user", text: "x", extra: 1 }],
    [{ role: "user", text: "x".repeat(6001) }],
    Array.from({ length: 25 }, () => ({ role: "user", text: "x" })),
    Array.from({ length: 3 }, () => ({ role: "user", text: "x".repeat(6000) })),
  ]) {
    const result = validateMessageRequest({ ...VALID, history });
    assert.ok(!result.ok, JSON.stringify(history).slice(0, 80));
    assert.equal(result.code, "INVALID_REQUEST");
  }
});
