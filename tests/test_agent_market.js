const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
const read = name => fs.readFileSync(path.join(ROOT, name), 'utf8');
const manifest = JSON.parse(read('agent/catalog/manifest.json'));
const kinds = ['teams', 'agents', 'skills', 'mcp', 'tools'];
const clone = value => value === undefined ? value : JSON.parse(JSON.stringify(value));
const flush = () => new Promise(resolve => setImmediate(resolve));

function entry(kind, id, overrides = {}) {
  const item = clone(manifest[kind].find(value => value.id === id));
  const value = {
    ...item, kind, version: manifest.version, source: clone(manifest.sources[item.sourceId]),
    status: 'unadapted', statusReason: 'NOT_CONNECTED', available: false, selectable: false,
    modelPolicy: 'Shared model configuration', permissions: ['Read-only research'], ...overrides,
  };
  if (kind === 'teams') {
    value.memberIds ||= (item.teamIds || []).flatMap(team => manifest.teams.find(value => value.id === team).memberIds);
    value.members = value.memberIds.map(id => entry('agents', id));
    value.teams = (item.teamIds || []).map(id => entry('teams', id));
  }
  if (kind === 'agents') {
    value.teams = manifest.teams.filter(team => (team.memberIds || []).includes(id)).map(team => ({
      ...clone(team), kind: 'teams', version: manifest.version, status: 'unadapted', statusReason: 'NOT_CONNECTED'
    }));
  }
  return value;
}
function listing(kind, items) {
  const directory = manifest[kind].filter(value => kind === 'teams' ? value.id === 'full-research' :
    kind === 'agents' ? value.id === 'default-assistant' : true);
  return {
    kind, version: manifest.version, items: items || directory.map(value => entry(kind, value.id)),
    counts: { teams: 1, agents: 1, skills: 3, mcp: 1, tools: 6 },
    ...(kind === 'agents' ? { defaultAgent: entry('agents', 'default-assistant') } : {}),
  };
}
function element() {
  return {
    value: '', innerHTML: '', textContent: '', attributes: {}, listeners: {}, delegated: {},
    isConnected: true,
    classList: { contains() { return false; }, toggle() {}, add() {}, remove() {} },
    setAttribute(key, value) { this.attributes[key] = String(value); },
    getAttribute(key) { return this.attributes[key] ?? null; },
    removeAttribute(key) { delete this.attributes[key]; },
    querySelectorAll() { return []; },
    addEventListener(key, fn) { (this.listeners[key] ||= []).push(fn); },
    fire(key, event = {}) { for (const fn of this.listeners[key] || []) fn(event); },
  };
}
function harness(initial = {}, confirmation = true) {
  const stored = clone(initial), requests = [], navigation = [], confirmations = [], replaced = [];
  const context = vm.createContext({ window: {}, setTimeout, clearTimeout,
    history: { replaceState(_state, _title, url) { replaced.push(url); } } });
  vm.runInContext(read('src/assets/js/core/utils.js'), context);
  vm.runInContext(read('src/assets/js/vendor/marked.umd.js'), context);
  vm.runInContext(read('src/assets/js/core/markdown.js'), context);
  const TA = context.window.TA;
  TA.store = { get: (key, fallback) => clone(stored[key] === undefined ? fallback : stored[key]),
    set: (key, value) => { stored[key] = clone(value); } };
  TA.router = { go: target => navigation.push(target) };
  TA.ui = { confirm: data => { confirmations.push(data); return Promise.resolve(confirmation); } };
  TA.on = (root, type, selector, fn) => { root.delegated[selector] = fn; };
  TA.services = { call(name, payload) {
    assert.match(name, /^market\.catalog\.(list|get)$/, 'browsing must not call model or configuration services');
    return new Promise((resolve, reject) => requests.push({ name, payload, resolve, reject }));
  }};
  vm.runInContext(read('src/assets/js/core/agent-context.js'), context);
  vm.runInContext(read('src/assets/js/pages/agent-market.js'), context);
  function mount(params = {}) {
    const nodes = {}, root = { isConnected: true, querySelector: selector => nodes[selector] ||= element() };
    const page = TA.pages.agentMarket(params);
    page.mount(root);
    return {
      root, page, nodes,
      html: () => nodes['#amResults'].innerHTML,
      // 模拟路由的复用通道：同一个根节点上只更新内容区，不重新 mount。
      update(params = {}) { TA.pages.agentMarket(params).update(root, params); },
      search(query, status = '') {
        nodes['#amSearch'].value = query; nodes['#amStatus'].value = status;
        nodes['#amFilters'].fire('submit', { preventDefault() {} });
      },
      use() { nodes['#amPage'].delegated['[data-use-entry]'](); },
    };
  }
  return { mount, TA, stored, requests, navigation, confirmations, replaced };
}

