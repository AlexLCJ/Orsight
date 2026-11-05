const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const requests = [];
const TA = {pages: {}, fmt: {}, esc: String, icon: () => '', store: {backtests: () => []}, services: {
  call(name) { return new Promise((resolve, reject) => requests.push({name, resolve, reject})); }
}};
vm.runInNewContext(fs.readFileSync('src/assets/js/pages/backtest.js', 'utf8'), {
  window: {TA}, URL, location: {href: 'http://127.0.0.1:8765/', origin: 'http://127.0.0.1:8765'},
  document: {createElement: () => ({})}
});
function page() {
  const nodes = {};
  const workspace = {isConnected: true, frames: [], classList: {add() {}},
    appendChild(frame) {this.frames.push(frame);},
    querySelectorAll() {return this.frames;}};
  ['#btLabRetry', '#btLabTitle', '#btLabStatus', '#btLabStandalone'].forEach(key => {
    nodes[key] = {addEventListener(type, callback) {this.click = callback;}};
  });
  nodes['#btLabWorkspace'] = workspace;
  nodes['#btLabHost'] = {replaceChildren(frame) {workspace.frames = [frame];}};
  return {nodes, workspace};
}
const main = {isConnected: true, querySelector(key) {return this.page.nodes[key];}};
function mount(id) {
  if (main.page) main.page.workspace.isConnected = false;
  main.page = page();
  TA.pages.backtestCode({id}).mount(main);
  return main.page;
}
function ready(id) {return {status: 'ready', backtestId: id, launchUrl: '/jupyter/lab/tree/' + id + '/demo.ipynb'};}
const flush = () => new Promise(resolve => setImmediate(resolve));
(async () => {
  const openCalls = () => requests.filter(item => item.name === 'backtest.lab.open');
  mount('bt_000000000001');
  const latest = mount('bt_000000000003');
  openCalls()[1].resolve(ready('bt_000000000003'));
  await flush();
  openCalls()[0].resolve(ready('bt_000000000001'));
  await flush();
  assert.equal(latest.workspace.frames.length, 1, '旧页面的响应不能向新页面追加第二个 Lab');
  assert.match(latest.workspace.frames[0].src, /bt_000000000003/);
  assert.match(latest.nodes['#btLabStandalone'].href, /bt_000000000003/);
  // 旧请求失败也不能修改当前页面状态。
  mount('bt_000000000002');
  const next = mount('bt_000000000004');
  openCalls()[3].resolve(ready('bt_000000000004'));
  await flush();
  openCalls()[2].reject(new Error('stale failure'));
  await flush();
  assert.notEqual(next.nodes['#btLabTitle'].textContent, 'JupyterLab 尚未就绪');
  console.log('PASS: only latest Notebook mounts; stale success and failure ignored');
})().catch(error => {console.error(error); process.exitCode = 1;});
