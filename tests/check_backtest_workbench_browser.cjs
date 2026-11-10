/*
 * 回测工作台 · 独立浏览器验收（Playwright）
 *
 * 用真实后端（backend.server 请求处理器 + 真实 .cache/backtests 任务目录）验收：
 *   代码/参数 → 保存不可变策略版本 → 明确确认 → 受控子进程执行 → 同页四类结果
 *
 * 运行（工作树根目录）：
 *   node tests/check_backtest_workbench_browser.cjs
 *
 * 可选环境变量：
 *   TA_TEST_PYTHON        指定 python（默认 python，需能 import backend.*）
 *   TA_PLAYWRIGHT_MODULE  指定 playwright-core 路径（默认先试本机 workbuddy 路径，再退回 'playwright'）
 *   TA_CHROMIUM           指定本机 Chromium/Chrome 可执行文件
 *
 * 隔离/离线：
 *   - 夹具 tests/workbench_browser_fixture.py 使用独立临时 cache（本目录下 fixture-*），
 *     随机 127.0.0.1 端口，确定性离线日线（2022-01-04 ~ 2023-12-29，519 个交易日），
 *     并在 READY 前完成一条旧 fixed ma_cross_v1 任务；
 *   - 工作台运行由 backend/runtime/execution.py 启动 backend/backtest/program_runner.py
 *     真实子进程，不是 mock API；脚本额外核对 job 目录里的 runner.out / source.py / ledger.json；
 *   - 浏览器 context.route 阻断一切非夹具来源的请求，并断言外部请求 = 0；
 *   - 不触碰用户服务 8765/8766/64518、不读写用户 .cache / 会话 / API 密钥。
 *
 * 证据写入 .cache/backtest-workbench-browser/run-<时间戳>/（git 忽略）：
 *   screenshots/*.png、report.json、failures.json、fixture.log。
 */
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const readline = require('node:readline');

/* --------------------------------- Playwright -------------------------------- */
const PLAYWRIGHT_CANDIDATES = [
  process.env.TA_PLAYWRIGHT_MODULE,
  '/Users/changjunli/.workbuddy/binaries/node/workspace/node_modules/playwright-core',
  'playwright',
].filter(Boolean);
let chromium = null;
let playwrightPath = '';
for (const candidate of PLAYWRIGHT_CANDIDATES) {
  try {
    ({ chromium } = require(candidate));
    playwrightPath = candidate;
    break;
  } catch (error) { /* try next */ }
}
if (!chromium) {
  console.error('Playwright 模块不可用；请设置 TA_PLAYWRIGHT_MODULE 指向已安装的 playwright-core。');
  console.error('这是可选本地浏览器验收（需要真实浏览器），不是默认单元测试。');
  process.exit(2);
}
const LAUNCH = process.env.TA_CHROMIUM ? { executablePath: process.env.TA_CHROMIUM } : {};

/* ---------------------------------- 路径与证据 -------------------------------- */
const ROOT = path.resolve(__dirname, '..');
const EVIDENCE = path.join(ROOT, '.cache', 'backtest-workbench-browser');
const STAMP = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
const RUN = path.join(EVIDENCE, 'run-' + STAMP);
const SHOTS = path.join(RUN, 'screenshots');
fs.mkdirSync(SHOTS, { recursive: true });
const fixtureDir = fs.mkdtempSync(path.join(EVIDENCE, 'fixture-'));
const fixtureLogPath = path.join(RUN, 'fixture.log');
const fixtureLog = fs.createWriteStream(fixtureLogPath);

/* ----------------------------------- 常量 ------------------------------------ */
const EXEC = {
  code: '600519', start: '2022-01-04', end: '2023-12-29',
  capital: 1000000, commissionBps: 3, stampDutyBps: 5, slippageBps: 2, benchmark: '',
};
const WORKBENCH_HASH = '#/backtest/workbench';

/* ----------------------------------- 状态 ------------------------------------ */
const checks = [];
const screenshots = [];
const consoleErrors = [];
const pageErrors = [];
const externalRequests = [];
const jobCreateRequests = [];
const fixtureMeta = { ready: false, port: null, start: null, end: null, legacyJobId: null };
const jobIds = {};
const startedAt = new Date().toISOString();

let base = null;
let browser = null;
let requestContext = null;
let fixture = null;

process.on('exit', () => { try { fixtureLog.end(); } catch (error) { /* ignore */ } });

/* ------------------------------- 夹具进程与上下文 ------------------------------ */
function startFixture() {
  fixture = spawn(process.env.TA_TEST_PYTHON || 'python', ['-m', 'tests.workbench_browser_fixture'], {
    cwd: ROOT, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, PYTHONUTF8: '1', TA_BROWSER_FIXTURE_DIR: fixtureDir },
  });
  fixture.stderr.on('data', chunk => fixtureLog.write(chunk));
  fixture.stdout.on('data', chunk => fixtureLog.write(chunk));
  fixture.on('error', error => console.error('夹具进程启动失败：' + error.message));
}

function fixtureReady() {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('浏览器夹具启动超时（120s）')), 120000);
    fixture.once('error', reject);
    fixture.once('exit', code => reject(new Error('浏览器夹具提前退出，code=' + code)));
    const reader = readline.createInterface({ input: fixture.stdout });
    reader.on('line', line => {
      const match = /^READY port=(\d+) start=(\S+) end=(\S+) legacy=(bt_[0-9a-f]{12})$/.exec(line.trim());
      if (!match) return;
      clearTimeout(timer);
      fixtureMeta.ready = true;
      fixtureMeta.port = Number(match[1]);
      fixtureMeta.start = match[2];
      fixtureMeta.end = match[3];
      fixtureMeta.legacyJobId = match[4];
      resolve('http://127.0.0.1:' + match[1]);
    });
  });
}

function stopFixture() {
  return new Promise(resolve => {
    if (!fixture || fixture.exitCode !== null || fixture.signalCode !== null) return resolve();
    const timer = setTimeout(() => {
      try { fixture.kill('SIGKILL'); } catch (error) { /* ignore */ }
      resolve();
    }, 6000);
    fixture.once('exit', () => { clearTimeout(timer); resolve(); });
    try { fixture.kill('SIGTERM'); } catch (error) { clearTimeout(timer); resolve(); }
  });
}

function track(page, tag) {
  page.on('pageerror', error => pageErrors.push({ tag, message: String(error && error.message || error) }));
  page.on('console', message => {
    if (message.type() !== 'error') return;
    const text = message.text();
    const url = (message.location() && message.location().url) || '';
    if (/favicon/i.test(url + ' ' + text)) return;
    consoleErrors.push({ tag, text, url });
  });
  page.on('request', request => {
    if (request.method() === 'POST' && request.url().includes('/api/backtest/workbench/jobs')) {
      jobCreateRequests.push(request.url());
    }
  });
}

async function newContext(options = {}) {
  const context = await browser.newContext({ reducedMotion: 'reduce', deviceScaleFactor: 1, ...options });
  await context.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin === base) return route.continue();
    externalRequests.push(url.href);
    return route.abort();
  });
  if (options.initExec !== false) {
    await context.addInitScript(exec => {
      localStorage.setItem('ta_wb_exec_global', JSON.stringify(exec));
    }, EXEC);
  }
  return context;
}

/* ---------------------------------- 记录结果 --------------------------------- */
async function check(name, fn) {
  try {
    const detail = await fn();
    checks.push({ name, pass: true, detail: detail === undefined ? '' : String(detail) });
    return true;
  } catch (error) {
    const message = error && error.message ? error.message : String(error);
    checks.push({ name, pass: false, error: message });
    console.error('FAIL · ' + name + ' :: ' + message);
    return false;
  }
}

async function screenshot(page, name) {
  const file = path.join(SHOTS, name);
  try {
    await page.screenshot({ path: file, fullPage: false });
    screenshots.push(path.relative(EVIDENCE, file));
  } catch (error) {
    checks.push({ name: '截图 ' + name, pass: false, error: String(error && error.message || error) });
  }
}

/* ------------------------------ Promise 防未处理拒绝 ------------------------------ */
/* Playwright 的 waitForResponse/waitForEvent 若因前置操作抛错而没被 await，会在超时后
   变成 unhandled rejection（Node 24 直接崩溃）。统一挂一个吞掉的 catch，让等待本身仍可 await。 */
function pending(promise) {
  promise.catch(() => {});
  return promise;
}

/* ---------------------------------- HTTP 辅助 -------------------------------- */
async function apiGetJson(pathname) {
  const response = await requestContext.get(base + pathname, { timeout: 30000 });
  const text = await response.text();
  assert.equal(response.status(), 200, pathname + ' 状态码 ' + response.status() + '：' + text.slice(0, 300));
  return JSON.parse(text);
}

async function jobResult(jobId) {
  const payload = await apiGetJson('/api/backtest/jobs/' + encodeURIComponent(jobId) + '/result');
  assert.ok(payload && payload.result, '结果接口缺少 result');
  return payload;
}

async function jobContext(jobId) {
  return apiGetJson('/api/backtest/jobs/' + encodeURIComponent(jobId) + '/workbench');
}

async function jobState(jobId) {
  const payload = await apiGetJson('/api/backtest/jobs/' + encodeURIComponent(jobId));
  return payload.job;
}

async function waitApiState(jobId, wanted, timeout = 45000) {
  const deadline = Date.now() + timeout;
  let last = null;
  while (Date.now() < deadline) {
    last = await jobState(jobId);
    if (last.state === wanted) return last;
    await new Promise(resolve => setTimeout(resolve, 120));
  }
  throw new Error('任务 ' + jobId + ' 未在 ' + timeout + 'ms 内变为 ' + wanted + '（实际 ' + (last && last.state) + '）');
}