test('market has five categories and only reads its catalog when opened', async () => {
  const app = harness(), view = app.mount();
  assert.equal(app.requests.length, 1);
  assert.equal(app.requests[0].payload.kind, 'teams');
  for (const kind of kinds) assert.ok(view.page.html.includes('tab=' + kind));
  app.requests[0].resolve(listing('teams'));
  await flush();
  assert.equal((view.html().match(/data-entry-id=/g) || []).length, 1);
  assert.ok(view.html().includes('full-research'));
  assert.equal(app.navigation.length, 0);
});

test('agents pin the one canonical default even when filters match no research members', async () => {
  const app = harness(), view = app.mount({ tab: 'agents' });
  app.requests[0].resolve(listing('agents'));
  await flush();
  assert.equal((view.html().match(/data-entry-id="default-assistant"/g) || []).length, 1);
  assert.equal((view.html().match(/data-entry-id=/g) || []).length, 1);
  view.search('NO_MATCH', 'unadapted');
  assert.equal(app.requests[1].payload.query, 'NO_MATCH');
  assert.equal(app.requests[1].payload.status, 'unadapted');
  app.requests[1].resolve(listing('agents', []));
  await flush();
  assert.equal((view.html().match(/data-entry-id=/g) || []).length, 1);
  assert.ok(view.html().includes('default-assistant'));
});

test('a late response for the previous category cannot overwrite the reused page', async () => {
  const app = harness(), view = app.mount({ tab: 'teams' });
  view.update({ tab: 'skills' });
  assert.equal(app.requests.length, 2);
  app.requests[1].resolve(listing('skills'));
  await flush();
  const newest = view.html();
  assert.ok(newest.includes('earnings-analysis'));
  app.requests[0].resolve(listing('teams'));
  await flush();
  assert.equal(view.html(), newest, 'the delayed team payload must not replace the skills content');
  assert.ok(!view.html().includes('full-research'));
});

test('a late search result cannot overwrite a newer search on the same page', async () => {
  const app = harness(), view = app.mount({ tab: 'agents' });
  view.search('technical');
  app.requests[1].resolve(listing('agents', [entry('agents', 'ta-technical')]));
  await flush();
  const latest = view.html();
  app.requests[0].resolve(listing('agents', [entry('agents', 'ta-news')]));
  await flush();
  assert.equal(view.html(), latest);
  assert.ok(!view.html().includes('data-entry-id="ta-news"'));
});

test('late catalog responses and failures cannot alter a new page on a reused root', async () => {
  for (const fail of [false, true]) {
    const app = harness(), previous = app.mount(), current = app.mount({ tab: 'skills' });
    previous.root.querySelector = current.root.querySelector.bind(current.root);
    current.nodes['#amResults'].innerHTML = 'CURRENT_PAGE';
    if (fail) app.requests[0].reject(new Error('STALE_FAILURE'));
    else app.requests[0].resolve(listing('teams'));
    await flush();
    assert.equal(current.html(), 'CURRENT_PAGE');
    app.requests[1].resolve(listing('skills'));
    await flush();
    assert.ok(current.html().includes('earnings-analysis'));
  }
});

test('switching category reuses the mounted frame and only refreshes the content region', async () => {
  const app = harness(), view = app.mount({ tab: 'teams' });
  app.requests[0].resolve(listing('teams'));
  await flush();
  assert.ok(view.html().includes('full-research'));
  assert.equal(typeof view.page.update, 'function', 'the page must expose the in-place update entry for the router');
  view.update({ tab: 'skills' });
  assert.equal(app.requests.length, 2, 'the new category is loaded on the existing page');
  assert.equal(app.requests[1].payload.kind, 'skills');
  assert.equal(app.replaced.at(-1), '#/agent/market?tab=skills', 'the deep link follows the selected category');
  app.requests[1].resolve(listing('skills'));
  await flush();
  assert.ok(view.html().includes('earnings-analysis'));
  assert.ok(!view.html().includes('full-research'), 'the previous category content is replaced, not merged');
});

