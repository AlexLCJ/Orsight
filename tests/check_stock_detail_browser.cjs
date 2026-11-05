/*
 * 个股详情行情工作台 · 独立浏览器验收（Playwright）
 *
 * 运行（本机已装 chromium-1248；模块指向 playwright-core）：
 *   TA_PLAYWRIGHT_MODULE=/Users/changjunli/.workbuddy/binaries/node/workspace/node_modules/playwright-core \
 *   node tests/check_stock_detail_browser.cjs
 *
 * 可选：
 *   --dashboard-only   只跑行情看板回归对比（改造前后几何基线）
 *   --skip-perf        跳过性能观察（rAF/网络/childList 记录）
 *   TA_TEST_PYTHON=... 指定 python；TA_CHROMIUM=... 指定本机 Chrome 可执行文件
 *
 * 隐私/离线：夹具进程完全离线，page.route 阻断所有非本地请求；不访问外网，
 * 不触碰用户正在运行的服务（fixture 使用随机隔离端口），不清理用户缓存/会话。
 * 证据写入 .cache/stock-detail-browser/（git 忽略）。
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const readline = require('node:readline');

const PLAYWRIGHT = process.env.TA_PLAYWRIGHT_MODULE || 'playwright';
let chromium;
try {
  ({ chromium } = require(PLAYWRIGHT));
} catch (error) {
  console.error('Playwright 模块不可用：' + PLAYWRIGHT);
  console.error('请设置 TA_PLAYWRIGHT_MODULE 指向已安装的 playwright-core（这是可选本地浏览器验收，不是默认测试）。');
  process.exit(2);
}
const LAUNCH = process.env.TA_CHROMIUM ? { executablePath: process.env.TA_CHROMIUM } : {};

const ROOT = path.resolve(__dirname, '..');
const EVIDENCE = path.join(ROOT, '.cache', 'stock-detail-browser');
const BASELINE = path.join(EVIDENCE, 'baseline');
const STAMP = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
const RUN = path.join(EVIDENCE, 'run-' + STAMP);
const SHOTS = path.join(RUN, 'screenshots');
fs.mkdirSync(SHOTS, { recursive: true });
const fixtureDir = fs.mkdtempSync(path.join(EVIDENCE, 'fixture-'));
const fixtureLog = fs.createWriteStream(path.join(RUN, 'fixture.log'));

const STOCK = { code: '600519', name: '贵州茅台' };
const BASELINE_SELECTORS = ['#main', '.live-index-grid', '.live-overview-grid', '.live-lists-grid',
  '.live-universe-panel', '#liveUniverse', '#liveUniverse table'];
const PERIODS = ['trend', 'm1', 'm5', 'm15', 'm30', 'm60', 'day', 'week', 'month'];
const dashboardOnly = process.argv.includes('--dashboard-only');
const skipPerf = process.argv.includes('--skip-perf');

process.on('exit', () => { try { fixtureLog.end(); } catch {} });

const checks = [];
const screenshots = [];
const consoleErrors = [];
const pageErrors = [];
const externalRequests = [];
const layoutRecords = {};
let performanceReport = null;
let suppressExpectedNetworkErrors = false;

const fixture = spawn(process.env.TA_TEST_PYTHON || 'python', ['-m', 'tests.market_browser_fixture'], {
  cwd: ROOT, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...process.env, PYTHONUTF8: '1', TA_BROWSER_FIXTURE_DIR: fixtureDir },
});
fixture.stderr.on('data', chunk => fixtureLog.write(chunk));
let base = null;
let browser = null;
let apiContext = null;
let requestContext = null;

/* ------------------------------- 进程与上下文 ------------------------------- */
function fixtureReady() {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('浏览器夹具启动超时（30s）')), 30000);
    fixture.once('error', reject);
    fixture.once('exit', code => reject(new Error('浏览器夹具提前退出，code=' + code)));
    readline.createInterface({ input: fixture.stdout }).on('line', line => {
      try {
        const value = JSON.parse(line);
        if (value.mock === true && Number.isInteger(value.port)) {
          clearTimeout(timer);
          resolve('http://127.0.0.1:' + value.port);
        }
      } catch {}
    });
  });
}

