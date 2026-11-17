const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
const read = name => fs.readFileSync(path.join(ROOT, name), 'utf8');
const flush = () => new Promise(resolve => setImmediate(resolve));
const clone = value => value === undefined ? value : JSON.parse(JSON.stringify(value));

function element() {
  const classes = new Set();
  const children = {};
  return {
    value: '', innerHTML: '', textContent: '', hidden: false, disabled: false,
    style: {}, attributes: {}, listeners: {}, delegated: {}, scrollHeight: 80,
    classList: {
      add(name) { classes.add(name); },
      remove(name) { classes.delete(name); },
      contains(name) { return classes.has(name); },
      toggle(name, force) {
        const active = force === undefined ? !classes.has(name) : force;
        if (active) classes.add(name); else classes.delete(name);
        return active;
      }
    },
    setAttribute(name, value) { this.attributes[name] = String(value); },
    getAttribute(name) { return this.attributes[name]; },
    querySelector(selector) { return children[selector] ||= element(); },
    addEventListener(name, fn) { (this.listeners[name] ||= []).push(fn); },
    focus() { this.focused = true; },
    fire(name, event = {}) {
      for (const fn of this.listeners[name] || []) fn(event);
    }
  };
}

function harness(options = {}) {
  const stored = { agentDemoModel: 'review:mock', ...(options.stored || {}) };
  const requests = [];
  const modelRequests = [];
  const catalogRequests = [];
  const research = [];
  const draftCalls = [];
  const jobCalls = [];
  const timers = [];
  const confirms = [];
  const extra = [];
  const sessionGets = [];
  let uid = 0;
  const window = { matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) };
  const context = vm.createContext({
    window, URL, history: { replaceState() {} }, requestAnimationFrame: fn => fn(),
    setTimeout: (fn, ms) => { timers.push(fn); return timers.length; }, clearTimeout() {},
  });
  vm.runInContext(read('src/assets/js/core/utils.js'), context);
  vm.runInContext(read('src/assets/js/vendor/marked.umd.js'), context);
  vm.runInContext(read('src/assets/js/core/markdown.js'), context);
  const TA = window.TA;
  TA.uid = () => 'review-' + (++uid);
  TA.icon = () => '';
  TA.router = { go() {} };
  TA.ui = { toast() {}, confirm(opt) { confirms.push(opt); return Promise.resolve(options.confirm !== false); } };
  TA.store = {
    get: (key, fallback) => clone(stored[key] === undefined ? fallback : stored[key]),
    set: (key, value) => { stored[key] = clone(value); },
    update(key, fn, fallback) { this.set(key, fn(this.get(key, fallback))); },
    strategies: () => [],
  };
  vm.runInContext(read('src/assets/js/core/agent-context.js'), context);
  TA.on = (root, type, selector, fn) => { root.delegated[selector] = fn; };
  TA.services = { call(name, payload, streamOptions) {
    if (name === 'agent.models.list') {
      if (options.deferModels) return new Promise((resolve, reject) => modelRequests.push({ resolve, reject }));
      if (options.modelError) return Promise.reject(options.modelError);
      return Promise.resolve({ models: options.models || [
        { id: 'review:mock', name: 'Mock', providerName: 'Review Mock', hasKey: true }
      ] });
    }
    if (name === 'market.catalog.list') {
      catalogRequests.push(payload);
      return Promise.resolve({ kind: payload.kind, items: (options.catalogs && options.catalogs[payload.kind]) || options.skills || [] });
    }
    if (name.startsWith('research.run.')) {
      return new Promise((resolve, reject) => research.push({ name, payload, resolve, reject }));
    }
    if (name === 'agent.session.list') return Promise.resolve(options.sessions || []);
    if (name === 'agent.session.get') {
      sessionGets.push(payload);
      const session = options.session;
      if (!session) return Promise.reject(new Error('missing'));
      return Promise.resolve(session.strategyDrafts
        ? Object.assign({}, session, { strategyDrafts: session.strategyDrafts }) : session);
    }
    if (name === 'strategy.draft.get') {
      return options.draft ? Promise.resolve(options.draft) : Promise.reject({ code: 'HTTP_404', detail: { message: 'missing' } });
    }
    if (name === 'strategy.draft.create' || name === 'strategy.draft.confirm') {
      return new Promise((resolve, reject) => draftCalls.push({ name, payload, resolve, reject }));
    }
    if (name === 'backtest.job.get') {
      return new Promise((resolve, reject) => jobCalls.push({ payload, resolve, reject }));
    }
    if (['agent.capability.match', 'agent.stock.resolve', 'market.entry.setEnabled'].includes(name)) {
      return new Promise((resolve, reject) => extra.push({ name, payload, resolve, reject }));
    }
    assert.equal(name, 'agent.message.send');
    return new Promise((resolve, reject) => requests.push({ payload, options: streamOptions, resolve, reject }));
  }};
  if (options.snapshot || options.deferSnapshot) TA.marketLive = {
    snapshot: () => options.snapshot || null,
    ensure: () => options.deferSnapshot || Promise.resolve(options.snapshot)
  };
  vm.runInContext(read('src/assets/js/core/agent-suggestions.js'), context);
  vm.runInContext(read('src/assets/js/core/agent-picker.js'), context);
  vm.runInContext(read('src/assets/js/pages/agent-research.js'), context);
  vm.runInContext(read('src/assets/js/pages/strategy-draft.js'), context);
  vm.runInContext(read('src/assets/js/pages/agent.js'), context);

  function mount(params = {}) {
    const nodes = {};
    const root = {
      isConnected: true, delegated: {}, addEventListener() {},
      querySelector(selector) { return nodes[selector] ||= element(); },
    };
    const page = TA.pages.agentAssistant(params);
    page.mount(root);
    root.delegated = nodes['#agStage'].delegated;
    return {
      page, root, nodes,
      send(question) {
        nodes['#agQuestion'].value = question;
        nodes['#agQuestion'].fire('input');
        nodes['#agSend'].fire('click');
      },
      feed() { return nodes['#agFeed'].innerHTML; },
      async pick(kind, id) {
        const menu = nodes['#agToolsMenu'];
        if (!menu.innerHTML.includes('id="agPicker-' + kind + '"')) {
          menu.delegated['[data-picker-kind]']({}, { getAttribute: () => kind });
          await flush();
        }
        menu.delegated['[data-picker-entry]']({}, { getAttribute: name => name === 'data-picker-entry' ? id : kind });
        await flush();
      },
      editFailed(index) {
        assert.ok(root.delegated['[data-edit-failed]'], 'failed questions must be editable');
        root.delegated['[data-edit-failed]']({}, { getAttribute: () => String(index) });
      },
    };
  }
  return { mount, stored, requests, modelRequests, catalogRequests, research, draftCalls, jobCalls, timers,
    confirms, extra, sessionGets, TA };
}

function answer(detail, sources = [{ title: 'Mock model', type: 'model' }]) {
  return { status: 'complete', sessionId: 'review-session',
    report: { summary: 'SUMMARY_ONLY', detail, sources } };
}

test('welcome recommendations use market breadth, saved watchlists and history without a model call', async () => {
  const app = harness({ snapshot: { source:'腾讯财经',retrievedAt:new Date().toISOString(),
    indices:[{name:'上证指数',pct:2}],summary:{up:4667,down:779,flat:132},
    stocks:[{code:'600519',name:'贵州茅台',pct:-2},{code:'300750',name:'宁德时代',pct:4}] },
    stored:{watchlists:[{items:['600519']}]},
    sessions:[{sessionId:'old',title:'宁德时代财报',updatedAt:new Date().toISOString()}] });
  const view=app.mount(); await flush();
  const html=view.nodes['#agSuggested'].innerHTML;
  assert.match(html,/4667/); assert.match(html,/贵州茅台/); assert.match(html,/宁德时代/);
  assert.doesNotMatch(html,/半导体板块为什么下跌/);
  assert.equal(app.requests.length,0);
  view.nodes['#agQuestion'].value='KEEP_DRAFT';
  view.root.delegated['[data-suggestions-next]']();
  assert.equal(view.nodes['#agQuestion'].value,'KEEP_DRAFT');
  assert.notEqual(view.nodes['#agSuggested'].innerHTML,html);
});

test('a recommended question only fills the composer and replacing a draft requires confirmation',async()=>{
  const app=harness({confirm:false});const view=app.mount();await flush();
  const button={getAttribute:()=> '建议问题'};
  view.root.delegated['[data-example]']({},button);await flush();
  assert.equal(view.nodes['#agQuestion'].value,'建议问题');
  view.nodes['#agQuestion'].value='我的草稿';
  view.root.delegated['[data-example]']({},button);await flush();
  assert.equal(app.confirms.length,1);
  assert.equal(view.nodes['#agQuestion'].value,'我的草稿');
  assert.equal(app.requests.length,0);
});

