const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const test = require('node:test');
const file = require('node:path').join(__dirname, '../src/assets/js/core/agent-suggestions.js');
function build(options = {}) {
  const window = { TA: {} };
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), { window, Date });
  return window.TA.agentSuggestions.build({ now: Date.parse('2026-11-04T14:00:00+08:00'), ...options });
}
const market = { source: '腾讯财经公开网页行情', retrievedAt: '2026-11-04T13:53:00+08:00',
  indices: [{ name:'上证指数', pct:2.16 }, { name:'深证成指', pct:4.22 }, { name:'创业板指', pct:6.4 }],
  summary:{up:4667,down:779,flat:132},
  stocks:[{code:'600519',name:'贵州茅台',pct:-2.27},{code:'300750',name:'宁德时代',pct:3.8}] };
test('broad gains produce a grounded rising-market question rather than a fixed falling-sector premise',()=>{
  const result=build({snapshot:market});
  assert.equal(result.items.length,3);
  assert.match(result.items[0].text,/上涨|普涨/);
  assert.match(result.items[0].reason,/4667/);
  assert.doesNotMatch(JSON.stringify(result),/半导体板块为什么下跌|实时|资金流入/);
});
test('declines and index versus breadth divergence change the market question',()=>{
  const falling=build({snapshot:{...market,indices:[{name:'上证指数',pct:-2}],summary:{up:500,down:4500,flat:10}}});
  assert.match(falling.items[0].text,/下跌|回落/);
  const diverging=build({snapshot:{...market,summary:{up:500,down:4500,flat:10}}});
  assert.match(diverging.items[0].text,/分化|背离|指数.*个股/);
});
test('saved watchlists and recent user questions shape distinct suggestions and duplicate sessions do not amplify interest',()=>{
  const result=build({snapshot:market,watchlists:[{items:['600519']}],
    records:[{sessionId:'s1',question:'宁德时代财报',updatedAtISO:'2026-11-04T12:00:00+08:00'}],
    sessions:[{sessionId:'s1',title:'宁德时代财报',updatedAt:'2026-11-04T12:00:00+08:00'}]});
  assert.ok(result.items.some(i=>/贵州茅台/.test(i.text)&&/自选/.test(i.reason)));
  assert.ok(result.items.some(i=>/宁德时代/.test(i.text)&&/对话/.test(i.reason)));
  assert.equal(new Set(result.items.map(i=>i.text)).size,3);
});
test('missing, demo and old data never claim a current rising or falling market',()=>{
  for (const snapshot of [null,{...market,source:{kind:'demo'}},{...market,retrievedAt:'2026-10-01T12:00:00+08:00'}]) {
    const result=build({snapshot});
    assert.doesNotMatch(JSON.stringify(result),/今天.*普涨|今日.*下跌|实时/);
    assert.ok(result.notice);
  }
  assert.doesNotMatch(JSON.stringify(build()),/贵州茅台|宁德时代|你关注/);
});
test('changing the batch rotates grounded questions while the same inputs stay stable',()=>{
  const first=build({snapshot:market});
  assert.equal(JSON.stringify(first),JSON.stringify(build({snapshot:market})));
  const next=build({snapshot:market,batch:1});
  assert.notEqual(first.items.map(i=>i.text).join(),next.items.map(i=>i.text).join());
});