function track(page, tag) {
  page.on('pageerror', error => pageErrors.push({ tag, message: String(error.message) }));
  page.on('console', message => {
    if (message.type() !== 'error') return;
    const text = message.text();
    const url = (message.location() && message.location().url) || '';
    if (/favicon/i.test(url + ' ' + text)) return;
    if (suppressExpectedNetworkErrors && /(503|Failed to load resource)/i.test(text)) return;
    consoleErrors.push({ tag, text, url });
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
  return context;
}

async function gotoStock(page) {
  await page.goto(base + '/#/stock/' + STOCK.code, { waitUntil: 'domcontentloaded' });
  await waitForTerminal(page);
}

async function waitForTerminal(page, timeout = 20000) {
  await page.waitForSelector('#sdTerminal.sd-page', { state: 'attached', timeout });
}

async function waitChartSettled(page, timeout = 15000) {
  await page.waitForFunction(() => {
    const chart = document.querySelector('#sdChart');
    const canvas = chart && chart.querySelector('canvas');
    const view = document.querySelector('#sdViewInfo');
    const text = view ? view.textContent.trim() : '';
    return !!(canvas && canvas.width > 0 && canvas.height > 0 && text && !/(正在|加载中|读取中)/.test(text));
  }, null, { timeout });
  await page.waitForTimeout(150);
}

async function waitQuoteLoaded(page, timeout = 15000) {
  await page.waitForFunction(() => {
    const price = document.querySelector('#sdQuotePrice');
    const book = document.querySelector('#sdBook') || document.querySelector('.sd-book-empty');
    return !!(price && price.textContent.trim() && book);
  }, null, { timeout });
}

/* ---------------------------------- 结果记录 --------------------------------- */
async function check(name, fn) {
  try {
    const detail = await fn();
    checks.push({ name, pass: true, detail: detail === undefined ? '' : detail });
    return true;
  } catch (error) {
    const message = error && error.message ? error.message : String(error);
    checks.push({ name, pass: false, error: message });
    console.error('FAIL · ' + name + ' :: ' + message);
    return false;
  }
}

function blocked(names, reason) {
  for (const name of names) checks.push({ name, pass: false, error: 'blocked: ' + reason });
}

async function screenshot(page, name, options = {}) {
  const file = path.join(SHOTS, name);
  try {
    if (options.clip) await page.screenshot({ path: file, clip: options.clip });
    else await page.screenshot({ path: file, ...options });
    screenshots.push(path.relative(EVIDENCE, file));
    return file;
  } catch (error) {
    checks.push({ name: '截图 ' + name, pass: false, error: String(error.message || error) });
    return null;
  }
}

/* --------------------------------- 数据与预计算 -------------------------------- */
async function fixtureGet(pathname) {
  const response = await requestContext.get(base + pathname, { timeout: 15000 });
  const body = await response.json();
  assert.equal(response.status(), 200, '夹具镜像接口 ' + pathname + ' 状态码 ' + response.status());
  assert.ok(body && body.result, '夹具镜像接口 ' + pathname + ' 缺 result');
  return body.result;
}

function endpointFor(period) {
  if (period === 'trend') return '/api/test/market/intraday?code=' + STOCK.code;
  const match = /^m(\d+)$/.exec(period || '');
  if (match) return '/api/test/market/kline?code=' + STOCK.code + '&period=minute&freq=' + match[1];
  return '/api/test/market/kline?code=' + STOCK.code + '&period=' + (period || 'day');
}

function numbersIn(text) {
  return (String(text == null ? '' : text).replace(/,/g, '').match(/-?\d+(?:\.\d+)?/g) || []).map(Number);
}
function firstNumber(text) {
  const values = numbersIn(text);
  return values.length ? values[0] : null;
}
function near(values, expected, tolerance) {
  return values.some(value => Math.abs(value - expected) <= tolerance);
}
function toleranceFor(value, absolute = 0.02) {
  return Math.max(absolute, Math.abs(value) * 0.0005);
}
function formatNumber(value) {
  return value === null || value === undefined ? 'null' : String(Math.round(value * 1000) / 1000);
}
function datesIn(text) {
  return (String(text == null ? '' : text).match(/\d{4}-\d{2}-\d{2}/g) || []);
}
function parseView(text) {
  const raw = String(text == null ? '' : text).replace(/\s+/g, ' ').trim();
  // 页面口径：'可见 A — B · 120 / 160 根'（前者可见根数，后者总根数），分时用 '241 / 241 点'。
  let count = null;
  const ratio = raw.match(/(\d+)\s*\/\s*(\d+)\s*(?:根|点)/);
  if (ratio) count = Number(ratio[1]);
  else {
    const single = raw.match(/(\d+)\s*(?:根|点)/);
    if (single) count = Number(single[1]);
  }
  if (count === null) {
    const candidate = numbersIn(raw).find(value => Number.isInteger(value) && value >= 4 && value <= 5000);
    if (candidate !== undefined) count = candidate;
  }
  return { text: raw, count, dates: datesIn(raw) };
}

function smaAt(closes, period, index) {
  if (!Number.isFinite(period) || index < period - 1 || index >= closes.length) return null;
  let sum = 0;
  for (let i = index - period + 1; i <= index; i++) sum += closes[i];
  return sum / period;
}
function emaSeries(values, period) {
  const k = 2 / (period + 1);
  const out = [];
  let previous = 0;
  values.forEach((value, index) => {
    previous = index === 0 ? value : value * k + previous * (1 - k);
    out.push(previous);
  });
  return out;
}
function macdAt(closes, fast, slow, signal, index) {
  const fastEma = emaSeries(closes, fast);
  const slowEma = emaSeries(closes, slow);
  const dif = fastEma.map((value, i) => value - slowEma[i]);
  const dea = emaSeries(dif, signal);
  return { dif: dif[index], dea: dea[index], macd: (dif[index] - dea[index]) * 2, hist: dif[index] - dea[index] };
}
function locateBar(bars, state) {
  const fieldMap = { open: 'o', high: 'h', low: 'l', close: 'c' };
  const wanted = {};
  for (const key of Object.keys(fieldMap)) wanted[key] = firstNumber(state.fields && state.fields[key]);
  const ohlcMatches = [];
  bars.forEach((bar, index) => {
    const ok = Object.keys(fieldMap).every(key => wanted[key] !== null && Math.abs(bar[fieldMap[key]] - wanted[key]) <= 0.03);
    if (ok) ohlcMatches.push(index);
  });
  if (ohlcMatches.length >= 1) return { index: ohlcMatches[0], source: 'ohlc' };
  const hover = String((state && state.hover) || '');
  const dates = datesIn(hover);
  const clock = hover.match(/\d{2}:\d{2}/g) || [];
  const matches = [];
  bars.forEach((bar, index) => {
    const text = String(bar.d || '') + ' ' + String(bar.label || '');
    if (dates.length) { if (text.includes(dates[0])) matches.push(index); return; }
    if (clock.length && text.includes(clock[0])) matches.push(index);
  });
  if (matches.length) return { index: matches[matches.length - 1], source: 'date' };
  return { index: null, source: 'none' };
}
function locateDateIndex(bars, date) {
  if (!date) return null;
  let index = bars.findIndex(bar => String(bar.d || '').startsWith(date));
  if (index < 0) index = bars.findIndex(bar => String(bar.label || '').replace(/\s+/g, ' ').includes(date.slice(5)));
  return index < 0 ? null : index;
}

/* ----------------------------------- 页面读取 -------------------------------- */
async function readState(page) {
  return page.evaluate(() => {
    const text = selector => {
      const node = document.querySelector(selector);
      return node ? node.textContent.replace(/\s+/g, ' ').trim() : null;
    };
    const isVisible = selector => {
      const node = document.querySelector(selector);
      if (!node) return false;
      const style = getComputedStyle(node);
      const rect = node.getBoundingClientRect();
      return style.display !== 'none' && style.visibility !== 'hidden' && rect.width > 0 && rect.height > 0;
    };
    const rectOf = node => {
      const rect = node.getBoundingClientRect();
      return { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom, width: rect.width, height: rect.height };
    };
    const fields = {};
    document.querySelectorAll('#sdOhlc [data-sd-field]').forEach(node => {
      fields[node.getAttribute('data-sd-field')] = node.textContent.replace(/\s+/g, ' ').trim();
    });
    const summary = {};
    document.querySelectorAll('[data-sd-summary]').forEach(node => {
      summary[node.getAttribute('data-sd-summary')] = node.textContent.replace(/\s+/g, ' ').trim();
    });
    const extras = {};
    document.querySelectorAll('#sdExtraMetrics [data-sd-extra]').forEach(node => {
      extras[node.getAttribute('data-sd-extra')] = node.textContent.replace(/\s+/g, ' ').trim();
    });
    const mainMenu = document.querySelector('#sdMainIndicatorMenu');
    const subMenu = document.querySelector('#sdSubIndicatorMenu');
    const mainBtn = document.querySelector('#sdMainIndicatorBtn');
    const subBtn = document.querySelector('#sdSubIndicatorBtn');
    const chart = document.querySelector('#sdChart');
    const canvas = chart && chart.querySelector('canvas');
    const terminal = document.querySelector('#sdTerminal');
    const rail = document.querySelector('#sdRail');
    const errorNode = document.querySelector('.sd-chart-error');
    const errorVisible = !!(errorNode && !errorNode.hidden
      && getComputedStyle(errorNode).display !== 'none' && errorNode.getClientRects().length > 0);
    const wrapHidden = name => {
      const node = document.querySelector('[data-wrap="' + name + '"]');
      return node ? !!node.hidden : null;
    };
    const moreBtn = document.querySelector('#sdMoreMetricsBtn');
    const extraGrid = document.querySelector('#sdExtraMetrics');
    return {
      hash: location.hash, title: document.title,
      terminal: !!document.querySelector('#sdTerminal.sd-page'),
      chart: chart ? rectOf(chart) : null,
      chartCls: chart ? chart.className : '',
      chartHeight: chart ? +chart.getBoundingClientRect().height.toFixed(2) : null,
      canvas: canvas ? { width: canvas.width, height: canvas.height, css: rectOf(canvas) } : null,
      canvasHeight: canvas ? +canvas.getBoundingClientRect().height.toFixed(2) : null,
      hover: text('#sdHoverLabel'), view: text('#sdViewInfo'),
      fields, summary, extras,
      inputs: {
        fast: (() => { const node = document.querySelector('#sdMacdFast'); return node ? { value: node.value, invalid: node.getAttribute('aria-invalid') } : null; })(),
        slow: (() => { const node = document.querySelector('#sdMacdSlow'); return node ? { value: node.value, invalid: node.getAttribute('aria-invalid') } : null; })(),
        signal: (() => { const node = document.querySelector('#sdMacdSignal'); return node ? { value: node.value, invalid: node.getAttribute('aria-invalid') } : null; })(),
      },
      mainIndicator: {
        name: text('#sdMainIndicatorName'),
        exists: !!mainBtn,
        disabled: mainBtn ? !!mainBtn.disabled : null,
        expanded: mainBtn ? mainBtn.getAttribute('aria-expanded') : null,
        menu: { exists: !!mainMenu, hidden: mainMenu ? !!mainMenu.hidden : null },
        options: mainMenu ? [...mainMenu.querySelectorAll('button[data-main-indicator]')].map(node => ({
          key: node.getAttribute('data-main-indicator'),
          active: node.classList.contains('active'),
          selected: node.getAttribute('aria-selected'),
        })) : [],
      },
      subIndicator: {
        count: text('#sdSubIndicatorCount'),
        exists: !!subBtn,
        disabled: subBtn ? !!subBtn.disabled : null,
        expanded: subBtn ? subBtn.getAttribute('aria-expanded') : null,
        menu: { exists: !!subMenu, hidden: subMenu ? !!subMenu.hidden : null },
        options: subMenu ? [...subMenu.querySelectorAll('button[data-sub-indicator]')].map(node => ({
          key: node.getAttribute('data-sub-indicator'),
          active: node.classList.contains('active'),
          checked: node.getAttribute('aria-checked'),
        })) : [],
      },
      mainParams: [...document.querySelectorAll('#sdMainParams input[data-main-param]')].map(node => ({
        name: node.getAttribute('data-main-param'), value: node.value, invalid: node.getAttribute('aria-invalid'),
      })),
      mainParamsVisible: isVisible('#sdMainParams'),
      mainParamsText: text('#sdMainParams'),
      macdParamsVisible: isVisible('#sdMacdParams'),
      mainLegend: [...document.querySelectorAll('#sdMainLegend [data-sd-main-line]')].map(node => ({
        index: node.getAttribute('data-sd-main-line'), text: node.textContent.replace(/\s+/g, ' ').trim(),
      })),
      mainLegendVisible: isVisible('#sdMainLegend'),
      vol: [...document.querySelectorAll('#sdVolLegend [data-sd-vol-val]')].map(node => node.textContent.replace(/\s+/g, ' ').trim()),
      volLegendVisible: isVisible('#sdVolLegend'),
      subLegends: [...document.querySelectorAll('#sdSubLegends .sd-sub-legend')].map(node => ({
        key: node.getAttribute('data-indicator'), text: node.textContent.replace(/\s+/g, ' ').trim(),
      })),
      subLegendsVisible: isVisible('#sdSubLegends'),
      macdLegendVisible: isVisible('#sdMacdLegend'),
      avgWrapVisible: wrapHidden('avg') === false,
      amountWrapVisible: wrapHidden('amount') === false,
      hint: text('#sdSettingsHint'),
      more: {
        exists: !!moreBtn,
        visible: isVisible('#sdMoreMetricsBtn'),
        text: text('#sdMoreMetricsBtn'),
        expanded: moreBtn ? moreBtn.getAttribute('aria-expanded') : null,
        extraVisible: isVisible('#sdExtraMetrics'),
        extraCount: extraGrid ? extraGrid.querySelectorAll('[data-sd-extra]').length : 0,
      },
      gridCls: (() => { const node = document.querySelector('#sdGrid'); return node ? node.className : ''; })(),
      periods: [...document.querySelectorAll('#sdPeriods button')].map(node => ({
        period: node.getAttribute('data-period'), active: node.classList.contains('active'),
      })),
      quote: {
        price: text('#sdQuotePrice'), change: text('#sdQuoteChange'),
        status: text('#sdQuoteStatus'), time: text('#sdQuoteTime'),
      },
      book: document.querySelector('#sdBook') ? { text: text('#sdBook'), rows: document.querySelectorAll('#sdBook .sd-book-row').length, visible: isVisible('#sdBook') } : null,
      bookEmpty: text('.sd-book-empty'),
      viewCount: document.querySelectorAll('#sdViewInfo').length,
      latest: !!document.querySelector('#sdLatest'), reset: !!document.querySelector('#sdReset'),
      zoomIn: !!document.querySelector('#sdZoomIn'), zoomOut: !!document.querySelector('#sdZoomOut'),
      retry: !!document.querySelector('#sdRetry'), retryVisible: isVisible('#sdRetry'),
      error: errorVisible ? text('.sd-chart-error') : null, errorVisible,
      addWatch: !!document.querySelector('#sdAddWatch'), railToggle: !!document.querySelector('#sdRailToggle'),
      rail: rail ? { visible: isVisible('#sdRail'), cls: rail.className } : null,
      selection: window.getSelection().toString(),
      theme: document.documentElement.getAttribute('data-theme'),
      bodyBg: getComputedStyle(document.body).backgroundColor,
      overflow: {
        docWidth: document.documentElement.scrollWidth, innerWidth: window.innerWidth,
        main: (() => { const node = document.querySelector('#main'); return node ? { scrollWidth: node.scrollWidth, clientWidth: node.clientWidth } : null; })(),
        terminal: terminal ? { scrollWidth: terminal.scrollWidth, clientWidth: terminal.clientWidth } : null,
      },
    };
  });
}

async function activePeriod(page) {
  return page.evaluate(() => {
    const node = document.querySelector('#sdPeriods button.active');
    return node ? node.getAttribute('data-period') : null;
  });
}

async function chartBox(page) {
  const locator = page.locator('#sdChart');
  await locator.scrollIntoViewIfNeeded({ timeout: 5000 }).catch(() => {});
  const box = await locator.boundingBox();
  assert.ok(box && box.width > 40 && box.height > 40, '#sdChart 缺少可交互尺寸：' + JSON.stringify(box));
  return box;
}

async function canvasBox(page) {
  const locator = page.locator('#sdChart canvas').first();
  await locator.scrollIntoViewIfNeeded({ timeout: 5000 }).catch(() => {});
  const box = await locator.boundingBox();
  assert.ok(box && box.width > 40 && box.height > 40, '#sdChart canvas 缺少可交互尺寸：' + JSON.stringify(box));
  return box;
}

async function scrollMainToTop(page) {
  await page.evaluate(() => {
    const main = document.querySelector('#main');
    if (main) main.scrollTop = 0;
  });
  await page.waitForTimeout(120);
}

async function ensureCanvasInView(page) {
  let box = await canvasBox(page);
  const viewport = page.viewportSize() || { width: 1440, height: 900 };
  if (box.y >= 4 && box.y + box.height <= viewport.height - 8) return box;
  await page.evaluate(() => {
    const main = document.querySelector('#main');
    const chart = document.querySelector('#sdChart');
    if (main && chart) main.scrollTop = Math.max(0, chart.offsetTop - 78);
  });
  await page.waitForTimeout(160);
  box = await canvasBox(page);
  return box;
}

async function hitCanvasExact(page, fractionX = 0.5, fractionY = 0.22) {
  const box = await ensureCanvasInView(page);
  const x = box.x + box.width * fractionX;
  const y = box.y + box.height * fractionY;
  const tag = await page.evaluate(point => {
    const node = document.elementFromPoint(point.x, point.y);
    return node ? node.tagName : null;
  }, { x, y });
  assert.equal(tag, 'CANVAS', 'canvas 命中检测失败（elementFromPoint=' + tag + '，fraction=' + fractionX + ',' + fractionY + '）');
  return { x, y, box, fractionY };
}

async function hitCanvas(page, fractionX = 0.5, fractionY = 0.22) {
  const box = await ensureCanvasInView(page);
  const candidates = [fractionY, 0.2, 0.26, 0.14, 0.32];
  for (const fy of candidates) {
    const x = box.x + box.width * fractionX;
    const y = box.y + box.height * fy;
    const tag = await page.evaluate(point => {
      const node = document.elementFromPoint(point.x, point.y);
      return node ? node.tagName : null;
    }, { x, y });
    if (tag === 'CANVAS') return { x, y, box, fractionY: fy };
  }
  throw new Error('#sdChart canvas 命中检测失败：elementFromPoint 未命中 CANVAS（' + JSON.stringify(box) + '）');
}

async function hoverChart(page, fractionX, fractionY = 0.22) {
  const point = await hitCanvas(page, fractionX, fractionY);
  await page.mouse.move(point.x - 3, point.y);
  await page.mouse.move(point.x, point.y);
  await page.waitForTimeout(180);
  return readState(page);
}

async function hoverChartExact(page, fractionX, fractionY = 0.9) {
  const point = await hitCanvasExact(page, fractionX, fractionY);
  await page.mouse.move(point.x - 3, point.y);
  await page.mouse.move(point.x, point.y);
  await page.waitForTimeout(220);
  return readState(page);
}

async function selectMainIndicator(page, key) {
  if (await page.locator('#sdMainIndicatorMenu').isHidden()) {
    await page.locator('#sdMainIndicatorBtn').click();
    await page.waitForTimeout(120);
  }
  await page.locator('#sdMainIndicatorMenu button[data-main-indicator="' + key + '"]').click();
  await page.waitForTimeout(320);
  return readState(page);
}

async function toggleSubIndicator(page, key) {
  if (await page.locator('#sdSubIndicatorMenu').isHidden()) {
    await page.locator('#sdSubIndicatorBtn').click();
    await page.waitForTimeout(120);
  }
  await page.locator('#sdSubIndicatorMenu button[data-sub-indicator="' + key + '"]').click();
  await page.waitForTimeout(320);
  await closeIndicatorMenus(page);
  return readState(page);
}

async function closeIndicatorMenus(page) {
  const open = await page.evaluate(() => [...document.querySelectorAll('#sdMainIndicatorMenu, #sdSubIndicatorMenu')].some(node => !node.hidden));
  if (!open) return;
  await page.locator('#sdHoverLabel').click({ timeout: 3000 }).catch(() => {});
  await page.waitForTimeout(100);
}

async function switchPeriod(page, period) {
  const current = await activePeriod(page);
  if (current === period) {
    const fallback = period === 'day' ? 'week' : 'day';
    await page.locator('#sdPeriods button[data-period="' + fallback + '"]').click();
    await waitChartSettled(page);
  }
  const expected = (() => {
    if (period === 'trend') return url => url.pathname === '/api/market/intraday' && url.searchParams.get('code') === STOCK.code;
    const match = /^m(\d+)$/.exec(period);
    if (match) {
      return url => url.pathname === '/api/market/kline' && url.searchParams.get('code') === STOCK.code
        && url.searchParams.get('period') === 'minute' && url.searchParams.get('freq') === match[1];
    }
    return url => url.pathname === '/api/market/kline' && url.searchParams.get('code') === STOCK.code
      && url.searchParams.get('period') === period;
  })();
  const responsePromise = page.waitForResponse(response => {
    let url;
    try { url = new URL(response.url()); } catch { return false; }
    return url.origin === base && expected(url);
  }, { timeout: 15000 });
  await page.locator('#sdPeriods button[data-period="' + period + '"]').click();
  const response = await responsePromise;
  assert.equal(response.status(), 200, '周期 ' + period + ' 数据接口状态码');
  await waitChartSettled(page);
  const state = await readState(page);
  assert.ok(state.periods.some(item => item.period === period && item.active), '周期按钮 ' + period + ' 未激活 .active');
  assert.ok(state.view && state.view.length > 0, '周期 ' + period + ' 下 #sdViewInfo 为空');
  assert.equal(state.periods.filter(item => item.active).length, 1, '周期按钮应恰有一个 .active');
  assert.ok(/[—\-–]/.test(state.view) && /(根|点)/.test(state.view), '#sdViewInfo 文本未同时包含可见区间与根数/点数：' + state.view);
  assert.ok(state.canvas && state.canvas.width > 0, '周期 ' + period + ' 下 canvas 宽度为 0');
  assert.equal(state.errorVisible, false, '周期 ' + period + ' 出现图表错误：' + state.error);
  if (period === 'trend') {
    assert.equal(state.mainIndicator.disabled, true, '分时模式 #sdMainIndicatorBtn 应 disabled');
    assert.equal(state.subIndicator.disabled, true, '分时模式 #sdSubIndicatorBtn 应 disabled');
    assert.equal(state.mainLegendVisible, false, '分时模式 #sdMainLegend 应隐藏');
    assert.equal(state.subLegendsVisible, false, '分时模式 #sdSubLegends 应隐藏');
    assert.equal(state.mainParamsVisible, false, '分时模式 #sdMainParams 应隐藏');
    assert.equal(state.macdParamsVisible, false, '分时模式 #sdMacdParams 应隐藏');
    assert.equal(state.avgWrapVisible, true, '分时模式 [data-wrap=avg] 应可见');
    assert.ok((state.hint || '').includes('分时模式'), '分时模式 #sdSettingsHint 应有说明，实际=' + JSON.stringify(state.hint));
  } else {
    assert.equal(state.mainIndicator.disabled, false, 'K 线模式 #sdMainIndicatorBtn 不应 disabled');
    assert.equal(state.subIndicator.disabled, false, 'K 线模式 #sdSubIndicatorBtn 不应 disabled');
    assert.equal(state.mainLegendVisible, true, 'K 线模式 #sdMainLegend 应可见');
    assert.equal(state.subLegendsVisible, true, 'K 线模式 #sdSubLegends 应可见');
    assert.equal(state.mainParamsVisible, true, 'K 线模式 #sdMainParams 应可见');
  }
  return state;
}

/* ---------------------------------- 指标断言 --------------------------------- */
function maNode(values, n) {
  const out = new Array(values.length);
  let sum = 0;
  for (let i = 0; i < values.length; i++) {
    sum += values[i] || 0;
    if (i >= n) sum -= values[i - n] || 0;
    out[i] = i >= n - 1 ? sum / n : null;
  }
  return out;
}
function emaNode(values, period) {
  const out = new Array(values.length);
  if (!values.length) return out;
  const k = 2 / (period + 1);
  out[0] = values[0];
  for (let i = 1; i < values.length; i++) out[i] = values[i] * k + out[i - 1] * (1 - k);
  return out;
}
function smaSeriesNode(values, n, weight) {
  const out = new Array(values.length);
  let previous = 0;
  for (let i = 0; i < values.length; i++) {
    previous = i === 0 ? values[0] : (values[i] * weight + previous * (n - weight)) / n;
    out[i] = Number.isFinite(previous) ? previous : null;
  }
  return out;
}
function rollingHhvNode(values, n) {
  return values.map((_, i) => {
    let max = -Infinity;
    for (let j = Math.max(0, i - n + 1); j <= i; j++) max = Math.max(max, values[j]);
    return max;
  });
}
function rollingLlvNode(values, n) {
  return values.map((_, i) => {
    let min = Infinity;
    for (let j = Math.max(0, i - n + 1); j <= i; j++) min = Math.min(min, values[j]);
    return min;
  });
}
function rollingStdNode(values, n) {
  const out = new Array(values.length);
  let sum = 0, sumSq = 0;
  for (let i = 0; i < values.length; i++) {
    sum += values[i]; sumSq += values[i] * values[i];
    if (i >= n) { sum -= values[i - n]; sumSq -= values[i - n] * values[i - n]; }
    if (i < n - 1) { out[i] = null; continue; }
    const mean = sum / n;
    out[i] = Math.sqrt(Math.max(0, sumSq / n - mean * mean));
  }
  return out;
}
function macdNode(closes, fast, slow, signal) {
  const fastEma = emaNode(closes, fast), slowEma = emaNode(closes, slow);
  const dif = fastEma.map((value, i) => value - slowEma[i]);
  const dea = emaNode(dif, signal);
  const macd = dif.map((value, i) => (value - dea[i]) * 2);
  return { dif, dea, macd };
}
function mainLines(main, params, bars) {
  const closes = bars.map(bar => bar.c);
  if (main === 'EMA') {
    return params.map(period => ({ name: 'EMA' + period, values: emaNode(closes, period) }));
  }
  if (main === 'BOLL') {
    const period = Math.max(2, Math.round(params[0]));
    const mult = Number(params[1]);
    const mid = maNode(closes, period);
    const std = rollingStdNode(closes, period);
    return [
      { name: '上轨', values: mid.map((value, i) => Number.isFinite(value) && Number.isFinite(std[i]) ? value + mult * std[i] : null) },
      { name: '中轨', values: mid },
      { name: '下轨', values: mid.map((value, i) => Number.isFinite(value) && Number.isFinite(std[i]) ? value - mult * std[i] : null) },
    ];
  }
  if (main === 'BBI') {
    const periods = [3, 6, 12, 24];
    const averages = periods.map(period => maNode(closes, period));
    return [{ name: 'BBI', values: closes.map((_, i) => {
      let sum = 0;
      for (const average of averages) {
        if (!Number.isFinite(average[i])) return null;
        sum += average[i];
      }
      return sum / averages.length;
    }) }];
  }
  if (main === 'SMA') {
    const period = Math.max(2, Math.round(params[0]));
    const weight = Math.min(period, Math.max(1, Math.round(params[1])));
    return [{ name: 'SMA(' + period + ',' + weight + ')', values: smaSeriesNode(closes, period, weight) }];
  }
  return params.map(period => ({ name: 'MA' + period, values: maNode(closes, period) }));
}
function subLines(key, bars) {
  const closes = bars.map(bar => bar.c);
  const highs = bars.map(bar => bar.h);
  const lows = bars.map(bar => bar.l);
  const vols = bars.map(bar => bar.v);
  if (key === 'MACD') {
    const m = macdNode(closes, 12, 26, 9);
    return [{ name: 'DIF', values: m.dif }, { name: 'DEA', values: m.dea }, { name: 'MACD', values: m.macd }];
  }
  if (key === 'KDJ') {
    const hhv = rollingHhvNode(highs, 9), llv = rollingLlvNode(lows, 9);
    const rsv = closes.map((close, i) => {
      const range = hhv[i] - llv[i];
      return range > 0 ? (close - llv[i]) / range * 100 : 50;
    });
    const k = smaSeriesNode(rsv, 3, 1);
    const d = smaSeriesNode(k, 3, 1);
    const j = k.map((value, i) => 3 * value - 2 * d[i]);
    return [{ name: 'K', values: k }, { name: 'D', values: d }, { name: 'J', values: j }];
  }
  if (key === 'RSI') {
    const up = [0], down = [0];
    for (let i = 1; i < closes.length; i++) {
      const diff = closes[i] - closes[i - 1];
      up.push(Math.max(diff, 0));
      down.push(Math.max(-diff, 0));
    }
    return [6, 12, 24].map(period => {
      const upAvg = smaSeriesNode(up, period, 1);
      const downAvg = smaSeriesNode(down, period, 1);
      return { name: 'RSI' + period, values: closes.map((_, i) => {
        const total = (upAvg[i] || 0) + (downAvg[i] || 0);
        return total > 0 ? (upAvg[i] || 0) / total * 100 : 50;
      }) };
    });
  }
  throw new Error('Node 侧尚未预计算副图指标 ' + key);
}
function stripTitle(text) {
  return String(text == null ? '' : text).replace(/^\S*\([^)]*\)/, '').trim();
}
function subLegendText(state, key) {
  const item = (state.subLegends || []).find(entry => entry.key === key);
  return item ? item.text : null;
}
async function assertMainIndicators(page, state) {
  const period = await activePeriod(page);
  assert.ok(period && period !== 'trend', '当前周期 ' + period + ' 无 K 线，无法校验主图指标');
  const main = state.mainIndicator.name;
  const params = state.mainParams.map(item => Number(item.value));
  const data = await fixtureGet(endpointFor(period));
  const bars = data.bars;
  const located = locateBar(bars, state);
  assert.notEqual(located.index, null, '无法在夹具数据中定位悬停 K 线（hover=' + state.hover + '，fields=' + JSON.stringify(state.fields) + '）');
  const index = located.index;
  const lines = mainLines(main, params, bars);
  assert.equal(state.mainLegend.length, lines.length,
    main + ' 图例线条数应为 ' + lines.length + '，实际 ' + state.mainLegend.length + '（' + JSON.stringify(state.mainLegend.map(i => i.text)) + '）');
  const values = [];
  lines.forEach((line, i) => {
    const expected = line.values[index];
    assert.ok(Number.isFinite(expected), main + '.' + line.name + ' 在 index=' + index + ' 预计算为空');
    const tokens = numbersIn(state.mainLegend[i].text);
    assert.ok(near(tokens, expected, toleranceFor(expected, 0.03)),
      main + ' 图例第 ' + i + ' 条 ' + JSON.stringify(tokens) + ' 与预计算 ' + formatNumber(expected) + '（' + line.name + '）不一致：' + state.mainLegend[i].text);
    values.push(line.name + '=' + formatNumber(expected));
  });
  return { main, params, index, locatedBy: located.source, values };
}
async function assertMacdIndicators(page, state) {
  const period = await activePeriod(page);
  assert.ok(period && period !== 'trend', '当前周期 ' + period + ' 无 K 线，无法校验 MACD');
  const legend = subLegendText(state, 'MACD');
  assert.ok(legend, '未找到 MACD 副图图例（#sdMacdLegend）');
  const data = await fixtureGet(endpointFor(period));
  const bars = data.bars;
  const closes = bars.map(bar => bar.c);
  const located = locateBar(bars, state);
  assert.notEqual(located.index, null, '无法在夹具数据中定位悬停 K 线（MACD）');
  const index = located.index;
  const fast = Number(state.inputs.fast && state.inputs.fast.value);
  const slow = Number(state.inputs.slow && state.inputs.slow.value);
  const signal = Number(state.inputs.signal && state.inputs.signal.value);
  assert.ok([fast, slow, signal].every(value => Number.isFinite(value) && value > 0),
    'MACD 参数不可解析：fast=' + (state.inputs.fast && state.inputs.fast.value) + ' slow=' + (state.inputs.slow && state.inputs.slow.value) + ' signal=' + (state.inputs.signal && state.inputs.signal.value));
  const expected = macdNode(closes, fast, slow, signal);
  const tokens = numbersIn(stripTitle(legend));
  const values = [];
  for (const [name, series] of [['DIF', expected.dif], ['DEA', expected.dea], ['MACD', expected.macd]]) {
    const value = series[index];
    assert.ok(Number.isFinite(value), 'MACD.' + name + ' 在 index=' + index + ' 预计算为空');
    assert.ok(near(tokens, value, toleranceFor(value, 0.03)),
      'MACD.' + name + ' 图例 ' + JSON.stringify(tokens) + ' 与预计算 ' + formatNumber(value) + ' 不一致：' + legend);
    values.push(name + '=' + formatNumber(value));
  }
  return { fast, slow, signal, index, locatedBy: located.source, values };
}
async function assertSubIndicators(page, state, keys) {
  const period = await activePeriod(page);
  assert.ok(period && period !== 'trend', '当前周期 ' + period + ' 无 K 线，无法校验副图指标');
  const data = await fixtureGet(endpointFor(period));
  const bars = data.bars;
  const located = locateBar(bars, state);
  assert.notEqual(located.index, null, '无法在夹具数据中定位悬停 K 线（副图）');
  const index = located.index;
  const values = {};
  for (const key of keys) {
    const legend = subLegendText(state, key);
    assert.ok(legend, '未找到副图 ' + key + ' 图例');
    const lines = subLines(key, bars);
    const tokens = numbersIn(stripTitle(legend));
    values[key] = lines.map(line => {
      const expected = line.values[index];
      assert.ok(Number.isFinite(expected), key + '.' + line.name + ' 在 index=' + index + ' 预计算为空');
      assert.ok(near(tokens, expected, toleranceFor(expected, 0.03)),
        key + '.' + line.name + ' 图例 ' + JSON.stringify(tokens) + ' 与预计算 ' + formatNumber(expected) + ' 不一致：' + legend);
      return line.name + '=' + formatNumber(expected);
    });
  }
  return { index, locatedBy: located.source, values };
}

/* ------------------------------- 看板回归与基线 ------------------------------ */
async function captureDashboard(context, width, height) {
  const page = await context.newPage();
  const state = { consoleErrors: [], pageErrors: [] };
  page.on('pageerror', error => state.pageErrors.push(String(error.message)));
  page.on('console', message => {
    if (message.type() !== 'error') return;
    const text = message.text();
    const url = (message.location() && message.location().url) || '';
    if (/favicon/i.test(url + ' ' + text)) return;
    state.consoleErrors.push(text);
  });
  await page.goto(base + '/#/market/dashboard', { waitUntil: 'networkidle' });
  await page.waitForSelector('.live-universe-panel', { timeout: 20000 });
  await page.waitForTimeout(400);
  const geometry = await page.evaluate(selectors => {
    const out = {};
    for (const selector of selectors) {
      const node = document.querySelector(selector);
      if (!node) { out[selector] = null; continue; }
      const rect = node.getBoundingClientRect();
      out[selector] = {
        left: +(rect.left + window.scrollX).toFixed(2), top: +(rect.top + window.scrollY).toFixed(2),
        right: +(rect.right + window.scrollX).toFixed(2), bottom: +(rect.bottom + window.scrollY).toFixed(2),
        width: +rect.width.toFixed(2), height: +rect.height.toFixed(2),
      };
    }
    return {
      geometry: out,
      viewport: { width: window.innerWidth, height: window.innerHeight, dpr: window.devicePixelRatio },
      scroll: { x: window.scrollX, y: window.scrollY, docWidth: document.documentElement.scrollWidth, docHeight: document.documentElement.scrollHeight },
      text: { title: document.title, indexCards: document.querySelectorAll('.live-index-grid > *').length,
        universeRows: document.querySelectorAll('#liveUniverse table tbody tr').length },
    };
  }, BASELINE_SELECTORS);
  return { page, state, geometry };
}

async function checkOldPageBeforeScreenshot() {
  // 配置项（加分项）：用 git HEAD 的 index.html + market-live.js 还原改造前旧个股页截图。
  // 只读 git 对象，不修改工作区；失败时记为 skipped，不阻塞验收。
  await check('改造前后对照: 旧个股页 before 截图（git HEAD 路由还原，加分项）', async () => {
    const { execFileSync } = require('node:child_process');
    let oldIndex, oldMarketLive;
    try {
      oldIndex = execFileSync('git', ['show', 'HEAD:src/index.html'], { cwd: ROOT, encoding: 'utf8' });
      oldMarketLive = execFileSync('git', ['show', 'HEAD:src/assets/js/pages/market-live.js'], { cwd: ROOT, encoding: 'utf8' });
    } catch (error) {
      return 'skipped: git HEAD 文件不可用（' + String(error.message).slice(0, 120) + '）';
    }
    const context = await newContext({ viewport: { width: 1440, height: 900 } });
    try {
      await context.route(base + '/', route => route.fulfill({ contentType: 'text/html; charset=utf-8', body: oldIndex }));
      await context.route(/\/assets\/js\/pages\/market-live\.js/, route => route.fulfill({ contentType: 'application/javascript; charset=utf-8', body: oldMarketLive }));
      const page = await context.newPage();
      track(page, 'old-page');
      await page.goto(base + '/#/stock/' + STOCK.code, { waitUntil: 'domcontentloaded' });
      await page.waitForFunction(() => {
        const title = document.querySelector('.page-title');
        return title && title.textContent.includes('贵州茅台');
      }, null, { timeout: 20000 });
      await page.waitForTimeout(700);
      const oldTerminal = await page.evaluate(() => !!document.querySelector('#sdTerminal'));
      await screenshot(page, 'before-old-stock-page-1440x900.png');
      assert.equal(oldTerminal, false, '旧页路由不应出现 #sdTerminal');
      return { rendered: 'HEAD old P.stock', sdTerminal: oldTerminal };
    } catch (error) {
      return 'skipped: 旧页还原失败（' + String((error && error.message) || error).slice(0, 200) + '）';
    } finally {
      await context.close();
    }
  });
}

async function checkDashboardStockEntry() {
  await check('看板: 点击股票行进入个股详情', async () => {
    const context = await newContext({ viewport: { width: 1440, height: 900 } });
    try {
      const page = await context.newPage();
      track(page, 'dashboard-entry');
      await page.goto(base + '/#/market/dashboard', { waitUntil: 'networkidle' });
      await page.waitForSelector('#liveUniverse table tbody tr', { timeout: 20000 });
      const row = page.locator('#liveUniverse table tbody tr').first();
      const rowText = await row.innerText();
      const codeMatch = rowText.match(/\d{6}/);
      const link = row.locator('a[href^="#/stock/"]').first();
      if (await link.count()) await link.click();
      else await row.click();
      await page.waitForFunction(() => location.hash.startsWith('#/stock/'), null, { timeout: 10000 });
      await page.waitForSelector('#sdTerminal.sd-page', { state: 'attached', timeout: 15000 });
      const hash = await page.evaluate(() => location.hash);
      assert.match(hash, /^#\/stock\/\d{6}$/, '点击看板股票行后路由不是个股详情：' + hash);
      if (codeMatch) assert.ok(hash.includes(codeMatch[0]), '进入的个股代码与看板行不一致：' + hash + ' vs ' + codeMatch[0]);
      return { hash, rowCode: codeMatch ? codeMatch[0] : null };
    } finally {
      await context.close();
    }
  });
}

async function checkDashboardRegression() {
  for (const [width, height] of [[1440, 900], [1280, 800]]) {
    const label = width + 'x' + height;
    await check('看板回归: ' + label + ' 关键元素几何与改造前基线一致', async () => {
      const baselineFile = path.join(BASELINE, 'dashboard-' + label + '.json');
      assert.ok(fs.existsSync(baselineFile), '缺少看板几何基线 ' + baselineFile + '（应由改造前采集）');
      const baseline = JSON.parse(fs.readFileSync(baselineFile, 'utf8'));
      const context = await newContext({ viewport: { width, height } });
      try {
        const { page, state, geometry } = await captureDashboard(context, width, height);
        layoutRecords['dashboard-' + label] = geometry;
        await screenshot(page, 'dashboard-after-' + label + '.png');
        const diffs = [];
        for (const selector of BASELINE_SELECTORS) {
          const expected = baseline.geometry && baseline.geometry[selector];
          const actual = geometry.geometry[selector];
          assert.ok(expected, '基线缺少选择器 ' + selector);
          assert.ok(actual, '看板缺少选择器 ' + selector);
          for (const key of ['left', 'top', 'right', 'bottom', 'width', 'height']) {
            const delta = Math.abs(actual[key] - expected[key]);
            if (delta > 1.0) diffs.push(selector + '.' + key + ' 基线=' + expected[key] + ' 当前=' + actual[key]);
          }
        }
        assert.deepEqual(diffs.slice(0, 8), [], '看板几何相对基线偏移 >1px：' + diffs.slice(0, 8).join(' | '));
        assert.deepEqual(state.pageErrors, [], '看板出现 page error');
        assert.deepEqual(state.consoleErrors, [], '看板出现 console error');
        assert.equal(geometry.text.indexCards, baseline.text.indexCards, '看板指数卡片数量变化');
        return { selectors: BASELINE_SELECTORS.length, indexCards: geometry.text.indexCards, universeRows: geometry.text.universeRows };
      } finally {
        await context.close();
      }
    });
  }
}

/* ----------------------------------- 性能观察 -------------------------------- */
async function measure(page, label, action) {
  await page.evaluate(() => {
    window.__sdPerf = { frames: [], mutations: 0, raf: 0, observer: null };
    const tick = timestamp => {
      window.__sdPerf.frames.push(timestamp);
      window.__sdPerf.raf = requestAnimationFrame(tick);
    };
    window.__sdPerf.raf = requestAnimationFrame(tick);
    const root = document.querySelector('#sdTerminal') || document.body;
    window.__sdPerf.observer = new MutationObserver(records => { window.__sdPerf.mutations += records.length; });
    window.__sdPerf.observer.observe(root, { childList: true, subtree: true });
  });
  const requests = [];
  const backgroundRequests = [];
  const listener = request => {
    try {
      const url = new URL(request.url());
      if (url.origin !== base || !url.pathname.startsWith('/api/')) return;
      // 页面每 30s 自动轮询 quote/snapshot（与拖动/缩放无关），单独归类记录，不算交互请求。
      if (url.pathname === '/api/market/quote' || url.pathname === '/api/market/snapshot') {
        backgroundRequests.push(url.pathname + url.search);
        return;
      }
      requests.push(url.pathname + url.search);
    } catch {}
  };
  page.on('request', listener);
  const errorsBefore = pageErrors.length;
  const started = Date.now();
  await action();
  const durationMs = Date.now() - started;
  page.off('request', listener);
  const data = await page.evaluate(() => {
    const perf = window.__sdPerf;
    cancelAnimationFrame(perf.raf);
    if (perf.observer) perf.observer.disconnect();
    return { frames: perf.frames.slice(), mutations: perf.mutations };
  });
  const intervals = [];
  for (let i = 1; i < data.frames.length; i++) intervals.push(data.frames[i] - data.frames[i - 1]);
  intervals.sort((a, b) => a - b);
  const avg = intervals.length ? intervals.reduce((sum, value) => sum + value, 0) / intervals.length : null;
  const p95 = intervals.length ? intervals[Math.min(intervals.length - 1, Math.floor(intervals.length * 0.95))] : null;
  return {
    label, durationMs, frameCount: data.frames.length, intervalCount: intervals.length,
    avgFrameMs: avg === null ? null : +avg.toFixed(2),
    p95FrameMs: p95 === null ? null : +p95.toFixed(2),
    maxFrameMs: intervals.length ? +intervals[intervals.length - 1].toFixed(2) : null,
    childListMutations: data.mutations, networkRequests: requests.length,
    networkUrls: requests.slice(0, 5), backgroundPollRequests: backgroundRequests.length,
    backgroundPollUrls: backgroundRequests.slice(0, 5), pageErrorsDuring: pageErrors.length - errorsBefore,
  };
}

async function measurePerformance(page) {
  const perfNames = ['性能观察: 1.5s 拖动 + 90 次 wheel 的 rAF 帧间隔/网络请求/childList 变更（如实记录）'];
  const ready = await check('性能观察: 切换到日K', async () => (await switchPeriod(page, 'day')).view);
  if (!ready) {
    blocked(perfNames, '无法切换到日K');
    return;
  }
  await hoverChart(page, 0.5);
  const dragPoint = await hitCanvas(page, 0.3, 0.22);
  const drag = await measure(page, 'drag-1.5s', async () => {
    await page.mouse.move(dragPoint.x, dragPoint.y);
    await page.mouse.down();
    const steps = 45;
    for (let i = 1; i <= steps; i++) {
      await page.mouse.move(dragPoint.x + dragPoint.box.width * 0.45 * i / steps, dragPoint.y);
      await page.waitForTimeout(30);
    }
    await page.mouse.up();
  });
  const wheelPoint = await hitCanvas(page, 0.5, 0.22);
  const wheel = await measure(page, 'wheel-90', async () => {
    await page.mouse.move(wheelPoint.x, wheelPoint.y);
    for (let i = 0; i < 90; i++) await page.mouse.wheel(0, i % 2 === 0 ? 120 : -120);
    await page.waitForTimeout(200);
  });
  performanceReport = {
    note: 'headless Chromium 观测值，如实记录，不宣称 60fps；frame 间隔单位 ms',
    drag, wheel, measuredAt: new Date().toISOString(),
  };
  await check('性能观察: 1.5s 拖动 + 90 次 wheel 的 rAF 帧间隔/网络请求/childList 变更（如实记录）', () => {
    assert.ok(drag.frameCount >= 10, '拖动期间 rAF 帧数过少：' + drag.frameCount);
    assert.equal(drag.networkRequests, 0, '拖动期间不应发起 /api 请求，实际：' + JSON.stringify(drag.networkUrls));
    assert.equal(drag.pageErrorsDuring, 0, '拖动期间出现页面错误');
    assert.equal(wheel.networkRequests, 0, '滚轮缩放期间不应发起 /api 数据请求，实际：' + JSON.stringify(wheel.networkUrls));
    assert.equal(wheel.pageErrorsDuring, 0, '滚轮缩放期间出现页面错误');
    return { drag, wheel, note: 'quote/snapshot 30s 后台轮询单独计入 backgroundPollRequests，不算交互请求' };
  });
  fs.writeFileSync(path.join(RUN, 'performance.json'), JSON.stringify(performanceReport, null, 2));
}

/* ------------------------------- 移动端触控基础 ------------------------------ */
async function checkMobileTouch() {
  await check('移动端 390x844: tap 周期 + pointer/touch 拖动 + 指标菜单可操作', async () => {
    const context = await newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    const localErrors = [];
    try {
      const page = await context.newPage();
      page.on('pageerror', error => { localErrors.push(String(error.message)); pageErrors.push({ tag: 'mobile-touch', message: String(error.message) }); });
      await gotoStock(page);
      await waitChartSettled(page);
      const button = page.locator('#sdPeriods button[data-period="m5"]');
      await button.scrollIntoViewIfNeeded().catch(() => {});
      const box = await button.boundingBox();
      assert.ok(box, '移动端 m5 周期按钮不可见');
      await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
      await waitChartSettled(page);
      assert.equal(await activePeriod(page), 'm5', '移动端 tap 后 1 分钟周期未激活');
      const before = (await readState(page)).view;
      const chart = await canvasBox(page);
      const startX = chart.x + chart.width * 0.6;
      const y = chart.y + chart.height * 0.25;
      let cdp = null;
      try { cdp = await context.newCDPSession(page); } catch {}
      if (cdp) {
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: startX, y }] });
        for (let i = 1; i <= 12; i++) {
          await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: startX + i * 3, y }] });
          await page.waitForTimeout(12);
        }
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      } else {
        await page.evaluate(() => {
          const canvas = document.querySelector('#sdChart canvas');
          const rect = canvas.getBoundingClientRect();
          const event = (type, x, buttons) => canvas.dispatchEvent(new PointerEvent(type, {
            bubbles: true, cancelable: true, clientX: rect.left + x, clientY: rect.top + rect.height * 0.3,
            pointerId: 7, pointerType: 'touch', isPrimary: true, buttons,
          }));
          event('pointerdown', rect.width * 0.6, 1);
          for (let step = 1; step <= 12; step++) event('pointermove', rect.width * (0.6 + step * 0.02), 1);
          event('pointerup', rect.width * 0.84, 0);
        });
      }
      await page.waitForTimeout(350);
      const after = (await readState(page)).view;
      assert.notEqual(after, before, '移动端触控拖动后 #sdViewInfo 未变化');
      // 移动端指标菜单可操作：主图切 BOLL、副图加 KDJ
      await page.locator('#sdMainIndicatorBtn').tap();
      await page.waitForTimeout(250);
      const mobileMenu = await page.locator('#sdMainIndicatorMenu').boundingBox();
      assert.ok(mobileMenu && mobileMenu.width > 0 && mobileMenu.height > 0, '移动端主图指标菜单未展开');
      await page.locator('#sdMainIndicatorMenu button[data-main-indicator="BOLL"]').tap();
      await page.waitForTimeout(400);
      const mobileMain = await readState(page);
      assert.equal(mobileMain.mainIndicator.name, 'BOLL', '移动端主图指标未切到 BOLL：' + mobileMain.mainIndicator.name);
      assert.equal(mobileMain.mainLegend.length, 3, '移动端 BOLL 图例线条数应为 3：' + mobileMain.mainLegend.length);
      await page.locator('#sdSubIndicatorBtn').tap();
      await page.waitForTimeout(250);
      const mobileSubMenu = await page.locator('#sdSubIndicatorMenu').boundingBox();
      assert.ok(mobileSubMenu && mobileSubMenu.width > 0 && mobileSubMenu.height > 0, '移动端副图指标菜单未展开');
      await page.locator('#sdSubIndicatorMenu button[data-sub-indicator="KDJ"]').tap();
      await page.waitForTimeout(400);
      const mobileSub = await readState(page);
      assert.equal(mobileSub.subIndicator.count, '2', '移动端增加 KDJ 后副图数量应为 2：' + mobileSub.subIndicator.count);
      assert.ok(mobileSub.subLegends.some(item => item.key === 'KDJ'), '移动端 KDJ 图例缺失');
      await screenshot(page, 'mobile-indicators.png');
      assert.deepEqual(localErrors, [], '移动端出现页面错误');
      await screenshot(page, 'mobile-390x844.png');
      return 'tap=m5, touch-drag view changed, mobile indicator menus ok';
    } finally {
      await context.close();
    }
  });
}