test('an update without a mounted frame is rejected so the router can repaint the page', () => {
  const app = harness();
  assert.throws(() => app.TA.pages.agentMarket({ tab: 'skills' })
    .update({ isConnected: true, querySelector: () => null }, { tab: 'skills' }));
});

test('a pending debounced search cannot load or rewrite the URL after leaving the page', async () => {
  const app = harness(), view = app.mount({ tab: 'teams' });
  app.requests[0].resolve(listing('teams'));
  await flush();
  const before = app.requests.length, url = app.replaced.at(-1);
  view.nodes['#amSearch'].value = '资金';
  view.nodes['#amSearch'].fire('input');
  // 模拟路由切走：根节点上不再有这块外框。
  view.root.querySelector = () => null;
  await new Promise(resolve => setTimeout(resolve, 300));
  assert.equal(app.requests.length, before, 'the debounced catalog request must not run after leaving the page');
  assert.equal(app.replaced.at(-1), url, 'the debounced load must not rewrite the URL after leaving the page');
});

test('unknown categories and malformed responses fail safely without invented capabilities', async () => {
  const app = harness(), unknown = app.mount({ tab: 'not-a-category' });
  assert.equal(app.requests.length, 0);
  assert.ok(unknown.html().includes('role="alert"'));
  const view = app.mount({ tab: 'skills' });
  app.requests[0].resolve({ kind: 'skills', items: [{ id: '../untrusted' }] });
  await flush();
  assert.ok(view.html().includes('role="alert"'));
  assert.ok(!view.html().includes('../untrusted'));
});

test('errors never render upstream text, secrets or internal paths', async () => {
  const app = harness(), view = app.mount({ kind: 'agents', id: 'unknown' });
  app.requests[0].reject(new Error('FAKE-SECRET C:\\internal\\path'));
  await flush();
  assert.ok(view.html().includes('role="alert"'));
  assert.doesNotMatch(view.html(), /FAKE-SECRET|internal/);
});

test('team network selects canonical groups and members without extra requests', async () => {
  const app = harness(), view = app.mount({ kind: 'teams', id: 'full-research' });
  app.requests[0].resolve({ entry: entry('teams', 'full-research') });
  await flush();
  for (const role of manifest.agents.slice(1)) {
    assert.ok(view.html().includes('data-network-member="' + role.id + '"'));
  }
  for (const group of ['analysts', 'researchers', 'trading', 'risk']) {
    assert.ok(view.html().includes('data-network-group="' + group + '"'));
  }
  view.nodes['#amPage'].delegated['[data-network-group]']({}, { getAttribute: () => 'trading' });
  assert.ok(view.nodes['#amNetworkDetail'].innerHTML.includes('ta-trader?fromTeam=full-research'));
  assert.ok(!view.nodes['#amNetworkDetail'].innerHTML.includes('ta-news?'));
  view.nodes['#amPage'].delegated['[data-network-member]']({}, { getAttribute: () => 'ta-news' });
  assert.ok(view.nodes['#amNetworkDetail'].innerHTML.includes('ta-news?fromTeam=full-research'));
  assert.ok(view.nodes['#amNetworkDetail'].innerHTML.includes('新闻及公告原文'));
  assert.equal(app.requests.length, 1);
});

test('unavailable members, Skills and mail connectors have no enabled use action', async () => {
  for (const [kind, id] of [['agents', 'ta-trader'], ['skills', 'earnings-analysis'], ['mcp', 'qq-mail']]) {
    const app = harness(), view = app.mount({ kind, id });
    app.requests[0].resolve({ entry: entry(kind, id) });
    await flush();
    assert.ok(view.html().includes('disabled'));
    assert.doesNotMatch(view.html(), /data-use-entry/);
    view.use();
    await flush();
    assert.equal(app.navigation.length, 0);
  }
});

