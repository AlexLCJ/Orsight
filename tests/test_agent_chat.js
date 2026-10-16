const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
const read = name => fs.readFileSync(path.join(ROOT, name), 'utf8');
const flush = () => new Promise(resolve => setImmediate(resolve));
const clone = value => value === undefined ? value : JSON.parse(JSON.stringify(value));
const DISCLAIMER = '\u4ee5\u4e0a\u5185\u5bb9\u4ec5\u4f9b\u53c2\u8003\uff0c\u4e0d\u6784\u6210\u6295\u8d44\u5efa\u8bae';

function element() {
  const classes = new Set();
  return {
    value: '', innerHTML: '', textContent: '', hidden: false, disabled: false,
    style: {}, attributes: {}, listeners: {}, scrollHeight: 80,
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
  let uid = 0;
  const window = { matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) };
  const context = vm.createContext({
    window, URL, history: { replaceState() {} }, requestAnimationFrame: fn => fn(),
  });
  vm.runInContext(read('src/assets/js/core/utils.js'), context);
  const TA = window.TA;
  TA.uid = () => 'review-' + (++uid);
  TA.icon = () => '';
  TA.router = { go() {} };
  TA.ui = { toast() {} };
  TA.store = {
    get: (key, fallback) => clone(stored[key] === undefined ? fallback : stored[key]),
    set: (key, value) => { stored[key] = clone(value); },
    update(key, fn, fallback) { this.set(key, fn(this.get(key, fallback))); },
    strategies: () => [],
  };
  TA.on = (root, type, selector, fn) => { root.delegated[selector] = fn; };
  TA.services = { call(name, payload) {
    if (name === 'agent.models.list') {
      if (options.deferModels) return new Promise((resolve, reject) => modelRequests.push({ resolve, reject }));
      if (options.modelError) return Promise.reject(options.modelError);
      return Promise.resolve({ models: options.models || [
        { id: 'review:mock', name: 'Mock', providerName: 'Review Mock', hasKey: true }
      ] });
    }
    assert.equal(name, 'agent.message.send');
    return new Promise((resolve, reject) => requests.push({ payload, resolve, reject }));
  }};
  vm.runInContext(read('src/assets/js/pages/agent.js'), context);

  function mount(params = {}) {
    const nodes = {};
    const root = {
      isConnected: true, delegated: {}, addEventListener() {},
      querySelector(selector) { return nodes[selector] ||= element(); },
    };
    const page = TA.pages.agentAssistant(params);
    page.mount(root);
    return {
      page, root, nodes,
      send(question) {
        nodes['#agQuestion'].value = question;
        nodes['#agQuestion'].fire('input');
        nodes['#agSend'].fire('click');
      },
      feed() { return nodes['#agFeed'].innerHTML; },
      editFailed(index) {
        assert.ok(root.delegated['[data-edit-failed]'], 'failed questions must be editable');
        root.delegated['[data-edit-failed]']({}, { getAttribute: () => String(index) });
      },
    };
  }
  return { mount, stored, requests, modelRequests, TA };
}

function answer(detail, sources = [{ title: 'Mock model', type: 'model' }]) {
  return { status: 'complete', sessionId: 'review-session',
    report: { summary: 'SUMMARY_ONLY', detail, sources } };
}

test('full answer, final paragraph and persistent disclaimer are visible', async () => {
  const app = harness();
  const view = app.mount();
  await flush();
  assert.ok(view.page.html.includes('\u6295\u7814\u667a\u80fd\u52a9\u624b'));
  assert.doesNotMatch(view.page.html, /\bPi\b/, 'the product must not be named after its harness');
  assert.ok(view.page.html.includes(DISCLAIMER));
  view.send('Explain a research idea');
  const detail = 'FIRST_LINE\n' + 'long answer '.repeat(200) + '\nFINAL_PARAGRAPH';
  app.requests[0].resolve(answer(detail));
  await flush();
  assert.ok(view.feed().includes(detail));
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
    assert.equal(view.nodes['#agQuestion'].value, 'KEEP_MY_QUESTION');
    assert.equal(view.nodes['#agSend'].disabled, false);
    assert.equal(app.stored.agentResearchRuns[0].status, 'failed');
    assert.ok(!JSON.stringify(app.stored).includes('FAKE-SECRET-DO-NOT-RENDER'));
    assert.equal(app.requests.length, 1, 'failure must not trigger an automatic paid retry');
    view.nodes['#agQuestion'].value = '';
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
  const app = harness({ deferModels: true });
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

test('readable line wrapping and versioned assets are included in delivery', () => {
  const css = read('src/assets/css/pages-agent.css');
  const index = read('src/index.html');
  assert.match(css, /\.ag-answer-body\s*\{[^}]*white-space:\s*pre-wrap/);
  assert.match(css, /\.ag-answer-body\s*\{[^}]*overflow-wrap:\s*anywhere/);
  const jsVersion = index.match(/pages\/agent\.js\?v=([^"]+)/)[1];
  const cssVersion = index.match(/css\/pages-agent\.css\?v=([^"]+)/)[1];
  assert.equal(jsVersion, cssVersion);
});