test('a late market response never replaces a conversation that has already started',async()=>{
  let resolve;const app=harness({deferSnapshot:new Promise(r=>resolve=r)});
  const view=app.mount();await flush(); view.send('已经发送的问题');
  const before=view.feed();
  resolve({source:'腾讯财经',retrievedAt:new Date().toISOString(),indices:[],stocks:[],summary:{up:4000,down:500}});
  await flush(); assert.equal(view.feed(),before); assert.equal(app.requests.length,1);
  app.requests[0].resolve(answer('完成'));await flush();
});

test('full answers stay readable while the composer omits permanent footer copy', async () => {
  const app = harness();
  const view = app.mount();
  await flush();
  assert.ok(view.page.html.includes('\u6295\u7814\u667a\u80fd\u52a9\u624b'));
  assert.doesNotMatch(view.page.html, /\bPi\b/, 'the product must not be named after its harness');
  assert.doesNotMatch(view.page.html, /ag-investment-disclaimer|ag-compose-hint|id="agSelected"|ag-mic-button|ag-permission/);
  view.send('Explain a research idea');
  const detail = 'FIRST_LINE\n' + 'long answer '.repeat(200) + '\nFINAL_PARAGRAPH';
  app.requests[0].resolve(answer(detail));
  await flush();
  assert.ok(view.feed().includes('FIRST_LINE'));
  assert.ok(view.feed().includes('long answer '.repeat(200).trim()));
  assert.ok(view.feed().includes('FINAL_PARAGRAPH'));
  assert.match(view.feed(), /ag-answer-body/);
  assert.match(view.feed(), /ag-answer-notice/);
  assert.doesNotMatch(view.feed(), /\bPi\b/, 'ordinary user-facing mode labels must not use the harness name');
});

