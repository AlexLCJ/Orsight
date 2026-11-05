/* Independent「研究」module removal: no page shell, no dead entries, shared notification styles kept. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const ROOT = path.resolve(__dirname, '..');
const read = name => fs.readFileSync(path.join(ROOT, name), 'utf8');
const exists = name => fs.existsSync(path.join(ROOT, name));

test('independent research pages and their dedicated assets are gone', () => {
  assert.equal(exists('src/assets/js/pages/research.js'), false);
  assert.equal(exists('src/assets/css/pages-research.css'), false);
  const index = read('src/index.html');
  assert.ok(!index.includes('pages/research.js'), 'index.html must not load the removed page script');
  assert.ok(!index.includes('pages-research.css'), 'index.html must not load the removed page stylesheet');
  assert.ok(index.includes('assets/css/pages.css?v='), 'the shared stylesheet must stay loaded');
});

test('the top navigation no longer offers 研究 while Agent stays', () => {
  const shell = read('src/assets/js/components/shell.js');
  assert.ok(!/key:\s*'research'/.test(shell), 'research must not be a first-level module');
  for (const label of ['研报中心', '新闻舆情', '我的关注']) assert.ok(!shell.includes(label), label + ' must leave the navigation');
  assert.match(shell, /key:\s*'agent', name: 'Agent'/);
  assert.match(shell, /name: '投研智能助手'/);
});

test('old /research bookmarks redirect to the assistant instead of rendering a page', () => {
  const app = read('src/assets/js/app.js');
  assert.ok(!/h\(P\.research/.test(app), 'no research page handlers may be registered');
  assert.match(app, /R\.add\('\/research', redirect\('\/agent'\)/);
  assert.match(app, /R\.add\('\/research\/:page', redirect\('\/agent'\)/);
  assert.match(app, /R\.add\('\/agent', h\(P\.agentAssistant\)/);
});

test('dedicated research mocks, service placeholders and follows data are removed', () => {
  const services = read('src/assets/js/core/services.js');
  const mock = read('src/assets/js/data/mock.js');
  const store = read('src/assets/js/core/store.js');
  for (const name of ['research.news', 'ai.research.ask', 'research.report.get']) {
    assert.ok(!services.includes("'" + name + "'"), name + ' must not be registered');
  }
  // 投研专家团与证据能力仍在 Agent 中使用，不能按 research 关键字批量删除。
  for (const name of ['research.run.create', 'research.run.get', 'research.run.cancel']) {
    assert.ok(services.includes("'" + name + "'"), name + ' must stay');
  }
  assert.ok(!/mock\.news\s*=\s*function/.test(mock), 'mock.news is only used by the removed pages');
  assert.ok(/mock\.reports\s*=\s*function/.test(mock), 'mock.reports still feeds the stock detail tab');
  assert.ok(!/follows: function/.test(store), 'follows only belonged to 我的关注');
});

test('removed pages no longer leave dead links or placeholder entries', () => {
  const market = read('src/assets/js/pages/market.js');
  for (const name of ['#/research', '查看全部研报', '去研报中心', 'AI 研报速读']) {
    assert.ok(!market.includes(name), name + ' must not remain in the stock detail page');
  }
  // 个股页的实际上下文提问：把股票名/代码带进助手而不是跳到旧页面。
  assert.match(market, /data-ask-stock/);
  assert.match(market, /TA\.agentContext\.saveDraft\(\{\}, '帮我梳理 '/);
  assert.match(market, /TA\.router\.go\('\/agent'\)/);
});

test('notification and settings styles moved to pages.css so system pages keep their layout', () => {
  const css = read('src/assets/css/pages.css');
  for (const selector of ['.rs-news-item', '.rs-news-item:first-child', '.rs-news-item.unread',
    '.rs-nw-title', '.rs-nw-meta', '.nt-unread-dot', '.sy-sec-label', '.sy-term-grid']) {
    assert.ok(css.includes(selector), selector + ' must move with the shared styles');
  }
  const system = read('src/assets/js/pages/system.js');
  assert.match(system, /class="rs-news-item/);
  assert.match(system, /class="rs-nw-title"/);
  assert.match(system, /pages\.css/);
});