/* ------------------------------------ 主流程 --------------------------------- */
async function runDesktop(context) {
  const page = await context.newPage();
  track(page, 'desktop');
  await gotoStock(page);
  await waitChartSettled(page);
  await waitQuoteLoaded(page);
  await screenshot(page, 'desktop-light-1440x900.png');

  const remoteNames = PERIODS.map(period => '周期: ' + period + ' 切换（接口查询 + .active + 图表刷新）');
  const restNames = [
    'DOM: #sdChart > canvas 尺寸 > 0',
    'DOM: #sdPeriods 九个周期按钮齐全',
    'DOM: #sdOhlc 七个 [data-sd-field] 元素齐全（amount 无真实字段时隐藏/— 均可）',
    'DOM: #sdHoverLabel / #sdMainLegend / #sdSubLegends / #sdViewInfo 存在',
    'DOM: #sdLatest #sdReset #sdZoomIn #sdZoomOut 存在',
    'DOM: 主图/副图指标按钮+菜单 + #sdMainParams + #sdMacdParams 存在',
    'DOM: #sdMoreMetricsBtn 可见且含 12 项 [data-sd-extra]',
    'DOM: #sdQuotePrice #sdQuoteChange #sdQuoteStatus #sdQuoteTime + [data-sd-summary] 有值',
    'DOM: #sdBook 或 .sd-book-empty 存在',
    'DOM: #sdAddWatch / #sdRailToggle / #sdRail 存在',
    '十字光标: 不同悬停位置日期与 OHLC 变化',
    '十字光标: OHLC 数据条与夹具 K 线一致',
    '十字光标: MA 图例值与 Node 预计算一致',
    '十字光标: MACD 图例值与 Node 预计算一致',
    '十字光标: 成交量图例随悬停变化（三窗联动）',
    '十字光标: 仅一个 #sdViewInfo 窗口信息 + canvas 十字光标绘制证据',
    '拖动: 连续拖动后 #sdViewInfo 区间前移',
    '拖动: 拖动期间 0 个 /api 网络请求',
    '拖动: 无 console/page error 且无文字选中',
    '缩放: 滚轮后 #sdViewInfo 根数变化',
    '缩放: 指针处日期保持 ±1 根',
    '缩放: #sdZoomIn / #sdZoomOut 按钮改变根数',
    '回到最新: #sdLatest 回到最新区间',
    '重置: #sdReset 恢复默认视图',
    '主图参数: 修改 MA 周期后图例值随之更新且与预计算一致',
    '主图参数: 非法输入标记 aria-invalid 且有提示',
    '主图指标: 默认 MA 且菜单 5 个选项（.active/aria-selected）',
    '主图指标: MA 切换无错误且图例/参数更新',
    '主图指标: EMA 切换无错误且图例/参数更新',
    '主图指标: BOLL 切换无错误且图例/参数更新',
    '主图指标: BBI 切换无错误且图例/参数更新',
    '主图指标: SMA 切换无错误且图例/参数更新',
    '主图指标: BOLL 图例值与 Node 预计算一致',
    '主图指标: 恢复默认 MA',
    'MACD 参数: 修改 fast 后 DIF/DEA/MACD 与预计算一致',
    'MACD 参数: 非法输入标记 aria-invalid 且提示，不崩溃',
    '副图指标: 默认 MACD 且 #sdMacdParams 可见',
    '副图指标: 增加 KDJ 得到 2 个副图（sd-panes-2，canvas 增高）',
    '副图指标: 增加 RSI 得到 3 个副图（sd-panes-3，canvas 继续增高）',
    '副图指标: 第 4 个被拦截（最多 3 个）',
    '副图指标: 菜单 aria-checked/.active 与数量同步',
    '副图指标: KDJ/RSI 图例值与 Node 预计算一致',
    '副图指标: 副图 pane 十字光标联动图例（滚动后悬停）',
    '副图指标: 移除 MACD 后 #sdMacdParams 隐藏，重新添加恢复',
    '副图指标: 恢复默认仅 MACD',
    '更多口径: 报价成功后按钮可见且 12 口径齐全',
    '更多口径: 点击展开数值与夹具 quote 一致，再点收起',
    '指标交互: 主图切换/副图增删/悬停/更多口径期间 0 /api 请求、0 pageerror',
    '自选速览: #sdRailToggle 展开/收起左侧自选栏',
    '错误态: kline 503 显示 .sd-chart-error 与 #sdRetry',
    '错误态: 恢复后 #sdRetry 重试成功',
    '主题: 深色切换无错误且 #sdTerminal 可见',
    '主题: 恢复浅色',
    '布局 1440x900: 无横向溢出、图表宽度>0、控件不重叠',
    '布局 1280x800: 无横向溢出、图表宽度>0、控件不重叠',
    '布局 390x844: 无横向溢出、图表宽度>0、控件不重叠、自选速览默认隐藏',
    '盘口: #sdBook 五档与夹具 orderBook 一致或 .sd-book-empty 真实提示',
    '报价: #sdQuotePrice/#sdQuoteChange 与夹具 quote 一致',
    '摘要: [data-sd-summary] 与夹具 quote 字段一致',
    '#sdAddWatch: 点击加入自选不报错',
  ];

  const bootstrap = await check('入口: /#/stock/' + STOCK.code + ' 渲染 #sdTerminal.sd-page 且标题含股票名', async () => {
    const state = await readState(page);
    assert.equal(state.terminal, true, '#sdTerminal.sd-page 未渲染');
    assert.equal(state.hash, '#/stock/' + STOCK.code, '地址不是个股详情路由：' + state.hash);
    assert.ok(state.title.length > 0, '页面标题为空');
    assert.ok(state.chart && state.chart.width > 0 && state.chart.height > 0, '#sdChart 不可见或尺寸为 0');
    return { title: state.title, hash: state.hash };
  }, remoteNames.concat(restNames));

  if (!bootstrap) {
    blocked(remoteNames.concat(restNames), '旧页面/实现未完成：#sdTerminal.sd-page 未渲染');
    return;
  }

  /* ---- 静态 DOM 契约 ---- */
  await check('DOM: #sdChart > canvas 尺寸 > 0', async () => {
    const state = await readState(page);
    assert.ok(state.canvas, '#sdChart 内没有 canvas');
    const direct = await page.evaluate(() => document.querySelectorAll('#sdChart > canvas').length);
    assert.ok(direct >= 1, '#sdChart 未直接包含 canvas 子元素（契约 #sdChart > canvas）');
    assert.ok(state.canvas.width > 0 && state.canvas.height > 0, 'canvas 像素尺寸为 0：' + JSON.stringify(state.canvas));
    assert.ok(state.canvas.css.width > 0 && state.canvas.css.height > 0, 'canvas CSS 尺寸为 0');
    return { directCanvas: direct, canvas: state.canvas };
  });
  await check('DOM: #sdPeriods 九个周期按钮齐全', async () => {
    const state = await readState(page);
    const found = state.periods.map(item => item.period).filter(Boolean);
    for (const period of PERIODS) assert.ok(found.includes(period), '缺少周期按钮 data-period=' + period + '，实际=' + JSON.stringify(found));
    assert.ok(found.length >= PERIODS.length, '周期按钮数量不足：' + found.length);
    return found;
  });
  await check('DOM: #sdOhlc 七个 [data-sd-field] 元素齐全（amount 无真实字段时隐藏/— 均可）', async () => {
    const state = await readState(page);
    const required = ['open', 'high', 'low', 'close', 'change', 'volume', 'amount'];
    for (const field of required) {
      assert.ok(state.fields[field] !== undefined, '#sdOhlc 缺少 data-sd-field=' + field);
      assert.ok(String(state.fields[field]).length > 0, '#sdOhlc 字段 ' + field + ' 为空');
    }
    for (const field of ['open', 'high', 'low', 'close', 'change', 'volume']) {
      assert.notEqual(firstNumber(state.fields[field]), null, '#sdOhlc 字段 ' + field + ' 无数值：' + state.fields[field]);
    }
    // 真实 K 线/分时来源没有逐 bar 成交额：隐藏或显示“—”都算正确边界；只有可见时才要求有数值。
    if (state.amountWrapVisible) assert.notEqual(firstNumber(state.fields.amount), null, 'amount 可见时应有数值：' + state.fields.amount);
    return { fields: state.fields, amountVisible: state.amountWrapVisible };
  });
  await check('DOM: #sdHoverLabel / #sdMainLegend / #sdSubLegends / #sdViewInfo 存在', async () => {
    const state = await readState(page);
    assert.ok(state.view && state.view.length > 0, '#sdViewInfo 缺失或为空');
    assert.ok(state.mainLegend.length >= 2, '#sdMainLegend [data-sd-main-line] 少于两条：' + state.mainLegend.length);
    for (const line of state.mainLegend) assert.notEqual(firstNumber(line.text), null, '#sdMainLegend 线条无数值：' + line.text);
    assert.ok(state.subLegends.length >= 1, '#sdSubLegends 缺少副图图例');
    assert.ok(subLegendText(state, 'MACD'), '默认副图应包含 MACD 图例（#sdMacdLegend）');
    assert.equal(state.viewCount, 1, '#sdViewInfo 应唯一，实际 ' + state.viewCount + ' 个');
    assert.ok(state.hint !== null, '#sdSettingsHint 缺失');
    return { view: state.view, mainLines: state.mainLegend.length, subs: state.subLegends.map(item => item.key) };
  });
  await check('DOM: #sdLatest #sdReset #sdZoomIn #sdZoomOut 存在', async () => {
    const state = await readState(page);
    assert.deepEqual(
      { latest: state.latest, reset: state.reset, zoomIn: state.zoomIn, zoomOut: state.zoomOut },
      { latest: true, reset: true, zoomIn: true, zoomOut: true });
  });
  await check('DOM: 主图/副图指标按钮+菜单 + #sdMainParams + #sdMacdParams 存在', async () => {
    const state = await readState(page);
    assert.equal(state.mainIndicator.exists, true, '#sdMainIndicatorBtn 缺失');
    assert.equal(state.mainIndicator.name, 'MA', '默认主图指标应为 MA：' + state.mainIndicator.name);
    assert.deepEqual(state.mainIndicator.options.map(item => item.key).sort(), ['BBI', 'BOLL', 'EMA', 'MA', 'SMA'],
      '主图菜单选项不全：' + JSON.stringify(state.mainIndicator.options.map(item => item.key)));
    assert.equal(state.subIndicator.exists, true, '#sdSubIndicatorBtn 缺失');
    assert.deepEqual(state.subIndicator.options.map(item => item.key).sort(), ['BIAS', 'CCI', 'KDJ', 'MACD', 'OBV', 'ROC', 'RSI', 'WR'],
      '副图菜单选项不全：' + JSON.stringify(state.subIndicator.options.map(item => item.key)));
    assert.deepEqual(state.mainParams.map(item => item.name), ['ma0', 'ma1', 'ma2'],
      '#sdMainParams 默认 MA 输入不符：' + JSON.stringify(state.mainParams.map(item => item.name)));
    for (const item of state.mainParams) assert.ok(Number(item.value) > 0, '主图参数 ' + item.name + ' 值不合法：' + item.value);
    assert.equal(state.macdParamsVisible, true, '默认选中 MACD 时 #sdMacdParams 应可见');
    assert.ok(state.inputs.fast && Number(state.inputs.fast.value) > 0, '#sdMacdFast 缺失或值不合法');
    assert.ok(state.inputs.slow && Number(state.inputs.slow.value) > 0, '#sdMacdSlow 缺失或值不合法');
    assert.ok(state.inputs.signal && Number(state.inputs.signal.value) > 0, '#sdMacdSignal 缺失或值不合法');
    return { main: state.mainIndicator.name, mainParams: state.mainParams.map(item => item.name), subCount: state.subIndicator.count };
  });
  await check('DOM: #sdMoreMetricsBtn 可见且含 12 项 [data-sd-extra]', async () => {
    const state = await readState(page);
    assert.equal(state.more.exists, true, '#sdMoreMetricsBtn 缺失');
    assert.equal(state.more.visible, true, '#sdMoreMetricsBtn 不可见');
    assert.match(state.more.text, /更多口径（\d+\/12）/, '#sdMoreMetricsBtn 文本不符：' + state.more.text);
    assert.equal(state.more.extraCount, 12, '[data-sd-extra] 应为 12 项，实际 ' + state.more.extraCount);
    assert.equal(state.more.extraVisible, false, '默认 #sdExtraMetrics 应收起');
    return { text: state.more.text, extraCount: state.more.extraCount };
  });
  await check('DOM: #sdQuotePrice #sdQuoteChange #sdQuoteStatus #sdQuoteTime + [data-sd-summary] 有值', async () => {
    const state = await readState(page);
    assert.ok(state.quote.price && firstNumber(state.quote.price) !== null, '#sdQuotePrice 无价格：' + state.quote.price);
    assert.ok(state.quote.change && state.quote.change.length > 0, '#sdQuoteChange 为空');
    assert.ok(state.quote.status && state.quote.status.length > 0, '#sdQuoteStatus 为空');
    assert.ok(state.quote.time && state.quote.time.length > 0, '#sdQuoteTime 为空');
    const summaryKeys = Object.keys(state.summary);
    assert.ok(summaryKeys.length >= 5, '[data-sd-summary] 少于 5 项，实际=' + JSON.stringify(summaryKeys));
    for (const key of summaryKeys) assert.ok(String(state.summary[key]).length > 0, '[data-sd-summary=' + key + '] 为空');
    return { price: state.quote.price, change: state.quote.change, status: state.quote.status, summaryKeys };
  });
  await check('DOM: #sdBook 或 .sd-book-empty 存在', async () => {
    const state = await readState(page);
    assert.ok(state.book || state.bookEmpty, '既无 #sdBook 也无 .sd-book-empty');
    return state.book ? 'orderbook' : ('empty-note: ' + state.bookEmpty);
  });
  await check('DOM: #sdAddWatch / #sdRailToggle / #sdRail 存在', async () => {
    const state = await readState(page);
    assert.equal(state.addWatch, true, '#sdAddWatch 缺失');
    assert.equal(state.railToggle, true, '#sdRailToggle 缺失');
    assert.ok(state.rail, '#sdRail 缺失');
    return { railVisible: state.rail.visible };
  });

  /* ---- 报价/摘要/盘口与夹具数据一致 ---- */
  const quote = await fixtureGet('/api/test/market/quote?code=' + STOCK.code);
  await check('报价: #sdQuotePrice/#sdQuoteChange 与夹具 quote 一致', async () => {
    const state = await readState(page);
    const priceTokens = numbersIn(state.quote.price);
    assert.ok(priceTokens.length, '#sdQuotePrice 无数值：' + state.quote.price);
    assert.ok(near(priceTokens, quote.price, 0.02), '#sdQuotePrice ' + JSON.stringify(priceTokens) + ' 与夹具 ' + quote.price + ' 不一致');
    const changeTokens = numbersIn(state.quote.change);
    assert.ok(changeTokens.length, '#sdQuoteChange 无数值：' + state.quote.change);
    assert.ok(near(changeTokens, quote.change, 0.02) || near(changeTokens, quote.pct, 0.05),
      '#sdQuoteChange ' + JSON.stringify(changeTokens) + ' 与夹具 change=' + quote.change + ' pct=' + quote.pct + ' 不一致');
    return { price: quote.price, change: quote.change, pct: quote.pct };
  });
  await check('摘要: [data-sd-summary] 与夹具 quote 字段一致', async () => {
    const state = await readState(page);
    const mapping = { open: quote.open, high: quote.high, low: quote.low, prev: quote.prev,
      volumeHands: quote.volumeHands, amount: quote.amount, turnover: quote.turnover,
      amplitude: quote.amplitude, pe: quote.pe, pb: quote.pb, mktcap: quote.mktcap };
    const checkedKeys = [];
    for (const [key, expected] of Object.entries(mapping)) {
      const value = state.summary[key];
      if (!value) continue;
      const tokens = numbersIn(value);
      assert.ok(tokens.length, '[data-sd-summary=' + key + '] 无数值：' + value);
      const matches = [1, 1e4, 1e8].some(scale => near(tokens, expected / scale, Math.max(0.02, Math.abs(expected / scale) * 0.02)));
      assert.ok(matches, '[data-sd-summary=' + key + '] ' + JSON.stringify(tokens) + ' 与夹具 ' + expected + ' 不一致');
      checkedKeys.push(key);
    }
    assert.ok(checkedKeys.length >= 3, '可识别的摘要字段过少：' + JSON.stringify(checkedKeys));
    return { checkedKeys };
  });
  await check('盘口: #sdBook 五档与夹具 orderBook 一致或 .sd-book-empty 真实提示', async () => {
    const state = await readState(page);
    if (!state.book) {
      assert.ok(state.bookEmpty, 'quote 提供 orderBook 时页面不应静默缺失盘口');
      throw new Error('夹具 quote 提供 orderBook，但页面显示“未接入”提示：' + state.bookEmpty);
    }
    const text = state.book.text || '';
    const bidPrices = quote.orderBook.bids.map(level => level.price.toFixed(2));
    const askPrices = quote.orderBook.asks.map(level => level.price.toFixed(2));
    const matchedBids = bidPrices.filter(price => text.includes(price)).length;
    const matchedAsks = askPrices.filter(price => text.includes(price)).length;
    assert.ok(matchedBids >= 3, '五档买盘与夹具不一致：文本=' + text.slice(0, 200) + ' 期望买价=' + JSON.stringify(bidPrices));
    assert.ok(matchedAsks >= 3, '五档卖盘与夹具不一致：文本=' + text.slice(0, 200) + ' 期望卖价=' + JSON.stringify(askPrices));
    return { matchedBids, matchedAsks, rows: state.book.rows };
  });
  await check('盘口: 无真实五档时整块收起（无占位文案，图表占满宽度）', async () => {
    const before = await readState(page);
    const beforeWidth = before.canvas ? before.canvas.width : 0;
    const quoteWithoutBook = Object.assign({}, quote, { orderBook: null, orderBookNote: 'fixture: 无真实盘口' });
    await page.route('**/api/market/quote?*', route => route.fulfill({
      status: 200, contentType: 'application/json', body: JSON.stringify(quoteWithoutBook),
    }));
    try {
      await page.reload({ waitUntil: 'domcontentloaded' });
      await waitForTerminal(page);
      await waitChartSettled(page);
      await page.waitForFunction(() => {
        const book = document.querySelector('#sdBook');
        const grid = document.querySelector('#sdGrid');
        return book && book.hidden && grid && grid.classList.contains('sd-book-off');
      }, { timeout: 10000 });
      const hiddenState = await page.evaluate(() => {
        const book = document.querySelector('#sdBook');
        const grid = document.querySelector('#sdGrid');
        const canvas = document.querySelector('#sdChart canvas');
        return {
          bookHidden: !book || book.hidden || getComputedStyle(book).display === 'none',
          bookEmpty: !!document.querySelector('.sd-book-empty'),
          gridClass: grid ? grid.className : '',
          columns: grid ? getComputedStyle(grid).gridTemplateColumns : '',
          canvasWidth: canvas ? canvas.getBoundingClientRect().width : 0,
          bodyText: document.body.innerText || '',
        };
      });
      assert.equal(hiddenState.bookHidden, true, '没有真实五档时 #sdBook 应整块隐藏');
      assert.equal(hiddenState.bookEmpty, false, '没有真实五档时不应再渲染 .sd-book-empty 占位');
      assert.ok(hiddenState.gridClass.includes('sd-book-off'), '#sdGrid 应加 sd-book-off 让图表占满宽度：' + hiddenState.gridClass);
      assert.ok(!/五档盘口未接入|五档行情暂无|逐笔成交、资金流/.test(hiddenState.bodyText), '页面不应出现盘口占位文案');
      assert.ok(hiddenState.canvasWidth > beforeWidth + 100, '盘口收起后图表应明显变宽：' + beforeWidth + ' -> ' + hiddenState.canvasWidth);
      return { beforeWidth, afterWidth: Math.round(hiddenState.canvasWidth), columns: hiddenState.columns };
    } finally {
      await page.unroute('**/api/market/quote?*');
    }
    await page.reload({ waitUntil: 'domcontentloaded' });
    await waitForTerminal(page);
    await waitChartSettled(page);
    await page.waitForFunction(() => {
      const book = document.querySelector('#sdBook');
      return book && !book.hidden && document.querySelectorAll('#sdBook .sd-book-row').length > 0;
    }, { timeout: 10000 });
    const restored = await readState(page);
    assert.equal(restored.book && restored.book.visible, true, '恢复真实盘口后 #sdBook 应重新显示');
    assert.ok(!restored.gridCls.includes('sd-book-off'), '恢复盘口后应移除 sd-book-off：' + restored.gridCls);
  });
  /* ---- 周期切换 ---- */
  for (const period of PERIODS) {
    await check('周期: ' + period + ' 切换（接口查询 + .active + 图表刷新）', async () => {
      const state = await switchPeriod(page, period);
      return { view: state.view, active: period, canvas: state.canvas.width + 'x' + state.canvas.height };
    });
  }

  /* ---- 十字光标 + 指标预计算 ---- */
  const crosshairNames = [
    '十字光标: 不同悬停位置日期与 OHLC 变化',
    '十字光标: OHLC 数据条与夹具 K 线一致',
    '十字光标: 主图 MA 图例值与 Node 预计算一致',
    '十字光标: MACD 图例值与 Node 预计算一致',
    '十字光标: 成交量图例随悬停变化（三窗联动）',
    '十字光标: 仅一个 #sdViewInfo 窗口信息 + canvas 十字光标绘制证据',
  ];
  const crosshairReady = await check('十字光标: 切换到日K 准备', async () => (await switchPeriod(page, 'day')).view);
  if (!crosshairReady) {
    blocked(crosshairNames, '无法切换到日K');
  } else {
    await page.mouse.move(2, 2);
    const cleanShot = await page.screenshot({ clip: await chartBox(page) }).catch(() => null);
    const first = await hoverChart(page, 0.3);
    const second = await hoverChart(page, 0.55);
    const third = await hoverChart(page, 0.8);
    if (cleanShot) {
      const hoverShot = await page.screenshot({ clip: await chartBox(page) }).catch(() => null);
      if (hoverShot) {
        fs.writeFileSync(path.join(SHOTS, 'crosshair-canvas.png'), hoverShot);
        screenshots.push(path.relative(EVIDENCE, path.join(SHOTS, 'crosshair-canvas.png')));
      }
    }
    await screenshot(page, 'desktop-crosshair.png');
    await check('十字光标: 不同悬停位置日期与 OHLC 变化', async () => {
      assert.ok(first.hover && second.hover && third.hover, '#sdHoverLabel 悬停后为空：' + JSON.stringify([first.hover, second.hover, third.hover]));
      assert.notEqual(first.hover, second.hover, '悬停 30% 与 55% 的日期相同：' + first.hover);
      assert.notEqual(second.hover, third.hover, '悬停 55% 与 80% 的日期相同：' + third.hover);
      assert.notDeepEqual(first.fields, third.fields, '不同悬停位置的 #sdOhlc 完全相同');
      return { positions: [first.hover, second.hover, third.hover] };
    });
    await check('十字光标: OHLC 数据条与夹具 K 线一致', async () => {
      const data = await fixtureGet(endpointFor('day'));
      const located = locateBar(data.bars, second);
      assert.notEqual(located.index, null, '无法定位悬停 K 线（hover=' + second.hover + '，fields=' + JSON.stringify(second.fields) + '）');
      const bar = data.bars[located.index];
      const mapping = { open: 'o', high: 'h', low: 'l', close: 'c' };
      for (const [field, key] of Object.entries(mapping)) {
        const shown = firstNumber(second.fields[field]);
        assert.notEqual(shown, null, '#sdOhlc ' + field + ' 无数值：' + second.fields[field]);
        assert.ok(Math.abs(shown - bar[key]) <= 0.03, '#sdOhlc ' + field + '=' + shown + ' 与夹具 ' + bar[key] + ' 不一致');
      }
      return { date: second.hover, bar: { o: bar.o, h: bar.h, l: bar.l, c: bar.c } };
    });
    await check('十字光标: 主图 MA 图例值与 Node 预计算一致', async () => assertMainIndicators(page, second));
    await check('十字光标: MACD 图例值与 Node 预计算一致', async () => assertMacdIndicators(page, second));
    await check('十字光标: 成交量图例随悬停变化（三窗联动）', async () => {
      const values = state => state.vol.map(item => firstNumber(item)).filter(value => value !== null);
      assert.ok(values(second).length >= 2, '#sdVolLegend 悬停后无有效成交量均线值：' + JSON.stringify(second.vol));
      assert.notDeepEqual(values(first), values(third),
        '不同悬停位置成交量图例完全相同，三窗未联动：first=' + JSON.stringify(first.vol) +
        ' second=' + JSON.stringify(second.vol) + ' third=' + JSON.stringify(third.vol) +
        ' labels=' + JSON.stringify([first.hover, second.hover, third.hover]));
      return { first: first.vol, second: second.vol, third: third.vol };
    });
    await check('十字光标: 仅一个 #sdViewInfo 窗口信息 + canvas 十字光标绘制证据', async () => {
      const state = await readState(page);
      assert.equal(state.viewCount, 1, '#sdViewInfo 数量应为 1，实际 ' + state.viewCount);
      assert.ok(state.canvas && state.canvas.width > 0 && state.canvas.height > 0, 'canvas 缺失');
      if (cleanShot) {
        const hoverShot = await page.screenshot({ clip: await chartBox(page) }).catch(() => null);
        assert.ok(hoverShot && !hoverShot.equals(cleanShot), '悬停前后 canvas 像素完全一致（可能未绘制十字光标）');
      }
      return { view: state.view, viewCount: state.viewCount };
    });
  }

  /* ---- 连续拖动 ---- */
  const viewBeforeDrag = (await readState(page)).view;
  const errorsBeforeDrag = pageErrors.length + consoleErrors.length;
  const dragRequests = [];
  const dragBackgroundRequests = [];
  const dragListener = request => {
    try {
      const url = new URL(request.url());
      if (url.origin !== base || !url.pathname.startsWith('/api/')) return;
      if (url.pathname === '/api/market/quote' || url.pathname === '/api/market/snapshot') {
        dragBackgroundRequests.push(url.pathname + url.search);
        return;
      }
      dragRequests.push(url.pathname + url.search);
    } catch {}
  };
  page.on('request', dragListener);
  const dragPoint = await hitCanvas(page, 0.35, 0.22);
  const dragBox = dragPoint.box;
  const dragY = dragPoint.y;
  await page.mouse.move(dragPoint.x, dragY);
  await page.mouse.down();
  for (let i = 1; i <= 24; i++) {
    await page.mouse.move(dragBox.x + dragBox.width * (0.3 + 0.45 * i / 24), dragY);
    await page.waitForTimeout(20);
  }
  await page.mouse.up();
  page.off('request', dragListener);
  await page.waitForTimeout(250);
  const dragState = await readState(page);
  await screenshot(page, 'desktop-after-drag.png');
  await check('拖动: 连续拖动后 #sdViewInfo 区间前移', async () => {
    assert.ok(dragState.view && dragState.view.length, '#sdViewInfo 拖动后为空');
    assert.notEqual(dragState.view, viewBeforeDrag, '拖动 24 次 pointermove 后 #sdViewInfo 未变化');
    const before = parseView(viewBeforeDrag);
    const after = parseView(dragState.view);
    if (before.dates.length && after.dates.length) {
      assert.ok(after.dates[0] <= before.dates[0], '拖动后可见区间未前移：' + before.dates[0] + ' -> ' + after.dates[0]);
    }
    return { before: viewBeforeDrag, after: dragState.view };
  });
  await check('拖动: 拖动期间 0 个 /api 数据请求', async () => {
    assert.deepEqual(dragRequests, [], '拖动期间出现 /api 数据请求：' + JSON.stringify(dragRequests.slice(0, 5)));
    return { requests: 0, backgroundPolls: dragBackgroundRequests.length };
  });
  await check('拖动: 无 console/page error 且无文字选中', async () => {
    assert.equal(pageErrors.length + consoleErrors.length, errorsBeforeDrag, '拖动期间出现页面错误');
    assert.equal(dragState.selection, '', '拖动后 window.getSelection() 非空：' + dragState.selection);
    return 'selection empty';
  });

  await check('滑动: 触控板双指横向滑动平移时间轴（deltaX，不改变缩放）', async () => {
    // 上面拖动后视图在左边界，先向右滑动查看更晚数据，再向左滑动查看更早数据，覆盖双向并避开边界假失败。
    const before = await readState(page);
    const point = await hitCanvas(page, 0.5, 0.3);
    await page.mouse.move(point.x, point.y);
    for (let i = 0; i < 3; i++) await page.mouse.wheel(150, 0);
    await page.waitForTimeout(350);
    const afterRight = await readState(page);
    for (let i = 0; i < 3; i++) await page.mouse.wheel(-150, 0);
    await page.waitForTimeout(350);
    const afterLeft = await readState(page);
    const b = parseView(before.view);
    const r = parseView(afterRight.view);
    const l = parseView(afterLeft.view);
    assert.equal(r.count, b.count, '横向滑动不应改变可见根数（不能被误当成缩放）：' + before.view + ' -> ' + afterRight.view);
    assert.equal(l.count, b.count, '横向滑动不应改变可见根数：' + afterRight.view + ' -> ' + afterLeft.view);
    assert.notEqual(afterRight.view, before.view, '触控板横向右滑后 #sdViewInfo 未变化（未平移时间轴）');
    assert.notEqual(afterLeft.view, afterRight.view, '触控板横向左滑后 #sdViewInfo 未变化（未平移时间轴）');
    if (b.dates.length && r.dates.length && l.dates.length) {
      assert.ok(r.dates[0] > b.dates[0], '横向右滑应查看更晚数据：' + b.dates[0] + ' -> ' + r.dates[0]);
      assert.ok(l.dates[0] < r.dates[0], '横向左滑应查看更早历史：' + r.dates[0] + ' -> ' + l.dates[0]);
    }
    return { before: before.view, right: afterRight.view, left: afterLeft.view };
  });

  /* ---- 滚轮缩放 ---- */
  const zoomNames = ['缩放: 滚轮后 #sdViewInfo 根数变化', '缩放: 指针处日期保持 ±1 根', '缩放: #sdZoomIn / #sdZoomOut 按钮改变根数'];
  const zoomReady = await check('缩放: 切换到日K 准备', async () => (await switchPeriod(page, 'day')).view);
  if (!zoomReady) {
    blocked(zoomNames, '无法切换到日K');
  } else {
    const zoomBefore = await hoverChart(page, 0.5);
    const zoomCountBefore = parseView(zoomBefore.view).count;
    const canvasBeforeZoom = await page.screenshot({ clip: await chartBox(page) }).catch(() => null);
    // 标准方向（鼠标滚轮/触控板一致）：向上滚或双指外扩（deltaY<0）放大，向下滚（deltaY>0）缩小。
    for (let i = 0; i < 4; i++) await page.mouse.wheel(0, -120);
    await page.waitForTimeout(350);
    const zoomAfter = await hoverChart(page, 0.5);
    const zoomCountAfter = parseView(zoomAfter.view).count;
    const canvasAfterZoom = await page.screenshot({ clip: await chartBox(page) }).catch(() => null);
    if (canvasBeforeZoom) fs.writeFileSync(path.join(SHOTS, 'zoom-before.png'), canvasBeforeZoom);
    if (canvasAfterZoom) fs.writeFileSync(path.join(SHOTS, 'zoom-after.png'), canvasAfterZoom);
    screenshots.push(path.relative(EVIDENCE, path.join(SHOTS, 'zoom-before.png')), path.relative(EVIDENCE, path.join(SHOTS, 'zoom-after.png')));
    await check('缩放: 滚轮后 #sdViewInfo 根数变化', async () => {
      assert.ok(zoomCountBefore !== null, '无法从 #sdViewInfo 解析根数：' + zoomBefore.view);
      assert.ok(zoomCountAfter !== null, '缩放后无法从 #sdViewInfo 解析根数：' + zoomAfter.view);
      assert.ok(zoomCountAfter < zoomCountBefore,
        '向上滚/双指外扩（deltaY<0）应为放大（可见根数减少），实际 ' + zoomCountBefore + ' -> ' + zoomCountAfter);
      // 反向：向下滚（deltaY>0）应缩小（可见根数增加）
      const beforeOut = parseView((await readState(page)).view).count;
      for (let i = 0; i < 4; i++) await page.mouse.wheel(0, 120);
      await page.waitForTimeout(350);
      const afterOut = parseView((await readState(page)).view).count;
      assert.ok(beforeOut !== null && afterOut !== null, '反向缩放无法解析根数');
      assert.ok(afterOut > beforeOut,
        '向下滚（deltaY>0）应为缩小（可见根数增加），实际 ' + beforeOut + ' -> ' + afterOut);
      return { before: zoomCountBefore, afterZoomIn: zoomCountAfter, afterZoomOut: afterOut, view: zoomAfter.view };
    });
    await check('缩放: 指针处日期保持 ±1 根', async () => {
      const data = await fixtureGet(endpointFor('day'));
      const beforeBar = locateBar(data.bars, zoomBefore);
      const afterBar = locateBar(data.bars, zoomAfter);
      assert.notEqual(beforeBar.index, null, '缩放前无法定位指针 K 线：' + zoomBefore.hover);
      assert.notEqual(afterBar.index, null, '缩放后无法定位指针 K 线：' + zoomAfter.hover);
      assert.ok(Math.abs(afterBar.index - beforeBar.index) <= 1,
        '缩放锚点漂移：' + beforeBar.index + ' -> ' + afterBar.index + '（' + zoomBefore.hover + ' -> ' + zoomAfter.hover + '）');
      return { beforeIndex: beforeBar.index, afterIndex: afterBar.index };
    });
    await check('缩放: #sdZoomIn / #sdZoomOut 按钮改变根数', async () => {
      const before = parseView((await readState(page)).view);
      await page.locator('#sdZoomIn').click();
      await page.waitForTimeout(250);
      const afterIn = parseView((await readState(page)).view);
      assert.ok(before.count !== null && afterIn.count !== null, '无法解析 #sdViewInfo 根数：' + before.text + ' / ' + afterIn.text);
      assert.notEqual(afterIn.count, before.count, '#sdZoomIn 未改变根数');
      await page.locator('#sdZoomOut').click();
      await page.waitForTimeout(250);
      const afterOut = parseView((await readState(page)).view);
      assert.notEqual(afterOut.count, afterIn.count, '#sdZoomOut 未改变根数');
      return { before: before.count, afterZoomIn: afterIn.count, afterZoomOut: afterOut.count };
    });
  }

  /* ---- 回到最新 / 重置 ---- */
  const latestNames = ['回到最新: #sdLatest 回到最新区间', '重置: #sdReset 恢复默认视图'];
  const latestReady = await check('回到最新: 重新加载并切换到日K', async () => {
    await page.reload({ waitUntil: 'domcontentloaded' });
    await waitForTerminal(page);
    await waitChartSettled(page);
    await switchPeriod(page, 'day');
    return (await readState(page)).view;
  });
  if (!latestReady) {
    blocked(latestNames, '重新加载/切换日K 失败');
  } else {
    const initialView = (await readState(page)).view;
    const pan = async () => {
      const point = await hitCanvas(page, 0.3, 0.22);
      await page.mouse.move(point.x, point.y);
      await page.mouse.down();
      for (let i = 1; i <= 18; i++) {
        await page.mouse.move(point.box.x + point.box.width * (0.3 + 0.5 * i / 18), point.y);
        await page.waitForTimeout(15);
      }
      await page.mouse.up();
      await page.waitForTimeout(200);
    };
    await pan();
    const panned = (await readState(page)).view;
    await page.locator('#sdLatest').click();
    await page.waitForTimeout(350);
    const latestState = await readState(page);
    await check('回到最新: #sdLatest 回到最新区间', async () => {
      assert.notEqual(panned, initialView, '前置拖动未改变视图，无法验证回到最新');
      assert.ok(latestState.view, '#sdLatest 后 #sdViewInfo 为空');
      const data = await fixtureGet(endpointFor('day'));
      const lastDate = data.bars[data.bars.length - 1].d;
      const dates = parseView(latestState.view).dates;
      assert.ok(dates.length === 0 || dates.includes(lastDate) || latestState.view.includes(lastDate),
        '#sdLatest 后可见区间不含最新交易日 ' + lastDate + '：' + latestState.view);
      return { latest: latestState.view };
    });
    await pan();
    const pannedAgain = (await readState(page)).view;
    await page.locator('#sdReset').click();
    await page.waitForTimeout(350);
    const resetState = await readState(page);
    await check('重置: #sdReset 恢复默认视图', async () => {
      assert.notEqual(pannedAgain, initialView, '前置拖动未改变视图，无法验证重置');
      assert.ok(resetState.view, '#sdReset 后 #sdViewInfo 为空');
      assert.equal(resetState.view, initialView, '#sdReset 未恢复默认视图：' + resetState.view + ' vs ' + initialView);
      return { reset: resetState.view };
    });
  }

  /* ---- 主图参数（默认 MA） ---- */
  const mainParamInputsBefore = (await readState(page)).mainParams;
  const originalMaValues = mainParamInputsBefore.map(item => item.value);
  await hoverChart(page, 0.5);
  await check('主图参数: 修改 MA 周期后图例值随之更新且与预计算一致', async () => {
    const target = page.locator('#sdMainParams input[data-main-param="ma0"]');
    const beforeLegend = (await readState(page)).mainLegend.map(item => item.text);
    await target.fill('7');
    await target.dispatchEvent('change');
    await target.blur();
    await page.waitForTimeout(450);
    const state = await hoverChart(page, 0.5);
    const legendText = state.mainLegend.map(item => item.text).join(' | ');
    assert.ok(/MA\s*7(?!\d)/i.test(legendText), '修改 MA1=7 后图例未反映 MA7：' + legendText + '（修改前 ' + beforeLegend.join(' | ') + '）');
    const result = await assertMainIndicators(page, state);
    assert.deepEqual(result.params.slice(0, 3), [7, 10, 20], '主图 MA 参数未生效：' + JSON.stringify(result.params));
    return result;
  });
  await check('主图参数: 非法输入标记 aria-invalid 且有提示', async () => {
    const target = page.locator('#sdMainParams input[data-main-param="ma0"]');
    await target.fill('1'); // 合法区间 2–250 之外
    await target.dispatchEvent('change');
    await target.blur();
    await page.waitForTimeout(350);
    const invalid = await target.getAttribute('aria-invalid');
    assert.equal(invalid, 'true', '主图非法输入未设置 aria-invalid（实际=' + invalid + '）');
    const state = await readState(page);
    assert.ok(state.canvas, '非法输入后图表 canvas 消失');
    assert.ok(state.hint && /主图指标参数无效/.test(state.hint), '非法输入后 #sdSettingsHint 应有主图参数提示：' + JSON.stringify(state.hint));
    await target.fill(originalMaValues[0]);
    await target.dispatchEvent('change');
    await target.blur();
    await page.waitForTimeout(350);
    const restored = await target.getAttribute('aria-invalid');
    assert.notEqual(restored, 'true', '恢复合法值后 aria-invalid 仍为 true');
    return { ariaInvalid: invalid, hint: state.hint };
  });

  /* ---- MACD 参数 ---- */
  const macdInputsBefore = (await readState(page)).inputs;
  const originalFast = macdInputsBefore.fast.value;
  await hoverChart(page, 0.5);
  await check('MACD 参数: 修改 fast 后 DIF/DEA/MACD 与预计算一致', async () => {
    const target = page.locator('#sdMacdFast');
    const before = subLegendText(await readState(page), 'MACD');
    await target.fill('10');
    await target.dispatchEvent('change');
    await target.blur();
    await page.waitForTimeout(450);
    const state = await hoverChart(page, 0.5);
    const modified = subLegendText(state, 'MACD');
    assert.notEqual(modified, before, '修改 MACD fast=10 后图例未变化：' + modified);
    const result = await assertMacdIndicators(page, state);
    assert.equal(result.fast, 10, 'MACD fast 输入未生效：' + result.fast);
    return result;
  });
  await check('MACD 参数: 非法输入标记 aria-invalid 且提示，不崩溃', async () => {
    const target = page.locator('#sdMacdFast');
    await target.fill('300'); // 合法区间 2–200 之外
    await target.dispatchEvent('change');
    await target.blur();
    await page.waitForTimeout(350);
    const invalid = await target.getAttribute('aria-invalid');
    assert.equal(invalid, 'true', 'MACD 非法输入未设置 aria-invalid（实际=' + invalid + '）');
    const state = await readState(page);
    assert.ok(state.canvas, '非法输入后图表 canvas 消失');
    assert.ok(state.hint && /MACD 参数无效/.test(state.hint), '非法输入后 #sdSettingsHint 应有 MACD 参数提示：' + JSON.stringify(state.hint));
    await target.fill(originalFast);
    await target.dispatchEvent('change');
    await target.blur();
    await page.waitForTimeout(350);
    const restored = await target.getAttribute('aria-invalid');
    assert.notEqual(restored, 'true', '恢复合法值后 aria-invalid 仍为 true');
    return { ariaInvalid: invalid, hint: state.hint };
  });

  /* ---- 主图指标选择（MA/EMA/BOLL/BBI/SMA） ---- */
  const indicatorRequests = [];
  const indicatorBackgroundRequests = [];
  const indicatorRequestListener = request => {
    try {
      const url = new URL(request.url());
      if (url.origin !== base || !url.pathname.startsWith('/api/')) return;
      // 后台定时轮询（quote 30s / snapshot）与指标计算无关，单独记录。
      if (url.pathname === '/api/market/quote' || url.pathname === '/api/market/snapshot') {
        indicatorBackgroundRequests.push(url.pathname + url.search);
        return;
      }
      indicatorRequests.push(url.pathname + url.search);
    } catch {}
  };
  const indicatorErrorsBefore = pageErrors.length;
  page.on('request', indicatorRequestListener);
  const MAIN_KEYS = ['MA', 'EMA', 'BOLL', 'BBI', 'SMA'];
  const MAIN_LEGEND_LINES = { MA: 3, EMA: 3, BOLL: 3, BBI: 1, SMA: 1 };
  const MAIN_PARAMS = { MA: ['ma0', 'ma1', 'ma2'], EMA: ['ema0', 'ema1', 'ema2'], BOLL: ['bollPeriod', 'bollMult'], SMA: ['smaPeriod', 'smaWeight'], BBI: [] };
  await check('主图指标: 默认 MA 且菜单 5 个选项（.active/aria-selected）', async () => {
    const state = await readState(page);
    assert.equal(state.mainIndicator.name, 'MA', '默认主图指标应为 MA：' + state.mainIndicator.name);
    assert.equal(state.mainIndicator.disabled, false, '日K 主图按钮不应 disabled');
    assert.deepEqual(state.mainIndicator.options.map(item => item.key).sort(), MAIN_KEYS.slice().sort(),
      '主图菜单选项应为 MA/EMA/BOLL/BBI/SMA：' + JSON.stringify(state.mainIndicator.options.map(item => item.key)));
    const actives = state.mainIndicator.options.filter(item => item.active);
    assert.equal(actives.length, 1, '主图菜单应恰有一个 .active：' + JSON.stringify(actives));
    assert.equal(actives[0].key, 'MA', '主图菜单 .active 应为 MA：' + actives[0].key);
    assert.equal(actives[0].selected, 'true', 'MA aria-selected 应为 true');
    return { name: state.mainIndicator.name, options: state.mainIndicator.options.map(item => item.key) };
  });
  let lastMainLegend = null;
  for (const key of MAIN_KEYS) {
    await check('主图指标: ' + key + ' 切换无错误且图例/参数更新', async () => {
      await page.locator('#sdMainIndicatorBtn').click();
      await page.waitForTimeout(120);
      const opened = await readState(page);
      assert.equal(opened.mainIndicator.menu.hidden, false, '点击 #sdMainIndicatorBtn 后菜单未展开');
      assert.equal(await page.locator('#sdMainIndicatorBtn').getAttribute('aria-expanded'), 'true', '菜单展开时 aria-expanded 应为 true');
      await page.locator('#sdMainIndicatorMenu button[data-main-indicator="' + key + '"]').click();
      await page.waitForTimeout(320);
      const state = await readState(page);
      assert.equal(state.mainIndicator.name, key, '主图指标未切换：' + state.mainIndicator.name);
      assert.equal(state.mainIndicator.menu.hidden, true, '选择后主图菜单应收起');
      assert.equal(await page.locator('#sdMainIndicatorBtn').getAttribute('aria-expanded'), 'false', '选择后 aria-expanded 应为 false');
      const activeKeys = state.mainIndicator.options.filter(item => item.active).map(item => item.key);
      assert.deepEqual(activeKeys, [key], '主图菜单 .active 应为 ' + key + '：' + JSON.stringify(activeKeys));
      assert.equal(state.mainIndicator.options.find(item => item.key === key).selected, 'true', key + ' aria-selected 应为 true');
      assert.equal(state.mainLegend.length, MAIN_LEGEND_LINES[key], key + ' 图例线条数应为 ' + MAIN_LEGEND_LINES[key] + '：' + state.mainLegend.length);
      for (const line of state.mainLegend) assert.notEqual(firstNumber(line.text), null, key + ' 图例无数值：' + line.text);
      assert.deepEqual(state.mainParams.map(item => item.name), MAIN_PARAMS[key], key + ' 参数输入应为 ' + JSON.stringify(MAIN_PARAMS[key]) + '：' + JSON.stringify(state.mainParams.map(item => item.name)));
      assert.equal(state.mainParamsVisible, true, key + ' 下 #sdMainParams 应可见');
      assert.equal(state.errorVisible, false, key + ' 切换后图表错误：' + state.error);
      const legendTexts = state.mainLegend.map(item => item.text);
      if (lastMainLegend) assert.notDeepEqual(legendTexts, lastMainLegend, key + ' 切换后 #sdMainLegend 未变化：' + JSON.stringify(legendTexts));
      lastMainLegend = legendTexts;
      if (key === 'BOLL') {
        await ensureCanvasInView(page);
        await page.waitForTimeout(120);
        await screenshot(page, 'desktop-main-boll.png');
      }
      return { key, legend: legendTexts, params: state.mainParams.map(item => item.name) };
    });
  }
  await check('主图指标: BOLL 图例值与 Node 预计算一致', async () => {
    const state = await selectMainIndicator(page, 'BOLL');
    const hovered = await hoverChart(page, 0.5);
    assert.equal(state.mainIndicator.name, 'BOLL', 'BOLL 未选中');
    return await assertMainIndicators(page, hovered);
  });
  await check('主图指标: 恢复默认 MA', async () => {
    const state = await selectMainIndicator(page, 'MA');
    assert.equal(state.mainIndicator.name, 'MA', '未恢复 MA：' + state.mainIndicator.name);
    assert.equal(state.mainLegend.length, 3, '恢复 MA 后图例线条数应为 3');
    return 'MA';
  });

  /* ---- 副图指标（默认 MACD，最多 3 个） ---- */
  const paneHeights = {};
  await check('副图指标: 默认 MACD 且 #sdMacdParams 可见', async () => {
    const state = await readState(page);
    assert.equal(state.subIndicator.count, '1', '默认副图数量应为 1：' + state.subIndicator.count);
    assert.deepEqual(state.subLegends.map(item => item.key), ['MACD'], '默认副图应仅 MACD：' + JSON.stringify(state.subLegends.map(item => item.key)));
    assert.equal(state.macdParamsVisible, true, '默认选中 MACD 时 #sdMacdParams 应可见');
    assert.ok(!/sd-panes-[23]/.test(state.chartCls), '1 个副图时不应有 sd-panes-2/3 类：' + state.chartCls);
    paneHeights['1'] = state.canvasHeight;
    assert.ok(state.canvasHeight > 100, 'canvas 高度异常：' + state.canvasHeight);
    return { count: state.subIndicator.count, height: state.canvasHeight };
  });
  await check('副图指标: 增加 KDJ 得到 2 个副图（sd-panes-2，canvas 增高）', async () => {
    const state = await toggleSubIndicator(page, 'KDJ');
    assert.equal(state.subIndicator.count, '2', '增加 KDJ 后副图数量应为 2：' + state.subIndicator.count);
    assert.ok(/\bsd-panes-2\b/.test(state.chartCls), '2 个副图时 #sdChart 应有 sd-panes-2：' + state.chartCls);
    assert.deepEqual(state.subLegends.map(item => item.key), ['MACD', 'KDJ'], '副图图例应为 MACD/KDJ：' + JSON.stringify(state.subLegends.map(item => item.key)));
    paneHeights['2'] = state.canvasHeight;
    assert.ok(state.canvasHeight > paneHeights['1'], '2 副图 canvas 未增高：' + paneHeights['1'] + ' -> ' + state.canvasHeight);
    return { count: state.subIndicator.count, height: state.canvasHeight, chartCls: state.chartCls };
  });
  await check('副图指标: 增加 RSI 得到 3 个副图（sd-panes-3，canvas 继续增高）', async () => {
    const state = await toggleSubIndicator(page, 'RSI');
    assert.equal(state.subIndicator.count, '3', '增加 RSI 后副图数量应为 3：' + state.subIndicator.count);
    assert.ok(/\bsd-panes-3\b/.test(state.chartCls), '3 个副图时 #sdChart 应有 sd-panes-3：' + state.chartCls);
    assert.deepEqual(state.subLegends.map(item => item.key), ['MACD', 'KDJ', 'RSI'], '副图图例应为 MACD/KDJ/RSI：' + JSON.stringify(state.subLegends.map(item => item.key)));
    paneHeights['3'] = state.canvasHeight;
    assert.ok(state.canvasHeight > paneHeights['2'], '3 副图 canvas 未继续增高：' + paneHeights['2'] + ' -> ' + state.canvasHeight);
    await ensureCanvasInView(page);
    await page.waitForTimeout(150);
    await screenshot(page, 'desktop-3-subs.png');
    return { count: state.subIndicator.count, height: state.canvasHeight, chartCls: state.chartCls };
  });
  await check('副图指标: 第 4 个被拦截（最多 3 个）', async () => {
    const state = await toggleSubIndicator(page, 'BIAS');
    assert.equal(state.subIndicator.count, '3', '第 4 个不应加入：' + state.subIndicator.count);
    assert.ok((state.hint || '').includes('最多选择 3 个'), '#sdSettingsHint 应提示最多选择 3 个：' + JSON.stringify(state.hint));
    assert.equal(state.subIndicator.options.filter(item => item.active).length, 3, '副图菜单应恰有 3 个激活项');
    assert.ok(!state.subLegends.some(item => item.key === 'BIAS'), 'BIAS 不应出现在副图图例中');
    return { count: state.subIndicator.count, hint: state.hint };
  });
  await check('副图指标: 菜单 aria-checked/.active 与数量同步', async () => {
    const state = await readState(page);
    const active = state.subIndicator.options.filter(item => item.active);
    assert.deepEqual(active.map(item => item.key), ['MACD', 'KDJ', 'RSI'], '副图激活项不符：' + JSON.stringify(active.map(item => item.key)));
    for (const item of active) assert.equal(item.checked, 'true', item.key + ' aria-checked 应为 true');
    assert.equal(state.subIndicator.options.filter(item => item.checked === 'true').length, 3, 'aria-checked=true 应恰有 3 个');
    return { active: active.map(item => item.key) };
  });
  await check('副图指标: KDJ/RSI 图例值与 Node 预计算一致', async () => {
    const state = await hoverChart(page, 0.5);
    const result = await assertSubIndicators(page, state, ['KDJ', 'RSI']);
    return result;
  });
  await check('副图指标: 副图 pane 十字光标联动图例（滚动后悬停）', async () => {
    const first = await hoverChartExact(page, 0.35, 0.9);
    const data = await fixtureGet(endpointFor('day'));
    const firstLoc = locateBar(data.bars, first);
    assert.notEqual(firstLoc.index, null, '副图 pane 悬停未定位到 K 线：hover=' + first.hover);
    const firstSubs = (first.subLegends || []).map(item => item.text);
    assert.ok(firstSubs.length >= 3, '副图 pane 悬停后副图图例不足：' + JSON.stringify(firstSubs));
    const second = await hoverChartExact(page, 0.7, 0.9);
    const secondLoc = locateBar(data.bars, second);
    assert.notEqual(secondLoc.index, null, '副图 pane 第二次悬停未定位到 K 线：hover=' + second.hover);
    assert.notEqual(firstLoc.index, secondLoc.index, '副图 pane 不同 x 未切换 K 线：' + first.hover + ' / ' + second.hover);
    assert.notDeepEqual((second.subLegends || []).map(item => item.text), firstSubs, '副图 pane 悬停后副图图例未变化');
    await assertSubIndicators(page, second, ['KDJ', 'RSI']);
    return { first: first.hover, second: second.hover, chartCls: first.chartCls };
  });
  await check('副图指标: 移除 MACD 后 #sdMacdParams 隐藏，重新添加恢复', async () => {
    const removed = await toggleSubIndicator(page, 'MACD');
    assert.equal(removed.subIndicator.count, '2', '移除 MACD 后副图数量应为 2：' + removed.subIndicator.count);
    assert.deepEqual(removed.subLegends.map(item => item.key), ['KDJ', 'RSI'], '移除 MACD 后副图图例应为 KDJ/RSI：' + JSON.stringify(removed.subLegends.map(item => item.key)));
    assert.equal(removed.macdParamsVisible, false, '移除 MACD 后 #sdMacdParams 应隐藏');
    const added = await toggleSubIndicator(page, 'MACD');
    assert.equal(added.subIndicator.count, '3', '重新添加 MACD 后副图数量应为 3：' + added.subIndicator.count);
    assert.equal(added.macdParamsVisible, true, '重新添加 MACD 后 #sdMacdParams 应可见');
    assert.ok(added.subLegends.some(item => item.key === 'MACD'), '重新添加后应有 MACD 图例');
    return { afterRemove: removed.subLegends.map(item => item.key), afterAdd: added.subLegends.map(item => item.key) };
  });
  await check('副图指标: 恢复默认仅 MACD', async () => {
    await toggleSubIndicator(page, 'KDJ');
    const state = await toggleSubIndicator(page, 'RSI');
    assert.equal(state.subIndicator.count, '1', '恢复后副图数量应为 1：' + state.subIndicator.count);
    assert.deepEqual(state.subLegends.map(item => item.key), ['MACD'], '恢复后应仅 MACD：' + JSON.stringify(state.subLegends.map(item => item.key)));
    assert.ok(!/sd-panes-[23]/.test(state.chartCls), '恢复后不应有 pane 类：' + state.chartCls);
    assert.equal(state.canvasHeight, paneHeights['1'], '恢复后 canvas 高度应回到 1 副图高度：' + state.canvasHeight + ' vs ' + paneHeights['1']);
    return { height: state.canvasHeight };
  });

  /* ---- 更多口径 ---- */
  const EXTRA_KEYS = ['average', 'volumeRatio', 'limitUp', 'limitDown', 'totalShares', 'floatShares', 'bps', 'peDynamic', 'peStatic', 'peTTM', 'pb', 'roe'];
  await check('更多口径: 报价成功后按钮可见且 12 口径齐全', async () => {
    const state = await readState(page);
    assert.equal(state.more.visible, true, '#sdMoreMetricsBtn 不可见');
    assert.match(state.more.text, /更多口径（\d+\/12）/, '按钮文本不符：' + state.more.text);
    assert.equal(Number(state.more.text.match(/（(\d+)\/12）/)[1]), 12, '可用口径应 12/12：' + state.more.text);
    assert.deepEqual(Object.keys(state.extras).sort(), EXTRA_KEYS.slice().sort(), '口径字段不符：' + JSON.stringify(Object.keys(state.extras)));
    for (const key of EXTRA_KEYS) assert.notEqual(String(state.extras[key]).trim(), '—', '口径 ' + key + ' 为 —');
    assert.equal(state.more.expanded, 'false', '初始 aria-expanded 应为 false');
    assert.equal(state.more.extraVisible, false, '初始 #sdExtraMetrics 应隐藏');
    return { text: state.more.text, keys: Object.keys(state.extras) };
  });
  await check('更多口径: 点击展开数值与夹具 quote 一致，再点收起', async () => {
    await page.locator('#sdMoreMetricsBtn').click();
    await page.waitForTimeout(300);
    const opened = await readState(page);
    assert.equal(opened.more.extraVisible, true, '点击后 #sdExtraMetrics 未展开');
    assert.equal(opened.more.expanded, 'true', '展开后 aria-expanded 应为 true');
    const mapping = {
      average: quote.average, volumeRatio: quote.volumeRatio, limitUp: quote.limitUp, limitDown: quote.limitDown,
      bps: quote.bps, peDynamic: quote.peDynamic, peStatic: quote.peStatic, peTTM: quote.peTTM, pb: quote.pb, roe: quote.roe,
    };
    for (const key of EXTRA_KEYS) {
      const tokens = numbersIn(opened.extras[key]);
      assert.ok(tokens.length, '口径 ' + key + ' 无数值：' + opened.extras[key]);
      if (key === 'totalShares' || key === 'floatShares') {
        const expected = quote[key] / 1e8;
        assert.ok(near(tokens, expected, Math.max(0.02, Math.abs(expected) * 0.02)), '口径 ' + key + ' ' + JSON.stringify(tokens) + ' 与夹具 ' + expected + '亿股 不一致');
      } else {
        const expected = mapping[key];
        assert.ok(near(tokens, expected, Math.max(0.02, Math.abs(expected) * 0.01)), '口径 ' + key + ' ' + JSON.stringify(tokens) + ' 与夹具 ' + expected + ' 不一致');
      }
    }
    await screenshot(page, 'desktop-more-metrics.png');
    await page.locator('#sdMoreMetricsBtn').click();
    await page.waitForTimeout(300);
    const closed = await readState(page);
    assert.equal(closed.more.extraVisible, false, '再次点击后 #sdExtraMetrics 未收起');
    assert.equal(closed.more.expanded, 'false', '收起后 aria-expanded 应为 false');
    return { text: opened.more.text, extras: EXTRA_KEYS.length };
  });

  page.off('request', indicatorRequestListener);
  await check('指标交互: 主图切换/副图增删/悬停/更多口径期间 0 /api 请求、0 pageerror', async () => {
    assert.deepEqual(indicatorRequests, [], '指标交互期间出现 /api 数据请求（指标应全部本地计算）：' + JSON.stringify(indicatorRequests.slice(0, 5)));
    assert.equal(pageErrors.length, indicatorErrorsBefore, '指标交互期间出现 page error');
    return { requests: indicatorRequests.length, backgroundPolls: indicatorBackgroundRequests.length, pageErrors: pageErrors.length - indicatorErrorsBefore };
  });

  /* ---- 主题 ---- */
  await check('主题: 深色切换无错误且 #sdTerminal 可见', async () => {
    const before = await readState(page);
    const errorsBefore = pageErrors.length + consoleErrors.length;
    await page.locator('#themeToggle').click();
    await page.waitForTimeout(400);
    const darkened = await readState(page);
    assert.notEqual(darkened.theme, before.theme, '#themeToggle 未切换 data-theme（' + before.theme + ' -> ' + darkened.theme + '）');
    assert.equal(darkened.theme, 'dark', '切换后 data-theme 不是 dark：' + darkened.theme);
    assert.equal(darkened.terminal, true, '深色主题下 #sdTerminal 消失');
    assert.equal(pageErrors.length + consoleErrors.length, errorsBefore, '深色切换出现页面错误');
    await scrollMainToTop(page);
    await screenshot(page, 'desktop-dark-1440x900.png');
    return { theme: darkened.theme, bodyBg: darkened.bodyBg };
  });
  await check('主题: 恢复浅色', async () => {
    await page.locator('#themeToggle').click();
    await page.waitForTimeout(350);
    const state = await readState(page);
    assert.equal(state.theme, 'light', '恢复后 data-theme 不是 light：' + state.theme);
    await scrollMainToTop(page);
    await screenshot(page, 'desktop-light-final.png');
    return state.theme;
  });

  /* ---- 自选速览 / 加入自选（放到主题之后，避免 toast 遮挡控件） ---- */
  await check('自选速览: #sdRailToggle 展开/收起左侧自选栏', async () => {
    const before = await readState(page);
    assert.equal(await page.locator('#sdRailToggle').getAttribute('aria-pressed'), 'false', '自选速览初始 aria-pressed 应为 false');
    await page.locator('#sdRailToggle').click();
    await page.waitForTimeout(300);
    const opened = await readState(page);
    assert.ok(/sd-rail-open/.test(opened.gridCls || '') || (opened.rail && opened.rail.visible),
      '点击 #sdRailToggle 后自选速览未展开：' + JSON.stringify({ grid: opened.gridCls, rail: opened.rail }));
    await page.locator('#sdRailToggle').click();
    await page.waitForTimeout(300);
    const closed = await readState(page);
    assert.ok(!/sd-rail-open/.test(closed.gridCls || ''), '再次点击后自选速览未收起：' + closed.gridCls);
    return { before: before.gridCls, opened: opened.gridCls, closed: closed.gridCls };
  });
  await check('#sdAddWatch: 点击加入自选不报错', async () => {
    const beforeErrors = pageErrors.length;
    await page.locator('#sdAddWatch').click();
    await page.waitForTimeout(2200); // 等 toast 消失，避免遮挡后续控件
    assert.equal(pageErrors.length, beforeErrors, '#sdAddWatch 点击后出现页面错误');
    return 'clicked';
  });

  /* ---- 盘口截图 ---- */
  const bookLocator = page.locator('#sdBook').first();
  if (await bookLocator.count() > 0) {
    const bookBox = await bookLocator.boundingBox().catch(() => null);
    if (bookBox) await screenshot(page, 'orderbook.png', { clip: bookBox });
  } else {
    await screenshot(page, 'orderbook.png');
  }

  /* ---- 错误态 + 重试 ---- */
  await check('错误态: 切换到日K 后注入 kline 503', async () => {
    await switchPeriod(page, 'day');
    return 'day';
  });
  let failKline = true;
  const failingRoute = route => {
    if (failKline) {
      suppressExpectedNetworkErrors = true;
      return route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ code: 'DATA_UNAVAILABLE', message: 'fixture forced 503' }) });
    }
    return route.continue();
  };
  const klineRoutePattern = /\/api\/market\/kline\?/;
  await page.route(klineRoutePattern, failingRoute);
  await page.locator('#sdPeriods button[data-period="week"]').click().catch(() => {});
  const errorShown = await page.waitForFunction(() => {
    const node = document.querySelector('.sd-chart-error');
    return !!(node && !node.hidden && node.getClientRects().length > 0 && getComputedStyle(node).display !== 'none');
  }, null, { timeout: 12000 }).then(() => true).catch(() => false);
  await screenshot(page, 'error-state.png');
  await check('错误态: kline 503 显示 .sd-chart-error 与 #sdRetry', async () => {
    assert.equal(errorShown, true, 'kline 503 后 .sd-chart-error 未显示');
    const state = await readState(page);
    assert.equal(state.errorVisible, true, '.sd-chart-error 不可见');
    assert.ok(state.error && state.error.length > 0, '.sd-chart-error 文本为空');
    assert.equal(state.retryVisible, true, '错误态 #sdRetry 不可见');
    return { error: state.error.slice(0, 160) };
  });
  failKline = false;
  suppressExpectedNetworkErrors = false;
  await check('错误态: 恢复后 #sdRetry 重试成功', async () => {
    await page.locator('#sdRetry').click();
    await page.waitForFunction(() => {
      const node = document.querySelector('.sd-chart-error');
      const view = document.querySelector('#sdViewInfo');
      return !(node && !node.hidden && node.getClientRects().length) && view && view.textContent.trim() && !/正在/.test(view.textContent);
    }, null, { timeout: 12000 });
    const state = await readState(page);
    assert.equal(state.errorVisible, false, '重试成功后错误容器仍可见');
    assert.ok(state.view && state.view.length > 0, '重试后 #sdViewInfo 为空');
    assert.ok(state.canvas && state.canvas.width > 0, '重试后 canvas 尺寸为 0');
    assert.equal(state.retryVisible, false, '重试成功后 #sdRetry 仍可见');
    await screenshot(page, 'retry-success.png');
    return 'retry ok: ' + state.view;
  });
  await page.unroute(klineRoutePattern, failingRoute);

  /* ---- 布局 1440/1280/390 ---- */
  for (const [width, height] of [[1440, 900], [1280, 800], [390, 844]]) {
    const label = width + 'x' + height;
    await check('布局 ' + label + ': 无横向溢出、图表宽度>0、控件不重叠' + (width <= 430 ? '、自选速览默认隐藏' : ''), async () => {
      const context = await newContext({
        viewport: { width, height }, isMobile: width <= 430, hasTouch: width <= 430,
      });
      try {
        const localPage = await context.newPage();
        track(localPage, 'layout-' + label);
        await gotoStock(localPage);
        await waitChartSettled(localPage);
        await waitQuoteLoaded(localPage).catch(() => {});
        const state = await readState(localPage);
        layoutRecords[label] = { overflow: state.overflow, chart: state.chart, canvas: state.canvas, quote: state.quote, periods: state.periods, rail: state.rail, theme: state.theme };
        assert.equal(state.terminal, true, '#sdTerminal 未渲染');
        assert.ok(state.chart && state.chart.width > 0 && state.chart.height > 0, '#sdChart 宽度/高度为 0');
        assert.ok(state.canvas && state.canvas.width > 0 && state.canvas.height > 0, 'canvas 尺寸为 0');
        const overflow = state.overflow;
        assert.ok(overflow.docWidth <= overflow.innerWidth + 1, '页面横向溢出：docWidth=' + overflow.docWidth + ' > innerWidth=' + overflow.innerWidth);
        if (overflow.main) assert.ok(overflow.main.scrollWidth <= overflow.main.clientWidth + 1, '#main 横向溢出');
        if (overflow.terminal) assert.ok(overflow.terminal.scrollWidth <= overflow.terminal.clientWidth + 1, '#sdTerminal 横向溢出');
        const controlSelectors = ['#sdPeriods', '#sdViewInfo', '#sdLatest', '#sdReset', '#sdZoomIn', '#sdZoomOut',
          '#sdMainIndicatorBtn', '#sdSubIndicatorBtn', '#sdMainParams', '#sdMacdParams', '#sdMoreMetricsBtn',
          '#sdAddWatch', '#sdRailToggle', '#sdChart', '#sdBook'];
        const boxes = await localPage.evaluate(selectors => {
          const result = {};
          for (const selector of selectors) {
            const node = document.querySelector(selector);
            if (!node) { result[selector] = null; continue; }
            const style = getComputedStyle(node);
            const rect = node.getBoundingClientRect();
            const visible = style.display !== 'none' && style.visibility !== 'hidden' && rect.width > 0 && rect.height > 0;
            result[selector] = visible ? { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom, width: rect.width, height: rect.height } : null;
          }
          return result;
        }, controlSelectors);
        const overlaps = [];
        const present = controlSelectors.filter(selector => boxes[selector]);
        for (let i = 0; i < present.length; i++) {
          for (let j = i + 1; j < present.length; j++) {
            const a = boxes[present[i]], b = boxes[present[j]];
            const overlapX = Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left));
            const overlapY = Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
            const area = overlapX * overlapY;
            const smaller = Math.min(a.width * a.height, b.width * b.height);
            if (area > smaller * 0.2) overlaps.push(present[i] + ' × ' + present[j] + ' overlap=' + Math.round(area));
          }
        }
        assert.deepEqual(overlaps, [], '关键控件重叠：' + overlaps.join(' | '));
        if (width <= 430) {
          assert.ok(!state.rail || state.rail.visible === false, '窄屏 #sdRail 应默认隐藏，实际 visible=' + (state.rail && state.rail.visible));
          await screenshot(localPage, 'layout-' + label + '.png');
        } else {
          await screenshot(localPage, 'layout-' + label + '.png');
        }
        return { chart: state.chart, canvas: state.canvas, rail: state.rail };
      } finally {
        await context.close();
      }
    });
  }

  /* ---- 移动端触控 ---- */
  await checkMobileTouch();

  /* ---- 性能观察 ---- */
  if (!skipPerf) await measurePerformance(page);

  return page;
}

