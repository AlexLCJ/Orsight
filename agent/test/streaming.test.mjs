import assert from 'node:assert/strict';
import { test } from 'node:test';
import { startTestAgent, startMockOpenAI, makeRequestBody } from './helpers.mjs';

test('Pi forwards text before the provider finishes and scrubs split secrets', async () => {
  const secret = 'FAKE-STREAM-KEY-123456789';
  let finish;
  const mock = await startMockOpenAI({ respond(_request, res) {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const chunk = content => res.write(`data: ${JSON.stringify({ id:'stream', object:'chat.completion.chunk', choices:[{ index:0, delta:{ content }, finish_reason:null }] })}\n\n`);
    res.write(`data: ${JSON.stringify({ id:'stream', object:'chat.completion.chunk', choices:[{ index:0, delta:{ reasoning_content:'PRIVATE_REASONING_MUST_NOT_STREAM' }, finish_reason:null }] })}\n\n`);
    chunk('# 实时回答\n\n' + '第一段已到达。'.repeat(12) + secret.slice(0, 12));
    let finished = false;
    finish = () => {
      if (finished) return;
      finished = true;
      chunk(secret.slice(12) + '\n第二段。');
      res.write(`data: ${JSON.stringify({ id:'stream', object:'chat.completion.chunk', choices:[{ index:0, delta:{}, finish_reason:'stop' }] })}\n\ndata: [DONE]\n\n`);
      res.end();
    };
    return true;
  } });
  const agent = await startTestAgent();
  try {
    const response = await fetch(agent.base + '/agent/message', { method:'POST', headers:{ 'content-type':'application/json', accept:'application/x-ndjson' },
      body:JSON.stringify(makeRequestBody({ provider:{ id:'mock', name:'Mock', baseUrl:mock.baseUrl, apiKey:secret } })) });
    assert.match(response.headers.get('content-type'), /ndjson/);
    const reader = response.body.getReader();
    const first = new TextDecoder().decode((await reader.read()).value);
    assert.match(first, /第一段/);
    assert.doesNotMatch(first, /"type":"result"|FAKE-STREAM-KEY/);
    finish();
    let rest = '';
    for (;;) { const part = await reader.read(); if (part.done) break; rest += new TextDecoder().decode(part.value); }
    const events = (first + rest).trim().split('\n').map(JSON.parse);
    assert.equal(events.at(-1).type, 'result');
    assert.match(events.at(-1).data.report.detail, /第二段/);
    assert.ok(!(first + rest).includes(secret));
    assert.ok(!(first + rest).includes('PRIVATE_REASONING_MUST_NOT_STREAM'));
    assert.match(events.filter(e => e.type === 'delta').map(e => e.text).join(''), /\*\*\*/);
  } finally { finish?.(); await agent.close(); await mock.close(); }
});
