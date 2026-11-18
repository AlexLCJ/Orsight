/* Source-backed definition interactions. --live checks the actual 8765 product without model calls. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { createInterface } = require('node:readline');
const { chromium } = require(process.env.TA_PLAYWRIGHT_MODULE || 'playwright');
const live = process.argv.includes('--live');
const artifacts = path.resolve(live ? 'docs/assets/acceptance/agent-market-2026-11-18' : '.cache/agent-design-browser');
fs.mkdirSync(artifacts, { recursive: true });
const errors = [],
  checks = [];
let browser, fixture;
function ready() {
  if (live) return Promise.resolve('http://127.0.0.1:8765');
  const dir = fs.mkdtempSync(path.join(artifacts, 'fixture-'));
  fixture = spawn('python', ['-m', 'tests.market_browser_fixture'], {
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, TA_BROWSER_FIXTURE_DIR: dir }
  });
  return new Promise((resolve, reject) => {
    const lines = createInterface({ input: fixture.stdout });
    const timer = setTimeout(() => reject(new Error('Fixture readiness timeout')), 30000);
    fixture.once('exit', () => reject(new Error('Fixture exited')));
    lines.on('line', (line) => {
      try {
        const data = JSON.parse(line);
        if (data.mock) {
          clearTimeout(timer);
          lines.close();
          resolve('http://127.0.0.1:' + data.port);
        }
      } catch {}
    });
  });
}
async function noOverflow(page) {
  assert.equal(
    await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
    true,
    'page stays within viewport; only graph canvas scrolls'
  );
}
async function check(base, width) {
  const context = await browser.newContext({ viewport: { width, height: 1000 }, reducedMotion: 'reduce' });
  const page = await context.newPage();
  page.on('pageerror', (e) => errors.push(e.message));
  const requests = [];
  page.on('request', (r) => {
    if (r.method() !== 'GET') requests.push(new URL(r.url()).pathname);
  });
  try {
    await page.goto(base + '/#/agent/market?tab=teams');
    await page.locator('.am-grid > .ad-card').nth(1).waitFor();
    assert.equal(await page.locator('.am-grid > .ad-card').count(), 2);
    await noOverflow(page);
    await page.screenshot({ path: path.join(artifacts, 'market-' + width + '.png'), fullPage: true });
    await page.locator('[data-entry-id="full-research"] .ad-card-main').click();
    await page.locator('#amTeamMembers [data-entry-id="ta-news"]').waitFor();
    for (const [id, count] of [
      ['risk', 4],
      ['researchers', 3],
      ['trading', 1],
      ['analysts', 4]
    ]) {
      await page.locator('.ad-card-main[data-network-group="' + id + '"]').click();
      assert.equal(await page.locator('#amTeamMembers .ad-card').count(), count);
      assert.equal(await page.locator('[data-network-wire="' + id + '"].is-selected').count(), 1);
    }
    await page.screenshot({ path: path.join(artifacts, 'team-' + width + '.png'), fullPage: true });
    await page.locator('#amTeamMembers [data-entry-id="ta-news"] .ad-card-main').click();
    await page.locator('#adInspector h2').filter({ hasText: '新闻分析师' }).waitFor();
    const employee = page.locator('.ad-model-node .ad-card');
    if (width > 760) {
      assert.equal(await employee.locator('.ad-card-use').evaluate((n) => getComputedStyle(n).opacity), '0');
      await employee.hover();
    }
    assert.equal(await employee.locator('.ad-card-use').evaluate((n) => getComputedStyle(n).opacity), '1');
    await page.locator('[data-canvas-zoom="in"]').click();
    assert.equal(await page.locator('.ad-canvas').getAttribute('data-scale'), '1.1');
    await page.locator('[data-canvas-zoom="fit"]').click();
    assert.ok(Number(await page.locator('.ad-canvas').getAttribute('data-scale')) <= 1);
    await page.locator('[data-canvas-zoom="reset"]').click();
    assert.equal(await page.locator('.ad-canvas').getAttribute('data-scale'), '1');
    await page.locator('[data-work-node="input"]').click();
    assert.equal(await page.locator('#adInspector h2').innerText(), '研究输入');
    assert.equal(await page.locator('[data-work-wire="input"].is-selected').count(), 1);
    await page.locator('[data-work-node="tool:get_news"]').click();
    assert.equal(await page.locator('#adInspector h2').innerText(), '公司新闻');
    assert.equal(await page.locator('#adInspector .ad-param').count(), 4);
    assert.match(await page.locator('#adInspector').innerText(), /研究任务/);
    assert.match(await page.locator('#adInspector').innerText(), /模型参数/);
    await page.locator('[data-work-node="model"]').click();
    await page.mouse.move(0, 0);
    await noOverflow(page);
    await page.screenshot({ path: path.join(artifacts, 'flow-' + width + '.png'), fullPage: true });
    await page.locator('.ad-model-node [data-agent-tab="tools"]').click();
    assert.equal(await page.locator('.ad-tabs [data-agent-tab="tools"]').getAttribute('aria-selected'), 'true');
    if (width > 1200) {
      const canvas = await page.locator('.ad-viewport').boundingBox();
      const inspector = await page.locator('#adInspector').boundingBox();
      assert.ok(inspector.x >= canvas.x + canvas.width, 'desktop tool inspector sits beside the canvas');
    }
    await page.locator('[data-work-node="tool:get_macro_indicators"]').click();
    assert.equal(await page.locator('#adInspector h2').innerText(), '宏观指标');
    assert.equal(await page.locator('[data-work-wire="tool:get_macro_indicators"].is-selected').count(), 1);
    await noOverflow(page);
    await page.screenshot({ path: path.join(artifacts, 'tools-' + width + '.png'), fullPage: true });
    await page.locator('.ad-tabs [data-agent-tab="prompt"]').click();
    await page.locator('[data-prompt-block="task"]').click();
    assert.match(await page.locator('.ad-prompt-document pre').innerText(), /news researcher/);
    assert.ok((await page.locator('.ad-prompt-document mark').count()) > 0);
    await page.locator('[data-prompt-view="raw"]').click();
    assert.match(await page.locator('.ad-prompt-document').innerText(), /Today's date/);
    await page.locator('[data-prompt-view="blocks"]').click();
    await page.locator('[data-prompt-block="context"]').click();
    await noOverflow(page);
    await page.screenshot({ path: path.join(artifacts, 'prompt-' + width + '.png'), fullPage: true });
    if (width === 1440) {
      const members = (await (await context.request.get(base + '/api/agent/market/teams/full-research')).json()).entry
        .members;
      for (const id of members.map((m) => m.id).concat('default-assistant')) {
        await page.goto(base + '/#/agent/market/agents/' + id);
        await page.locator('.ad-flow-canvas').waitFor();
        await page.locator('.ad-tabs [data-agent-tab="tools"]').click();
        await page.locator('.ad-tools-canvas,.ad-dependencies').waitFor();
        await page.locator('.ad-tabs [data-agent-tab="prompt"]').click();
        await page.locator('.ad-prompt-document pre').waitFor();
        await page.locator('[data-prompt-block]').first().click();
        assert.ok((await page.locator('.ad-prompt-document pre').innerText()).length > 20);
      }
      checks.push('all 13 canonical Agent definitions: flow, dependencies and source Prompt');
      await page.goto(base + '/#/agent/market/agents/ta-sentiment');
      await page.locator('.ad-canvas-note').waitFor();
      assert.match(await page.locator('.ad-canvas-note').innerText(), /先取资料/);
      assert.equal(await page.locator('.ad-loop-wire').count(), 0);
      await page.screenshot({ path: path.join(artifacts, 'sentiment-prefetch.png'), fullPage: true });
      await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'));
      await page.goto(base + '/#/agent/market/agents/ta-news?view=tools');
      await page.locator('.ad-tools-canvas').waitFor();
      await page.screenshot({ path: path.join(artifacts, 'tools-dark.png'), fullPage: true });
    }
    assert.equal(
      requests.filter((p) => /\/message|\/research\/runs$/.test(p)).length,
      0,
      'browsing never invokes a model'
    );
    if (!live) {
      await page.goto(base + '/#/agent');
      await page.locator('#agQuestion').fill('DESIGN_DRAFT_' + width);
      await page.locator(width > 960 ? '.ag-market-entry' : '.ag-market-shortcut').click();
      const card = page.locator('.am-grid [data-entry-id="full-research"]');
      await card.waitFor();
      if (width > 760) await card.hover();
      await card.locator('.ad-card-use').click();
      await page.locator('#agQuestion').waitFor();
      assert.equal(await page.locator('#agQuestion').inputValue(), 'DESIGN_DRAFT_' + width);
      assert.equal(await page.locator('#agModeName').innerText(), 'TradingAgents');
      await page.goto(base + '/#/agent/market/agents/ta-news');
      await page.locator('.ad-model-node').waitFor();
      if (width > 760) await page.locator('.ad-model-node .ad-card').hover();
      await page.locator('.ad-model-node [data-design-use]').click();
      await page.locator('#agQuestion').waitFor();
      assert.equal(await page.locator('#agQuestion').inputValue(), 'DESIGN_DRAFT_' + width);
      assert.equal(await page.locator('#agModeName').innerText(), 'TradingAgents');
      const calls = await (await context.request.get(base + '/api/test/calls')).json();
      assert.equal(calls.calls, 0);
      checks.push(
        width + ': both market and role hover actions select the real team and preserve draft, zero model calls'
      );
    }
    checks.push(
      width + ': directory, 4 group cards, role node, linked wires, tool ports, Prompt composition, no page overflow'
    );
  } finally {
    await context.close();
  }
}
(async () => {
  try {
    const base = await ready();
    browser = await chromium.launch({
      headless: true,
      ...(process.env.TA_CHROMIUM ? { executablePath: process.env.TA_CHROMIUM } : {})
    });
    for (const width of [1440, 1280, 390]) await check(base, width);
    assert.deepEqual(errors, []);
    const report = { base, live, checks, errors, modelCalls: 0 };
    fs.writeFileSync(path.join(artifacts, 'design-report.json'), JSON.stringify(report, null, 2));
    console.log(JSON.stringify(report));
  } catch (e) {
    console.error(e);
    process.exitCode = 1;
  } finally {
    if (browser) await browser.close();
    if (fixture) fixture.kill();
  }
})();
