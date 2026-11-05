const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const test = require('node:test');
const { ReadableStream } = require('node:stream/web');
function services(fetch) {
  const window = { TA: {} };
  vm.runInNewContext(fs.readFileSync(require('node:path').join(__dirname, '../src/assets/js/core/services.js'), 'utf8'),
    { window, fetch, TextDecoder, AbortController, setTimeout, clearTimeout });
  return window.TA.services.configure({ mode:'http', apiBase:'/api' });
}
test('fetch delivers split UTF-8 deltas before completion and sends no callback in JSON', async () => {
  let output, request;
  const stream = new ReadableStream({ start(c) { output = c; } });
  const api = services(async (_url, options) => { request = options; return { ok:true, headers:{ get:()=> 'application/x-ndjson' }, body:stream }; });
  const deltas = [];
  const result = api.call('agent.message.send', { message:'你好' }, { onDelta: text => deltas.push(text) });
  await new Promise(resolve => setImmediate(resolve));
  const event = Buffer.from(JSON.stringify({ type:'delta', text:'中文🙂' }) + '\n');
  output.enqueue(event.subarray(0, event.length - 4));
  output.enqueue(event.subarray(event.length - 4));
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(deltas, ['中文🙂']);
  assert.deepEqual(JSON.parse(request.body), { message:'你好' });
  assert.equal(request.headers.Accept, 'application/x-ndjson');
  output.enqueue(Buffer.from(JSON.stringify({ type:'result', data:{ status:'complete' } }) + '\n'));
  output.close();
  assert.equal((await result).status, 'complete');
});
test('a truncated stream fails instead of treating partial text as a complete answer', async () => {
  const api = services(async () => ({ ok:true, headers:{ get:()=> 'application/x-ndjson' }, body:new ReadableStream({ start(c) {
    c.enqueue(Buffer.from('{"type":"delta","text":"partial"}\n')); c.close();
  } }) }));
  await assert.rejects(api.call('agent.message.send', {}, { onDelta() {} }), error => error.code === 'AGENT_BAD_RESPONSE');
});

test('data progress arrives independently of answer text and still completes the response', async () => {
  const updates=[], deltas=[];
  const api=services(async()=>({ok:true,headers:{get:()=> 'application/x-ndjson'},body:new ReadableStream({start(c){
    c.enqueue(Buffer.from('{"type":"status","phase":"retrieving","label":"正在查找财报与公告"}\n'));
    c.enqueue(Buffer.from('{"type":"delta","text":"回答正文"}\n'));
    c.enqueue(Buffer.from('{"type":"result","data":{"status":"complete"}}\n')); c.close();
  }})}));
  const result=await api.call('agent.message.send',{}, {onDelta:t=>deltas.push(t),onStatus:s=>updates.push(s)});
  assert.equal(result.status,'complete');
  assert.deepEqual(deltas,['回答正文']);
  assert.equal(updates[0].label,'正在查找财报与公告');
});
test('terminal stream errors and legacy JSON responses use the existing error/result contract', async () => {
  const api = services(async () => ({ ok:true, headers:{ get:()=> 'application/x-ndjson' }, body:new ReadableStream({ start(c) {
    c.enqueue(Buffer.from('{"type":"error","status":502,"data":{"code":"PROVIDER_UNAVAILABLE","message":"safe"}}\n')); c.close();
  } }) }));
  await assert.rejects(api.call('agent.message.send', {}, { onDelta() {} }), error => error.detail.code === 'PROVIDER_UNAVAILABLE');
  const legacy = services(async () => ({ ok:true, headers:{ get:()=> 'application/json' }, text:async()=> '{"status":"complete"}' }));
  assert.equal((await legacy.call('agent.message.send', {}, { onDelta() {} })).status, 'complete');
});