test('available default selection returns to the original conversation without sending', async () => {
  const app = harness({ agentMarketContext: { path: '/agent?run=previous', hasConversation: true,
    executorType: 'agent', executorId: 'default-assistant' } });
  const view = app.mount({ kind: 'agents', id: 'default-assistant' });
  app.requests[0].resolve({ entry: entry('agents', 'default-assistant', {
    status: 'available', available: true, selectable: true
  }) });
  await flush();
  assert.ok(view.html().includes('data-use-entry'));
  view.use();
  await flush();
  assert.deepEqual(app.navigation, ['/agent?run=previous']);
  assert.equal(app.requests.length, 1);
  assert.equal(app.stored.agentMarketSelection.id, 'default-assistant');
});

test('missing model state links to configuration, not a pretend install or connection action', async () => {
  const app = harness(), view = app.mount({ kind: 'agents', id: 'default-assistant' });
  app.requests[0].resolve({ entry: entry('agents', 'default-assistant', { status: 'unconfigured' }) });
  await flush();
  assert.ok(view.html().includes('href="#/agent/config"'));
  assert.doesNotMatch(view.html(), /data-use-entry/);
  assert.equal(app.requests.length, 1);
});

test('a team missing its model links to configuration and explains its current state', async () => {
  const app = harness(), view = app.mount({ kind: 'teams', id: 'full-research' });
  app.requests[0].resolve({ entry: entry('teams', 'full-research', {
    status: 'unconfigured', statusReason: 'MODEL_REQUIRED', toggleable: true, enabled: true }) });
  await flush();
  assert.ok(view.html().includes('href="#/agent/config" class="am-primary"'));
  assert.ok(view.html().includes('MODEL_REQUIRED'));
  assert.ok(view.html().includes('data-entry-toggle'));
  assert.ok(!view.html().includes('data-use-entry'));
});