test('model and user HTML are escaped, and unsafe source URLs are never linked', async () => {
  const app = harness();
  const view = app.mount();
  await flush();
  view.send('<img src=x onerror=alert(1)>');
  app.requests[0].resolve(answer('<script>alert(2)</script>\n<img src=x onerror=alert(3)>', [
    { title: '<svg onload=alert(4)>', url: 'javascript:alert(5)' }, null,
    { title: 'Safe source', url: 'https://example.invalid/?q="><script>alert(6)</script>' },
  ]));
  await flush();
  assert.doesNotMatch(view.feed(), /<script|<img|<svg|href="javascript:/i);
  assert.ok(view.feed().includes('&lt;script&gt;'));
  assert.ok(view.feed().includes('&lt;img'));
});

test('streaming answers render Markdown before completion and keep partial text on failure', async () => {
  const app = harness();
  const view = app.mount();
  await flush();
  view.send('用 Markdown 回答');
  const request = app.requests[0];
  request.options.onDelta('# 先到的标题\n\n**重点**');
  const body = view.nodes['#agFeed'].querySelector('.ag-stream-body');
  assert.match(body.innerHTML, /<h1>先到的标题<\/h1>/);
  assert.match(body.innerHTML, /<strong>重点<\/strong>/);
  assert.equal(app.stored.agentResearchRuns[0].status, 'submitted');
  request.reject({ code: 'TIMEOUT' });
  await flush();
  assert.match(view.feed(), /未完成的回答/);
  assert.match(view.feed(), /先到的标题/);
  assert.equal(app.stored.agentResearchRuns[0].status, 'failed');
  assert.equal(app.stored.agentResearchRuns[0].messages.filter(m => m.kind === 'partial').length, 1);
});

test('a completed stream replaces its preview once and stale deltas cannot edit a newer page', async () => {
  const app = harness();
  const old = app.mount();
  await flush();
  old.send('第一条');
  app.requests[0].options.onDelta('正在写');
  const current = app.mount();
  current.nodes['#agFeed'].innerHTML = 'CURRENT_PAGE';
  old.root.querySelector = current.root.querySelector.bind(current.root);
  app.requests[0].options.onDelta('迟到的片段');
  assert.equal(current.feed(), 'CURRENT_PAGE');
  app.requests[0].resolve(answer('最终回答'));
  await flush();
  assert.equal(current.feed(), 'CURRENT_PAGE');
  const messages = app.stored.agentResearchRuns[0].messages;
  assert.equal(messages.filter(m => m.kind === 'stream').length, 0);
  assert.equal(messages.filter(m => m.kind === 'report').length, 1);
});

test('old summary-only records remain readable without sources', () => {
  const app = harness({ stored: { agentResearchRuns: [{
    id: 'legacy', question: 'Old question', report: { summary: 'LEGACY_ANSWER' },
    createdAt: '2026-10-16', status: 'complete',
  }] } });
  assert.ok(app.mount({ run: 'legacy' }).page.html.includes('LEGACY_ANSWER'));
});

test('a valid full answer does not require source cards', async () => {
  const app = harness();
  const view = app.mount();
  await flush();
  view.send('Explain a concept');
  app.requests[0].resolve(answer('ANSWER_WITHOUT_SOURCES', []));
  await flush();
  assert.ok(view.feed().includes('ANSWER_WITHOUT_SOURCES'));
  assert.equal(app.stored.agentResearchRuns[0].status, 'complete');
});

for (const [choice, wireLevel] of [['quick', 'off'], ['standard', 'medium'], ['deep', 'high']]) {
  test('thinking choice uses a valid Pi wire level: ' + choice, async () => {
    const app = harness({ stored: { agentDemoEffort: choice } });
    const view = app.mount();
    await flush();
    view.send('Question with a thinking preference');
    assert.equal(app.requests[0].payload.reasoningEffort, wireLevel);
    app.requests[0].resolve(answer('VALID_LEVEL_ANSWER'));
    await flush();
    assert.ok(view.feed().includes('VALID_LEVEL_ANSWER'));
  });
}

const errorCases = [
  ['NO_PROVIDER', { code: 'HTTP_400', detail: { code: 'NO_PROVIDER' } }],
  ['AGENT_NOT_CONNECTED', { code: 'HTTP_503', detail: { code: 'AGENT_NOT_CONNECTED' } }],
  ['TIMEOUT', { code: 'TIMEOUT' }],
  ['AUTH_FAILED', { code: 'HTTP_502', detail: { code: 'PROVIDER_UNAVAILABLE' }, message: '401 invalid api key' }],
  ['RATE_LIMITED', { code: 'HTTP_429' }],
  ['QUOTA_EXCEEDED', { code: 'HTTP_502', detail: { code: 'PROVIDER_UNAVAILABLE' }, message: '429 insufficient_quota' }],
  ['FORBIDDEN', { code: 'HTTP_403', detail: { code: 'FORBIDDEN' } }],
  ['SESSION_BUSY', { code: 'HTTP_409', detail: { code: 'SESSION_BUSY' } }],
  ['PROVIDER_UNAVAILABLE', { code: 'HTTP_502', detail: { code: 'PROVIDER_UNAVAILABLE' } }],
  ['REQUEST_FAILED', { message: 'UNKNOWN_RAW_INTERNAL_ERROR' }],
];

for (const [expected, error] of errorCases) {
  test('safe error feedback and editable question: ' + expected, async () => {
    const app = harness();
    const view = app.mount();
    await flush();
    view.send('KEEP_MY_QUESTION');
    error.message = (error.message || '') + ' FAKE-SECRET-DO-NOT-RENDER /internal/private/path';
    app.requests[0].reject(error);
    await flush();
    assert.ok(view.feed().includes('data-error-code="' + expected + '"'));
    assert.doesNotMatch(view.feed(), /FAKE-SECRET-DO-NOT-RENDER|\/internal\/private\/path|UNKNOWN_RAW_INTERNAL_ERROR/);
    assert.equal(view.nodes['#agQuestion'].value, '', 'a sent question must not reappear in the composer');
    assert.ok(view.feed().includes('KEEP_MY_QUESTION'), 'the sent question stays in the conversation');
    assert.equal(app.stored.agentResearchRuns[0].status, 'failed');
    assert.ok(!JSON.stringify(app.stored).includes('FAKE-SECRET-DO-NOT-RENDER'));
    assert.equal(app.requests.length, 1, 'failure must not trigger an automatic paid retry');
    view.editFailed(1);
    assert.equal(view.nodes['#agQuestion'].value, 'KEEP_MY_QUESTION');
    assert.equal(app.requests.length, 1, 'editing a failed question must not submit it');
  });
}

test('an empty, failed or malformed success response is an error, not endless pending', async () => {
  for (const body of [{}, { report: { sources: [{ title: 'No answer' }] } },
    { ...answer('SHOULD_NOT_SHOW'), status: 'failed' }]) {
    const app = harness();
    const view = app.mount();
    await flush();
    view.send('Question with an invalid result');
    app.requests[0].resolve(body);
    await flush();
    assert.match(view.feed(), /data-error-code="AGENT_BAD_RESPONSE"/);
    assert.equal(app.stored.agentResearchRuns[0].status, 'failed');
    assert.ok(!view.feed().includes('SHOULD_NOT_SHOW'));
  }
});

test('failure does not overwrite a new draft typed while waiting', async () => {
  const app = harness();
  const view = app.mount();
  await flush();
  view.send('First question');
  view.nodes['#agQuestion'].value = 'NEW_DRAFT';
  app.requests[0].reject({ code: 'TIMEOUT' });
  await flush();
  assert.equal(view.nodes['#agQuestion'].value, 'NEW_DRAFT');
  assert.equal(app.requests.length, 1);
});

test('an intentional resend works, clears stale error state and does not auto-repeat', async () => {
  const app = harness();
  const view = app.mount();
  await flush();
  view.send('First attempt');
  app.requests[0].reject({ code: 'TIMEOUT' });
  await flush();
  assert.equal(app.requests.length, 1);
  view.send('Edited question');
  assert.equal(app.requests.length, 2);
  app.requests[1].resolve(answer('SUCCESS_AFTER_EDIT'));
  await flush();
  assert.equal(app.stored.agentResearchRuns[0].status, 'complete');
  assert.equal(app.stored.agentResearchRuns[0].errorCode, undefined);
  assert.ok(view.feed().includes('SUCCESS_AFTER_EDIT'));
  assert.equal(app.requests.length, 2);
});

test('no model configuration is explained before sending and preserves the input', async () => {
  const app = harness({ models: [] });
  const view = app.mount();
  await flush();
  view.send('UNSENT_QUESTION');
  assert.equal(app.requests.length, 0);
  assert.equal(view.nodes['#agQuestion'].value, 'UNSENT_QUESTION');
  assert.equal(view.nodes['#agSubmitNotice'].hidden, false);
  assert.ok(view.nodes['#agSubmitNotice'].textContent.length > 0);
  assert.equal(app.stored.agentResearchRuns, undefined);
});

test('model list failure displays fixed safe feedback, not an empty model list alone', async () => {
  const app = harness({ modelError: {
    code: 'HTTP_503', detail: { code: 'AGENT_NOT_CONNECTED' },
    message: 'FAKE-SECRET-DO-NOT-RENDER internal service path'
  } });
  const view = app.mount();
  await flush();
  assert.equal(view.nodes['#agSubmitNotice'].hidden, false);
  assert.doesNotMatch(view.nodes['#agSubmitNotice'].textContent, /FAKE-SECRET|internal service/);
  view.send('UNSENT_DURING_OUTAGE');
  assert.equal(app.requests.length, 0);
  assert.equal(view.nodes['#agQuestion'].value, 'UNSENT_DURING_OUTAGE');
});

test('late answers and failures cannot change another conversation on a reused root', async () => {
  for (const fail of [false, true]) {
    const app = harness();
    const previous = app.mount();
    await flush();
    previous.send('Old page question');
    const current = app.mount();
    await flush();
    current.nodes['#agFeed'].innerHTML = 'NEW_VIEW_MARKER';
    current.nodes['#agQuestion'].value = 'NEW_VIEW_DRAFT';
    previous.root.querySelector = current.root.querySelector.bind(current.root);
    if (fail) app.requests[0].reject({ code: 'TIMEOUT' });
    else app.requests[0].resolve(answer('OLD_RESPONSE'));
    await flush();
    assert.equal(current.feed(), 'NEW_VIEW_MARKER');
    assert.equal(current.nodes['#agQuestion'].value, 'NEW_VIEW_DRAFT');
    assert.equal(app.requests.length, 1);
  }
});

test('legacy failures do not falsely claim a model was never called', () => {
  const app = harness({ stored: { agentResearchRuns: [{
    id: 'legacy-error', question: 'Old failed question', createdAt: '2026-10-16',
    status: 'disconnected', messages: [
      { role: 'user', text: 'Old failed question' },
      { role: 'assistant', kind: 'unavailable' },
    ],
  }] } });
  const html = app.mount({ run: 'legacy-error' }).page.html;
  assert.ok(html.includes('Old failed question'));
  assert.ok(!html.includes('\u5c1a\u672a\u8c03\u7528\u6a21\u578b'));
});

test('a stale model-list response cannot replace the active page model label', async () => {
  const app = harness({ deferModels: true, stored: { agentDemoModel: '' } });
  const previous = app.mount();
  const current = app.mount();
  current.root.querySelector('#agModelName').textContent = 'CURRENT_PAGE';
  previous.root.querySelector = current.root.querySelector.bind(current.root);
  app.modelRequests[0].resolve({ models: [{ id: 'old:model', name: 'OLD_MODEL' }] });
  await flush();
  assert.equal(current.nodes['#agModelName'].textContent, 'CURRENT_PAGE');
  app.modelRequests[1].resolve({ models: [{ id: 'new:model', name: 'NEW_MODEL' }] });
  await flush();
  assert.equal(current.nodes['#agModelName'].textContent, 'NEW_MODEL');
});

test('an explicitly selected model that disappeared never silently picks another model', async () => {
  const app = harness({ models: [{ id: 'another:mock', name: 'OTHER_MODEL', hasKey: true }] });
  const view = app.mount();
  await flush();
  view.send('KEEP_MY_MODEL_CHOICE');
  assert.equal(app.requests.length, 0);
  assert.equal(view.nodes['#agQuestion'].value, 'KEEP_MY_MODEL_CHOICE');
  assert.equal(view.nodes['#agSubmitNotice'].hidden, false);
  assert.equal(app.stored.agentDemoModel, 'review:mock');
});

test('market navigation preserves a per-conversation unsent draft without sending', async () => {
  const app = harness();
  const view = app.mount();
  await flush();
  view.nodes['#agQuestion'].value = 'UNSENT_DRAFT <not-html>';
  view.nodes['#agQuestion'].fire('input');
  assert.equal(app.requests.length, 0);
  const next = app.mount();
  assert.equal(next.nodes['#agQuestion'].value, 'UNSENT_DRAFT <not-html>');
  assert.ok(next.page.html.includes('&lt;not-html&gt;'));
  assert.equal(app.requests.length, 0);
});

test('default selection returns as a compact mode and never auto-sends', async () => {
  const app = harness({ stored: { agentMarketSelection: {
    path: '/agent', type: 'agent', id: 'default-assistant', name: 'Selected assistant', version: 'v1'
  } } });
  const view = app.mount();
  await flush();
  assert.equal(view.nodes['#agModeName'].textContent, '普通问答');
  assert.equal(app.stored.agentMarketSelection, null);
  assert.equal(app.requests.length, 0);
  view.send('Now send explicitly');
  assert.equal(app.requests.length, 1);
  assert.equal(app.requests[0].payload.executorType, 'agent');
  assert.equal(app.requests[0].payload.executorId, 'default-assistant');
  assert.deepEqual(Array.from(app.requests[0].payload.skillIds), []);
  app.requests[0].resolve(answer('ANSWER'));
  await flush();
});

test('an old or forged unconnected executor cannot submit a default-model request', async () => {
  const app = harness({ stored: { agentMarketSelection: {
    path: '/agent', type: 'team', id: 'full-research', name: 'Full research', version: 'v1'
  } } });
  const view = app.mount();
  await flush();
  view.send('DO_NOT_FALL_BACK');
  // A team request that is not a ticker is resolved as a company name, never sent as ordinary Q&A.
  assert.equal(app.extra[0].name, 'agent.stock.resolve');
  app.extra[0].resolve({ candidates: [] });
  await flush();
  assert.equal(app.requests.length, 0);
  assert.equal(app.research.length, 0);
  assert.equal(view.nodes['#agQuestion'].value, 'DO_NOT_FALL_BACK');
  assert.equal(view.nodes['#agSubmitNotice'].hidden, false);
});

test('new conversation explicitly clears its draft but leaves other drafts intact', async () => {
  const app = harness({ stored: { agentComposerDrafts: [
    { path: '/agent', text: 'NEW_DRAFT' }, { path: '/agent?run=previous', text: 'OLD_DRAFT' }
  ] } });
  const view = app.mount();
  await flush();
  view.nodes['#agHeaderNew'].fire('click');
  assert.equal(app.TA.agentContext.readDraft({}, ''), '');
  assert.equal(app.TA.agentContext.readDraft({ run: 'previous' }, ''), 'OLD_DRAFT');
});

test('model configuration contains no capability management and redirects old plugin bookmarks', () => {
  const app = harness();
  const page = app.TA.pages.agentConfig({});
  assert.doesNotMatch(page.html, /agConfigPlugins|agJumpPlugins|data-expand|Agent 插件/);
  assert.ok(page.html.includes('API'));
  let redirected = '';
  app.TA.router.go = path => { redirected = path; };
  app.TA.pages.agentConfig({ section: 'plugins' }).mount({});
  assert.equal(redirected, '/agent/market?tab=tools');
});

test('readable line wrapping and versioned assets are included in delivery', () => {
  const css = read('src/assets/css/pages-agent.css');
  const index = read('src/index.html');
  assert.match(css, /\.ag-answer-body\s*\{[^}]*white-space:\s*pre-wrap/);
  assert.match(css, /\.ag-answer-body\s*\{[^}]*overflow-wrap:\s*anywhere/);
  const jsVersion = index.match(/pages\/agent\.js\?v=([^"]+)/)[1];
  const cssVersion = index.match(/css\/pages-agent\.css\?v=([^"]+)/)[1];
  assert.equal(jsVersion, cssVersion);
});

test('the prompt bar exposes the real effort picker and keeps the model picker separate', async () => {
  const app = harness();
  const view = app.mount();
  await flush();
  assert.match(view.page.html, /id="agEffort"/);
  assert.match(view.page.html, /id="agComposeChips"/);
  assert.match(view.page.html, /id="agModelMenu"/);
  view.nodes['#agEffortMenu'].hidden = true;
  view.nodes['#agModelMenu'].hidden = true;
  view.nodes['#agEffort'].fire('click', { stopPropagation() {} });
  assert.equal(view.nodes['#agEffortMenu'].hidden, false);
  assert.match(view.nodes['#agEffortMenu'].innerHTML, /data-effort="deep"/);
  assert.match(view.nodes['#agEffortMenu'].innerHTML, /data-effort="quick"/);
  assert.doesNotMatch(view.nodes['#agEffortMenu'].innerHTML, /选择模型/);
  view.nodes['#agModel'].fire('click', { stopPropagation() {} });
  assert.equal(view.nodes['#agModelMenu'].hidden, false);
  assert.equal(view.nodes['#agEffortMenu'].hidden, true, 'opening one popover closes the other');
});

test('composer starts compact and long drafts grow only to the bounded height', async () => {
  const app = harness();
  const view = app.mount();
  await flush();
  assert.match(view.page.html, /id="agQuestion" rows="1"/);
  view.nodes['#agQuestion'].value = 'LONG_DRAFT '.repeat(60);
  view.nodes['#agQuestion'].scrollHeight = 900;
  view.nodes['#agQuestion'].fire('input');
  assert.equal(view.nodes['#agQuestion'].style.height, '160px');
  assert.equal(app.requests.length, 0);
  const css = read('src/assets/css/pages-agent.css');
  assert.match(css, /--ag-content-w:\s*800px/);
  assert.match(css, /grid-template-rows:\s*var\(--ag-header-h\) minmax\(0, 1fr\) auto/);
  assert.match(css, /@media \(max-height:\s*620px\)/);
});

const NEODATA = { id: 'neodata-financial-search', name: 'NeoData 金融数据', executor: 'neodata', enabled: true, status: 'available' };

test('an enabled data Skill is used by default and can be skipped for one message', async () => {
  const app = harness({ skills: [NEODATA, { id: 'earnings-analysis', name: 'Pending', status: 'available' }] });
  const view = app.mount();
  await flush();
  assert.deepEqual({ ...app.catalogRequests[0] }, { kind: 'skills', status: 'available' });
  assert.equal(view.nodes['#agAdd'].classList.contains('has-selection'), true);
  view.send('茅台今天涨了多少');
  assert.deepEqual(Array.from(app.requests[0].payload.skillIds), ['neodata-financial-search']);
  assert.equal(view.nodes['#agQuestion'].value, '');
  app.requests[0].resolve(answer('ANSWER', [{ title: 'NeoData 金融数据查询', type: 'data' }]));
  await flush();
  assert.ok(view.feed().includes('NeoData'));
  assert.ok(view.feed().includes('Skill · NeoData 金融数据'));
  await view.pick('skills', 'neodata-financial-search');
  view.send('只问模型');
  assert.deepEqual(Array.from(app.requests[1].payload.skillIds), []);
});

test('disabled or unconfigured data Skills are not attached to questions', async () => {
  for (const skill of [{ ...NEODATA, enabled: false, status: 'disabled' }, { ...NEODATA, status: 'unconfigured' }]) {
    const app = harness({ skills: [skill] });
    const view = app.mount();
    await flush();
    assert.equal(view.nodes['#agAdd'].classList.contains('has-selection'), false);
    view.send('question');
    assert.deepEqual(Array.from(app.requests[0].payload.skillIds), []);
  }
});

const TEAM = { path: '/agent', type: 'team', id: 'full-research', name: '完整投研专家团', version: 'v1' };
const INLINE_TEAM = { ...TEAM, status: 'available', available: true, selectable: true };
test('inline executor selection stays on the page, preserves the draft and waits for an explicit send', async () => {
  const app = harness({ catalogs: { teams: [INLINE_TEAM] } });
  const view = app.mount(); await flush();
  let navigations = 0; app.TA.router.go = () => navigations++;
  view.nodes['#agQuestion'].value = 'UNSENT_TICKER';
  await view.pick('teams', 'full-research');
  assert.equal(view.nodes['#agModeName'].textContent, '完整投研专家团');
  assert.equal(view.nodes['#agToolsMenu'].hidden, true);
  view.nodes['#agHarness'].fire('click', { stopPropagation() {} });
  assert.match(view.nodes['#agToolsMenu'].innerHTML, /id="agPicker-teams"/);
  assert.doesNotMatch(view.nodes['#agToolsMenu'].innerHTML, /id="agPicker-agents"/);
  assert.equal(view.nodes['#agQuestion'].value, 'UNSENT_TICKER');
  assert.ok(!view.page.html.includes('agTradeDate'));
  assert.equal(navigations, 0);
  assert.equal(app.requests.length + app.research.length, 0);
});

test('switching an existing conversation inline confirms and preserves the old conversation and draft', async () => {
  for (const accepted of [true, false]) {
    const old = { id: 'old-chat', question: 'Earlier question', executor: { type: 'agent', id: 'default-assistant', name: '助手' },
      status: 'complete', messages: [{ role: 'user', text: 'Earlier question' }] };
    const app = harness({ confirm: accepted, catalogs: { teams: [INLINE_TEAM] }, stored: { agentResearchRuns: [old] } });
    const view = app.mount({ run: 'old-chat' }); await flush();
    view.nodes['#agQuestion'].value = 'KEEP_MY_DRAFT';
    await view.pick('teams', 'full-research');
    assert.equal(app.confirms.length, 1);
    assert.equal(view.nodes['#agModeName'].textContent, accepted ? '完整投研专家团' : '普通问答');
    assert.equal(view.nodes['#agQuestion'].value, 'KEEP_MY_DRAFT');
    assert.equal(app.stored.agentResearchRuns[0].id, 'old-chat');
    assert.equal(app.requests.length + app.research.length, 0);
  }
});

const ROLE_IDS = ['ta-fundamentals', 'ta-sentiment', 'ta-news', 'ta-technical', 'ta-bull', 'ta-bear', 'ta-research-manager',
  'ta-trader', 'ta-risk-aggressive', 'ta-risk-conservative', 'ta-risk-neutral', 'ta-portfolio-manager'];
function teamRun(status, done, extra = {}) {
  const roles = {};
  ROLE_IDS.forEach((id, i) => { roles[id] = i < done ? { status: 'done', report: 'REPORT_' + id + ' <b>x</b>' } : { status: 'pending' }; });
  return { id: 'run-0123456789abcdef', status, ticker: '600519.SS', tradeDate: '2026-10-16', modelName: 'Mock', roles,
    usage: { modelCalls: done, limit: 60 }, ...extra };
}

test('the full team asks for a ticker, confirms cost and starts a server-side run', async () => {
  const app = harness({ stored: { agentMarketSelection: TEAM } });
  const view = app.mount();
  await flush();
  assert.ok(!view.page.html.includes('agTradeDate'));
  assert.match(view.nodes['#agQuestion'].placeholder, /股票代码/);
  view.send('not a ticker!');
  assert.equal(app.extra[0].name, 'agent.stock.resolve');
  app.extra[0].resolve({ candidates: [] });
  await flush();
  assert.equal(app.confirms.length, 0);
  assert.equal(view.nodes['#agSubmitNotice'].hidden, false);
  view.send('600519');
  await flush();
  assert.equal(app.confirms.length, 1, 'cost confirmation is required');
  assert.match(app.confirms[0].message, /60 次模型调用/);
  assert.match(app.confirms[0].message, /4096 Token\/次/);
  assert.match(app.confirms[0].message, /30 分钟触发停止/);
  assert.match(app.confirms[0].message, /金额未知/);
  assert.doesNotMatch(app.confirms[0].message, /5–15/);
  assert.equal(app.research[0].name, 'research.run.create');
  assert.deepEqual({ ...app.research[0].payload },
    { ticker: '600519', tradeDate: app.TA.agentResearch.today(), modelId: 'review:mock', confirmed: true });
  assert.equal(app.requests.length, 0, 'teams never fall back to ordinary Q&A');
  app.research[0].resolve({ run: teamRun('running', 2) });
  await flush();
  assert.ok(view.feed().includes('TradingAgents · 600519.SS'));
  assert.ok(view.feed().includes('已完成 2 / 12'));
  assert.ok(view.feed().includes('data-cancel-run="run-0123456789abcdef"'));
  assert.ok(view.feed().includes('&lt;b&gt;'), 'role reports are escaped');
  assert.equal(view.nodes['#agQuestion'].value, '');
  app.timers.shift()();
  assert.equal(app.research[1].name, 'research.run.get');
  app.research[1].resolve({ run: teamRun('complete', 12, { rating: 'Overweight', dataSources: ['腾讯财经日 K 线'] }) });
  await flush();
  assert.ok(view.feed().includes('已完成 12 / 12'));
  assert.ok(view.feed().includes('增持'));
  assert.ok(!view.feed().includes('data-cancel-run'));
  assert.equal(app.stored.agentResearchRuns[0].messages[1].run.status, 'complete');
  assert.equal(app.timers.length, 0, 'polling stops once the run is finished');
});

test('declining the cost confirmation starts nothing', async () => {
  const app = harness({ confirm: false, stored: { agentMarketSelection: TEAM } });
  const view = app.mount();
  await flush();
  view.send('AAPL');
  await flush();
  assert.equal(app.confirms.length, 1);
  assert.equal(app.research.length, 0);
  assert.equal(app.requests.length, 0);
});

test('server refusal of a team run is shown without creating a record', async () => {
  const app = harness({ stored: { agentMarketSelection: TEAM } });
  const view = app.mount();
  await flush();
  view.send('600519');
  await flush();
  app.research[0].reject({ code: 'HTTP_503', detail: { code: 'RESEARCH_NOT_READY', message: '研究环境未安装：运行 python setup_env.py research' } });
  await flush();
  assert.match(view.nodes['#agSubmitNotice'].textContent, /setup_env\.py research/);
  assert.equal(app.stored.agentResearchRuns, undefined);
});

test('reopening a conversation resumes polling an unfinished run and can cancel it', async () => {
  const record = { id: 'r1', question: 'q', createdAt: 'now', executor: TEAM,
    messages: [{ role: 'user', text: '600519' }, { role: 'assistant', kind: 'research', run: teamRun('running', 5) }] };
  const app = harness({ stored: { agentResearchRuns: [record] } });
  const view = app.mount({ run: 'r1' });
  await flush();
  assert.equal(app.timers.length, 1);
  view.root.delegated['[data-cancel-run]']({}, { getAttribute: () => 'run-0123456789abcdef', disabled: false });
  assert.equal(app.research[0].name, 'research.run.cancel');
});

test('research cards show the server-recorded limits, not a guessed cost or duration', () => {
  const app = harness();
  const run = teamRun('partial', 2, {
    limits: { modelCalls: 60, outputTokensPerCall: 4096, timeoutSeconds: 1800, sdkRetries: 0 },
    elapsedSeconds: 1802, error: { code: 'TIMEOUT', message: '研究达到本次时限，进程已停止' }
  });
  const html = app.TA.agentResearch.cardHtml(run);
  assert.match(html, /请求输出上限 4096 Token\/次/);
  assert.match(html, /时限 30 分钟/);
  assert.match(html, /已用时 1802 秒/);
  assert.match(html, /费用未知/);
  assert.match(html, /研究达到本次时限/);
  assert.doesNotMatch(html, /data-cancel-run/);
  assert.doesNotMatch(app.TA.agentResearch.cardHtml(teamRun('complete', 12)), /请求输出上限/);
});

// ---- 2026-10-21: method Skills, conversational configuration, idempotent retry, follow-ups, name resolution ----
const METHOD = { id: 'earnings-analysis', name: '财报业绩解读', executor: 'method', enabled: true, status: 'available', triggers: ['财报', '季报'] };
const chip = id => ({ getAttribute: () => id });

test('method Skills are auto-selected by keywords, can be toggled per message, and every send has a message ID', async () => {
  const app = harness({ skills: [METHOD] });
  const view = app.mount();
  await flush();
  view.send('宁德时代三季报怎么样');
  assert.deepEqual(app.requests[0].payload.skillIds, ['earnings-analysis']);
  assert.match(app.requests[0].payload.clientMessageId, /^msg-[0-9a-f]{24}$/);
  app.requests[0].resolve({ ...answer('ANSWER_ONE'), skillsUsed: [{ id: 'earnings-analysis', name: '财报业绩解读', kind: 'method', version: '1.0.0-ta' }],
    toolsUsed: [{ id: 'market-snapshot', name: '行情与板块', status: 'ok', stocks: [{ code: '300750', name: '宁德时代' }] }] });
  await flush();
  assert.ok(view.feed().includes('方法 Skill · 财报业绩解读 1.0.0-ta'));
  assert.ok(view.feed().includes('工具 · 行情与板块（宁德时代）'));
  view.send('今天大盘怎么样');
  assert.deepEqual(app.requests[1].payload.skillIds, [], 'no keyword, no method');
  assert.notEqual(app.requests[1].payload.clientMessageId, app.requests[0].payload.clientMessageId);
  app.requests[1].resolve(answer('ANSWER_TWO'));
  await flush();
  await view.pick('skills', 'earnings-analysis');
  view.send('今天大盘怎么样');
  assert.deepEqual(app.requests[2].payload.skillIds, ['earnings-analysis'], 'manual choice applies to one message');
  app.requests[2].resolve(answer('ANSWER_THREE'));
  await flush();
  view.nodes['#agQuestion'].value = '再看看财报';
  view.nodes['#agQuestion'].fire('input');
  await view.pick('skills', 'earnings-analysis');
  view.nodes['#agSend'].fire('click');
  assert.deepEqual(app.requests[3].payload.skillIds, [], 'a manual off overrides the keyword');
});

test('asking to switch a capability confirms and changes the switch without calling a model', async () => {
  const app = harness();
  const view = app.mount();
  await flush();
  view.send('帮我关闭可比公司分析');
  assert.equal(app.extra[0].name, 'agent.capability.match');
  app.extra[0].resolve([{ kind: 'skills', id: 'comps-analysis', name: '可比公司分析', summary: 'S', toggleable: true,
    enabled: true, permissions: ['只作为研究方法说明加入提示词'] }]);
  await flush(); await flush();
  assert.equal(app.confirms.length, 1);
  assert.match(app.confirms[0].title, /停用「可比公司分析」/);
  assert.deepEqual(clone(app.extra[1].payload), { kind: 'skills', id: 'comps-analysis', enabled: false });
  app.extra[1].resolve({});
  await flush(); await flush();
  assert.ok(view.feed().includes('已停用「可比公司分析」'));
  assert.ok(!view.feed().includes('只修改本机能力开关，未调用模型。'));
  assert.equal(app.requests.length, 0);
  assert.equal(view.nodes['#agQuestion'].value, '');
  view.send('启用一个不存在的技能');
  app.extra[2].resolve([]);
  await flush(); await flush();
  assert.ok(view.feed().includes('没有找到你说的能力'));
  view.send('我想导入一个 skill');
  assert.equal(app.extra.length, 3, 'import requests only explain the controlled import');
  assert.ok(view.feed().includes('#/agent/market?tab=skills'));
  assert.equal(app.requests.length, 0);
});

test('fixed workflow roles and pending imports explain why they cannot be switched', async () => {
  const app = harness();
  const view = app.mount();
  await flush();
  view.send('关闭交易代理 agent');
  app.extra[0].resolve([{ kind: 'agents', id: 'ta-trader', name: '交易代理', toggleable: false, statusReason: '流程必需步骤' }]);
  await flush(); await flush();
  assert.equal(app.confirms.length, 0);
  assert.ok(view.feed().includes('不能单独启用或停用：流程必需步骤'));
  assert.ok(view.feed().includes('#/agent/market/agents/ta-trader'));
});

test('a timed-out message can be fetched again with the same message ID', async () => {
  const app = harness();
  const view = app.mount();
  await flush();
  view.send('超时的问题');
  const id = app.requests[0].payload.clientMessageId;
  app.requests[0].reject(Object.assign(new Error('timeout'), { code: 'TIMEOUT' }));
  await flush();
  assert.ok(view.feed().includes('data-retry-same="1"'));
  view.root.delegated['[data-retry-same]']({}, chip('1'));
  assert.equal(app.requests.length, 2);
  assert.equal(app.requests[1].payload.clientMessageId, id);
  assert.equal(app.requests[1].payload.message, '超时的问题');
  app.requests[1].resolve({ ...answer('RECOVERED'), replayed: true });
  await flush();
  assert.ok(view.feed().includes('RECOVERED'));
  assert.ok(view.feed().includes('未重复调用模型'));
  assert.ok(!view.feed().includes('data-retry-same'), 'the failure is replaced by the recovered answer');
  assert.equal(app.stored.agentResearchRuns[0].messages.filter(m => m.role === 'user').length, 1);
});

test('a finished expert-team report can be followed up by the default assistant in the same conversation', async () => {
  const record = { id: 'research-1', question: '专家团研究 600519', executor: { type: 'team', id: 'full-research', name: '完整投研专家团' },
    createdAt: 'now', messages: [{ role: 'user', text: '600519' }, { role: 'assistant', kind: 'research', run: teamRun('complete', 12) }] };
  const app = harness({ stored: { agentResearchRuns: [record] } });
  const view = app.mount({ run: 'research-1' });
  await flush();
  assert.ok(view.page.html.includes('data-followup-run="run-0123456789abcdef"'));
  view.root.delegated['[data-followup-run]']({}, { getAttribute: name => name === 'data-followup-run' ? 'run-0123456789abcdef' : '600519.SS' });
  assert.ok(view.nodes['#agToolsMenu'].innerHTML.includes('引用报告 · 600519.SS'));
  view.send('为什么给持有？');
  assert.equal(app.research.filter(item => item.name === 'research.run.create').length, 0, 'a follow-up never starts a new run');
  assert.equal(app.requests[0].payload.contextRunId, 'run-0123456789abcdef');
  assert.equal(app.requests[0].payload.executorId, 'default-assistant');
  view.root.delegated['[data-clear-followup]']();
  app.requests[0].resolve(answer('FOLLOW_UP'));
  await flush();
  view.send('换个问题');
  assert.equal(app.requests[1].payload.contextRunId, undefined);
});

test('company names are resolved for the expert team and ambiguous names ask the user to choose', async () => {
  const app = harness({ stored: { agentMarketSelection: TEAM } });
  const view = app.mount();
  await flush();
  view.send('平安');
  assert.deepEqual(clone(app.extra[0].payload), { query: '平安' });
  app.extra[0].resolve({ candidates: [{ code: '601318', name: '中国平安', exchange: '上海' }, { code: '000001', name: '平安银行', exchange: '深圳' },
    { code: 'x<y', name: 'bad' }] });
  await flush();
  assert.ok(view.feed().includes('data-pick-ticker="601318"'));
  assert.ok(!view.feed().includes('x&lt;y'), 'invalid candidates are dropped');
  assert.equal(app.confirms.length, 0);
  view.root.delegated['[data-pick-ticker]']({}, { getAttribute: () => '601318', querySelector: () => ({ textContent: '中国平安' }) });
  await flush();
  assert.match(app.confirms[0].message, /中国平安（601318）/);
  assert.equal(app.research[0].payload.ticker, '601318');
  const single = harness({ stored: { agentMarketSelection: TEAM } });
  const singleView = single.mount();
  await flush();
  singleView.send('研究一下贵州茅台');
  single.extra[0].resolve({ candidates: [{ code: '600519', name: '贵州茅台', exchange: '上海' }] });
  await flush(); await flush();
  assert.match(single.confirms[0].message, /贵州茅台（600519）/);
});

test('server-side conversations appear in history and open from the server record', async () => {
  const app = harness({ sessions: [{ sessionId: 'sess-srv', title: '服务端问题 <b>', messageCount: 2, updatedAt: '2026-10-21T00:00:00Z' }] });
  const view = app.mount();
  await flush();
  const rail = view.nodes['#agHistoryList'].innerHTML;
  assert.ok(rail.includes('#/agent?run=srv-sess-srv'));
  assert.ok(rail.includes('服务端记录'));
  assert.ok(rail.includes('服务端问题 &lt;b&gt;'));
  const opened = harness({ session: { sessionId: 'sess-srv', title: 'T', createdAt: '2026-10-21T00:00:00Z',
    messages: [{ role: 'user', text: 'SERVER_Q' }, { role: 'assistant', text: 'SERVER_A <i>', sources: [] }] } });
  const openedView = opened.mount({ run: 'srv-sess-srv' });
  await flush(); await flush();
  assert.deepEqual(clone(opened.sessionGets[0]), { id: 'sess-srv' });
  assert.ok(openedView.feed().includes('SERVER_Q'));
  assert.ok(openedView.feed().includes('SERVER_A &lt;i&gt;'));
  assert.equal(opened.stored.agentResearchRuns[0].sessionId, 'sess-srv', 'follow-up questions continue the same server session');
});

test('research cards show disabled analysts, data gaps and an escaped execution trace', () => {
  const app = harness();
  const roles = teamRun('complete', 12).roles;
  roles['ta-sentiment'] = { status: 'disabled' };
  const html = app.TA.agentResearch.cardHtml(teamRun('complete', 12, {
    roles, limits: { modelCalls: 60, outputTokensPerCall: 4096, timeoutSeconds: 1800, totalTokens: 600000 },
    dataGaps: [{ tool: 'get_news', input: '600519', reason: '返回为空 <script>' }],
    trace: [{ kind: 'node', name: 'Bull Researcher', status: 'ok', ms: 1200 }, { kind: 'tool', name: 'get_news<x>', status: 'error', ms: 10, input: 'q' }] }));
  assert.match(html, /已完成 11 \/ 11 个角色（1 位分析师已停用）/);
  assert.match(html, /已停用/);
  assert.match(html, /总 Token 上限 600000/);
  assert.match(html, /资料缺口 1 处/);
  assert.match(html, /返回为空 &lt;script&gt;/);
  assert.match(html, /执行轨迹 · 2 步/);
  assert.match(html, /多头研究员/);
  assert.match(html, /工具 · get_news&lt;x&gt;/);
  assert.match(html, /data-followup-run/);
  assert.doesNotMatch(app.TA.agentResearch.cardHtml(teamRun('running', 3)), /data-followup-run/);
});

const DRAFT_ID = 'sd_0123456789ab';
const JOB_ID = 'bt_abababababab';

function draft(overrides = {}) {
  return Object.assign({
    draftId: DRAFT_ID, sessionId: 'review-session', status: 'ready', version: 1,
    params: { code: '600519', start: '2022-07-01', end: '2023-12-29', fast: 5, slow: 20,
      capital: 1000000, commissionBps: 3, stampDutyBps: 5, slippageBps: 2 },
    paramsDigest: 'digest', missing: [], missingLabels: [], unsupported: [], issues: [],
    defaults: ['capital'], defaultLabels: ['初始资金'], canConfirm: true,
    rule: { id: 'ma_cross_v1', name: '均线交叉（MA 快/慢）', scope: '单只 A 股、日线、均线交叉' },
    benchmark: null,
    benchmarkOptions: [{ id: 'csi300', name: '沪深300', adjustment: '价格指数（不复权）',
      note: '价格指数涨跌，不含分红与费用。' }],
    question: '用 600519 的 MA5/20 回测', source: { kind: 'chat' }, jobId: null, jobVersion: null,
    confirmation: null, message: '已生成可编辑策略草案。'
  }, overrides);
}
function cardInputs(values) {
  return Object.keys(values).map(key => ({ getAttribute: () => key, value: String(values[key]) }));
}

test('a strategy draft card confirms into the existing real backtest and shows its result', async () => {
  const app = harness();
  const view = app.mount();
  await flush();
  view.send('用 600519 的 MA5/20 回测 2022-07-01 到 2023-12-29');
  app.requests[0].resolve(Object.assign(answer('DRAFT_LEAD'), { model: '本机策略草案', strategyDraft: draft() }));
  await flush();
  assert.ok(view.feed().includes('data-sd-card'));
  assert.ok(view.feed().includes('已生成可编辑策略草案'));
  assert.ok(view.feed().includes('2022-07-01'));
  assert.ok(view.feed().includes('确认并创建真实回测'));

  const card = { querySelectorAll: () => cardInputs({ code: '600519', start: '2022-07-01', end: '2023-12-29',
    fast: 5, slow: 20, capital: 1000000, commissionBps: 3, stampDutyBps: 5, slippageBps: 2 }) };
  view.nodes['#agFeed'].querySelector = () => card;
  view.root.delegated['[data-sd-confirm]']({}, { getAttribute: () => '1', disabled: false });
  await flush();
  assert.equal(app.confirms.length, 1);
  assert.match(app.confirms[0].message, /600519/);
  assert.equal(app.draftCalls.length, 1);
  assert.equal(app.draftCalls[0].name, 'strategy.draft.confirm');
  assert.equal(app.draftCalls[0].payload.confirmed, true);
  assert.equal(app.draftCalls[0].payload.version, 1);
  assert.equal(app.draftCalls[0].payload.params.fast, '5');

  const job = { jobId: JOB_ID, state: 'running', code: '600519',
    range: { start: '2022-07-01', end: '2023-12-29' }, params: { fast: 5, slow: 20 } };
  app.draftCalls[0].resolve({ draft: draft({ status: 'confirmed', jobId: JOB_ID, jobVersion: 1,
    confirmation: { confirmationId: 'cf_0123456789ab' } }), job, reused: false });
  await flush(); await flush();
  assert.ok(view.feed().includes('真实回测任务'));
  assert.ok(view.feed().includes('运行中'));
  assert.ok(!view.feed().includes('页面会自动刷新，不编造进度百分比。'));
  assert.ok(app.timers.length >= 1, 'a running job is polled for its real state');

  app.timers.shift()();
  await flush(); await flush(); await flush();
  assert.equal(app.jobCalls.length, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(app.jobCalls[0].payload)), { id: JOB_ID });
  app.jobCalls[0].resolve({ job: Object.assign({}, job, { state: 'succeeded',
    summary: { totalReturn: -0.04, maxDrawdown: 0.12, benchmarkReturn: 0.03, tradeCount: 3,
      winRate: 0.33, finalEquity: 960000 } }) });
  await flush(); await flush(); await flush();
  assert.ok(view.feed().includes('-4.00%'));
  assert.ok(view.feed().includes('12.00%'));
  assert.ok(view.feed().includes('#/backtest/report/' + JOB_ID));
  assert.ok(view.feed().includes('#/backtest/code/' + JOB_ID));
  assert.ok(view.feed().includes('基于这次结果追问'));
  assert.equal(app.timers.length, 0, 'polling stops once the task is finished');
});

test('missing parameters and unsupported rules are explained in place without creating a task', async () => {
  const app = harness();
  const view = app.mount();
  await flush();
  view.send('用 600519 的均线回测');
  app.requests[0].resolve(Object.assign(answer('请补充'),
    { strategyDraft: draft({ status: 'collecting', version: 2, params: { code: '600519' },
      missing: ['start', 'end', 'fast', 'slow'], missingLabels: ['开始日期', '结束日期', '快线周期', '慢线周期'],
      canConfirm: false }) }));
  await flush();
  assert.ok(view.feed().includes('还需补充'));
  assert.ok(view.feed().includes('开始日期'));
  assert.match(view.feed(), /disabled title="补齐或修正参数后才能确认"/);
  assert.equal(app.draftCalls.length, 0);
});

test('an unsupported rule is shown as unsupported, never silently replaced by default MA', async () => {
  const app = harness();
  const view = app.mount();
  await flush();
  view.send('用 MACD 金叉回测 600519');
  app.requests[0].resolve(Object.assign(answer('当前不支持'),
    { strategyDraft: draft({ status: 'unsupported', unsupported: ['MACD 指标'], canConfirm: false,
      message: '当前真实回测只支持均线交叉；你的描述里有 MACD 指标。' }) }));
  await flush();
  assert.ok(view.feed().includes('这条规则不在当前真实回测范围'));
  assert.ok(view.feed().includes('MACD 指标'));
  assert.ok(view.feed().includes('没有把条件悄悄改成默认均线'));
  assert.equal(app.draftCalls.length, 0);
});

test('confirmed draft cards and their jobs are restored from the server session after refresh', async () => {
  const restored = draft({ sessionId: 'sess-srv', status: 'confirmed', version: 2,
    jobId: JOB_ID, jobVersion: 2, confirmation: { confirmationId: 'cf_0123456789ab' } });
  const app = harness({ session: { sessionId: 'sess-srv', title: '历史回测', createdAt: '2026-10-29T00:00:00Z',
    messages: [{ role: 'user', text: '用 600519 的 MA5/20 回测' },
      { role: 'assistant', text: '已确认这一版本。', draftId: DRAFT_ID }],
    strategyDrafts: [restored] } });
  const view = app.mount({ run: 'srv-sess-srv' });
  await flush(); await flush();
  assert.ok(view.feed().includes('data-sd-card'));
  assert.ok(view.feed().includes('已确认'));
  assert.ok(view.feed().includes(JOB_ID));
  assert.ok(app.timers.length >= 1, 'a confirmed job without cached state keeps polling');
  app.timers.shift()();
  await flush(); await flush(); await flush();
  assert.equal(app.jobCalls.length, 1);
  app.jobCalls[0].resolve({ job: { jobId: JOB_ID, state: 'succeeded', code: '600519',
    range: { start: '2022-07-01', end: '2023-12-29' }, params: {}, summary: { totalReturn: 0.12,
      maxDrawdown: 0.05, benchmarkReturn: 0.04, tradeCount: 2, winRate: 0.5, finalEquity: 1120000 } } });
  await flush(); await flush(); await flush();
  assert.ok(view.feed().includes('12.00%'));
  assert.ok(view.feed().includes('查看完整报告'));
});

test('a draft created by 我的策略 opens in the assistant and attaches its conversation', async () => {
  const app = harness({ draft: draft({ sessionId: null, status: 'collecting', version: 1,
    params: { fast: 5, slow: 20 }, missing: ['code', 'start', 'end'],
    missingLabels: ['股票代码', '开始日期', '结束日期'], canConfirm: false,
    source: { kind: 'strategy', strategyId: 'st_5', strategyName: '均线金叉（MA5/20）' } }) });
  const view = app.mount({ draft: DRAFT_ID });
  await flush(); await flush();
  assert.ok(view.feed().includes('来自我的策略'));
  assert.ok(view.feed().includes('均线金叉（MA5/20）'));

  view.send('600519，2022-07-01 到 2023-12-29');
  assert.equal(app.requests.length, 1);
  assert.equal(app.requests[0].payload.draftId, DRAFT_ID);
  app.requests[0].resolve(Object.assign(answer('已生成'),
    { strategyDraft: draft({ status: 'ready', sessionId: 'review-session' }) }));
  await flush();
  view.send('再问一个普通问题');
  assert.equal(app.requests.length, 2);
  assert.equal(app.requests[1].payload.draftId, undefined,
    'once the session owns the draft, messages do not need to resend its id');
});

function cardCount(html) { return (html.match(/data-sd-card-root=/g) || []).length; }

test('a supplemented draft updates to one operable card while keeping the conversation order', async () => {
  const app = harness();
  const view = app.mount();
  await flush();
  view.send('帮我回测 600519');
  app.requests[0].resolve(Object.assign(answer('缺参说明'), { strategyDraft: draft({
    status: 'collecting', version: 1, params: { code: '600519' }, canConfirm: false,
    missing: ['start', 'end', 'fast', 'slow'],
    missingLabels: ['开始日期', '结束日期', '快线周期', '慢线周期'],
    message: '还需要补充区间和均线周期。'
  }) }));
  await flush();
  assert.equal(cardCount(view.feed()), 1);

  view.send('2022-07-01 到 2023-12-29，MA5/20');
  assert.equal(app.requests.length, 2);
  app.requests[1].resolve(Object.assign(answer('已更新'), { strategyDraft: draft({
    status: 'ready', version: 2,
    message: '已生成可编辑策略草案：标的 600519，区间 2022-07-01 ~ 2023-12-29，MA5/20 交叉。'
  }) }));
  await flush();

  const feed = view.feed();
  assert.equal(cardCount(feed), 1, 'only the current version may stay operable');
  assert.equal((feed.match(/data-sd-save=/g) || []).length, 1);
  assert.equal((feed.match(/data-sd-field=/g) || []).length, 10, 'the old form must not remain editable');
  assert.ok(feed.includes('已由下方草案 v2 取代'));
  assert.ok(feed.includes('还需要补充区间和均线周期'), 'the earlier reply text stays in the conversation');
  const noteAt = feed.indexOf('已由下方草案 v2 取代');
  const supplementAt = feed.indexOf('2022-07-01 到 2023-12-29，MA5/20');
  const cardAt = feed.indexOf('data-sd-card-root');
  assert.ok(noteAt >= 0 && noteAt < supplementAt && supplementAt < cardAt,
    'history note, supplement message and current card keep their order');

  // Confirmation always binds the current version, not the superseded one.
  const card = { querySelectorAll: () => cardInputs({ code: '600519', start: '2022-07-01', end: '2023-12-29',
    fast: 5, slow: 20, capital: 1000000, commissionBps: 3, stampDutyBps: 5, slippageBps: 2 }) };
  view.nodes['#agFeed'].querySelector = () => card;
  view.root.delegated['[data-sd-confirm]']({}, { getAttribute: () => '3', disabled: false });
  await flush();
  assert.equal(app.draftCalls.length, 1);
  assert.equal(app.draftCalls[0].name, 'strategy.draft.confirm');
  assert.equal(app.draftCalls[0].payload.version, 2);
});

test('different draft ids in the same conversation keep their own cards', async () => {
  const app = harness();
  const view = app.mount();
  await flush();
  view.send('第一个草案');
  app.requests[0].resolve(Object.assign(answer('A'), { strategyDraft: draft({
    draftId: 'sd_0123456789ab', message: '草案 A' }) }));
  await flush();
  view.send('另一个策略');
  app.requests[1].resolve(Object.assign(answer('B'), { strategyDraft: draft({
    draftId: 'sd_abcdefabcdef', params: { code: '000001', start: '2021-01-01', end: '2023-12-29', fast: 10, slow: 30 },
    message: '草案 B' }) }));
  await flush();
  const feed = view.feed();
  assert.equal(cardCount(feed), 2, 'a different draft must not replace the earlier one');
  assert.ok(feed.includes('data-sd-draft="sd_0123456789ab"'));
  assert.ok(feed.includes('data-sd-draft="sd_abcdefabcdef"'));
  assert.doesNotMatch(feed, /已由下方草案/);
  assert.equal((feed.match(/data-sd-save=/g) || []).length, 2);
});

test('refreshing a server conversation keeps one current card and marks the earlier one as updated', async () => {
  const app = harness({ session: { sessionId: 'sess-srv', title: '缺参补充', createdAt: '2026-10-29T00:00:00Z',
    messages: [
      { role: 'user', text: '帮我回测 600519' },
      { role: 'assistant', text: '还需要补充区间和均线周期。', draftId: DRAFT_ID },
      { role: 'user', text: '2022-07-01 到 2023-12-29，MA5/20' },
      { role: 'assistant', text: '已生成可编辑策略草案。', draftId: DRAFT_ID }
    ],
    strategyDrafts: [draft({ sessionId: 'sess-srv', version: 2 })] } });
  const view = app.mount({ run: 'srv-sess-srv' });
  await flush(); await flush();
  const feed = view.feed();
  assert.equal(cardCount(feed), 1, 'refresh must not duplicate the operable card');
  assert.equal((feed.match(/data-sd-field=/g) || []).length, 10);
  assert.equal((feed.match(/data-sd-save=/g) || []).length, 1);
  assert.ok(feed.includes('已由下方草案 v2 取代'));
  assert.ok(feed.includes('还需要补充区间和均线周期'));
  assert.ok(feed.includes('已生成可编辑策略草案'));
  assert.ok(feed.indexOf('还需要补充区间和均线周期') < feed.indexOf('data-sd-card-root'));
  assert.ok(feed.includes('value="2022-07-01"'), 'the current card shows the latest parameters');
});

test('a locally stored conversation with an old draft snapshot also renders only the current card', async () => {
  const app = harness({ stored: { agentResearchRuns: [{
    id: 'local-draft', question: '帮我回测 600519', status: 'complete', createdAt: '2026-10-29',
    messages: [
      { role: 'user', text: '帮我回测 600519' },
      { role: 'assistant', kind: 'draft', text: '还需要补充参数。',
        draft: draft({ status: 'collecting', version: 1, params: { code: '600519' }, canConfirm: false,
          missing: ['start', 'end', 'fast', 'slow'], missingLabels: ['开始日期', '结束日期', '快线周期', '慢线周期'] }) },
      { role: 'user', text: '2022-07-01 到 2023-12-29，MA5/20' },
      { role: 'assistant', kind: 'draft', text: '已生成可编辑策略草案。', draft: draft({ version: 2 }) }
    ]
  }] } });
  const view = app.mount({ run: 'local-draft' });
  await flush();
  const html = view.page.html;
  assert.equal(cardCount(html), 1);
  assert.equal((html.match(/data-sd-field=/g) || []).length, 10);
  assert.ok(html.includes('已由下方草案 v2 取代'));
});


test('the draft card selects and confirms the 沪深300 index benchmark', async () => {
  const app = harness();
  const view = app.mount();
  await flush();
  view.send('用 600519 的 MA5/20 回测 2022-07-01 到 2023-12-29，对比沪深300');
  app.requests[0].resolve(Object.assign(answer('已生成'), { strategyDraft: draft({
    params: { code: '600519', start: '2022-07-01', end: '2023-12-29', fast: 5, slow: 20,
      capital: 1000000, commissionBps: 3, stampDutyBps: 5, slippageBps: 2, benchmark: 'csi300' },
    benchmark: { id: 'csi300', name: '沪深300', adjustment: '价格指数（不复权）' }
  }) }));
  await flush();
  assert.ok(view.feed().includes('沪深300'));
  assert.match(view.feed(), /data-sd-field="benchmark"/);
  assert.match(view.feed(), /<option value="csi300" selected>沪深300<\/option>/);

  const card = { querySelectorAll: () => cardInputs({
    code: '600519', start: '2022-07-01', end: '2023-12-29', fast: 5, slow: 20,
    capital: 1000000, commissionBps: 3, stampDutyBps: 5, slippageBps: 2, benchmark: 'csi300'
  }) };
  view.nodes['#agFeed'].querySelector = () => card;
  view.root.delegated['[data-sd-confirm]']({}, { getAttribute: () => '1', disabled: false });
  await flush();
  assert.equal(app.confirms.length, 1);
  assert.match(app.confirms[0].message, /指数基准 沪深300/);
  assert.equal(app.draftCalls[0].payload.params.benchmark, 'csi300');
});

test('research cards show a default-open overview before member reports, including data limits', () => {
  const app = harness();
  const overview = {
    ratingLabel: '减持', limited: true, historicalFallback: true,
    conclusion: '先压缩敞口，不追高。',
    keyEvidence: ['结构仍在 10EMA 上方。', '赔率账不占优。'],
    risks: ['14 处资料缺口；缺失资料不能解读为没有风险。'],
    coverage: '本次有 14 处资料缺口，结论只能作为受限判断。',
    watch: ['跌破 617.03 再评估。', '财报后观察。'],
    notice: '由最终经理判断与已保存报告提炼；未新增事实或模型调用。'
  };
  const run = teamRun('complete', 12, {
    rating: 'Underweight', decision: '**Rating**: Underweight\n\n经理原始判断，不改变原文。',
    overview, dataGaps: [{ tool: 'get_news', reason: '返回为空' }]
  });
  const html = app.TA.agentResearch.cardHtml(run);
  assert.match(html, /class="ar-overview limited"/);
  assert.match(html, /研究总览/);
  assert.match(html, /最终评级：减持/);
  assert.match(html, /先压缩敞口，不追高/);
  assert.match(html, /关键依据/);
  assert.match(html, /资料完整性与结论边界/);
  assert.match(html, /历史报告缺少结构化总览/);
  assert.match(html, /查看经理原始判断（未改写）/);
  assert.match(html, /class="ar-decision-full" open/);
  assert.match(html, /经理原始判断，不改变原文/);
  assert.ok(html.indexOf('class="ar-overview') < html.indexOf('ar-team'),
    'overview must precede member reports');
});

test('a stored historical run without overview fetches it on refresh', async () => {
  const oldRun = teamRun('complete', 12, { rating: 'Underweight', decision: 'MANAGER_RAW' });
  const record = { id: 'old-research', question: '旧专家团报告', executor: { type: 'team', id: 'full-research', name: '完整投研专家团' },
    createdAt: 'now', status: 'complete', messages: [{ role: 'user', text: '688836' }, { role: 'assistant', kind: 'research', run: oldRun }] };
  const app = harness({ stored: { agentResearchRuns: [record] } });
  const view = app.mount({ run: 'old-research' });
  await flush();
  const request = app.research.filter(item => item.name === 'research.run.get')[0];
  assert.ok(request, 'the old card must request its saved run');
  request.resolve({ run: Object.assign({}, oldRun, {
    overview: { ratingLabel: '减持', limited: true, conclusion: '历史总览已恢复。', keyEvidence: ['依据'], risks: ['风险'],
      coverage: '资料受限', watch: ['观察'], historicalFallback: true }
  }) });
  await flush();
  assert.match(view.feed(), /历史总览已恢复/);
  assert.match(view.feed(), /研究受限/);
});

test('research cards render a live agent network and per-agent detail', () => {
  const app = harness();
  const run = teamRun('running', 4, {
    trace: [
      { kind: 'node', name: 'Fundamentals Analyst', status: 'ok', ms: 1000 },
      { kind: 'tool', name: 'get_fundamentals', node: 'Fundamentals Analyst', status: 'ok', ms: 2000, input: "{'ticker': '600519'}" },
      { kind: 'tool', name: 'get_stock_data', node: 'Bull Researcher', status: 'ok', ms: 3000, input: "{'ticker': '600519'}" }
    ]
  });
  const html = app.TA.agentResearch.cardHtml(run);
  assert.match(html, /class="ar-network"/);
  assert.match(html, /data-agent-role="ta-fundamentals"/);
  assert.match(html, /data-agent-role="ta-technical"/);
  assert.match(html, /ar-agent-pending is-active/);
  assert.match(html, /工具 · get_stock_data/);
  assert.match(html, /data-agent-drawer/);
  const panel = app.TA.agentResearch.agentPanelHtml(run.id, 'ta-fundamentals');
  assert.match(panel, /REPORT_ta-fundamentals/);
  assert.match(panel, /工具与节点轨迹/);
  assert.match(panel, /get_fundamentals/);
  assert.doesNotMatch(panel, /chain[- ]of[- ]thought/i);
});

test('a complete research card without detected gaps does not show the limited badge', () => {
  const app = harness();
  const run = teamRun('complete', 12, { rating: 'Overweight', decision: '**Rating**: Overweight\n\n经理结论。',
    overview: { ratingLabel: '增持', limited: false, conclusion: '结论。', keyEvidence: ['依据'],
      risks: ['风险'], coverage: '未识别到资料缺口，仍受公开数据覆盖限制。', watch: ['观察'],
      notice: '由最终经理判断提炼；未新增事实。' } });
  const html = app.TA.agentResearch.cardHtml(run);
  assert.match(html, /class="ar-overview"/);
  assert.doesNotMatch(html, /class="ar-overview limited"/);
  assert.doesNotMatch(html, /研究受限/);
  assert.match(html, /未识别到资料缺口/);
});
