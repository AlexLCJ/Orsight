const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
const read = name => fs.readFileSync(path.join(ROOT, name), 'utf8');
const flush = () => new Promise(resolve => setImmediate(resolve));

function harness() {
  const calls = { services: [], routed: [], modals: [], toasts: [] };
  const strategies = [
    { id: 'st_ma', name: '均线金叉（MA5/20）', desc: 'MA5 上穿 MA20 买入', tags: ['模板'], status: 'off',
      freq: '日', pool: '自选', ret: 0, annual: 0, drawdown: 0, winRate: 0, runs: 0,
      buy: [{ text: 'MA5 上穿 MA20 买入（金叉）' }], sell: [{ text: 'MA5 下穿 MA20 卖出（死叉）' }],
      position: { single: 15, total: 90, holdCount: 1 } },
    { id: 'st_price', name: '回踩均线买入法', desc: '回踩 20 日线买入', tags: ['自创'], status: 'on',
      freq: '日', pool: '沪深300', ret: 23.6, annual: 19.2, drawdown: -13.8, winRate: 56.2, runs: 12,
      buy: [{ text: '收盘价回踩 20 日均线（偏差 < 2%）' }],
      sell: [{ text: '收盘价跌破 10 日均线' }, { text: '止盈 +20%' }, { text: '止损 -8%' }],
      position: { single: 15, total: 90, holdCount: 8 } }
  ];
  let delegated = {};
  const window = {};
  const context = vm.createContext({ window, Promise, setTimeout, clearTimeout, console });
  vm.runInContext(read('src/assets/js/core/utils.js'), context);
  const TA = window.TA;
  TA.icon = () => '';
  TA.svg = () => '';
  TA.uid = () => 'handoff-1';
  TA.store = { strategies: () => strategies };
  TA.router = { go: target => calls.routed.push(target) };
  TA.ui = {
    empty: () => '',
    confirm: () => Promise.resolve(true),
    modal: options => calls.modals.push(options),
    toast: options => calls.toasts.push(options)
  };
  TA.services = { call: (name, payload) => {
    calls.services.push({ name, payload });
    return Promise.resolve({ draftId: 'sd_0123456789ab' });
  } };
  TA.on = (root, type, selector, fn) => { delegated[selector] = fn; };
  vm.runInContext(read('src/assets/js/pages/strategies.js'), context);
  return { TA, calls, strategies, delegated: () => delegated, reset() { delegated = {}; } };
}

function click(app, id) {
  app.delegated()['[data-act]']({ stopPropagation() {} }, {
    getAttribute(name) { return name === 'data-id' ? id : (name === 'data-act' ? 'bt' : ''); },
    disabled: false
  });
}

test('a strategy that is exactly a MA cross opens an assistant draft with its version', async () => {
  const app = harness();
  TA_pages(app).strategies().mount({ querySelector() { return {}; } });
  click(app, 'st_ma');
  await flush();
  assert.equal(app.calls.services.length, 1);
  assert.equal(app.calls.services[0].name, 'strategy.draft.create');
  assert.deepEqual(JSON.parse(JSON.stringify(app.calls.services[0].payload.params)), { fast: 5, slow: 20 });
  assert.equal(app.calls.services[0].payload.source.kind, 'strategy');
  assert.equal(app.calls.services[0].payload.source.strategyId, 'st_ma');
  assert.equal(app.calls.services[0].payload.source.strategyName, '均线金叉（MA5/20）');
  assert.deepEqual(app.calls.routed, ['/agent?draft=sd_0123456789ab']);
  assert.equal(app.calls.modals.length, 0);
});

test('a Demo strategy outside the v1 rule scope is explained and never silently converted', async () => {
  const app = harness();
  TA_pages(app).strategies().mount({ querySelector() { return {}; } });
  click(app, 'st_price');
  await flush();
  assert.equal(app.calls.services.length, 0, 'unsupported rules must not create a draft or job');
  assert.equal(app.calls.routed.length, 0);
  assert.equal(app.calls.modals.length, 1);
  const text = JSON.stringify(app.calls.modals[0]);
  assert.match(text, /均线交叉/);
  assert.match(text, /不会用默认均线代替/);
});

function TA_pages(app) {
  return app.TA.pages;
}