test('capability names and detail text are encoded and unsafe source links are discarded', async () => {
  const app = harness(), view = app.mount({ kind: 'agents', id: 'ta-trader' });
  app.requests[0].resolve({ entry: entry('agents', 'ta-trader', {
    name: '<img src=x onerror=alert(1)>', description: '<script>danger()</script>',
    inputs: ['<img src=x>'], source: { name: 'Untrusted', url: 'javascript:alert(1)' }
  }) });
  await flush();
  assert.doesNotMatch(view.html(), /<img|<script|href="javascript:/);
  assert.ok(view.html().includes('&lt;img'));
  assert.ok(view.html().includes('&lt;script&gt;'));
});

test('switching executor asks for a new conversation and transfers, not deletes, the draft', async () => {
  const app = harness({ agentMarketContext: { path: '/agent?run=team-history', hasConversation: true,
    executorType: 'team', executorId: 'full-research' },
    agentComposerDrafts: [{ path: '/agent?run=team-history', text: 'PRESERVE_ME' }] });
  const ok = await app.TA.agentContext.useEntry(entry('agents', 'default-assistant', { status: 'available', available: true, selectable: true }));
  assert.equal(ok, true);
  assert.equal(app.confirmations.length, 1);
  assert.equal(app.TA.agentContext.readDraft({}, ''), 'PRESERVE_ME');
  assert.equal(app.TA.agentContext.readDraft({ run: 'team-history' }, ''), 'PRESERVE_ME');
  assert.deepEqual(app.navigation, ['/agent']);
});

test('canceling an executor switch leaves drafts, history and selection unchanged', async () => {
  const initial = { agentMarketContext: { path: '/agent?run=previous', hasConversation: true,
    executorType: 'team', executorId: 'full-research' }, agentComposerDrafts: [{ path: '/agent?run=previous', text: 'KEEP' }] };
  const app = harness(initial, false);
  assert.equal(await app.TA.agentContext.useEntry(entry('agents', 'default-assistant', { status: 'available', available: true, selectable: true })), false);
  assert.deepEqual(app.stored, initial);
  assert.deepEqual(app.navigation, []);
});

test('draft storage is bounded, scoped and cannot supply an external return URL', () => {
  const app = harness({ agentMarketContext: { path: 'javascript:alert(1)' } });
  assert.equal(app.TA.agentContext.returnPath(), '/agent');
  for (let i = 0; i < 25; i++) app.TA.agentContext.saveDraft({ run: 'r' + i }, 'x'.repeat(1500));
  assert.equal(app.stored.agentComposerDrafts.length, 20);
  assert.equal(app.TA.agentContext.readDraft({ run: 'r24' }, '').length, 1000);
  assert.equal(app.TA.agentContext.readDraft({ run: 'r0' }, 'MISSING'), 'MISSING');
});

test('market assets, compatibility routes and explanatory terms are registered', () => {
  const index = read('src/index.html'), app = read('src/assets/js/app.js');
  for (const name of ['agent-context.js', 'agent-market.js', 'pages-agent-market.css']) assert.ok(index.includes(name + '?v='));
  assert.match(app, /R\.add\('\/agent\/plugins', redirect\('\/agent\/market\?tab=tools'\)/);
  const terms = harness().TA.TERMS;
  for (const name of ['Agent', 'Skills', 'MCP']) assert.ok(terms[name]);
});

test('the ready state is labelled 可使用 for users in both badge and filter', async () => {
  const app = harness(), view = app.mount({ kind: 'agents', id: 'default-assistant' });
  app.requests[0].resolve({ entry: entry('agents', 'default-assistant',
    { status: 'available', available: true, selectable: true }) });
  await flush();
  assert.match(view.html(), /am-status-available[^>]*><i aria-hidden="true"><\/i>可使用/);
  assert.ok(!view.html().includes('可提交'), 'the internal term must not reach the page');
  assert.ok(view.page.html.includes('<option value="available">可使用</option>'), 'the status filter uses the same word');
});

test('switchable teams keep both the switch and the use action; fixed members only show a switch', async () => {
  const app = harness(), view = app.mount({ kind: 'teams', id: 'full-research' });
  app.requests[0].resolve({ entry: entry('teams', 'full-research', {
    status: 'available', available: true, selectable: true, toggleable: true, enabled: true }) });
  await flush();
  assert.ok(view.html().includes('data-entry-toggle'));
  assert.ok(view.html().includes('data-use-entry'));
  const member = harness(), memberView = member.mount({ kind: 'agents', id: 'ta-news' });
  member.requests[0].resolve({ entry: entry('agents', 'ta-news', { status: 'in_team', toggleable: true, enabled: true }) });
  await flush();
  assert.ok(memberView.html().includes('data-entry-toggle'));
  assert.ok(!memberView.html().includes('data-use-entry'));
  assert.ok(memberView.html().includes('至少保留一位分析师'));
});

test('imported Skills show the inspection result and need explicit approval', async () => {
  const app = harness(), view = app.mount({ kind: 'skills', id: 'imp-value-check' });
  app.requests[0].resolve({ entry: {
    ...entry('skills', 'earnings-analysis'), id: 'imp-value-check', name: '<b>价值</b>', executor: 'method', imported: true,
    status: 'pending_review', statusReason: '待审核', source: { name: '用户导入的 Skill 包', url: '', version: '', license: '' },
    importRecord: { filename: 'v.zip', sha256: 'abc', status: 'pending', warnings: ['包含 1 个脚本'], storedFiles: ['SKILL.md'],
      skippedScripts: ['<script>run.py'], ignoredFiles: [], triggers: ['估值'] } } });
  await flush();
  const html = view.html();
  assert.ok(html.includes('导入检查结果'));
  assert.ok(html.includes('data-approve-import'));
  assert.ok(html.includes('data-delete-import'));
  assert.ok(html.includes('&lt;script&gt;run.py'));
  assert.ok(!html.includes('<b>价值</b>'));
  assert.ok(html.includes('待审核'));
  assert.ok(!html.includes('data-use-entry'));
});

test('the Skills list offers a controlled import panel', async () => {
  const app = harness(), view = app.mount({ tab: 'skills' });
  app.requests[0].resolve(listing('skills', [entry('skills', 'earnings-analysis', {
    executor: 'method', status: 'available', available: true, selectable: true, toggleable: true, enabled: true })]));
  await flush();
  assert.ok(view.html().includes('id="amImportFile"'));
  assert.ok(view.html().includes('ZIP · 不超过 1 MB · 包含 SKILL.md'));
});
