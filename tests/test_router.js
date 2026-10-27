/* Router reuse/frame contract: in-place updates never race a stale full paint. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
const read = name => fs.readFileSync(path.join(ROOT, name), 'utf8');
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

function harness() {
  const main = { innerHTML: '', scrollTop: 0, className: '',
    classList: { add() {}, remove() {} } };
  // paint() records the mounted frame node; the fake keeps it connected for reuse checks.
  Object.defineProperty(main, 'firstElementChild', { get: () => ({ isConnected: true }) });
  const loading = { classList: { on: false, add() { this.on = true; }, remove() { this.on = false; } } };
  const context = vm.createContext({
    window: {}, setTimeout, clearTimeout, console,
    location: { hash: '#/one' },
    document: { title: '' },
    addEventListener() {},
  });
  vm.runInContext(read('src/assets/js/core/utils.js'), context);
  const TA = context.window.TA;
  TA.$ = selector => (selector === '#main' ? main : loading);
  vm.runInContext(read('src/assets/js/core/router.js'), context);

  const calls = [];
  function page(name, reuse) {
    return function () {
      calls.push({ event: 'html', name });
      return {
        html: '<p>' + name + '</p>',
        mount() { calls.push({ event: 'mount', name }); },
        update(root) { calls.push({ event: 'update', name }); root.innerHTML = '<p>' + name + '</p>'; }
      };
    };
  }
  const Router = TA.router;
  Router.add('/one', page('one', 'frame'), { reuse: 'frame', title: 'One' });
  Router.add('/two', page('two', 'frame'), { reuse: 'frame', title: 'Two' });
  Router.add('/plain', page('plain', null), { title: 'Plain' });
  Router.add('/broken', function () {
    return { html: '<p>broken</p>', update() { throw new Error('update failed'); } };
  }, { reuse: 'frame', title: 'Broken' });

  function go(hash) {
    context.location.hash = '#' + hash;
    Router.reload();
  }
  return { TA, Router, main, loading, calls, go };
}

test('the same reuse group updates in place instead of repainting the page', async () => {
  const app = harness();
  app.go('/one');
  await wait(100);
  assert.equal(app.main.innerHTML, '<p>one</p>');
  assert.deepEqual(app.calls.filter(call => call.event === 'mount').map(call => call.name), ['one']);

  app.go('/two');
  await wait(100);
  assert.equal(app.main.innerHTML, '<p>two</p>');
  assert.deepEqual(app.calls.filter(call => call.event === 'update').map(call => call.name), ['two']);
  assert.deepEqual(app.calls.filter(call => call.event === 'mount').map(call => call.name), ['one'],
    'switching inside the reuse group must not mount the page again');
});

test('a pending delayed paint cannot overwrite a newer in-place update', async () => {
  const app = harness();
  app.go('/one');
  await wait(100);

  app.go('/plain');   // schedules a full repaint after 60ms
  app.go('/one');     // reuses the frame immediately, before that repaint runs
  await wait(160);

  assert.equal(app.main.innerHTML, '<p>one</p>', 'the stale repaint must be discarded');
  assert.deepEqual(app.calls.filter(call => call.event === 'mount').map(call => call.name), ['one']);
});

test('a not-found navigation clears the route loading state left by a pending paint', async () => {
  const app = harness();
  app.TA.router.otherwise(() => '<p>404</p>');
  app.go('/one');
  await wait(100);

  app.go('/plain');    // schedules a delayed full paint
  app.go('/missing');  // 404 while that paint is still queued
  await wait(160);

  assert.equal(app.main.innerHTML, '<p>404</p>');
  assert.equal(app.loading.classList.on, false, 'the loading indicator must not stay on for a not-found page');
});

test('a failing in-place update falls back to a full repaint', async () => {
  const app = harness();
  app.go('/one');
  await wait(100);
  app.go('/broken');
  await wait(100);
  assert.equal(app.main.innerHTML, '<p>broken</p>');
});