/* ---------------------------------- 页面辅助 -------------------------------- */
async function gotoWorkbench(page, jobId) {
  await page.goto(base + '/' + WORKBENCH_HASH + (jobId ? '?job=' + jobId : ''), { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#wbPage', { timeout: 30000 });
  await page.waitForFunction(() => {
    const selected = document.querySelector('#wbHistoryMenu [data-wb-job].selected');
    const editor = document.querySelector('#wbEditor .wbe-input');
    const runHead = document.querySelector('#wbRunHead');
    return !!(selected && editor && runHead && runHead.textContent.trim());
  }, null, { timeout: 30000 });
  await page.waitForTimeout(250);
}

async function fillCode(page, code) {
  const area = page.locator('#wbEditor .wbe-input');
  await area.fill(code);
  await page.waitForTimeout(200);
}

async function waitDialog(page) {
  await page.waitForSelector('.wb-modal-backdrop .wb-modal', { timeout: 30000 });
  return page.locator('.wb-modal').innerText();
}

async function closeDialog(page) {
  const node = page.locator('.wb-modal-backdrop .wb-modal [data-wb-dialog-close]').first();
  if (await node.count()) await node.click();
  await page.waitForTimeout(150);
}

async function saveVersion(page) {
  const responsePromise = pending(page.waitForResponse(response =>
    /\/api\/backtest\/strategies\/st_[0-9a-f]{12}\/versions$/.test(new URL(response.url()).pathname)
    && response.request().method() === 'POST', { timeout: 30000 }));
  await page.click('#wbSave');
  const response = await responsePromise;
  const body = await response.json();
  assert.equal(response.status(), 201, '保存版本状态码 ' + response.status());
  assert.ok(body && body.version && Number.isInteger(body.version.version), '保存版本响应缺少 version');
  await page.waitForTimeout(250);
  return body.version;
}

async function clickRunAndConfirm(page) {
  await page.click('#wbRun');
  const dialogText = await waitDialog(page);
  const createdPromise = pending(page.waitForResponse(response =>
    new URL(response.url()).pathname === '/api/backtest/workbench/jobs'
    && response.request().method() === 'POST', { timeout: 30000 }));
  await page.click('#wbDialogConfirm');
  const response = await createdPromise;
  const body = await response.json();
  assert.equal(response.status(), 201, '创建任务状态码 ' + response.status());
  assert.ok(body && body.job && /^bt_[0-9a-f]{12}$/.test(body.job.jobId || ''), '创建任务响应缺少 jobId');
  const jobId = body.job.jobId;
  await page.waitForFunction(id => {
    const head = document.querySelector('#wbRunHead');
    return !!(head && head.textContent.includes(id));
  }, jobId, { timeout: 20000 });
  return { jobId, dialogText, job: body.job };
}

const STATE_LABEL = { succeeded: '已完成', failed: '失败', cancelled: '已取消' };

async function waitRunTerminal(page, jobId, state, timeout = 45000) {
  await page.waitForFunction(({ id, label }) => {
    const head = document.querySelector('#wbRunHead');
    if (!head || !head.textContent.includes(id)) return false;
    const chip = head.querySelector('.wb-history-state');
    if (!chip || chip.textContent.trim() !== label) return false;
    if (label === '已完成') return !!document.querySelector('#wbResults [data-bt-results]');
    return !!document.querySelector('#wbResults .wb-availability.bad');
  }, { id: jobId, label: STATE_LABEL[state] }, { timeout });
  await page.waitForTimeout(250);
}

async function selectJob(page, jobId, { terminal } = {}) {
  if (await page.locator('#wbHistoryMenu [data-wb-job="' + jobId + '"]').count()) {
    await page.click('#wbHistoryTrigger');
    await page.click('#wbHistoryMenu [data-wb-job="' + jobId + '"]');
  } else {
    await page.goto(base + '/' + WORKBENCH_HASH + '?job=' + jobId, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#wbPage');
  }
  await page.waitForFunction(id => {
    const head = document.querySelector('#wbRunHead');
    return !!(head && head.textContent.includes(id));
  }, jobId, { timeout: 20000 });
  if (terminal === 'succeeded') {
    await page.waitForFunction(id => {
      const head = document.querySelector('#wbRunHead');
      return !!(head && head.textContent.includes(id)
        && head.textContent.includes('已完成')
        && document.querySelector('#wbResults [data-bt-results]'));
    }, jobId, { timeout: 30000 });
  }
  await page.waitForTimeout(250);
}

/* ------------------------------- 页面状态读取 -------------------------------- */
async function readSectionText(page, selector) {
  return page.evaluate(sel => {
    const node = document.querySelector(sel);
    return node ? node.textContent.replace(/\s+/g, ' ').trim() : '';
  }, selector);
}

async function readRunHead(page) {
  return readSectionText(page, '#wbRunHead');
}

async function readHistoryRows(page) {
  return page.evaluate(() => Array.from(document.querySelectorAll('#wbHistoryMenu [data-wb-job]')).map(button => ({
    jobId: button.getAttribute('data-wb-job'),
    selected: button.classList.contains('selected'),
    text: button.textContent.replace(/\s+/g, ' ').trim(),
  })));
}

function dedupeByJobId(rows) {
  const seen = new Map();
  rows.forEach(row => { if (!seen.has(row.jobId)) seen.set(row.jobId, row); });
  return Array.from(seen.values());
}

/* =============================== 桌面主流程 =============================== */
async function runDesktop(context) {
  const page = await context.newPage();
  track(page, 'desktop');
  const captured = {};

  await gotoWorkbench(page, fixtureMeta.legacyJobId);
  await page.waitForFunction(() => !!document.querySelector('#wbResults [data-bt-results]'), null, { timeout: 30000 });
  // 初始（尚无工作台运行时）默认选中夹具预置的旧 fixed 任务。
  captured.baseCode = await page.inputValue('#wbEditor .wbe-input');

  /* ---------- f1: 初始页面 / 旧任务未记录账本横幅（页面一进来就选中旧任务） ---------- */
  await check('a: 策略名称/版本/支持范围与左侧编辑器就绪', async () => {
    const state = await page.evaluate(() => ({
      title: (document.querySelector('#wbStrategyTitle') || {}).textContent,
      versionChip: (document.querySelector('#wbVersionChip') || {}).textContent,
      meta: (document.querySelector('#wbSourceMeta') || {}).textContent,
      strategyOptions: Array.from(document.querySelectorAll('#wbStrategyMenu [data-wb-strategy]')).map(o => o.textContent),
      lineNumbers: document.querySelectorAll('#wbEditor .wbe-ln').length,
      codeLines: document.querySelector('#wbEditor .wbe-input').value.split('\n').length,
      fallback: !!document.querySelector('#wbEditor .wb-editor-fallback'),
      codeHead: ((document.querySelector('#wbEditor .wbe-input') || {}).value || '').slice(0, 80),
      codeLength: ((document.querySelector('#wbEditor .wbe-input') || {}).value || '').length,
    }));
    assert.ok(/均线交叉示例策略/.test(state.title || ''), '策略名称缺失：' + state.title);
    assert.ok(/^v1$/.test((state.versionChip || '').trim()), '版本标识不正确：' + state.versionChip);
    assert.ok(/支持范围：单只 A 股 · 日线/.test(state.meta || ''), '支持范围缺失：' + state.meta);
    assert.ok(state.strategyOptions.length >= 1, '策略下拉为空');
    assert.ok(state.lineNumbers > 10, '编辑器行号数量异常：' + state.lineNumbers);
    assert.equal(state.lineNumbers, state.codeLines, '行号数量与代码行数不一致');
    assert.equal(state.fallback, false, '未加载 TA.workbenchEditor，出现降级 textarea');
    assert.ok(/STRATEGY_PARAMS/.test(captured.baseCode) && /def on_bar\(ctx\)/.test(captured.baseCode), '代码内容不是默认模板');
    return 'title=' + state.title.trim() + ' · lines=' + state.lineNumbers;
  });

  await check('a: 执行参数（标的/区间/资金/费用/基准）来自真实页面控件', async () => {
    const exec = await page.evaluate(() => {
      const value = id => { const node = document.getElementById(id); return node ? node.value : null; };
      return {
        code: value('wbExecCode'), start: value('wbExecStart'), end: value('wbExecEnd'),
        capital: value('wbExecCapital'), commission: value('wbExecCommission'),
        stamp: value('wbExecStamp'), slippage: value('wbExecSlippage'),
        benchmark: value('wbExecBenchmark'),
      };
    });
    assert.deepEqual(exec, {
      code: EXEC.code, start: EXEC.start, end: EXEC.end, capital: String(EXEC.capital),
      commission: String(EXEC.commissionBps), stamp: String(EXEC.stampDutyBps),
      slippage: String(EXEC.slippageBps), benchmark: '',
    });
    return JSON.stringify(exec);
  });

  await check('a: 旧任务深链仅显示本次记录，不混入当前策略的回测', async () => {
    const state = await page.evaluate(() => ({
      count: (document.querySelector('#wbHistoryCount') || {}).textContent,
      groups: Array.from(document.querySelectorAll('#wbHistoryMenu optgroup')).map(n => n.label),
      rows: Array.from(document.querySelectorAll('#wbHistoryMenu [data-wb-job]')).map(n => n.textContent.replace(/\s+/g, ' ').trim()),
    }));
    assert.ok(/1 次/.test(state.count || ''), '历史计数不正确：' + state.count);
    assert.equal(state.groups.length, 0, '不应显示技术来源分组');
    assert.equal(state.rows.length, 1, '历史行数不正确');
    assert.ok(/本次回测/.test(await page.locator('#wbHistoryLabel').innerText()));
    return state.rows[0].slice(0, 120);
  });

  await check('f: 旧 fixed 任务选中显示“未记录”横幅且不伪造零成交', async () => {
    const state = await page.evaluate(() => {
      const text = sel => { const node = document.querySelector(sel); return node ? node.textContent.replace(/\s+/g, ' ').trim() : ''; };
      return {
        selectedJobId: (document.querySelector('#wbHistoryMenu [data-wb-job].selected') || {}).getAttribute
          ? document.querySelector('#wbHistoryMenu [data-wb-job].selected').getAttribute('data-wb-job') : null,
        availability: text('#wbRunAvailability'),
        legacyBanner: text('#wbResults [data-bt-legacy-banner]'),
        notRecorded: Array.from(document.querySelectorAll('#wbResults [data-bt-not-recorded]')).map(n => n.getAttribute('data-bt-not-recorded')),
        fillsRegion: text('#wbResults [data-bt-fills-region]'),
        roundTrips: text('#wbResults [data-bt-roundtrips]'),
        chartSvg: !!document.querySelector('#wbResults [data-bt-chart] canvas'),
        sourceButtons: document.querySelectorAll('#wbRunActions [data-wb-source]').length,
        notebookLink: !!document.querySelector('#wbRunActions a[href*="/notebook"]'),
        runHead: text('#wbRunHead'),
      };
    });
    assert.equal(state.selectedJobId, fixtureMeta.legacyJobId, '初始选中不是旧任务');
    assert.ok(/此历史版本未记录新账本/.test(state.availability), '可用性横幅缺失：' + state.availability);
    assert.ok(/未记录逐笔成交\/持仓快照\/策略决策日志/.test(state.availability), '可用性说明不完整：' + state.availability);
    assert.ok(/此历史版本未记录持仓快照 \/ 逐笔成交 \/ 策略日志/.test(state.legacyBanner), '旧结果横幅缺失：' + state.legacyBanner);
    for (const marker of ['positions', 'fills', 'decisions']) {
      assert.ok(state.notRecorded.includes(marker), '缺少未记录区块 ' + marker + '：' + state.notRecorded.join(','));
    }
    assert.ok(!/共 0 笔成交/.test(state.fillsRegion), '旧任务被伪造成零成交：' + state.fillsRegion.slice(0, 160));
    assert.ok(/未记录逐笔成交/.test(state.fillsRegion), '逐笔成交未记录说明缺失');
    assert.ok(/完成往返交易 9 笔/.test(state.roundTrips), '旧结果完成交易不可见：' + state.roundTrips.slice(0, 100));
    assert.equal(state.chartSvg, true, '旧结果净值曲线未渲染');
    assert.equal(state.sourceButtons, 0, '旧任务不应提供伪造的“查看本次运行代码”');
    assert.equal(state.notebookLink, true, '旧任务 Notebook 导出入口缺失');
    // 服务端上下文同样声明没有保存的源代码版本
    const contextData = await jobContext(fixtureMeta.legacyJobId);
    assert.equal(contextData.kind, 'fixed');
    assert.equal(contextData.source.available, false);
    assert.ok(/没有保存的策略源代码版本/.test(contextData.source.reason), '源代码原因不明确：' + contextData.source.reason);
    return 'legacy=' + fixtureMeta.legacyJobId + ' · notRecorded=' + state.notRecorded.join(',');
  });

  await check('f: 旧任务代码区（助手面板代码页）给出未记录原因', async () => {
    await page.evaluate(id => window.TA.backtestWorkbench.openPanel(id), fixtureMeta.legacyJobId);
    try {
      await page.waitForSelector('.wb-drawer', { timeout: 15000 });
      await page.click('.wb-drawer [data-wb-panel-tab="code"]');
      await page.waitForFunction(() => {
        const view = document.querySelector('.wb-drawer [data-wb-panel-view="code"]');
        return !!(view && view.textContent.trim().length > 0);
      }, null, { timeout: 15000 });
      const text = await readSectionText(page, '.wb-drawer [data-wb-panel-view="code"]');
      assert.ok(/此历史版本未记录策略源代码/.test(text), '代码区缺少未记录提示：' + text.slice(0, 160));
      assert.ok(/没有保存的策略源代码版本/.test(text), '代码区缺少原因：' + text.slice(0, 160));
      return text.slice(0, 120);
    } finally {
      if (await page.locator('.wb-drawer [data-wb-panel-close]').count()) {
        await page.click('.wb-drawer [data-wb-panel-close]');
      }
      await page.waitForTimeout(200);
      const closed = await page.evaluate(() => !document.querySelector('.wb-drawer-backdrop'));
      assert.equal(closed, true, '关闭助手面板后仍残留 .wb-drawer-backdrop');
    }
  });
  await screenshot(page, '01-initial-legacy-desktop.png');

  /* ---------- a: 真实运行默认版本 v1（受控子进程） ---------- */
  await check('a: 确认对话框展示冻结代码版本、hash 与执行参数', async () => {
    const result = await clickRunAndConfirm(page);
    captured.job1 = result.jobId;
    captured.dialog1 = result.dialogText;
    assert.ok(/确认运行指定代码版本/.test(result.dialogText), '确认对话框标题缺失');
    assert.ok(/代码版本/.test(result.dialogText) && /v1/.test(result.dialogText), '确认对话框未显示代码版本 v1');
    assert.ok(/代码 hash/.test(result.dialogText), '确认对话框未显示代码 hash');
    assert.ok(new RegExp(EXEC.start + ' ~ ' + EXEC.end).test(result.dialogText), '确认对话框未显示区间');
    return 'job=' + result.jobId;
  });

  await check('a: 新运行完整经过受控子进程（真实 program_runner）', async () => {
    const job = await waitApiState(captured.job1, 'succeeded');
    const contextData = await jobContext(captured.job1);
    const runner = (contextData.workbench || {}).runner || {};
    assert.equal(contextData.kind, 'workbench');
    assert.equal(contextData.source.available, true, '运行没有冻结源代码');
    assert.equal(runner.exitCode, 0, '子进程退出码异常：' + JSON.stringify(runner));
    assert.ok(Number(runner.durationMs) > 0, '子进程耗时缺失：' + JSON.stringify(runner));
    assert.ok(Array.isArray(job.versions) || typeof job.versions === 'object', '任务缺少运行版本信息');
    // 直接核对任务目录里的真实子进程产物（不是 mock API 返回）
    const jobDir = path.join(fixtureDir, 'backtests', captured.job1);
    for (const relative of ['workbench/source.py', 'workbench/run.json', 'workbench/ledger.json',
      'workbench/runner.out', 'workbench/runner.err', 'workbench/fills.csv', 'result.json']) {
      assert.ok(fs.existsSync(path.join(jobDir, relative)), '缺少子进程产物 ' + relative);
    }
    const runSpec = JSON.parse(fs.readFileSync(path.join(jobDir, 'workbench', 'run.json'), 'utf8'));
    assert.ok(/program_runner\.py|workbench/.test(JSON.stringify(runSpec)), 'run.json 不是 program_runner 规格');
    const manifest = JSON.parse(fs.readFileSync(path.join(jobDir, 'manifest.json'), 'utf8'));
    assert.equal(manifest.workbench.runner.exitCode, 0, 'manifest 未记录子进程成功退出');
    return 'runner exit=' + runner.exitCode + ' duration=' + runner.durationMs + 'ms';
  });

  await check('a: 真实结果四分区（净值/持仓/成交/日志）与可用性', async () => {
    await waitRunTerminal(page, captured.job1, 'succeeded');
    const state = await page.evaluate(() => ({
      sections: Array.from(document.querySelectorAll('#wbResults [data-bt-section]')).map(n => n.getAttribute('data-bt-section')),
      anchors: Array.from(document.querySelectorAll('#wbResults [data-bt-anchor]')).map(n => n.getAttribute('data-bt-anchor')),
      availability: (document.querySelector('#wbRunAvailability') || {}).textContent,
      runHead: (document.querySelector('#wbRunHead') || {}).textContent.replace(/\s+/g, ' ').trim(),
    }));
    assert.deepEqual(state.sections, ['equity', 'holdings', 'fills', 'logs'], '四分区顺序不正确');
    assert.deepEqual(state.anchors, ['equity', 'holdings', 'fills', 'logs'], '锚点菜单不正确');
    assert.ok(/结果可用/.test(state.availability), '结果可用性说明缺失：' + state.availability);
    assert.ok(/已完成/.test(state.runHead), '运行状态未显示已完成');
    const result = (await jobResult(captured.job1)).result;
    captured.run1Metrics = result.metrics;
    captured.run1LedgerHash = result.ledgerHash;
    captured.run1Fills = result.ledger.fills.length;
    assert.ok(result.ledger && Array.isArray(result.ledger.fills), '真实结果没有账本');
    assert.ok(result.ledger.fills.length > 0, '默认模板在夹具数据上应有成交');
    assert.equal(result.metrics.fillCount, result.ledger.fills.length, '指标与账本成交数不一致');
    assert.equal(result.ledger.reconciliation.ok, true, '账本对账未通过');
    return 'fills=' + captured.run1Fills + ' return=' + result.metrics.totalReturn;
  });

  await check('a: 净值曲线渲染、模式切换（归一化/权益/收益）', async () => {
    const chart = page.locator('#wbResults [data-bt-chart]').first();
    await chart.scrollIntoViewIfNeeded();
    const before = await page.evaluate(() => ({
      svg: !!document.querySelector('#wbResults [data-bt-chart] canvas'),
      aria: document.querySelector('#wbResults [data-bt-chart]').getAttribute('aria-label'),
      range: (document.querySelector('#wbResults [data-bt-chart-range]') || {}).textContent.trim(),
      legend: (document.querySelector('#wbResults [data-bt-chart-legend]') || {}).textContent.replace(/\s+/g, ' ').trim(),
      markers: document.querySelectorAll('#wbResults [data-bt-marker]').length,
      modes: Array.from(document.querySelectorAll('#wbResults [data-bt-chart-mode]')).map(b => b.getAttribute('data-bt-chart-mode')),
    }));
    assert.equal(before.svg, true, '净值曲线 Canvas 未渲染');
    assert.ok(/519 个交易日/.test(before.range), '曲线区间不正确：' + before.range);
    assert.ok(/策略净值/.test(before.legend), '默认图例缺少策略净值：' + before.legend);
    assert.ok(before.markers > 0, '没有买卖标记');
    assert.equal(before.markers, captured.run1Fills, '买卖标记数量与成交数不一致');
    assert.deepEqual(before.modes, ['normalized', 'equity', 'return'], '曲线模式按钮不正确');
    await page.click('#wbResults [data-bt-chart-mode="equity"]');
    await page.waitForTimeout(250);
    const equityMode = await page.evaluate(() => ({
      pressed: document.querySelector('#wbResults [data-bt-chart-mode="equity"]').getAttribute('aria-pressed'),
      legend: document.querySelector('#wbResults [data-bt-chart-legend]').textContent.replace(/\s+/g, ' ').trim(),
      normalizedPressed: document.querySelector('#wbResults [data-bt-chart-mode="normalized"]').getAttribute('aria-pressed'),
    }));
    assert.equal(equityMode.pressed, 'true', '权益模式未激活');
    assert.equal(equityMode.normalizedPressed, 'false', '切换模式后归一化按钮仍为按下');
    assert.ok(/账户权益（元）/.test(equityMode.legend), '权益模式图例不正确：' + equityMode.legend);
    await page.click('#wbResults [data-bt-chart-mode="return"]');
    await page.waitForTimeout(250);
    const returnMode = await page.evaluate(() => ({
      legend: document.querySelector('#wbResults [data-bt-chart-legend]').textContent.replace(/\s+/g, ' ').trim(),
      pressed: document.querySelector('#wbResults [data-bt-chart-mode="return"]').getAttribute('aria-pressed'),
    }));
    assert.equal(returnMode.pressed, 'true', '累计收益模式未激活');
    assert.ok(/累计收益/.test(returnMode.legend), '累计收益图例不正确：' + returnMode.legend);
    await page.click('#wbResults [data-bt-chart-mode="normalized"]');
    await page.waitForTimeout(200);
    return before.range;
  });

  await check('a: 净值曲线悬停提示（日期/权益/收益/回撤）', async () => {
    const box = await page.locator('#wbResults [data-bt-chart]').first().boundingBox();
    assert.ok(box && box.width > 200 && box.height > 100, '净值曲线尺寸异常');
    await page.mouse.move(box.x + box.width * 0.55, box.y + box.height * 0.45);
    await page.waitForFunction(() => {
      const tip = document.querySelector('#wbResults [data-bt-chart-tip]');
      return !!(tip && !tip.hidden && tip.textContent.trim().length > 0);
    }, null, { timeout: 5000 });
    const tip = await readSectionText(page, '#wbResults [data-bt-chart-tip]');
    assert.ok(/账户权益/.test(tip), '悬停提示缺少账户权益：' + tip.slice(0, 160));
    assert.ok(/累计收益/.test(tip), '悬停提示缺少累计收益：' + tip.slice(0, 160));
    assert.ok(/回撤/.test(tip), '悬停提示缺少回撤：' + tip.slice(0, 160));
    const crosshair = await page.evaluate(() => {
      const root = document.querySelector('#wbResults').__btBacktestResults;
      return root && root.state.chart.engine.hover ? '1' : '0';
    });
    assert.equal(crosshair, '1', '十字线未显示');
    await page.mouse.move(box.x + box.width * 0.55, box.y - 60);
    await page.waitForTimeout(200);
    const hidden = await page.evaluate(() => document.querySelector('#wbResults [data-bt-chart-tip]').hidden);
    assert.equal(hidden, true, '移出曲线后悬停提示未隐藏');
    return tip.slice(0, 100);
  });

  await check('a: 净值曲线缩放与重置', async () => {
    const chart = page.locator('#wbResults [data-bt-chart]').first();
    const box = await chart.boundingBox();
    const before = await readSectionText(page, '#wbResults [data-bt-chart-range]');
    await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.5);
    await page.mouse.wheel(0, -240);
    await page.waitForFunction(prev => {
      const node = document.querySelector('#wbResults [data-bt-chart-range]');
      return !!(node && node.textContent.trim() !== prev);
    }, before, { timeout: 5000 });
    const zoomed = await readSectionText(page, '#wbResults [data-bt-chart-range]');
    assert.notEqual(zoomed, before, '滚轮缩放未改变区间');
    const zoomedDays = Number((/(\d+) 个交易日/.exec(zoomed) || [])[1]);
    const beforeDays = Number((/(\d+) 个交易日/.exec(before) || [])[1]);
    assert.ok(zoomedDays > 0 && zoomedDays < beforeDays, '缩放后交易日数未减少：' + zoomed);
    await page.click('#wbResults [data-bt-chart-reset]');
    await page.waitForFunction(prev => {
      const node = document.querySelector('#wbResults [data-bt-chart-range]');
      return !!(node && node.textContent.trim() === prev);
    }, before, { timeout: 5000 });
    return before + ' → ' + zoomed;
  });

  await check('a: 买卖标记点击联动交易时间线与提示', async () => {
    const marker = page.locator('#wbResults [data-bt-marker]').first();
    await marker.scrollIntoViewIfNeeded();
    await marker.click({ force: true });
    await page.waitForFunction(() => {
      const readout = document.querySelector('#wbResults [data-bt-fills-readout]');
      return !!(readout && /已选成交/.test(readout.textContent));
    }, null, { timeout: 5000 });
    const state = await page.evaluate(() => ({
      readout: document.querySelector('#wbResults [data-bt-fills-readout]').textContent.replace(/\s+/g, ' ').trim(),
      selectedRows: document.querySelectorAll('#wbResults [data-bt-fill-row].selected').length,
      toast: (document.querySelector('#wbToast') || {}).textContent.trim(),
    }));
    assert.ok(/已选成交：\d{4}-\d{2}-\d{2}/.test(state.readout), '成交联动读数不正确：' + state.readout);
    assert.equal(state.selectedRows, 1, '点击标记后未选中对应成交行');
    assert.ok(/已在结果中定位成交/.test(state.toast), '点击标记后未给出定位提示：' + state.toast);
    return state.readout;
  });

  await check('a: 持仓日期切换与“最后一天”恢复', async () => {
    const probe = await page.evaluate(async jobId => {
      const payload = await (await fetch('/api/backtest/jobs/' + jobId + '/result')).json();
      const positions = payload.result.ledger.positions;
      const holding = positions.filter(item => item.shares > 0);
      const first = holding[0];
      const last = positions[positions.length - 1];
      const input = document.querySelector('#wbResults [data-bt-hold-date]');
      const before = {
        value: input.value,
        account: document.querySelector('#wbResults [data-bt-hold-account]').textContent.replace(/\s+/g, ' ').trim(),
        shares: (document.querySelector('#wbResults [data-bt-hold-positions] tbody tr') || {}).textContent,
      };
      input.value = first.date;
      input.dispatchEvent(new Event('change', { bubbles: true }));
      await new Promise(resolve => setTimeout(resolve, 300));
      const after = {
        value: input.value,
        account: document.querySelector('#wbResults [data-bt-hold-account]').textContent.replace(/\s+/g, ' ').trim(),
        shares: (document.querySelector('#wbResults [data-bt-hold-positions] tbody tr') || {}).textContent,
      };
      return { before, after, first: { date: first.date, shares: first.shares }, lastDate: last.date };
    }, captured.job1);
    assert.equal(probe.before.value, probe.lastDate, '默认持仓日不是最后交易日：' + probe.before.value);
    assert.equal(probe.after.value, probe.first.date, '持仓日期未切换');
    assert.ok(probe.after.account.includes('截至 ' + probe.first.date), '持仓账户条未更新：' + probe.after.account);
    assert.ok(probe.after.shares.includes(new Intl.NumberFormat('zh-CN').format(probe.first.shares)),
      '切换后持仓表数量与账本不一致：' + probe.after.shares);
    assert.notEqual(probe.after.shares, probe.before.shares, '切换日期后持仓表未变化');
    await page.click('#wbResults [data-bt-hold-latest]');
    await page.waitForTimeout(250);
    const restored = await page.inputValue('#wbResults [data-bt-hold-date]');
    assert.equal(restored, probe.lastDate, '“最后一天”未恢复到最后交易日');
    return probe.first.date + ' → ' + restored;
  });

  await check('a: 成交筛选、搜索与分页', async () => {
    const pager = await readSectionText(page, '#wbResults [data-bt-fills-region] .pager');
    assert.ok(/共 19 条 · 第 1\/2 页/.test(pager), '初始分页信息不正确：' + pager);
    assert.equal(await page.locator('#wbResults [data-bt-fill-row]').count(), 15, '第一页成交行数不正确');
    await page.selectOption('#wbResults [data-bt-fills-side]', 'buy');
    await page.waitForFunction(() => {
      const pagerNode = document.querySelector('#wbResults [data-bt-fills-region] .pager');
      return !!(pagerNode && /共 10 条/.test(pagerNode.textContent));
    }, null, { timeout: 5000 });
    const buy = await page.evaluate(() => ({
      rows: document.querySelectorAll('#wbResults [data-bt-fill-row]').length,
      sides: Array.from(document.querySelectorAll('#wbResults [data-bt-fill-row]')).map(row => row.children[3].textContent.trim()),
    }));
    assert.equal(buy.rows, 10, '买入筛选行数不正确');
    assert.ok(buy.sides.every(side => /买入/.test(side)), '买入筛选中出现非买入成交');
    await page.selectOption('#wbResults [data-bt-fills-side]', '');
    await page.waitForTimeout(250);
    await page.fill('#wbResults [data-bt-fills-search]', '上穿');
    await page.waitForTimeout(450);
    const searched = await page.evaluate(() => ({
      rows: document.querySelectorAll('#wbResults [data-bt-fill-row]').length,
      pager: (document.querySelector('#wbResults [data-bt-fills-region] .pager') || {}).textContent,
    }));
    assert.ok(searched.rows > 0 && searched.rows < 15, '成交搜索未生效：' + searched.rows);
    assert.ok(/共 10 条/.test(searched.pager || ''), '搜索结果分页不正确：' + searched.pager);
    await page.fill('#wbResults [data-bt-fills-search]', '');
    await page.waitForTimeout(450);
    await page.click('#wbResults [data-bt-fills-region] [data-bt-page-kind="fills"][data-bt-page="next"]');
    await page.waitForTimeout(300);
    const page2 = await page.evaluate(() => ({
      rows: document.querySelectorAll('#wbResults [data-bt-fill-row]').length,
      active: (document.querySelector('#wbResults [data-bt-fills-region] [aria-current="page"]') || {}).textContent,
      pager: (document.querySelector('#wbResults [data-bt-fills-region] .pager') || {}).textContent,
    }));
    assert.equal(page2.rows, 4, '第二页成交行数不正确：' + page2.rows);
    assert.equal((page2.active || '').trim(), '2', '分页当前页不是 2');
    assert.ok(/第 2\/2 页/.test(page2.pager || ''), '第二页分页信息不正确：' + page2.pager);
    return 'filter=10 search>' + searched.rows + ' page2=' + page2.rows;
  });

  await check('a: 成交 CSV 导出为服务端真实文件（含表头/行数）', async () => {
    const downloadPromise = pending(page.waitForEvent('download', { timeout: 15000 }));
    await page.click('#wbResults [data-bt-fills-csv]');
    const download = await downloadPromise;
    const file = await download.path();
    const name = download.suggestedFilename();
    assert.ok(/_fills\.csv$/.test(name), 'CSV 文件名不正确：' + name);
    const text = fs.readFileSync(file, 'utf8');
    const lines = text.split(/\r?\n/).filter(line => line.trim().length > 0);
    assert.ok(/^fillId,decisionDate,date,code,side/.test(lines[0]), 'CSV 表头不正确：' + lines[0].slice(0, 120));
    assert.equal(lines.length, captured.run1Fills + 1, 'CSV 行数与成交数不一致：' + lines.length);
    assert.ok(/MA5 上穿 MA20/.test(text), 'CSV 缺少真实触发原因');
    return name + ' rows=' + (lines.length - 1);
  });

  await check('a: 策略决策/技术日志切换与筛选', async () => {
    const counts = await page.evaluate(() => ({
      decisions: (document.querySelector('#wbResults [data-bt-log-count="decisions"]') || {}).textContent,
      technical: (document.querySelector('#wbResults [data-bt-log-count="technical"]') || {}).textContent,
      rows: document.querySelectorAll('#wbResults [data-bt-log-region] tbody tr').length,
      filter: !!document.querySelector('#wbResults [data-bt-log-search]'),
    }));
    assert.ok(Number(counts.decisions) > 0, '策略决策数量异常：' + counts.decisions);
    assert.ok(Number(counts.technical) > 0, '技术日志数量异常：' + counts.technical);
    assert.ok(counts.rows > 0 && counts.rows <= 20, '决策日志行数异常：' + counts.rows);
    assert.equal(counts.filter, true, '决策筛选控件缺失');
    await page.click('#wbResults [data-bt-log-tab="technical"]');
    await page.waitForFunction(() => {
      const tab = document.querySelector('#wbResults [data-bt-log-tab="technical"]');
      const region = document.querySelector('#wbResults [data-bt-log-region]');
      return !!(tab && tab.getAttribute('aria-selected') === 'true'
        && region && region.querySelector('tbody tr'));
    }, null, { timeout: 5000 });
    const technical = await page.evaluate(() => ({
      rows: document.querySelectorAll('#wbResults [data-bt-log-region] tbody tr').length,
      text: document.querySelector('#wbResults [data-bt-log-region]').textContent.replace(/\s+/g, ' ').trim(),
      filter: !!document.querySelector('#wbResults [data-bt-tech-search]'),
      tabActive: document.querySelector('#wbResults [data-bt-log-tab="technical"]').getAttribute('aria-selected'),
    }));
    assert.ok(technical.rows > 0, '技术日志行为空');
    assert.ok(/工作台任务已创建/.test(technical.text), '技术日志缺少真实生命周期记录');
    assert.equal(technical.filter, true, '技术日志筛选控件缺失');
    assert.equal(technical.tabActive, 'true', '技术日志页签未激活');
    await page.click('#wbResults [data-bt-log-tab="decisions"]');
    await page.waitForTimeout(250);
    return 'decisions=' + counts.decisions + ' technical=' + counts.technical;
  });

  await check('a: 四个锚点定位到对应分区', async () => {
    const results = {};
    for (const key of ['equity', 'holdings', 'fills', 'logs']) {
      await page.click('#wbResults [data-bt-anchor="' + key + '"]');
      await page.waitForTimeout(850);
      const state = await page.evaluate(sectionKey => {
        const section = document.querySelector('#wbResults [data-bt-section="' + sectionKey + '"]');
        const active = document.querySelector('#wbResults [data-bt-anchor].active');
        const rect = section.getBoundingClientRect();
        return {
          active: active ? active.getAttribute('data-bt-anchor') : null,
          visible: rect.top < window.innerHeight && rect.bottom > 0,
          top: Math.round(rect.top),
        };
      }, key);
      assert.equal(state.active, key, '锚点 ' + key + ' 未激活');
      assert.equal(state.visible, true, '锚点 ' + key + ' 对应分区不在视口：top=' + state.top);
      results[key] = state.top;
    }
    return JSON.stringify(results);
  });

  /* ---------- b: 改代码 → 保存新版本 → 确认 → 运行，结果必须不同 ---------- */
  const codeB = captured.baseCode
    .replace('"fast": 5', '"fast": 4')
    .replace('"slow": 20', '"slow": 12');
  assert.notEqual(codeB, captured.baseCode, '测试代码替换失败（模板已变化）');

  await check('b: 编辑代码出现未保存标识', async () => {
    await fillCode(page, codeB);
    const state = await page.evaluate(() => ({
      dirtyChipHidden: document.querySelector('#wbDirtyChip').hidden,
      dirtyChipText: document.querySelector('#wbDirtyChip').textContent.trim(),
      editorDirtyHidden: document.querySelector('#wbEditor .wbe-dirty').hidden,
      saveHasDirty: document.querySelector('#wbSave').classList.contains('has-dirty'),
      code: document.querySelector('#wbEditor .wbe-input').value,
    }));
    assert.equal(state.dirtyChipHidden, false, '未保存草稿 chip 未显示');
    assert.ok(/未保存草稿/.test(state.dirtyChipText), '未保存草稿文案不正确：' + state.dirtyChipText);
    assert.equal(state.editorDirtyHidden, false, '编辑器未保存标识未显示');
    assert.equal(state.saveHasDirty, true, '保存按钮未标记有未保存改动');
    assert.ok(/\"fast\": 4/.test(state.code) && /\"slow\": 12/.test(state.code), '草稿代码未写入');
    return 'dirty chip=' + state.dirtyChipText;
  });

  await check('b: 保存不可变新版本（版本号 +1）', async () => {
    const version = await saveVersion(page);
    captured.version2 = version;
    const state = await page.evaluate(() => ({
      chip: document.querySelector('#wbVersionChip').textContent.trim(),
      dirtyChipHidden: document.querySelector('#wbDirtyChip').hidden,
      toast: (document.querySelector('#wbToast') || {}).textContent.trim(),
    }));
    assert.equal(version.version, 2, '新版本号不是 2：' + version.version);
    assert.ok(/^v2$/.test(state.chip), '版本标识未更新：' + state.chip);
    assert.equal(state.dirtyChipHidden, true, '保存后未保存标识未清除');
    assert.ok(/已保存策略版本 v2/.test(state.toast), '保存提示不正确：' + state.toast);
    return 'version=' + version.version + ' sha=' + version.codeSha256.slice(0, 12);
  });

  await check('b: 确认对话框显示新版本/hash/实际参数', async () => {
    await page.evaluate(() => window.scrollTo(0, 0));
    const result = await clickRunAndConfirm(page);
    captured.job2 = result.jobId;
    captured.dialog2 = result.dialogText;
    assert.ok(new RegExp('代码版本\\s*v2').test(result.dialogText.replace(/\s+/g, ' ')), '确认对话框未显示 v2');
    assert.ok(result.dialogText.includes(captured.version2.codeSha256), '确认对话框未显示 v2 代码 hash');
    assert.ok(new RegExp(EXEC.start + ' ~ ' + EXEC.end).test(result.dialogText), '确认对话框未显示区间');
    assert.ok(/初始资金/.test(result.dialogText) && /费用\/滑点/.test(result.dialogText), '确认对话框缺少资金/费用参数');
    return 'job=' + result.jobId;
  });

  await check('b: 新运行 fills/收益与上一运行不同（代码真实影响结果）', async () => {
    await waitRunTerminal(page, captured.job2, 'succeeded');
    const result = (await jobResult(captured.job2)).result;
    captured.run2Metrics = result.metrics;
    captured.run2LedgerHash = result.ledgerHash;
    captured.run2Fills = result.ledger.fills.length;
    assert.notEqual(captured.run2Fills, captured.run1Fills,
      '改代码后成交数未变化：' + captured.run1Fills + ' vs ' + captured.run2Fills);
    assert.notEqual(captured.run2Metrics.totalReturn, captured.run1Metrics.totalReturn,
      '改代码后收益未变化：' + captured.run1Metrics.totalReturn);
    const fillsRegion = await readSectionText(page, '#wbResults [data-bt-fills-region]');
    assert.ok(fillsRegion.includes('共 ' + captured.run2Fills + ' 笔成交'),
      '页面未显示新运行的成交数：' + fillsRegion.slice(0, 120));
    const markers = await page.locator('#wbResults [data-bt-marker]').count();
    assert.equal(markers, captured.run2Fills, '曲线买卖标记数量与新运行不一致');
    const runHead = await readRunHead(page);
    assert.ok(/v2/.test(runHead), '运行头未显示策略版本 v2：' + runHead);
    return 'fills ' + captured.run1Fills + ' → ' + captured.run2Fills
      + ' · return ' + captured.run1Metrics.totalReturn + ' → ' + captured.run2Metrics.totalReturn;
  });

  await check('b: 切换历史同步四分区/实际参数/运行代码，且不覆盖旧结果', async () => {
    const run1Before = await jobResult(captured.job1);
    await selectJob(page, captured.job1, { terminal: 'succeeded' });
    const v1State = await page.evaluate(() => ({
      sections: Array.from(document.querySelectorAll('#wbResults [data-bt-section]')).map(n => n.getAttribute('data-bt-section')),
      fills: document.querySelector('#wbResults [data-bt-fills-region]').textContent.replace(/\s+/g, ' ').trim(),
      head: document.querySelector('#wbRunHead').textContent.replace(/\s+/g, ' ').trim(),
    }));
    assert.deepEqual(v1State.sections, ['equity', 'holdings', 'fills', 'logs'], '切换历史后四分区缺失');
    assert.ok(v1State.fills.includes('共 ' + captured.run1Fills + ' 笔成交'), '切换历史后成交未同步：' + v1State.fills.slice(0, 120));
    assert.ok(/v1/.test(v1State.head), '切换历史后运行头未显示 v1：' + v1State.head);
    await page.click('#wbRunActions [data-wb-source]');
    await waitDialog(page);
    const v1Code = await readSectionText(page, '.wb-modal .wb-code-preview');
    assert.ok(/\"fast\": 5/.test(v1Code) && /\"slow\": 20/.test(v1Code), 'v1 运行代码不正确：' + v1Code.slice(0, 120));
    await closeDialog(page);

    await selectJob(page, captured.job2, { terminal: 'succeeded' });
    const v2State = await page.evaluate(() => ({
      sections: Array.from(document.querySelectorAll('#wbResults [data-bt-section]')).map(n => n.getAttribute('data-bt-section')),
      fills: document.querySelector('#wbResults [data-bt-fills-region]').textContent.replace(/\s+/g, ' ').trim(),
      head: document.querySelector('#wbRunHead').textContent.replace(/\s+/g, ' ').trim(),
    }));
    assert.deepEqual(v2State.sections, ['equity', 'holdings', 'fills', 'logs'], '切换历史后四分区缺失');
    assert.ok(v2State.fills.includes('共 ' + captured.run2Fills + ' 笔成交'), '切换历史后成交未同步：' + v2State.fills.slice(0, 120));
    assert.ok(/v2/.test(v2State.head), '切换历史后运行头未显示 v2：' + v2State.head);
    await page.click('#wbRunActions [data-wb-source]');
    await waitDialog(page);
    const v2Code = await readSectionText(page, '.wb-modal .wb-code-preview');
    assert.ok(/\"fast\": 4/.test(v2Code) && /\"slow\": 12/.test(v2Code), 'v2 运行代码不正确：' + v2Code.slice(0, 120));
    await closeDialog(page);

    const run1After = await jobResult(captured.job1);
    assert.equal(run1After.result.ledgerHash, run1Before.result.ledgerHash, '历史结果被新运行覆盖');
    return 'v1 fills=' + captured.run1Fills + ' · v2 fills=' + captured.run2Fills;
  });
  await screenshot(page, '02-run2-results-desktop.png');

  /* ---------- c: 语法错误 / 缺少 on_bar 校验失败，不创建任务 ---------- */
  await check('c: 语法错误显示行列且点击运行不弹确认、不创建任务', async () => {
    const jobsBefore = jobCreateRequests.length;
    await fillCode(page, 'def on_bar(ctx)\n    pass\n');
    await page.click('#wbRun');
    await page.waitForFunction(() => {
      const state = document.querySelector('#wbValidateState');
      return !!(state && /校验失败/.test(state.textContent));
    }, null, { timeout: 15000 });
    const state = await page.evaluate(() => ({
      validateState: document.querySelector('#wbValidateState').textContent.trim(),
      errors: document.querySelector('#wbValidateErrors').textContent.replace(/\s+/g, ' ').trim(),
      dialog: !!document.querySelector('.wb-modal-backdrop'),
      toast: (document.querySelector('#wbToast') || {}).textContent.trim(),
    }));
    assert.ok(/校验失败（1 处）/.test(state.validateState), '校验状态不正确：' + state.validateState);
    assert.ok(/第 1 行/.test(state.errors), '未显示错误行号：' + state.errors);
    assert.ok(/:\d+/.test(state.errors) || /column|列/i.test(state.errors) || /第 1 行:/.test(state.errors),
      '未显示错误列号：' + state.errors);
    assert.equal(state.dialog, false, '语法错误时仍弹出运行确认框');
    assert.equal(jobCreateRequests.length, jobsBefore, '语法错误时仍创建了任务');
    assert.ok(/未通过校验/.test(state.toast), '缺少“未提交运行”提示：' + state.toast);
    return state.errors.slice(0, 120);
  });

  await check('c: 缺少 on_bar 校验失败且不创建任务', async () => {
    const jobsBefore = jobCreateRequests.length;
    await fillCode(page, 'X = 1\n');
    await page.click('#wbRun');
    await page.waitForFunction(() => {
      const errors = document.querySelector('#wbValidateErrors');
      return !!(errors && /必须定义 on_bar/.test(errors.textContent));
    }, null, { timeout: 15000 });
    const state = await page.evaluate(() => ({
      validateState: document.querySelector('#wbValidateState').textContent.trim(),
      errors: document.querySelector('#wbValidateErrors').textContent.replace(/\s+/g, ' ').trim(),
      dialog: !!document.querySelector('.wb-modal-backdrop'),
    }));
    assert.ok(/校验失败/.test(state.validateState), '校验状态不正确：' + state.validateState);
    assert.ok(/必须定义 on_bar\(ctx\) 函数/.test(state.errors), '缺少 on_bar 错误文案不完整：' + state.errors);
    assert.equal(state.dialog, false, '缺少 on_bar 时仍弹出运行确认框');
    assert.equal(jobCreateRequests.length, jobsBefore, '缺少 on_bar 时仍创建了任务');
    return state.errors.slice(0, 120);
  });

  await check('c: 修正代码后校验恢复通过', async () => {
    await fillCode(page, captured.baseCode);
    await page.click('#wbValidate');
    await page.waitForFunction(() => {
      const state = document.querySelector('#wbValidateState');
      return !!(state && /校验通过/.test(state.textContent));
    }, null, { timeout: 15000 });
    const state = await page.evaluate(() => ({
      validateState: document.querySelector('#wbValidateState').textContent.trim(),
      errors: document.querySelector('#wbValidateErrors').textContent.trim(),
    }));
    assert.ok(/校验通过/.test(state.validateState), '恢复后校验状态不正确：' + state.validateState);
    assert.equal(state.errors, '', '恢复后仍有错误信息：' + state.errors);
    return state.validateState;
  });

  /* ---------- d: 运行期错误 → failed，不发布成功指标、不覆盖旧结果 ---------- */
  await check('d: 运行期错误使任务 failed，页面不显示成功指标', async () => {
    await fillCode(page, 'def on_bar(ctx):\n    raise ValueError("fixture runtime boom")\n');
    const version = await saveVersion(page);
    captured.version3 = version;
    const result = await clickRunAndConfirm(page);
    captured.jobFailed = result.jobId;
    await waitRunTerminal(page, captured.jobFailed, 'failed');
    const state = await page.evaluate(() => ({
      bad: (document.querySelector('#wbResults .wb-availability.bad') || {}).textContent.replace(/\s+/g, ' ').trim(),
      results: !!document.querySelector('#wbResults [data-bt-results]'),
      head: document.querySelector('#wbRunHead').textContent.replace(/\s+/g, ' ').trim(),
      logDetails: document.querySelector('#wbResults .wb-log-details') ? document.querySelector('#wbResults .wb-log-details').textContent.replace(/\s+/g, ' ').trim() : '',
    }));
    assert.equal(state.results, false, '失败运行仍渲染了成功结果四分区');
    assert.ok(/本次运行没有生成结果/.test(state.bad), '失败提示缺失：' + state.bad);
    assert.ok(/ValueError/.test(state.bad), '失败提示缺少错误原因：' + state.bad);
    assert.ok(/失败/.test(state.head), '运行头未显示失败状态');
    const job = await jobState(captured.jobFailed);
    assert.equal(job.state, 'failed');
    assert.equal(job.error.code, 'STRATEGY_ERROR', '错误码不正确：' + JSON.stringify(job.error));
    assert.equal(job.error.line, 2, '错误行号不正确：' + JSON.stringify(job.error));
    assert.equal(job.availability.ledger, false, '失败任务不应发布账本');
    return job.error.code + ' line=' + job.error.line;
  });

  await check('d: 失败运行不覆盖上一成功结果（历史结果 hash 不变）', async () => {
    const run2 = await jobResult(captured.job2);
    assert.equal(run2.result.ledgerHash, captured.run2LedgerHash, '上一成功结果 hash 被失败运行改写');
    await selectJob(page, captured.job2, { terminal: 'succeeded' });
    const fills = await readSectionText(page, '#wbResults [data-bt-fills-region]');
    assert.ok(fills.includes('共 ' + captured.run2Fills + ' 笔成交'), '切回上一成功运行后结果缺失：' + fills.slice(0, 120));
    return 'hash=' + captured.run2LedgerHash.slice(0, 12);
  });
  await screenshot(page, '03-failed-run-desktop.png');

  /* ---------- e: 零成交策略 ---------- */
  await check('e: 零成交策略明确显示真实零成交（不是空表/假数据）', async () => {
    await fillCode(page, 'def on_bar(ctx):\n    pass\n');
    const version = await saveVersion(page);
    captured.version4 = version;
    const result = await clickRunAndConfirm(page);
    captured.jobZero = result.jobId;
    await waitRunTerminal(page, captured.jobZero, 'succeeded');
    const state = await page.evaluate(() => ({
      fills: document.querySelector('#wbResults [data-bt-fills-region]').textContent.replace(/\s+/g, ' ').trim(),
      rows: document.querySelectorAll('#wbResults [data-bt-fill-row]').length,
      symbol: (document.querySelector('#wbResults [data-bt-sym-region]') || {}).textContent.replace(/\s+/g, ' ').trim(),
    }));
    assert.equal(state.rows, 0, '零成交运行仍渲染了成交行');
    assert.ok(/共 0 笔成交/.test(state.fills), '未明确显示零成交：' + state.fills.slice(0, 160));
    assert.ok(/区间内无成交/.test(state.fills), '未说明真实零成交：' + state.fills.slice(0, 160));
    assert.ok(/真实成交数为 0/.test(state.fills), '未说明成交数为真实 0：' + state.fills.slice(0, 160));
    assert.ok(!/未记录逐笔成交/.test(state.fills), '真实零成交被误标为未记录：' + state.fills.slice(0, 120));
    const resultData = (await jobResult(captured.jobZero)).result;
    assert.deepEqual(resultData.ledger.fills, [], '账本成交不为空');
    assert.equal(resultData.ledger.availability.fills, true, '零成交账本应如实记录 fills=true');
    assert.equal(resultData.ledger.completedTrades.length, 0, '零成交却有往返交易');
    return 'fills=' + state.fills.slice(0, 90);
  });
  await screenshot(page, '04-zero-fill-desktop.png');

  /* ---------- f: 再次选中旧 fixed 任务，确认不伪造零成交 ---------- */
  await check('f: 有工作台运行后仍能选中旧任务并保持未记录语义', async () => {
    await selectJob(page, fixtureMeta.legacyJobId);
    await page.waitForFunction(() => {
      const head = document.querySelector('#wbRunHead');
      const banner = document.querySelector('#wbResults [data-bt-legacy-banner]');
      return !!(head && head.textContent.includes('bt_') && banner);
    }, null, { timeout: 30000 });
    const state = await page.evaluate(() => ({
      legacyBanner: !!document.querySelector('#wbResults [data-bt-legacy-banner]'),
      fills: document.querySelector('#wbResults [data-bt-fills-region]').textContent.replace(/\s+/g, ' ').trim(),
      rows: document.querySelectorAll('#wbResults [data-bt-fill-row]').length,
      notRecorded: Array.from(document.querySelectorAll('#wbResults [data-bt-not-recorded]')).map(n => n.getAttribute('data-bt-not-recorded')),
      chart: !!document.querySelector('#wbResults [data-bt-chart] canvas'),
      roundTrips: document.querySelector('#wbResults [data-bt-roundtrips]').textContent.replace(/\s+/g, ' ').trim(),
      rowsCount: document.querySelectorAll('#wbHistoryMenu [data-wb-job]').length,
    }));
    assert.equal(state.rowsCount, 1, '工作台运行后历史行数不正确：' + state.rowsCount);
    assert.equal(state.legacyBanner, true, '重新选中旧任务后缺少未记录横幅');
    assert.equal(state.rows, 0, '旧任务仍渲染逐笔成交行（伪造零成交）');
    assert.ok(state.notRecorded.includes('fills') && state.notRecorded.includes('positions'), '缺少未记录区块');
    assert.ok(!/共 0 笔成交/.test(state.fills), '旧任务被显示成零成交：' + state.fills.slice(0, 120));
    assert.equal(state.chart, true, '旧任务净值曲线缺失');
    assert.ok(/完成往返交易 9 笔/.test(state.roundTrips), '旧任务完成交易缺失');
    return 'rows=' + state.rowsCount + ' notRecorded=' + state.notRecorded.join(',');
  });

  /* ---------- i: 运行中取消 ---------- */
  await check('i: 运行中取消不发布成功结果（可选但已覆盖）', async () => {
    await page.evaluate(() => window.scrollTo(0, 0));
    await fillCode(page, 'def on_bar(ctx):\n    while True:\n        pass\n');
    const version = await saveVersion(page);
    captured.version5 = version;
    const result = await clickRunAndConfirm(page);
    captured.jobCancel = result.jobId;
    await page.waitForSelector('#wbRunActions [data-wb-cancel]', { timeout: 20000 });
    await page.click('#wbRunActions [data-wb-cancel]');
    await waitRunTerminal(page, captured.jobCancel, 'cancelled', 30000);
    const state = await page.evaluate(() => ({
      bad: (document.querySelector('#wbResults .wb-availability.bad') || {}).textContent.replace(/\s+/g, ' ').trim(),
      results: !!document.querySelector('#wbResults [data-bt-results]'),
      head: document.querySelector('#wbRunHead').textContent.replace(/\s+/g, ' ').trim(),
    }));
    assert.equal(state.results, false, '取消的运行仍渲染了成功结果');
    assert.ok(/本次运行已取消/.test(state.bad), '取消提示缺失：' + state.bad);
    assert.ok(/已取消/.test(state.head), '运行头未显示已取消');
    const job = await jobState(captured.jobCancel);
    assert.equal(job.state, 'cancelled');
    assert.equal(job.availability.ledger, false, '取消任务不应发布账本');
    return 'job=' + captured.jobCancel;
  });
  await screenshot(page, '05-cancelled-desktop.png');

  // 桌面流程结束后截图：切回最新成功运行（v2）便于人工核对
  await selectJob(page, captured.job2, { terminal: 'succeeded' });
  await page.evaluate(() => document.querySelector('#wbResults').scrollIntoView({ block: 'start' }));
  await page.waitForTimeout(300);
  await page.evaluate(() => { document.querySelector('#wbRunView').scrollTop = 0; window.scrollTo(0, 0); });
  await page.waitForTimeout(300);
  await check('i: 历史下拉紧凑，代码和净值图同时出现在桌面首屏', async () => {
    const layout = await page.evaluate(() => ({
      history: document.querySelector('.wb-history-bar').getBoundingClientRect().height,
      nativeSelect: document.querySelector('#wbHistoryTrigger').tagName,
      chart: document.querySelector('#wbResults [data-bt-chart]').getBoundingClientRect().toJSON(),
      editor: document.querySelector('#wbEditor').getBoundingClientRect().toJSON(),
      legend: document.querySelector('#wbResults [data-bt-chart-legend]').getBoundingClientRect().toJSON(),
      panel: document.querySelector('#wbRunView').getBoundingClientRect().toJSON(),
      viewport: innerHeight,
    }));
    assert.equal(layout.nativeSelect, 'BUTTON');
    assert.ok(layout.history <= 65, '历史仍占据大量空间：' + layout.history);
    assert.ok(layout.editor.height > 300, '代码区域太矮');
    assert.ok(layout.legend.bottom <= layout.panel.bottom, '净值图例被面板裁切：' + JSON.stringify(layout));
    assert.ok(layout.chart.bottom <= layout.viewport, '净值图没有完整出现在首屏：' + JSON.stringify(layout));
    return JSON.stringify(layout);
  });
  await screenshot(page, '06-run2-results-desktop.png');
  await check('j: 顶部回测先进入历史列表，点击记录再打开所选工作台', async () => {
    await page.click('#mainNav [data-module="backtest"]');
    await page.waitForSelector('#btJobsHost [data-bt-open]');
    assert.equal(await page.evaluate(() => location.hash), '#/backtest');
    assert.equal(await page.locator('#wbPage').count(), 0);
    assert.ok(!/undefined|NaN/.test(await page.locator('#btJobsHost').innerText()));
    assert.equal(await page.locator('a[href="#/backtest/compare"]').count(), 0, '仍有策略对比入口');
    assert.equal(await page.evaluate(() => typeof TA.pages.backtestCompare), 'undefined');
    await page.goto(base + '/#/backtest/compare?ids=bt_1,bt_2');
    await page.waitForFunction(() => location.hash === '#/backtest');
    await page.waitForSelector('#btJobsHost [data-bt-open]');
    assert.equal(await page.locator('.bt-compare-layout, .bt-sel-card').count(), 0, '旧链接仍显示合成对比');
    await screenshot(page, '12-backtest-history.png');
    await page.locator('[data-bt-open="' + captured.job2 + '"]').click();
    await page.waitForSelector('#wbResults [data-bt-chart] canvas');
    await waitRunTerminal(page, captured.job2, 'succeeded');
    assert.ok((await page.evaluate(() => location.hash)).includes(captured.job2));
    return 'history → ' + captured.job2;
  });
  await check('j: 默认两行参数，费用与策略参数可展开编辑，总览先于次级操作', async () => {
    const layout = await page.evaluate(() => ({
      height: document.querySelector('#wbExecParams').getBoundingClientRect().height,
      open: document.querySelector('#wbParamDetails').open,
      summary: document.querySelector('#wbRunHead').getBoundingClientRect().bottom,
      actions: document.querySelector('#wbRunActions').getBoundingClientRect().top,
      metrics: Array.from(document.querySelectorAll('.wb-hero-metric')).map(n => n.textContent),
    }));
    assert.ok(layout.height <= 62, '参数区不是紧凑两行：' + layout.height);
    assert.equal(layout.open, false);
    assert.ok(layout.metrics.some(text => text.includes('最终权益')));
    assert.ok(layout.summary <= layout.actions);
    await page.click('#wbParamDetails > summary');
    await page.fill('#wbExecCommission', '3');
    const param = page.locator('[data-wb-strategy-param]').first();
    if (await param.count()) assert.ok(await param.isVisible());
    await page.click('#wbParamDetails > summary');
    return JSON.stringify(layout);
  });
  await check('j: 净值图复用行情 Canvas，连续缩放/拖动/横滑不重建图表或取数', async () => {
    const chart = page.locator('#wbResults [data-bt-chart]');
    await chart.scrollIntoViewIfNeeded();
    await page.evaluate(() => {
      const host = document.querySelector('#wbResults [data-bt-chart]');
      const engine = document.querySelector('#wbResults').__btBacktestResults.state.chart.engine;
      window.navProbe = { canvas: host.querySelector('canvas'), engine, mutations: 0, views: [] };
      window.navProbe.observer = new MutationObserver(records => window.navProbe.mutations += records.length);
      window.navProbe.observer.observe(host, { childList: true, subtree: true });
      const sample = () => { window.navProbe.views.push(engine.view.count); if (window.navProbe.views.length < 35) requestAnimationFrame(sample); };
      requestAnimationFrame(sample);
    });
    const requests = [];
    const captureRequest = request => requests.push(request.url());
    page.on('request', captureRequest);
    const box = await chart.boundingBox();
    const total = Number(await chart.getAttribute('data-visible-count'));
    await page.mouse.move(box.x + box.width * .6, box.y + box.height * .5);
    await page.mouse.wheel(0, -240);
    await page.waitForTimeout(550);
    assert.ok(Number(await chart.getAttribute('data-visible-count')) < total);
    const before = await chart.getAttribute('data-visible-start');
    await page.mouse.move(box.x + box.width * .4, box.y + box.height * .45);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * .65, box.y + box.height * .45, { steps: 14 });
    await page.mouse.up();
    await page.waitForTimeout(100);
    assert.notEqual(await chart.getAttribute('data-visible-start'), before);
    const count = Number(await chart.getAttribute('data-visible-count'));
    await page.mouse.wheel(100, 0);
    await page.waitForTimeout(100);
    assert.ok(Math.abs(Number(await chart.getAttribute('data-visible-count')) - count) < .01);
    const evidence = await page.evaluate(() => {
      window.navProbe.observer.disconnect();
      return { sameCanvas: document.querySelector('#wbResults [data-bt-chart] canvas') === window.navProbe.canvas,
        marketEngine: window.navProbe.engine instanceof TA.StockChart, mutations: window.navProbe.mutations,
        intermediateViews: new Set(window.navProbe.views.map(n => n.toFixed(2))).size };
    });
    page.off('request', captureRequest);
    assert.equal(evidence.sameCanvas, true); assert.equal(evidence.marketEngine, true);
    assert.equal(evidence.mutations, 0); assert.ok(evidence.intermediateViews >= 5);
    assert.equal(requests.length, 0);
    await page.click('[data-bt-chart-reset]');
    await page.waitForTimeout(300);
    return JSON.stringify(evidence);
  });
  await check('j: 净值图可全屏展开与恢复', async () => {
    const chart = page.locator('#wbResults [data-bt-chart]');
    const initial = await chart.boundingBox();
    await page.click('[data-bt-chart-expand]');
    await page.waitForFunction(() => !!document.fullscreenElement);
    await page.waitForTimeout(300);
    const expanded = await chart.boundingBox();
    assert.ok(expanded.width > initial.width && expanded.height > initial.height);
    await screenshot(page, '13-nav-fullscreen.png');
    await page.click('[data-bt-chart-expand]');
    await page.waitForFunction(() => !document.fullscreenElement);
    return 'expanded=' + expanded.width + '×' + expanded.height;
  });
  await check('i: 标的复盘使用冻结K线，买卖点日期对齐、缩放与成交表联动', async () => {
    await page.click('#wbResults [data-bt-trade-chart]');
    await page.waitForSelector('.bt-trade-dialog [data-trade-candle]');
    const state = await page.evaluate(() => {
      const dialog = document.querySelector('.bt-trade-dialog');
      const markers = Array.from(dialog.querySelectorAll('[data-trade-marker]'));
      return {
        candles: dialog.querySelectorAll('[data-trade-candle]').length,
        markers: markers.length,
        aligned: markers.every(marker => {
          const date = marker.getAttribute('data-trade-date');
          const line = dialog.querySelector('[data-trade-candle="' + date + '"] line');
          return line && Math.abs(Number(line.getAttribute('x1')) - Number(marker.getAttribute('data-trade-x'))) < .01;
        }),
        rows: dialog.querySelectorAll('[data-trade-row]').length,
      };
    });
    assert.equal(state.candles, 519);
    assert.equal(state.markers, captured.run2Fills);
    assert.equal(state.aligned, true, '买卖点没有对齐真实交易日K线');
    assert.equal(state.rows, captured.run2Fills);
    await screenshot(page, '11-symbol-trades-desktop.png');
    await page.locator('.bt-trade-dialog [data-trade-marker]').first().click();
    assert.equal(await page.locator('.bt-trade-dialog [data-trade-row].selected').count(), 1);
    await page.click('.bt-trade-dialog [data-trade-zoom="in"]');
    await page.waitForFunction(count => document.querySelectorAll('.bt-trade-dialog [data-trade-candle]').length < count, state.candles);
    await page.click('.bt-trade-dialog [data-trade-reset]');
    await page.waitForFunction(count => document.querySelectorAll('.bt-trade-dialog [data-trade-candle]').length === count, state.candles);
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('.bt-trade-dialog').count(), 0);
    return JSON.stringify(state);
  });

  await check('k: 策略和回测自定义选择器支持键盘、搜索、点外关闭与焦点恢复', async () => {
    await page.locator('#wbHistoryTrigger').focus();
    await page.keyboard.press('ArrowDown');
    assert.equal(await page.locator('#wbHistoryTrigger').getAttribute('aria-expanded'), 'true');
    assert.equal(await page.locator('#wbHistoryMenu [role=option][aria-selected=true]').count(), 1);
    await page.locator('#wbHistoryMenu input').fill('no-such-date');
    assert.equal(await page.locator('#wbHistoryMenu [role=option]').count(), 0);
    assert.ok(await page.locator('#wbHistoryMenu .wb-picker-empty').isVisible());
    await page.locator('#wbHistoryMenu input').fill('');
    await page.keyboard.press('ArrowDown');
    const active = await page.locator('#wbHistoryMenu input').getAttribute('aria-activedescendant');
    const next = await page.locator('#' + active).getAttribute('data-wb-job');
    await page.keyboard.press('Enter');
    await page.waitForFunction(id => document.querySelector('#wbRunHead')?.textContent.includes(id), next);
    assert.equal(await page.locator('#wbHistoryTrigger').getAttribute('aria-expanded'), 'false');
    assert.equal(await page.evaluate(() => document.activeElement.id), 'wbHistoryTrigger');
    await page.click('#wbStrategyTrigger');
    assert.ok(await page.locator('#wbStrategyMenu').isVisible());
    await page.keyboard.press('Escape');
    assert.equal(await page.evaluate(() => document.activeElement.id), 'wbStrategyTrigger');
    await page.click('#wbHistoryTrigger');
    await page.locator('.wb-overview-title').click();
    assert.equal(await page.locator('#wbHistoryTrigger').getAttribute('aria-expanded'), 'false');
    await selectJob(page, captured.job2, { terminal: 'succeeded' });
    await page.click('#wbHistoryTrigger'); await screenshot(page, '14-designed-run-picker.png'); await page.keyboard.press('Escape');
    return 'keyboard/search/outside/Escape/focus passed';
  });
  await check('k: 同名策略按ID隔离回测，空策略清空旧结果，深链自动绑定策略', async () => {
    const original = (await jobContext(captured.job2)).strategy;
    const response = await requestContext.post(base + '/api/backtest/strategies', { data: {
      name: original.name, code: 'STRATEGY_PARAMS = {"other": 1}\n\ndef on_bar(ctx):\n    return\n', description: 'scope-isolation fixture'
    }});
    assert.equal(response.status(), 201);
    const other = (await response.json()).strategy;
    // External fixture setup creates a strategy; refresh the document so its list is fetched again.
    await gotoWorkbench(page, captured.job2);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.locator('#wbStrategyMenu [data-wb-strategy="' + other.strategyId + '"]').waitFor({ state: 'attached' });
    await waitRunTerminal(page, captured.job2, 'succeeded');
    const before = await page.locator('#wbHistoryMenu [data-wb-job]').evaluateAll(nodes => nodes.map(n => n.getAttribute('data-wb-job')));
    assert.ok(!before.includes(fixtureMeta.legacyJobId), '本策略菜单混入无关联旧任务');
    assert.equal((await page.locator('#wbHistoryMenu [data-wb-job="' + captured.jobFailed + '"] .wb-picker-return').textContent()).trim(), '—', '失败任务不能显示虚假零收益');
    assert.equal((await page.locator('#wbHistoryMenu [data-wb-job="' + captured.jobCancel + '"] .wb-picker-return').textContent()).trim(), '—', '取消任务不能显示虚假零收益');
    await page.click('#wbStrategyTrigger');
    await page.locator('#wbStrategyMenu [data-wb-strategy="' + other.strategyId + '"]').click();
    await page.waitForFunction(() => document.querySelector('#wbRunEmpty') && !document.querySelector('#wbRunEmpty').hidden);
    assert.equal(await page.locator('#wbHistoryMenu [data-wb-job]').count(), 0);
    assert.equal(await page.locator('#wbHistoryTrigger').isDisabled(), true);
    assert.equal(await page.locator('#wbResults [data-bt-results]').count(), 0, '空策略残留其他策略结果');
    assert.ok((await page.locator('#wbEditor .wbe-input').inputValue()).includes('"other"'));
    const created = await clickRunAndConfirm(page);
    captured.otherStrategyJob = created.jobId;
    await waitRunTerminal(page, created.jobId, 'succeeded');
    assert.deepEqual(await page.locator('#wbHistoryMenu [data-wb-job]').evaluateAll(nodes => nodes.map(n => n.getAttribute('data-wb-job'))), [created.jobId]);
    await gotoWorkbench(page, captured.job2);
    assert.equal(await page.locator('#wbStrategyMenu [data-wb-strategy].selected').getAttribute('data-wb-strategy'), original.strategyId);
    const scoped = await page.locator('#wbHistoryMenu [data-wb-job]').evaluateAll(nodes => nodes.map(n => n.getAttribute('data-wb-job')));
    assert.ok(!scoped.includes(created.jobId) && !scoped.includes(fixtureMeta.legacyJobId));
    for (const id of scoped) assert.equal((await jobContext(id)).strategy.strategyId, original.strategyId);
    return 'same-name strategy IDs isolated; jobs=' + scoped.length;
  });
  await context.close();
  return captured;
}

/* =============================== 助手抽屉/深链 =============================== */
async function runAssistant(context, captured) {
  const page = await context.newPage();
  track(page, 'agent');
  const result = (await jobResult(captured.job2)).result;
  const metrics = result.metrics;
  const draft = {
    draftId: 'sd_' + 'a'.repeat(12),
    status: 'confirmed',
    version: 3,
    rule: { name: '均线交叉', scope: '单只 A 股、日线、均线交叉（ma_cross_v1）' },
    params: {
      code: result.params.code, start: result.params.start, end: result.params.end,
      fast: 4, slow: 12, capital: result.params.capital,
    },
    benchmark: null,
    confirmation: { confirmationId: 'cf_' + 'b'.repeat(12) },
    jobId: captured.job2,
    job: {
      jobId: captured.job2, state: 'succeeded', code: result.params.code,
      range: { start: result.params.start, end: result.params.end },
      summary: {
        totalReturn: metrics.totalReturn, maxDrawdown: metrics.maxDrawdown,
        benchmarkReturn: metrics.benchmarkReturn, tradeCount: metrics.tradeCount,
        winRate: metrics.winRate, finalEquity: metrics.finalEquity,
      },
    },
  };

  await page.goto(base + '/#/agent', { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#agStage', { timeout: 30000 });
  await page.waitForTimeout(1800);

  await check('g: 助手结果卡存在 data-wb-open 与工作台深链', async () => {
    const state = await page.evaluate(draftObject => {
      const host = document.createElement('div');
      host.id = 'injectedResultCard';
      host.innerHTML = window.TA.strategyDraft.cardHtml(draftObject, 0);
      document.querySelector('#agFeed').appendChild(host);
      const open = host.querySelector('[data-wb-open]');
      const link = host.querySelector('a[href*="#/backtest/workbench?job="]');
      return {
        wbOpen: open ? open.getAttribute('data-wb-open') : null,
        link: link ? link.getAttribute('href') : null,
        text: host.textContent.replace(/\s+/g, ' ').trim().slice(0, 200),
      };
    }, draft);
    assert.equal(state.wbOpen, captured.job2, '[data-wb-open] 未指向本次运行：' + state.wbOpen);
    assert.equal(state.link, '#/backtest/workbench?job=' + captured.job2, '助手卡缺少工作台深链：' + state.link);
    return state.text;
  });

  await check('g: 点击结果卡打开 .wb-drawer，四分区/DOM 合约齐全，关闭干净', async () => {
    await page.click('#injectedResultCard [data-wb-open]');
    await page.waitForSelector('.wb-drawer', { timeout: 15000 });
    await page.waitForFunction(() => {
      const drawer = document.querySelector('.wb-drawer');
      return !!(drawer && drawer.querySelector('[data-bt-results]'));
    }, null, { timeout: 30000 });
    const state = await page.evaluate(() => {
      const drawer = document.querySelector('.wb-drawer');
      return {
        role: drawer.getAttribute('role'),
        sections: Array.from(drawer.querySelectorAll('[data-bt-section]')).map(n => n.getAttribute('data-bt-section')),
        anchors: Array.from(drawer.querySelectorAll('[data-bt-anchor]')).map(n => n.getAttribute('data-bt-anchor')),
        markers: drawer.querySelectorAll('[data-bt-marker]').length,
        expand: (drawer.querySelector('[data-wb-expand]') || {}).getAttribute
          ? drawer.querySelector('[data-wb-expand]').getAttribute('href') : null,
        tabs: Array.from(drawer.querySelectorAll('[data-wb-panel-tab]')).map(n => n.getAttribute('data-wb-panel-tab')),
        backdrop: !!document.querySelector('.wb-drawer-backdrop'),
      };
    });
    assert.equal(state.role, 'dialog', '抽屉不是 dialog');
    assert.deepEqual(state.sections, ['equity', 'holdings', 'fills', 'logs'], '抽屉四分区不完整');
    assert.deepEqual(state.anchors, ['equity', 'holdings', 'fills', 'logs'], '抽屉锚点不完整');
    assert.ok(state.markers > 0, '抽屉曲线没有买卖标记');
    assert.equal(state.expand, '#/backtest/workbench?job=' + captured.job2, '抽屉展开链接不正确');
    await page.click('.wb-drawer [data-wb-panel-tab="code"]');
    await page.waitForTimeout(400);
    const codeText = await readSectionText(page, '.wb-drawer [data-wb-panel-view="code"]');
    assert.ok(/本次运行代码与参数/.test(codeText), '抽屉代码页缺少本次运行代码标题');
    assert.ok(/\"fast\": 4/.test(codeText) && /\"slow\": 12/.test(codeText), '抽屉代码页未展示本次运行冻结代码');
    await page.click('.wb-drawer [data-wb-panel-close]');
    await page.waitForTimeout(300);
    const closed = await page.evaluate(() => ({
      backdrop: !!document.querySelector('.wb-drawer-backdrop'),
      drawer: !!document.querySelector('.wb-drawer'),
    }));
    assert.equal(closed.backdrop, false, '关闭后仍残留 .wb-drawer-backdrop');
    assert.equal(closed.drawer, false, '关闭后仍残留 .wb-drawer');
    return 'drawer sections=' + state.sections.join(',');
  });

  await check('g: /#/backtest/workbench?job=... 深链选中对应运行', async () => {
    await page.goto(base + '/' + WORKBENCH_HASH + '?job=' + captured.job2, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#wbPage', { timeout: 30000 });
    await page.waitForFunction(id => {
      const row = document.querySelector('#wbHistoryMenu [data-wb-job="' + id + '"]');
      const head = document.querySelector('#wbRunHead');
      return !!(row && row.classList.contains('selected')
        && head && head.textContent.includes(id)
        && document.querySelector('#wbResults [data-bt-results]'));
    }, captured.job2, { timeout: 30000 });
    const state = await page.evaluate(id => ({
      selected: document.querySelector('#wbHistoryMenu [data-wb-job="' + id + '"]').classList.contains('selected'),
      head: document.querySelector('#wbRunHead').textContent.replace(/\s+/g, ' ').trim(),
      sections: Array.from(document.querySelectorAll('#wbResults [data-bt-section]')).length,
      fills: document.querySelector('#wbResults [data-bt-fills-region]').textContent.replace(/\s+/g, ' ').trim(),
    }), captured.job2);
    assert.equal(state.selected, true, '深链未选中对应历史行');
    assert.ok(state.head.includes(captured.job2), '深链运行头未显示对应任务：' + state.head);
    assert.equal(state.sections, 4, '深链四分区不完整');
    assert.ok(state.fills.includes('共 ' + captured.run2Fills + ' 笔成交'), '深链结果不是目标运行：' + state.fills.slice(0, 120));
    return 'job=' + captured.job2;
  });
  await screenshot(page, '07-deeplink-desktop.png');
  await context.close();
}

/* =============================== 390px 窄屏 =============================== */
async function runMobile(context, captured) {
  const page = await context.newPage();
  track(page, 'mobile');
  await gotoWorkbench(page, captured.job2);

  await check('h: 390px 代码/结果页签切换、无横向溢出', async () => {
    const state = await page.evaluate(() => {
      const visible = selector => {
        const node = document.querySelector(selector);
        if (!node) return null;
        const rect = node.getBoundingClientRect();
        const style = getComputedStyle(node);
        return style.display !== 'none' && style.visibility !== 'hidden' && rect.width > 0 && rect.height > 0;
      };
      return {
        innerWidth, docScrollWidth: document.documentElement.scrollWidth,
        bodyScrollWidth: document.body.scrollWidth,
        tabsVisible: visible('#wbMobileTabs'),
        splitClass: document.querySelector('#wbSplit').className,
        leftVisible: visible('#wbSplit .wb-left'),
        rightVisible: visible('#wbSplit .wb-right'),
        tabs: Array.from(document.querySelectorAll('#wbMobileTabs [data-wb-mobile]')).map(n => n.getAttribute('data-wb-mobile')),
      };
    });
    assert.equal(state.tabsVisible, true, '390px 未显示代码/结果页签');
    assert.deepEqual(state.tabs, ['code', 'result'], '页签标签不正确');
    assert.ok(/wb-mobile-code/.test(state.splitClass), '默认不是代码页签');
    assert.equal(state.leftVisible, true, '代码页签下左侧不可见');
    assert.equal(state.rightVisible, false, '代码页签下右侧仍可见');
    assert.ok(state.docScrollWidth <= state.innerWidth + 1, '页面横向溢出：docScrollWidth=' + state.docScrollWidth + ' > innerWidth=' + state.innerWidth);
    assert.ok(state.bodyScrollWidth <= state.innerWidth + 1, 'body 横向溢出：' + state.bodyScrollWidth);
    await page.click('#wbMobileTabs [data-wb-mobile="result"]');
    await page.waitForTimeout(300);
    const resultTab = await page.evaluate(() => {
      const visible = selector => {
        const node = document.querySelector(selector);
        if (!node) return null;
        const rect = node.getBoundingClientRect();
        const style = getComputedStyle(node);
        return style.display !== 'none' && style.visibility !== 'hidden' && rect.width > 0 && rect.height > 0;
      };
      return {
        splitClass: document.querySelector('#wbSplit').className,
        leftVisible: visible('#wbSplit .wb-left'),
        rightVisible: visible('#wbSplit .wb-right'),
      };
    });
    assert.ok(/wb-mobile-result/.test(resultTab.splitClass), '切换到结果页签失败');
    assert.equal(resultTab.leftVisible, false, '结果页签下左侧仍可见');
    assert.equal(resultTab.rightVisible, true, '结果页签下右侧不可见');
    await page.click('#wbMobileTabs [data-wb-mobile="code"]');
    await page.waitForTimeout(250);
    return 'docWidth=' + state.docScrollWidth + ' innerWidth=' + state.innerWidth;
  });
  await screenshot(page, '08-mobile-code.png');

  await check('h: 390px 可编辑/保存/确认/查看真实结果', async () => {
    const code = captured.baseCode
      .replace('"fast": 5', '"fast": 3')
      .replace('"slow": 20', '"slow": 20');
    await fillCode(page, code);
    const version = await saveVersion(page);
    captured.versionMobile = version;
    const created = await clickRunAndConfirm(page);
    captured.jobMobile = created.jobId;
    await waitRunTerminal(page, captured.jobMobile, 'succeeded');
    const state = await page.evaluate(() => ({
      sections: Array.from(document.querySelectorAll('#wbResults [data-bt-section]')).length,
      fills: document.querySelector('#wbResults [data-bt-fills-region]').textContent.replace(/\s+/g, ' ').trim(),
      dialogGone: !document.querySelector('.wb-modal-backdrop'),
      docScrollWidth: document.documentElement.scrollWidth,
      innerWidth,
    }));
    assert.equal(state.sections, 4, '窄屏运行结果四分区缺失');
    assert.ok(/共 \d+ 笔成交/.test(state.fills), '窄屏运行结果成交区为空：' + state.fills.slice(0, 120));
    assert.equal(state.dialogGone, true, '确认对话框未关闭');
    assert.ok(state.docScrollWidth <= state.innerWidth + 1, '窄屏结果页横向溢出：' + state.docScrollWidth);
    await page.click('#wbMobileTabs [data-wb-mobile="result"]');
    await page.waitForTimeout(300);
    await screenshot(page, '09-mobile-results.png');
    return 'version=' + version.version + ' fills=' + state.fills.slice(0, 60);
  });

  await check('h: 390px 深色主题可用且无报错', async () => {
    await page.click('#themeToggle');
    await page.waitForTimeout(400);
    const state = await page.evaluate(() => ({
      theme: document.documentElement.getAttribute('data-theme'),
      bg: getComputedStyle(document.body).backgroundColor,
      overflow: document.documentElement.scrollWidth,
      innerWidth,
    }));
    assert.equal(state.theme, 'dark', '深色主题未生效');
    assert.ok(state.overflow <= state.innerWidth + 1, '深色窄屏横向溢出：' + state.overflow);
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(250);
    await screenshot(page, '10-mobile-dark.png');
    await page.click('#themeToggle');
    await page.waitForTimeout(250);
    const back = await page.evaluate(() => document.documentElement.getAttribute('data-theme'));
    assert.equal(back, 'light', '主题未恢复浅色');
    return 'theme=dark→light bg=' + state.bg;
  });

  await context.close();
}

/* ================================== 主入口 ================================== */
(async () => {
  try {
    startFixture();
    base = await fixtureReady();
    browser = await chromium.launch({ headless: true, ...LAUNCH });
    const apiContext = await browser.newContext();
    requestContext = apiContext.request;

    await check('夹具: 真实 backend.server 就绪（隔离端口/临时 cache/离线数据）', async () => {
      const health = await apiGetJson('/api/health');
      assert.equal(health.ok, true, '/api/health 未就绪');
      assert.equal(health.service, 'tradingassistant-web', '不是真实 backend.server');
      const status = await apiGetJson('/api/backtest/workbench/status');
      assert.equal(status.available, true, '工作台能力未就绪');
      assert.equal(status.execution.mode, 'subprocess', '执行边界不是子进程');
      assert.equal(status.execution.launchedOutsideWebProcess, true, '工作台执行不在 Web 进程外');
      assert.ok(fixtureMeta.port > 0 && fixtureMeta.port !== 8765 && fixtureMeta.port !== 8766 && fixtureMeta.port !== 64518,
        '夹具端口与用户服务冲突：' + fixtureMeta.port);
      assert.ok(fs.existsSync(fixtureDir), '临时 cache 目录不存在');
      const legacy = await jobState(fixtureMeta.legacyJobId);
      assert.equal(legacy.kind, 'fixed', '预置旧任务不是 kind=fixed');
      assert.equal(legacy.state, 'succeeded', '预置旧任务未成功');
      assert.equal(legacy.availability.ledger, false, '预置旧任务不应有账本');
      jobIds.legacy = fixtureMeta.legacyJobId;
      return 'port=' + fixtureMeta.port + ' legacy=' + fixtureMeta.legacyJobId;
    });

    const desktopContext = await newContext({ viewport: { width: 1440, height: 900 } });
    let captured;
    try {
      captured = await runDesktop(desktopContext);
    } finally {
      await desktopContext.close().catch(() => {});
    }
    jobIds.desktop = {
      job1: captured.job1, job2: captured.job2, jobFailed: captured.jobFailed,
      jobZero: captured.jobZero, jobCancel: captured.jobCancel,
    };

    const agentContext = await newContext({ viewport: { width: 1440, height: 900 } });
    try {
      await runAssistant(agentContext, captured);
    } finally {
      await agentContext.close().catch(() => {});
    }

    const mobileContext = await newContext({ viewport: { width: 390, height: 844 } });
    try {
      await runMobile(mobileContext, captured);
    } finally {
      await mobileContext.close().catch(() => {});
    }

    await check('全局: 零外部网络请求（page.route 只放行夹具同源）', async () => {
      assert.deepEqual(externalRequests, [], '出现外部请求：' + JSON.stringify(externalRequests.slice(0, 5)));
      return 'external requests = 0';
    });
    await check('全局: 零 pageerror / console error', async () => {
      assert.deepEqual(pageErrors, [], '出现 pageerror：' + JSON.stringify(pageErrors.slice(0, 5)));
      assert.deepEqual(consoleErrors, [], '出现 console error：' + JSON.stringify(consoleErrors.slice(0, 5)));
      return 'pageerror = 0 · console error = 0';
    });
    await check('全局: 夹具日志无未处理异常', async () => {
      fixtureLog.end();
      const log = fs.readFileSync(fixtureLogPath, 'utf8');
      assert.ok(!/Traceback \(most recent call last\)/.test(log), '夹具/子进程日志出现 Traceback');
      assert.ok(!/ERROR/.test(log), '夹具日志出现 ERROR');
      return 'fixture.log bytes=' + log.length;
    });
    await check('全局: 证据快照与报告写入 .cache/backtest-workbench-browser', async () => {
      assert.ok(fs.existsSync(SHOTS), '截图目录不存在');
      assert.ok(screenshots.length >= 8, '截图数量不足：' + screenshots.length);
      return 'screenshots=' + screenshots.length;
    });
  } catch (error) {
    checks.push({ name: 'harness 执行', pass: false, error: String(error && error.message || error) });
    console.error(error);
  } finally {
    const passed = checks.filter(item => item.pass).length;
    const failed = checks.length - passed;
    const report = {
      startedAt, finishedAt: new Date().toISOString(), base, playwrightPath,
      fixture: fixtureMeta, jobIds, execParams: EXEC,
      totals: { checks: checks.length, passed, failed },
      checks, consoleErrors, pageErrors, externalRequests, screenshots,
      jobCreateRequests: jobCreateRequests.length,
      subprocessEvidence: jobIds.desktop ? {
        job: jobIds.desktop.job1,
        artifacts: ['workbench/source.py', 'workbench/run.json', 'workbench/ledger.json',
          'workbench/runner.out', 'workbench/runner.err'],
        note: '工作台任务由 backend/runtime/execution.py 启动 program_runner.py 子进程执行',
      } : null,
    };
    fs.writeFileSync(path.join(RUN, 'report.json'), JSON.stringify(report, null, 2));
    fs.writeFileSync(path.join(RUN, 'failures.json'), JSON.stringify(checks.filter(item => !item.pass), null, 2));
    if (browser) await browser.close().catch(() => {});
    await stopFixture();
    try { fixtureLog.end(); } catch (error) { /* ignore */ }
    // 清理夹具自己的临时 cache（证据目录保留；不触碰用户 .cache 与其他服务）
    try { fs.rmSync(fixtureDir, { recursive: true, force: true }); } catch (error) { /* ignore */ }
    console.log(JSON.stringify({
      run: path.relative(ROOT, RUN), checks: checks.length, passed, failed,
      failures: checks.filter(item => !item.pass).map(item => ({ name: item.name, error: item.error })),
      screenshots, playwrightPath, fixture: fixtureMeta, jobIds,
      subprocess: 'real backend/runtime/execution.py + backend/backtest/program_runner.py child process',
      externalRequests: externalRequests.length,
      consoleErrors: consoleErrors.length, pageErrors: pageErrors.length,
    }, null, 2));
    if (failed) process.exitCode = 1;
  }
})();