/* ------------------------------------ 入口 ----------------------------------- */
(async () => {
  const startedAt = new Date().toISOString();
  try {
    base = await fixtureReady();
    browser = await chromium.launch({ headless: true, ...LAUNCH });
    apiContext = await browser.newContext();
    requestContext = apiContext.request;

    if (!dashboardOnly) {
      const context = await newContext({ viewport: { width: 1440, height: 900 } });
      try {
        await runDesktop(context);
        await checkDashboardRegression();
        await checkDashboardStockEntry();
        await checkOldPageBeforeScreenshot();
        await check('全局: 无外部网络请求', async () => {
          assert.deepEqual(externalRequests, [], '出现外部请求：' + JSON.stringify(externalRequests.slice(0, 5)));
          return 'external requests = 0';
        });
        await check('全局: 无 console/page error', async () => {
          assert.deepEqual(pageErrors, [], '出现 page error：' + JSON.stringify(pageErrors.slice(0, 5)));
          assert.deepEqual(consoleErrors, [], '出现 console error：' + JSON.stringify(consoleErrors.slice(0, 5)));
          return 'errors = 0';
        });
      } finally {
        await context.close();
      }
    } else {
      await checkDashboardRegression();
      await checkDashboardStockEntry();
      await checkOldPageBeforeScreenshot();
    }
  } catch (error) {
    checks.push({ name: 'harness 执行', pass: false, error: String((error && error.message) || error) });
    console.error(error);
  } finally {
    const passed = checks.filter(item => item.pass).length;
    const failed = checks.length - passed;
    const report = {
      startedAt, finishedAt: new Date().toISOString(), base, stock: STOCK.code,
      mockOnly: true, externalRequests: externalRequests.length,
      totals: { checks: checks.length, passed, failed },
      checks, consoleErrors, pageErrors, externalRequests, screenshots,
      layoutRecords, performance: performanceReport,
    };
    fs.writeFileSync(path.join(RUN, 'report.json'), JSON.stringify(report, null, 2));
    fs.writeFileSync(path.join(RUN, 'failures.json'), JSON.stringify(checks.filter(item => !item.pass), null, 2));
    if (browser) await browser.close().catch(() => {});
    if (fixture) fixture.kill();
    fixtureLog.end();
    console.log(JSON.stringify({
      run: path.relative(ROOT, RUN), checks: checks.length, passed, failed,
      failures: checks.filter(item => !item.pass).map(item => ({ name: item.name, error: item.error })),
      screenshots, performance: performanceReport,
    }, null, 2));
    if (failed) process.exitCode = 1;
  }
})();
