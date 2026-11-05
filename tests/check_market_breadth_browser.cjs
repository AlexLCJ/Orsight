/* Optional local geometry check. Uses an installed Playwright and an isolated fixture. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const readline = require('node:readline');
const { chromium } = require(process.env.TA_PLAYWRIGHT_MODULE || 'playwright');
const ROOT = path.resolve(__dirname, '..');
const output = path.join(ROOT, '.cache', 'market-breadth-browser');
fs.mkdirSync(output, { recursive: true });
const fixture = spawn(process.env.TA_TEST_PYTHON || 'python3', ['-m', 'tests.market_browser_fixture'], {
  cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...process.env, TA_BROWSER_FIXTURE_DIR: fs.mkdtempSync(path.join(output, 'fixture-')) },
});
fixture.stderr.on('data', () => {});
let browser;
const records = [];
async function geometry(page) {
  return page.evaluate(() => {
    const box = node => {
      const r = node.getBoundingClientRect();
      return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, center: (r.left + r.right) / 2, width: r.width };
    };
    const track = document.querySelector('.live-breadth-track');
    const foot = document.querySelector('.live-breadth-foot');
    return {
      track: box(track), segments: [...track.children].map(box),
      labels: [...foot.querySelectorAll('span')].map(n => ({ ...box(n), hidden: n.hidden, text: n.textContent })),
      anchors: [...foot.querySelectorAll('i')].map(box),
    };
  });
}
function check(g, counts, name) {
  for (let i = 0; i < 3; i++) {
    const label = g.labels[i];
    assert.equal(label.hidden, counts[i] === 0, name + ': zero segments have no positional label');
    if (!counts[i]) continue;
    const wanted = Math.min(g.track.right - label.width / 2,
      Math.max(g.track.left + label.width / 2, g.segments[i].center));
    assert.ok(Math.abs(label.center - wanted) < 1.1,
      name + ': ' + label.text + ' must follow its segment center, got ' + label.center + ', expected ' + wanted);
    assert.ok(label.left >= g.track.left - 1 && label.right <= g.track.right + 1, name + ': label stays inside track edges');
    if (g.anchors.length) assert.ok(Math.abs(g.anchors[i].left - g.segments[i].center) < 1.1, name + ': leader points to real segment');
  }
  const visible = g.labels.filter(n => !n.hidden);
  visible.forEach((a, i) => visible.slice(i + 1).forEach(b => {
    assert.ok(a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top, name + ': labels must not overlap');
  }));
}
(async () => {
  const base = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Fixture timeout')), 30000);
    fixture.once('error', reject);
    fixture.once('exit', code => reject(new Error('Fixture exited ' + code)));
    readline.createInterface({ input: fixture.stdout }).on('line', line => {
      try { const r = JSON.parse(line); if (r.port) { clearTimeout(timer); resolve('http://127.0.0.1:' + r.port); } } catch {}
    });
  });
  browser = await chromium.launch(process.env.TA_CHROMIUM ? { executablePath: process.env.TA_CHROMIUM } : {});
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, reducedMotion: 'reduce' });
  let counts = [4869, 85, 624];
  const errors = [];
  const page = await context.newPage();
  page.on('pageerror', e => errors.push(e.message));
  await context.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== base) return route.abort();
    if (url.pathname === '/api/market/snapshot') {
      const response = await route.fetch();
      const data = await response.json();
      data.summary = { ...data.summary, up: counts[0], flat: counts[1], down: counts[2] };
      data.quotedStocks = counts.reduce((a, b) => a + b, 0);
      return route.fulfill({ response, json: data });
    }
    return route.continue();
  });
  for (const [name, values] of [['up-heavy', [4869, 85, 624]], ['down-heavy', [1, 1, 9998]], ['balanced', [1, 1, 1]], ['no-flat', [5000, 0, 500]], ['empty', [0, 0, 0]]]) {
    counts = values;
    await page.goto(base + '/?breadth=' + name + '#/market/dashboard');
    await page.locator('.live-breadth-track').waitFor();
    for (const width of [1440, 390, 1280]) {
      await page.setViewportSize({ width, height: 1000 });
      await page.waitForTimeout(180); // Allow ResizeObserver and existing page entry motion to settle.
      const g = await geometry(page);
      check(g, counts, name + '/' + width);
      records.push({ name, width, counts: [...counts], ...g });
      if (name === 'up-heavy' && width !== 1280) await page.locator('.live-breadth-panel').screenshot({ path: path.join(output, name + '-' + width + '.png') });
    }
  }
  assert.deepEqual(errors, []);
  fs.writeFileSync(path.join(output, 'geometry.json'), JSON.stringify(records, null, 2));
  console.log('PASS: ' + records.length + ' distribution/viewport checks; no overlapping or misplaced labels; no page errors.');
})().catch(error => { console.error(error); process.exitCode = 1; }).finally(async () => {
  if (browser) await browser.close();
  fixture.kill('SIGTERM');
});
