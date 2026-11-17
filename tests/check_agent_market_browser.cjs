/* Optional local browser gate. Supply an already-installed Playwright module. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const readline = require('node:readline');
const { chromium } = require(process.env.TA_PLAYWRIGHT_MODULE || 'playwright');
// Optional: point at an already-installed Chrome instead of Playwright's bundled build.
const LAUNCH = process.env.TA_CHROMIUM ? { executablePath: process.env.TA_CHROMIUM } : {};

const ROOT = path.resolve(__dirname, '..');
const ARTIFACTS = path.join(ROOT, '.cache', 'agent-market-browser');
fs.mkdirSync(ARTIFACTS, { recursive: true });
const fixtureDir = fs.mkdtempSync(path.join(ARTIFACTS, 'fixture-'));
const fixture = spawn(process.env.TA_TEST_PYTHON || 'python', ['-m', 'tests.market_browser_fixture'], {
  cwd: ROOT, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...process.env, PYTHONUTF8: '1', TA_BROWSER_FIXTURE_DIR: fixtureDir },
});
const errors = [], external = [], checks = [], layoutChecks = [];
const layoutOnly = process.argv.includes('--layout-only');
const frameOnly = process.argv.includes('--frame-only');
const backtestOnly = process.argv.includes('--backtest-only');
const marketOnly = process.argv.includes('--market-only');
let browser;

function ready() {
  return new Promise((resolve, reject) => {
    const lines = readline.createInterface({ input: fixture.stdout });
    const timer = setTimeout(() => reject(new Error('Browser fixture readiness timed out')), 30000);
    fixture.once('error', reject);
    fixture.once('exit', () => reject(new Error('Browser fixture stopped before readiness')));
    lines.on('line', line => {
      try {
        const value = JSON.parse(line);
        if (value.mock === true && Number.isInteger(value.port)) {
          clearTimeout(timer); lines.close(); resolve('http://127.0.0.1:' + value.port);
        }
      } catch {}
    });
  });
}
async function waitCards(page, count) {
  await page.waitForFunction(expected => {
    const node = document.querySelector('#amResults');
    const kind = new URLSearchParams(location.hash.split('?')[1] || '').get('tab') || 'teams';
    const cards = node && [...node.querySelectorAll('.am-card')];
    return node && node.getAttribute('aria-busy') === 'false' && cards.length === expected &&
      cards.every(card => card.getAttribute('href').includes('/agent/market/' + kind + '/'));
  }, count);
}
async function openPicker(page, kind) {
  if (!(await page.locator('#agToolsMenu').isVisible())) await page.locator('#agAdd').click();
  const category = page.locator('[data-picker-kind="' + kind + '"]');
  if (await category.getAttribute('aria-expanded') !== 'true') await category.click();
  await page.locator('#agPicker-' + kind).waitFor();
  await page.waitForFunction(k => !document.querySelector('#agPicker-' + k)?.textContent.includes('正在加载'), kind);
}
async function noOverflow(page) {
  const result = await page.evaluate(() => {
    const page = document.querySelector('.am-page') || document.querySelector('.ag-stage') || document.querySelector('.ag-config-page');
    const ok = document.documentElement.scrollWidth <= window.innerWidth + 1 && (!page || page.scrollWidth <= page.clientWidth + 1);
    const wide = ok ? [] : Array.from((page || document.body).querySelectorAll('*')).filter(node => {
      const rect = node.getBoundingClientRect();
      return rect.width && rect.right > window.innerWidth + 1;
    }).slice(-3).map(node => node.tagName + '.' + node.className + ' right=' + Math.round(node.getBoundingClientRect().right));
    return { ok, wide };
  });
  assert.equal(result.ok, true, 'the active page must not overflow horizontally: ' + result.wide.join(' | '));
}
async function checkLayout(base, width, height) {
  const context = await browser.newContext({ viewport: { width, height }, reducedMotion: 'reduce' });
  await context.route('**/*', route => {
    if (new URL(route.request().url()).origin === base) return route.continue();
    external.push(route.request().url());
    return route.abort();
  });
  const page = await context.newPage();
  page.on('pageerror', error => errors.push(error.message));
  try {
    await page.goto(base + '/#/agent', { waitUntil: 'networkidle' });
    const geometry = await page.evaluate(() => {
      function box(selector) {
        const rect = document.querySelector(selector).getBoundingClientRect();
        return { top: rect.top, bottom: rect.bottom, left: rect.left, right: rect.right, width: rect.width, height: rect.height };
      }
      return {
        stage: box('#agStage'), header: box('.ag-chat-header'), feed: box('#agFeed'),
        dock: box('.ag-compose-dock'), compose: box('.ag-compose'), welcome: box('.ag-chat-welcome'),
        heading: box('.ag-chat-welcome h1'), lastPrompt: box('.ag-prompt-list button:last-child'),
        send: box('#agSend'), input: box('#agQuestion'),
      };
    });
    const snapshot = { width, height, geometry };
    fs.writeFileSync(path.join(ARTIFACTS, 'layout-' + width + 'x' + height + '.json'), JSON.stringify(snapshot, null, 2));
    await page.screenshot({ path: path.join(ARTIFACTS, 'layout-' + width + 'x' + height + '.png') });
    assert.ok(geometry.stage.bottom <= height + 1, 'workspace cannot extend below the viewport');
    assert.ok(geometry.header.bottom <= geometry.feed.top + 1, 'header and feed must have separate rows');
    assert.ok(geometry.feed.bottom <= geometry.dock.top + 1, 'feed must never sit behind the composer');
    assert.ok(geometry.dock.bottom <= height + 1, 'composer must remain within the viewport');
    assert.ok(geometry.compose.width <= 754, 'composer must use the narrower shared content column');
    assert.ok(Math.abs(geometry.heading.left - geometry.compose.left) <= 2, 'welcome and composer must align');
    await noOverflow(page);
    const prompt = await page.evaluate(() => {
      const buttons = [...document.querySelectorAll('.ag-prompt-list button')];
      const questions = [...document.querySelectorAll('.ag-prompt-question')];
      const feed = document.querySelector('#agFeed').getBoundingClientRect();
      const dock = document.querySelector('.ag-compose-dock').getBoundingClientRect();
      return {
        count: questions.length,
        questions: questions.map((node, index) => {
          const rect = node.getBoundingClientRect();
          const style = getComputedStyle(node);
          const button = buttons[index];
          return { display: style.display, whiteSpace: style.whiteSpace, visibility: style.visibility,
            height: rect.height, scrollWidth: node.scrollWidth, clientWidth: node.clientWidth,
            scrollHeight: node.scrollHeight, clientHeight: node.clientHeight,
            text: node.textContent.trim(), expected: button ? (button.getAttribute('data-example') || '').trim() : '' };
        }),
        feed: { top: feed.top, bottom: feed.bottom }, dock: { top: dock.top, bottom: dock.bottom },
      };
    });
    assert.equal(prompt.count, 3, 'three recommendation questions must be present');
    prompt.questions.forEach((item, index) => {
      assert.notEqual(item.display, 'none', 'recommendation question ' + index + ' must not be display:none');
      assert.notEqual(item.visibility, 'hidden', 'recommendation question ' + index + ' must not be visibility:hidden');
      assert.ok(item.height > 0, 'recommendation question ' + index + ' must have a positive height');
      assert.equal(item.whiteSpace, 'normal', 'recommendation question ' + index + ' must wrap naturally');
      assert.ok(item.scrollWidth <= item.clientWidth + 1, 'recommendation question ' + index + ' must not be horizontally clipped');
      assert.ok(item.scrollHeight <= item.clientHeight + 1, 'recommendation question ' + index + ' must not be vertically clipped');
      assert.equal(item.text, item.expected, 'recommendation question ' + index + ' must expose its full text');
    });
    await page.locator('.ag-prompt-list button').last().scrollIntoViewIfNeeded();
    assert.equal(await page.locator('.ag-prompt-list button').last().isVisible(), true);
    const lastPrompt = await page.evaluate(() => {
      const rect = document.querySelector('.ag-prompt-list button:last-child').getBoundingClientRect();
      const feed = document.querySelector('#agFeed').getBoundingClientRect();
      const dock = document.querySelector('.ag-compose-dock').getBoundingClientRect();
      return { top: rect.top, bottom: rect.bottom, feedTop: feed.top, feedBottom: feed.bottom, dockTop: dock.top };
    });
    assert.ok(lastPrompt.top >= lastPrompt.feedTop - 1, 'the last recommendation must scroll into the feed');
    assert.ok(lastPrompt.bottom <= lastPrompt.feedBottom + 1, 'the last recommendation must be visible in the feed');
    assert.ok(lastPrompt.bottom <= lastPrompt.dockTop + 1, 'the composer must not cover the last recommendation');
    snapshot.readability = Object.assign({}, prompt, { lastPrompt: lastPrompt });
    fs.writeFileSync(path.join(ARTIFACTS, 'layout-' + width + 'x' + height + '.json'), JSON.stringify(snapshot, null, 2));
    if ((width === 390 && height === 600) || (width === 1440 && height === 960)) {
      await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'));
      await page.waitForTimeout(80);
      const dark = await page.evaluate(() => {
        const nodes = [...document.querySelectorAll('.ag-prompt-question')];
        return { count: nodes.length, visible: nodes.every(node => {
          const rect = node.getBoundingClientRect(); const style = getComputedStyle(node);
          return style.display !== 'none' && style.visibility !== 'hidden' && rect.height > 0;
        }) };
      });
      assert.equal(dark.count, 3, 'dark mode must keep all three recommendation questions');
      assert.equal(dark.visible, true, 'dark mode must keep recommendation questions readable');
      await page.screenshot({ path: path.join(ARTIFACTS, 'layout-dark-' + width + 'x' + height + '.png') });
      await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'light'));
    }
    await page.locator('#agQuestion').fill('LONG_DRAFT '.repeat(80));
    await page.waitForFunction(() => {
      const input = document.querySelector('#agQuestion'), dock = document.querySelector('.ag-compose-dock');
      return input.offsetHeight <= 161 && dock.getBoundingClientRect().bottom <= window.innerHeight + 1;
    });
    await noOverflow(page);
    await page.locator('#agModel').click();
    const menu = await page.locator('#agModelMenu').boundingBox();
    assert.ok(menu && menu.x >= -1 && menu.x + menu.width <= width + 1, 'model menu must fit horizontally');
    assert.ok(menu.y >= 55 && menu.y + menu.height <= height + 1, 'model menu must fit below the global header');
    layoutChecks.push({ width, height, check: 'aligned compact composer, no overlap/clipping, long draft and usable model menu', pass: true });
  } finally {
    await context.close();
  }
}
async function checkNeoData(base) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
  await context.route('**/*', route => {
    if (new URL(route.request().url()).origin === base) return route.continue();
    external.push(route.request().url());
    return route.abort();
  });
  const page = await context.newPage();
  page.on('pageerror', error => errors.push(error.message));
  const counts = async () => (await context.request.get(base + '/api/test/calls')).json();
  try {
    const before = await counts();
    await page.goto(base + '/#/agent/market/skills/neodata-financial-search', { waitUntil: 'networkidle' });
    await page.locator('#amCredToken').waitFor();
    assert.equal(await page.locator('[data-entry-toggle]').isChecked(), true, 'adapted Skill is on by default');
    assert.ok((await page.locator('.am-readiness').innerText()).includes('凭证'));
    await page.locator('#amCredToken').fill('FAKE-NEODATA-TOKEN-FOR-BROWSER-TESTING');
    await page.locator('[data-cred-save]').click();
    await page.locator('#amCredState').filter({ hasText: '已保存凭证' }).waitFor();
    assert.ok(!(await page.content()).includes('FAKE-NEODATA-TOKEN-FOR-BROWSER-TESTING'), 'credential is never rendered');
    await page.locator('.am-switch').click();
    await page.locator('.am-readiness .am-status-disabled').waitFor();
    await page.goto(base + '/#/agent', { waitUntil: 'networkidle' });
    await openPicker(page, 'skills');
    assert.equal(await page.locator('[data-picker-entry="neodata-financial-search"]').isDisabled(), true, 'disabled Skill cannot be selected');
    await page.goto(base + '/#/agent/market/skills/neodata-financial-search', { waitUntil: 'networkidle' });
    await page.locator('.am-switch').click();
    await page.locator('.am-readiness .am-status-available').waitFor();
    await page.goto(base + '/#/agent', { waitUntil: 'networkidle' });
    await openPicker(page, 'skills');
    assert.equal(await page.locator('[data-picker-entry="neodata-financial-search"]').getAttribute('aria-pressed'), 'true');
    await page.keyboard.press('Escape');
    await page.screenshot({ path: path.join(ARTIFACTS, 'neodata-composer.png') });
    await page.locator('#agQuestion').fill('NeoData question');
    await page.locator('#agSend').click();
    assert.equal(await page.locator('#agQuestion').inputValue(), '', 'sent text leaves the composer');
    await page.locator('.ag-answer-body').filter({ hasText: 'MOCK_BROWSER_ANSWER' }).waitFor();
    await page.locator('.ag-chat-sources').filter({ hasText: 'NeoData' }).waitFor();
    let now = await counts();
    assert.equal(now.neodataCalls, before.neodataCalls + 1);
    assert.equal(now.calls, before.calls + 1);
    assert.ok(now.lastPrompt.includes('DATA_BEGIN NeoData'), 'model receives quoted NeoData material');
    await openPicker(page, 'skills');
    await page.locator('[data-picker-entry="neodata-financial-search"]').click();
    await page.keyboard.press('Escape');
    await page.locator('#agQuestion').fill('FAIL_PLEASE model only');
    await page.locator('#agSend').click();
    await page.locator('.ag-answer-error').last().waitFor();
    assert.equal(await page.locator('#agQuestion').inputValue(), '', 'a failed send must not leave its text in the composer');
    now = await counts();
    assert.equal(now.neodataCalls, before.neodataCalls + 1, 'skipped Skill is not queried');
    await page.locator('.ag-edit-failed').last().click();
    assert.equal(await page.locator('#agQuestion').inputValue(), 'FAIL_PLEASE model only', 'editing is an explicit action');
    await page.screenshot({ path: path.join(ARTIFACTS, 'neodata-conversation.png') });
    checks.push({ width: 1440, check: 'NeoData default-on switch, local credential, per-message skip, quoted retrieval and empty composer after send', pass: true });
  } finally {
    await context.close();
  }
}
async function checkTeam(base, width) {
  const context = await browser.newContext({ viewport: { width, height: 900 }, reducedMotion: 'reduce' });
  await context.route('**/*', route => {
    if (new URL(route.request().url()).origin === base) return route.continue();
    external.push(route.request().url());
    return route.abort();
  });
  const page = await context.newPage();
  page.on('pageerror', error => errors.push(error.message));
  const counts = async () => (await context.request.get(base + '/api/test/calls')).json();
  try {
    const before = await counts();
    await page.goto(base + '/#/agent/market/teams/full-research', { waitUntil: 'networkidle' });
    await page.locator('.am-team-title .am-status-available').waitFor();
    await page.locator('[data-use-entry]').click();
    await page.locator('#agHarness.active').waitFor();
    assert.equal(await page.locator('#agTradeDate').count(), 0);
    assert.equal(await page.locator('#agHarnessLabel').innerText(), 'TradingAgents');
    await page.locator('#agQuestion').fill('600519');
    await page.locator('#agSend').click();
    await page.locator('.modal [data-yes]').click();
    await page.locator('.ar-card .ar-status-complete').waitFor({ timeout: 30000 });
    assert.equal(await page.locator('.ar-role[data-role]').count(), 12, 'all twelve role reports are expandable');
    assert.ok((await page.locator('.ar-decision').innerText()).includes('持有'));
    await page.locator('.ar-role[data-role="ta-trader"] summary').click();
    assert.ok((await page.locator('.ar-role[data-role="ta-trader"] .ag-answer-body').innerText()).includes('FIXTURE ta-trader'));
    assert.equal(await page.locator('#agQuestion').inputValue(), '');
    await noOverflow(page);
    await page.screenshot({ path: path.join(ARTIFACTS, 'team-run-' + width + '.png'), fullPage: false });
    const after = await counts();
    assert.equal(after.calls, before.calls, 'the team run never goes through the ordinary Q&A model path');
    await page.goto(base + '/#/agent/market/agents/ta-trader', { waitUntil: 'networkidle' });
    await page.locator('.am-readiness .am-status-in_team').waitFor();
    checks.push({ width, check: 'full team selectable, cost confirmation, 12 role reports from the run, rating and in-team member status', pass: true });
  } finally {
    await context.close();
  }
}
function skillZip() {
  // Minimal stored (uncompressed) ZIP with SKILL.md and a script that must be skipped.
  const files = [['SKILL.md', '---\nname: Browser Check\ndescription: 浏览器测试方法\n---\n步骤'], ['run.sh', 'echo no']];
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc32 = buf => { let c = 0xffffffff; for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const locals = [], centrals = [];
  let offset = 0;
  for (const [name, text] of files) {
    const nameBuf = Buffer.from(name), data = Buffer.from(text), crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(nameBuf.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6); central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20); central.writeUInt32LE(data.length, 24); central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, nameBuf, data); centrals.push(central, nameBuf);
    offset += 30 + nameBuf.length + data.length;
  }
  const centralBuf = Buffer.concat(centrals), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(centralBuf.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, centralBuf, end]);
}
async function checkSkillsAndConfiguration(base) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 860 }, reducedMotion: 'reduce' });
  await context.route('**/*', route => {
    if (new URL(route.request().url()).origin === base) return route.continue();
    external.push(route.request().url());
    return route.abort();
  });
  const page = await context.newPage();
  page.on('pageerror', error => errors.push(error.message));
  const counts = async () => (await context.request.get(base + '/api/test/calls')).json();
  try {
    await page.goto(base + '/#/agent', { waitUntil: 'networkidle' });
    await openPicker(page, 'skills');
    assert.equal(await page.locator('[data-picker-entry="earnings-analysis"]').getAttribute('aria-pressed'), 'false', 'methods are off until a keyword or a click');
    await page.locator('#agQuestion').fill('宁德时代三季报的利润质量怎么样');
    await openPicker(page, 'skills');
    assert.equal(await page.locator('[data-picker-entry="earnings-analysis"]').getAttribute('aria-pressed'), 'true');
    await page.keyboard.press('Escape');
    const before = await counts();
    await page.locator('#agSend').click();
    await page.locator('.ag-used').waitFor();
    assert.equal(await page.locator('.ag-used').getAttribute('open'), null, 'evidence details are collapsed initially');
    await page.locator('.ag-used summary').click();
    assert.ok((await page.locator('.ag-used').innerText()).includes('方法 Skill · 财报业绩解读'));
    const after = await counts();
    assert.equal(after.calls, before.calls + 1);
    assert.ok(after.lastPrompt.includes('研究方法 Skill：财报业绩解读'), 'the method reaches the model prompt');
    assert.equal(await page.locator('#agQuestion').inputValue(), '');

    await page.locator('#agQuestion').fill('帮我关闭可比公司分析');
    await page.locator('#agSend').click();
    await page.locator('.modal [data-yes]').click();
    await page.locator('.ag-config-note').last().waitFor();
    assert.ok((await page.locator('#agFeed').innerText()).includes('已停用「可比公司分析」'));
    assert.equal((await counts()).calls, after.calls, 'switching by chat never calls the model');
    await openPicker(page, 'skills');
    assert.equal(await page.locator('[data-picker-entry="comps-analysis"]').isDisabled(), true);
    await page.keyboard.press('Escape');
    await page.locator('#agQuestion').fill('启用可比公司分析');
    await page.locator('#agSend').click();
    await page.locator('.modal [data-yes]').click();
    await openPicker(page, 'skills');
    assert.equal(await page.locator('[data-picker-entry="comps-analysis"]').isDisabled(), false);
    await page.keyboard.press('Escape');
    await noOverflow(page);
    await page.screenshot({ path: path.join(ARTIFACTS, 'method-skills.png') });

    await page.goto(base + '/#/agent/market?tab=skills', { waitUntil: 'networkidle' });
    await page.locator('#amImportFile').setInputFiles({ name: 'browser.zip', mimeType: 'application/zip', buffer: skillZip() });
    await page.locator('.am-import-review').waitFor();
    assert.ok((await page.locator('.am-import-review').innerText()).includes('run.sh'));
    assert.ok((await page.locator('.am-readiness').innerText()).includes('待审核'));
    await page.locator('[data-approve-import]').click();
    await page.locator('.modal [data-yes]').click();
    await page.locator('.am-readiness .am-status-available').waitFor();
    await page.locator('[data-delete-import]').click();
    await page.locator('.modal [data-yes]').click();
    await page.waitForURL(/tab=skills/);
    await waitCards(page, 3);
    assert.equal((await counts()).calls, after.calls, 'import and review never call the model');
    checks.push({ width: 1280, check: 'method Skill auto-selection reaches the prompt, chat-based switching and controlled Skill import', pass: true });
  } finally {
    await context.close();
  }
}
async function checkResearchTimeout(base) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
  await context.route('**/*', route => {
    if (new URL(route.request().url()).origin === base) return route.continue();
    external.push(route.request().url());
    return route.abort();
  });
  const page = await context.newPage();
  page.on('pageerror', error => errors.push(error.message));
  try {
    await page.goto(base + '/#/agent/market/teams/full-research', { waitUntil: 'networkidle' });
    await page.locator('[data-use-entry]').click();
    await page.locator('#agQuestion').fill('STALL');
    await page.locator('#agSend').click();
    assert.ok((await page.locator('.modal').innerText()).includes('4096 Token/次'));
    assert.ok((await page.locator('.modal').innerText()).includes('金额未知'));
    await page.locator('.modal [data-yes]').click();
    await page.locator('.ar-card .ar-status-partial').waitFor({ timeout: 30000 });
    assert.equal(await page.locator('.ar-role[data-role]').count(), 1, 'completed role survives the timeout');
    assert.ok((await page.locator('.ar-card').innerText()).includes('研究达到本次时限'));
    assert.equal(await page.locator('[data-cancel-run]').count(), 0);
    const id = await page.locator('.ar-card').getAttribute('data-run-card');
    const result = await (await context.request.get(base + '/api/agent/research/runs/' + id)).json();
    assert.equal(result.run.error.code, 'TIMEOUT');
    assert.equal(result.run.usage.modelCalls, 1);
    assert.equal(result.run.limits.timeoutSeconds, 2, 'test-only deadline was frozen at submission');
    assert.equal(result.run.limits.outputTokensPerCall, 4096);
    assert.equal(result.run.limits.sdkRetries, 0);
    assert.ok(!('timeoutRequested' in result.run));
    await noOverflow(page);
    await page.screenshot({ path: path.join(ARTIFACTS, 'research-timeout.png') });
    checks.push({ width: 1440, check: 'silent stalled worker stops, partial report/usage survive and limits are disclosed', pass: true });
  } finally {
    await context.close();
  }
}
async function checkMarketFrame(base, width) {
  const context = await browser.newContext({ viewport: { width, height: 960 }, reducedMotion: 'reduce' });
  const delays = {};
  await context.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== base) { external.push(route.request().url()); return route.abort(); }
    // Hold a chosen category response so a late payload can be raced against the next click.
    // The catalog API takes ?kind=; ?tab= is only the hash route.
    const kind = url.searchParams.get('kind');
    if (url.pathname === '/api/agent/market' && delays[kind] > 0) {
      delays[kind] -= 1;
      await new Promise(resolve => setTimeout(resolve, 650));
    }
    return route.continue();
  });
  const page = await context.newPage();
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  try {
    await page.goto(base + '/#/agent/market?tab=teams', { waitUntil: 'networkidle' });
    await waitCards(page, 1);
    await page.evaluate(() => {
      const nodes = () => ({
        nav: document.querySelector('#mainNav'),
        page: document.querySelector('#amPage'),
        header: document.querySelector('.am-header'),
        tabs: document.querySelector('.am-tabs'),
        filters: document.querySelector('#amFilters'),
        search: document.querySelector('#amSearch'),
        status: document.querySelector('#amStatus'),
        results: document.querySelector('#amResults'),
      });
      window.__amFrame = nodes();
      window.__amRemoved = [];
      new MutationObserver(records => {
        for (const record of records) {
          for (const node of record.removedNodes) {
            if (node.nodeType === 1 && (node.id === 'amPage' || node.id === 'amResults' ||
              (node.classList && (node.classList.contains('am-header') || node.classList.contains('am-tabs'))))) {
              window.__amRemoved.push(node.id || node.className);
            }
          }
        }
      }).observe(document.querySelector('#main'), { childList: true, subtree: true });
    });

    await page.locator('.am-tabs a[href*="tab=agents"]').click();
    await waitCards(page, 1);
    const replaced = await page.evaluate(() => {
      const now = {
        nav: document.querySelector('#mainNav'),
        page: document.querySelector('#amPage'),
        header: document.querySelector('.am-header'),
        tabs: document.querySelector('.am-tabs'),
        filters: document.querySelector('#amFilters'),
        search: document.querySelector('#amSearch'),
        status: document.querySelector('#amStatus'),
        results: document.querySelector('#amResults'),
      };
      return Object.keys(now).filter(key => now[key] !== window.__amFrame[key]).concat(window.__amRemoved);
    });
    assert.deepEqual(replaced, [], 'switching category must keep the global nav, market header, tabs and filters in place');
    assert.equal(await page.locator('.am-tabs a[href*="tab=agents"]').getAttribute('aria-current'), 'page');
    assert.equal(await page.locator('.am-tabs a[href*="tab=teams"]').getAttribute('aria-current'), null);

    // The active tab keeps keyboard focus because the tab bar is never rebuilt.
    await page.locator('.am-tabs a[href*="tab=skills"]').focus();
    await page.keyboard.press('Enter');
    await waitCards(page, 3);
    assert.equal(await page.evaluate(() => document.activeElement === document.querySelector('.am-tabs a[href*="tab=skills"]')),
      true, 'the selected tab keeps focus after an in-page category switch');

    // Typing keeps focus and the fixed regions untouched.
    await page.locator('#amSearch').click();
    await page.locator('#amSearch').fill('财报');
    await page.waitForFunction(() => document.querySelector('#amResults').getAttribute('aria-busy') === 'false');
    assert.equal(await page.evaluate(() => document.activeElement.id), 'amSearch', 'search input keeps focus while results load');

    // A late response for a previous category must never overwrite the newest one.
    await page.locator('.am-tabs a[href*="tab=teams"]').click();
    await waitCards(page, 1);
    delays.agents = 1;
    await page.locator('.am-tabs a[href*="tab=agents"]').click();
    await page.locator('.am-tabs a[href*="tab=mcp"]').click();
    await waitCards(page, 1);
    await page.waitForTimeout(900);
    assert.equal(await page.locator('.am-card').count(), 1, 'a late category response must not overwrite the active category');
    assert.ok(page.url().includes('tab=mcp'));

    // Back and forward keep using the same frame and land on the right content.
    await page.goBack();
    await waitCards(page, 1);
    assert.equal(await page.evaluate(() => document.querySelector('#amPage') === window.__amFrame.page), true);
    await page.goBack();
    await waitCards(page, 1);
    assert.equal(await page.evaluate(() => document.querySelector('.am-tabs') === window.__amFrame.tabs), true);
    await page.goForward();
    await waitCards(page, 1);
    assert.equal(await page.locator('[data-entry-id="default-assistant"]').count(), 1);

    // A pending category load must clear the previous cards at once and say so inside the content region.
    await page.locator('.am-tabs a[href*="tab=skills"]').click();
    await waitCards(page, 3);
    delays.mcp = 1;
    await page.locator('.am-tabs a[href*="tab=mcp"]').click();
    await page.waitForFunction(() => {
      const results = document.querySelector('#amResults');
      return results.getAttribute('aria-busy') === 'true' && !results.querySelector('.am-card');
    });
    assert.equal(await page.locator('#amResults .am-card').count(), 0, 'old category cards must be cleared while the new category loads');
    assert.ok((await page.locator('#amResults').innerText()).includes('正在加载'), 'the content region shows the pending load');
    assert.equal(await page.evaluate(() => document.querySelector('#amSearch') === window.__amFrame.search), true,
      'the search control stays in place while the content loads');
    assert.equal(await page.evaluate(() => document.querySelector('.am-tabs') === window.__amFrame.tabs), true);
    await waitCards(page, 1);

    // Detail pages reuse the frame and its filters; returning to the list restores them.
    await page.locator('.am-tabs a[href*="tab=teams"]').click();
    await waitCards(page, 1);
    await page.locator('[data-entry-id="full-research"]').click();
    await page.locator('[data-network-member]').nth(11).waitFor();
    assert.equal(await page.evaluate(() => document.querySelector('#amPage') === window.__amFrame.page), true);
    assert.equal(await page.evaluate(() => document.querySelector('#amFilters') === window.__amFrame.filters), true,
      'the filter controls survive a detail visit');
    await page.goBack();
    await waitCards(page, 1);
    assert.equal(await page.evaluate(() => document.querySelector('#amSearch') === window.__amFrame.search), true);

    assert.deepEqual(await page.evaluate(() => window.__amRemoved), [], 'the frame is never removed while browsing the market');
    await noOverflow(page);
    await page.screenshot({ path: path.join(ARTIFACTS, 'market-frame-' + width + '.png') });

    // Deep links and returning to the conversation still work.
    await page.goto(base + '/#/agent/market/skills/comps-analysis', { waitUntil: 'networkidle' });
    await page.locator('.am-readiness .am-status-available').waitFor();
    await page.locator('.am-return').click();
    await page.locator('#agQuestion').waitFor();

    // Typing then leaving immediately: the pending debounce must not rewrite the URL back to the market.
    if (width > 960 && await page.locator('.ag-market-entry').isVisible()) await page.locator('.ag-market-entry').click();
    else await page.locator('.ag-market-shortcut').click();
    await waitCards(page, 1);
    await page.evaluate(() => {
      const input = document.querySelector('#amSearch');
      input.value = '资金';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      document.querySelector('.am-return').click();
    });
    await page.locator('#agQuestion').waitFor();
    const conversationUrl = page.url();
    await page.waitForTimeout(500);
    assert.equal(page.url(), conversationUrl, 'a pending debounced search must not rewrite the URL after leaving the market');
    assert.ok(!page.url().includes('/agent/market'));

    checks.push({ width, check: 'fixed market frame and filters, immediate content loading, focus, stale-response guard, history, detail return and debounce-after-leave', pass: true });
  } finally {
    await context.close();
  }
}

async function checkBacktest(base, width) {
  const context = await browser.newContext({ viewport: { width, height: 960 }, reducedMotion: 'reduce' });
  await context.route('**/*', route => {
    if (new URL(route.request().url()).origin === base) return route.continue();
    external.push(route.request().url());
    return route.abort();
  });
  const page = await context.newPage();
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => {
    if (message.type() !== 'error') return;
    // Expected, handled API responses: missing-Lab 501 (page shows the command) and the
    // 409 from /result for non-succeeded jobs (the page falls back to the job state).
    if (/Failed to load resource.*(501|409)/.test(message.text())) return;
    errors.push(message.text());
  });
  try {
    await page.goto(base + '/#/backtest', { waitUntil: 'networkidle' });
    await page.locator('#btJobsHost').waitFor();
    assert.ok(!(await page.locator('body').innerText()).includes('演示数据 · 合成'), 'the legacy synthetic demo list is removed');

    await page.locator('#goNew').click();
    await page.locator('#btDataScope').waitFor();
    await page.waitForFunction(() => /可用字段/.test(document.querySelector('#btDataScope')?.textContent || ''));
    const scopeText = await page.locator('#btDataScope').innerText();
    assert.ok(scopeText.includes('可用字段') && scopeText.includes('成交量'), 'the form lists the available data fields');
    assert.ok(scopeText.includes('不在数据范围') && scopeText.includes('换手率'),
      'the form lists what is outside the data scope');
    await page.locator('#btCode').fill('600519');
    await page.locator('#dateStart').fill('2024-01-15');
    await page.locator('#dateEnd').fill('2024-12-31');
    await page.locator('#capital').fill('1000000');
    await page.locator('#startBtn').click();
    await page.waitForURL(/\/backtest\/report\/bt_[0-9a-f]{12}/, { timeout: 30000 });
    const reportUrl = page.url();
    await page.locator('#btEquityChart').waitFor({ timeout: 30000 });
    const reportText = await page.locator('#btReportBody').innerText();
    assert.ok(reportText.includes('核心指标'), 'a succeeded job renders metrics');
    assert.ok(reportText.includes('腾讯财经（前复权日线）'), 'the report shows the real data source');
    assert.ok(reportText.includes('数据 hash'), 'the report shows the snapshot hash');
    assert.ok(reportText.includes('使用字段：'), 'the report shows which fields the run used');
    assert.ok(reportText.includes('成交明细'), 'the report shows trades');
    assert.ok(!reportText.includes('合成数据演示'), 'real reports never reuse the demo notice');

    // Refresh keeps the same job/result (backend is the authority).
    await page.reload({ waitUntil: 'networkidle' });
    await page.locator('#btEquityChart').waitFor();
    assert.equal(page.url(), reportUrl);

    // List shows the persisted real job.
    await page.goto(base + '/#/backtest', { waitUntil: 'networkidle' });
    await page.waitForFunction(() => document.querySelectorAll('#btJobsHost tbody tr').length >= 1);
    const listText = await page.locator('#btJobsHost').innerText();
    assert.ok(listText.includes('600519'));

    // The code page explains the missing Lab environment with the one-time command.
    const jobId = reportUrl.split('/').pop();
    await page.goto(base + '/#/backtest/code/' + jobId, { waitUntil: 'networkidle' });
    await page.waitForFunction(() => {
      const title = document.querySelector('#btLabTitle');
      return title && /未就绪|尚未就绪/.test(title.textContent);
    });
    const codeText = await page.locator('.bt-lab-connection').innerText();
    assert.ok(codeText.includes('setup_env.py lab'), 'the code page prints the exact preparation command');
    assert.ok(codeText.includes('不会自动联网安装'));

    // A data failure is a failure, not a report with numbers.
    await page.goto(base + '/#/backtest/new', { waitUntil: 'networkidle' });
    await page.locator('#btCode').fill('000000');
    await page.locator('#dateStart').fill('2024-01-15');
    await page.locator('#dateEnd').fill('2024-12-31');
    await page.locator('#startBtn').click();
    await page.locator('.modal').waitFor();
    await page.locator('#btQNotice').filter({ hasText: 'DATA_UNAVAILABLE' }).waitFor({ timeout: 30000 });
    assert.ok((await page.locator('#btQNotice').innerText()).includes('fixture: 该代码没有可用日线'));
    await page.locator('#btQClose').click();

    // F5 regression: the failed job's report must show the run log, not just the error code.
    await page.goto(base + '/#/backtest', { waitUntil: 'networkidle' });
    await page.waitForFunction(() => {
      const rows = document.querySelectorAll('#btJobsHost tbody tr');
      return Array.from(rows).some(row => row.textContent.includes('失败'));
    });
    const failedId = await page.locator('#btJobsHost tbody tr').filter({ hasText: '失败' }).first()
      .locator('a[href*="/backtest/report/"]').getAttribute('href').then(href => href.split('/').pop());
    await page.goto(base + '/#/backtest/report/' + failedId, { waitUntil: 'networkidle' });
    await page.getByText('回测失败').waitFor();
    await page.getByText('运行日志').waitFor();
    assert.ok((await page.locator('#btLog').innerText()).includes('DATA_UNAVAILABLE'),
      'the failed report must render the run log');

    // Legacy demo ids explain that the synthetic example was removed; they must not render as real results.
    await page.goto(base + '/#/backtest/report/bt_1', { waitUntil: 'networkidle' });
    await page.getByText('旧的合成数据示例').waitFor({ timeout: 10000 });
    assert.ok((await page.locator('body').innerText()).includes('已从回测列表移除'));

    checks.push({ width, check: 'real backtest create/report/refresh/list, missing-Lab hint, data failure and removed demo notice', pass: true });
  } finally {
    await context.close();
  }
}

async function checkWidth(base, width) {
  const context = await browser.newContext({ viewport: { width, height: 960 }, reducedMotion: 'reduce' });
  await context.route('**/*', route => {
    if (new URL(route.request().url()).origin === base) return route.continue();
    external.push(route.request().url());
    return route.abort();
  });
  const page = await context.newPage();
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  const calls = async () => (await (await context.request.get(base + '/api/test/calls')).json()).calls;
  const before = await calls(), draft = 'UNSENT_DRAFT_' + width + ' <not-html>';
  try {
    await page.goto(base + '/#/agent', { waitUntil: 'domcontentloaded' });
    await page.locator('#agQuestion').fill(draft);
    if (width === 1280) {
      await page.locator('#agRailCollapse').click();
      await page.locator('.ag-market-shortcut').click();
    } else if (width < 960) await page.locator('.ag-market-shortcut').click();
    else await page.locator('.ag-market-entry').click();
    await waitCards(page, 1);
    await noOverflow(page);
    await page.screenshot({ path: path.join(ARTIFACTS, 'teams-' + width + '.png') });
    checks.push({ width, check: 'market entry, five categories and no overflow', pass: true });

    await page.locator('.am-tabs a[href*="tab=agents"]').click();
    await waitCards(page, 1);
    await page.locator('#amSearch').fill('基本面');
    await waitCards(page, 1);
    assert.equal(await page.locator('[data-entry-id="ta-fundamentals"]').count(), 0);
    assert.equal(await page.locator('[data-entry-id="default-assistant"]').count(), 1);
    await page.locator('#amStatus').selectOption('available');
    await waitCards(page, 1);
    await page.locator('#amSearch').fill('');
    await page.locator('#amStatus').selectOption('');
    await waitCards(page, 1);
    await noOverflow(page);
    await page.mouse.move(0, 0);
    await page.locator('#amSearch').blur();
    await page.screenshot({ path: path.join(ARTIFACTS, 'agents-' + width + '.png') });
    checks.push({ width, check: 'standalone assistant directory, search, status and pinned default', pass: true });

    await page.locator('.am-tabs a[href*="tab=teams"]').click();
    await waitCards(page, 1);
    await page.locator('[data-entry-id="full-research"]').click();
    await page.locator('[data-network-member]').nth(11).waitFor();
    assert.equal(await page.locator('[data-network-member]').count(), 12);
    assert.equal(await page.locator('[data-use-entry]').count(), 1, 'the integrated full team can be used');
    assert.equal(await page.locator('[data-network-group]').count(), 4);
    for (const [id, name] of [['analysts', '分析师团队'], ['researchers', '研究员团队'], ['trading', '交易员团队'], ['risk', '风控团队']]) {
      await page.locator('[data-network-group="' + id + '"]').click();
      assert.equal(await page.locator('#amNetworkDetail h3').innerText(), name);
      assert.equal(await page.locator('[data-network-branch="' + id + '"]').evaluate(node => node.classList.contains('is-selected')), true);
    }
    await page.locator('[data-network-member="ta-news"]').focus();
    await page.keyboard.press('Enter');
    assert.equal(await page.locator('[data-network-member="ta-news"]').getAttribute('aria-pressed'), 'true');
    assert.equal(await page.locator('#amNetworkDetail h3').innerText(), '新闻分析师');
    assert.ok((await page.locator('.am-inspector-link').getAttribute('href')).includes('ta-news?fromTeam=full-research'));
    await page.locator('[data-network-root]').click();
    assert.equal(await page.locator('#amNetworkDetail h3').innerText(), 'TradingAgents');
    await noOverflow(page);
    if (width < 760) {
      const canvas = await page.locator('.am-network-canvas').boundingBox();
      const inspector = await page.locator('.am-network-inspector').boundingBox();
      assert.ok(canvas.y + canvas.height <= inspector.y + 1, 'mobile puts member details below the network');
    }
    await page.screenshot({ path: path.join(ARTIFACTS, 'full-research-' + width + '.png') });
    await page.locator('[data-network-member="ta-trader"]').click();
    await page.locator('.am-inspector-link').click();
    await page.locator('.am-readiness b').filter({ hasText: '需要团队上下文' }).waitFor();
    assert.equal(await page.locator('.am-primary:disabled').count(), 1);
    assert.ok((await page.locator('.am-readiness').innerText()).includes('需要团队上下文'));
    await page.locator('.am-return').click();
    await page.locator('#agQuestion').waitFor();
    assert.equal(await page.locator('#agQuestion').inputValue(), draft);
    checks.push({ width, check: '12 selectable members, canonical member details and original draft restored', pass: true });

    await page.locator('a[aria-label="AI 配置"]').click();
    await page.locator('#agCfgName').waitFor();
    assert.equal(await page.locator('#agConfigPlugins, #agJumpPlugins').count(), 0);
    await noOverflow(page);
    await page.locator('.ag-config-back').click();
    await page.locator('#agQuestion').waitFor();
    assert.equal(await page.locator('#agQuestion').inputValue(), draft);
    const inlineUrl = page.url();
    await openPicker(page, 'skills');
    assert.equal(page.url(), inlineUrl, 'composer capability categories stay inline');
    assert.equal(await page.locator('#agQuestion').inputValue(), draft);
    await page.keyboard.press('Escape');
    if (width > 960 && await page.locator('.ag-market-entry').isVisible()) await page.locator('.ag-market-entry').click();
    else await page.locator('.ag-market-shortcut').click();
    await page.locator('.am-tabs a[href*="tab=skills"]').click();
    await waitCards(page, 3);
    await page.locator('[data-entry-id="earnings-analysis"]').click();
    await page.locator('.am-readiness .am-status-available').waitFor();
    assert.equal(await page.locator('[data-entry-toggle]').isChecked(), true);
    assert.equal(await page.locator('[data-use-entry]').count(), 0, 'Skills are chosen in the composer, not as executors');
    await page.goto(base + '/#/agent/config?section=plugins', { waitUntil: 'domcontentloaded' });
    await waitCards(page, 6);
    assert.ok(page.url().includes('/agent/market?tab=tools'));
    checks.push({ width, check: 'API-only configuration, enabled method Skill and legacy plugin redirect', pass: true });

    await page.locator('.am-tabs a[href*="tab=mcp"]').click();
    await waitCards(page, 1);
    await page.locator('[data-entry-id="qq-mail"]').click();
    await page.locator('.am-primary:disabled').waitFor();
    assert.equal(await page.locator('[data-use-entry]').count(), 0);
    assert.equal(await calls(), before, 'all discovery must produce zero model calls');
    checks.push({ width, check: 'mail remains disconnected; all browsing produces zero model calls', pass: true });

    await page.locator('.am-tabs a[href*="tab=agents"]').click();
    await waitCards(page, 1);
    await page.locator('[data-entry-id="default-assistant"]').click();
    await page.locator('[data-use-entry]').click();
    await page.locator('#agQuestion').waitFor();
    assert.equal(await page.locator('#agQuestion').inputValue(), draft);
    assert.equal(await calls(), before, 'choosing an executor must not send automatically');
    await noOverflow(page);
    await page.screenshot({ path: path.join(ARTIFACTS, 'composer-' + width + '.png') });
    await page.locator('#agSend').click();
    await page.locator('.ag-answer-body').filter({ hasText: 'MOCK_BROWSER_ANSWER' }).waitFor();
    assert.equal(await calls(), before + 1, 'explicit send must issue exactly one mock request');
    const conversationUrl = page.url(), conversationPath = new URL(conversationUrl).hash.slice(1);
    const followup = 'EXISTING_CONVERSATION_DRAFT_' + width;
    await page.locator('#agQuestion').fill(followup);
    await openPicker(page, 'teams');
    assert.equal(await page.locator('#agPicker-teams [data-picker-entry]').count(), 1);
    assert.equal(page.url(), conversationUrl, 'expanding teams never navigates away');
    await page.keyboard.press('Escape');
    await page.locator('#agQuestion').waitFor();
    assert.equal(page.url(), conversationUrl);
    assert.equal(await page.locator('#agQuestion').inputValue(), followup);
    assert.ok((await page.locator('#agFeed').innerText()).includes('MOCK_BROWSER_ANSWER'));
    await page.locator('#agHeaderNew').click();
    await page.locator('.ag-prompt-list button').first().click();
    const oldDraft = await page.evaluate(target =>
      window.TA.store.get('agentComposerDrafts', []).find(item => item.path === target).text, conversationPath);
    assert.equal(oldDraft, followup, 'detached page handlers must not rewrite an older conversation draft');
    assert.equal(await calls(), before + 1);
    checks.push({ width, check: 'one explicit mock send, existing-conversation return and page-scoped draft events', pass: true });
  } finally {
    await context.close();
  }
}

async function checkInlineComposer(base, width) {
  const context = await browser.newContext({ viewport: { width, height: 900 } });
  await context.route('**/*', route => {
    if (new URL(route.request().url()).origin === base) return route.continue();
    external.push(route.request().url()); return route.abort();
  });
  const page = await context.newPage(); page.on('pageerror', error => errors.push(error.message));
  const calls = async () => (await (await context.request.get(base + '/api/test/calls')).json()).calls;
  try {
    await page.goto(base + '/#/agent', { waitUntil: 'networkidle' });
    const before = await calls(), originalUrl = page.url();
    assert.equal(await page.locator('#agSelected,.ag-compose-hint,.ag-investment-disclaimer,.ag-permission,#agMic').count(), 0);
    const box = await page.locator('.ag-compose').boundingBox();
    assert.ok(box.height <= 120 && 900 - box.y - box.height <= 16, 'the uncluttered composer sits close to the bottom');
    await page.locator('#agQuestion').fill('INLINE_DRAFT');
    await openPicker(page, 'teams');
    await page.locator('[data-picker-entry="full-research"]').click();
    await page.waitForFunction(() => document.querySelector('#agModeName').textContent === 'TradingAgents');
    assert.equal(await page.locator('#agToolsMenu').isVisible(), false);
    assert.equal(await page.locator('#agQuestion').inputValue(), 'INLINE_DRAFT');
    assert.equal(page.url(), originalUrl);
    await page.screenshot({ path: path.join(ARTIFACTS, 'selected-team-' + width + '.png') });
    await page.locator('#agHarness').click();
    assert.equal(await page.locator('[data-picker-owner="teams"]').count(), 1);
    assert.equal(await page.locator('[data-picker-entry="analysts"],[data-picker-entry="ta-fundamentals"]').count(), 0);
    await page.locator('[data-picker-reset]').click();
    await page.waitForFunction(() => document.querySelector('#agModeName').textContent === '普通问答');
    await openPicker(page, 'skills');
    const method = page.locator('[data-picker-entry="earnings-analysis"]');
    await method.click();
    await page.waitForFunction(() => document.querySelector('[data-picker-entry="earnings-analysis"]').getAttribute('aria-pressed') === 'true');
    await page.screenshot({ path: path.join(ARTIFACTS, 'inline-picker-' + width + '.png') });
    if (width <= 720) await page.locator('[data-picker-back]').click();
    await page.locator('[data-picker-kind="mcp"]').click();
    await page.locator('[data-picker-entry="qq-mail"]').waitFor();
    assert.equal(await page.locator('[data-picker-entry="qq-mail"]').isDisabled(), true);
    await page.keyboard.press('Escape');
    assert.equal(await page.evaluate(() => document.activeElement.id), 'agAdd');
    await openPicker(page, 'skills');
    await page.keyboard.press('ArrowLeft');
    assert.equal(await page.locator('[data-picker-kind="skills"]').getAttribute('aria-expanded'), 'false');
    await page.keyboard.press('ArrowRight');
    assert.equal(await page.locator('[data-picker-kind="skills"]').getAttribute('aria-expanded'), 'true');
    await page.keyboard.press('Escape');
    await page.screenshot({ path: path.join(ARTIFACTS, 'minimal-composer-' + width + '.png') });
    if (width === 1440) {
      await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'));
      await openPicker(page, 'skills');
      await page.screenshot({ path: path.join(ARTIFACTS, 'inline-picker-dark.png') });
      await page.keyboard.press('Escape');
    }
    assert.equal(await calls(), before, 'inline selection never starts a model');
    assert.equal(page.url(), originalUrl);
    await noOverflow(page);
    checks.push({ width, check: 'minimal bottom composer, inline executor/Skill choices, disabled MCP and keyboard controls', pass: true });
  } finally { await context.close(); }
}

async function checkMarkdownStream(base, width) {
  const context = await browser.newContext({ viewport: { width, height: 900 } });
  await context.route('**/*', route => {
    if (new URL(route.request().url()).origin === base) return route.continue();
    external.push(route.request().url()); return route.abort();
  });
  const page = await context.newPage();
  page.on('pageerror', error => errors.push(error.message));
  try {
    await page.goto(base + '/#/agent', { waitUntil: 'networkidle' });
    await page.locator('#agQuestion').fill('STREAM_MARKDOWN_CHECK');
    await page.locator('#agSend').click();
    await page.locator('.ag-stream-body h1').waitFor();
    assert.equal(await page.locator('#agSend').isDisabled(), true);
    assert.equal(await page.locator('.ag-stream-body strong').textContent(), '关键结论');
    assert.equal(await page.getByText('最后一段。', { exact: true }).count(), 0);
    await page.screenshot({ path: path.join(ARTIFACTS, 'markdown-streaming-' + width + '.png') });
    await page.locator('.ag-chat-report h1').waitFor();
    assert.equal(await page.locator('.ag-chat-report table td').first().textContent(), 'PE');
    assert.equal(await page.locator('.ag-chat-report ul li').count(), 2);
    assert.equal(await page.locator('.ag-chat-report pre code').textContent(), 'print("你好")\n');
    assert.equal(await page.locator('.ag-chat-report img, .ag-chat-report script, .ag-chat-report a[href^="javascript:"]').count(), 0);
    await noOverflow(page);
    await page.screenshot({ path: path.join(ARTIFACTS, 'markdown-complete-' + width + '.png') });
    await page.reload({ waitUntil: 'networkidle' });
    await page.locator('.ag-chat-report h1').waitFor();
    checks.push({ width, check: 'Markdown renders during streaming, completes safely and survives reload', pass: true });
    await page.locator('#agQuestion').fill('STREAM_FAIL_CHECK');
    await page.locator('#agSend').click();
    await page.getByText('未完成的回答', { exact: true }).waitFor();
    assert.equal(await page.locator('.ag-markdown h1').count(), 2);
    checks.push({ width, check: 'interrupted stream preserves partial text and offers explicit recovery', pass: true });
  } finally { await context.close(); }
}

async function checkContextualSuggestions(base, width) {
  const context = await browser.newContext({ viewport: { width, height: 960 } });
  let phase = 'up';
  await context.addInitScript(() => {
    localStorage.setItem('ta:watchlists', JSON.stringify([{id:'saved',name:'我的自选',items:['600519']} ]));
    localStorage.setItem('ta:agentResearchRuns', JSON.stringify([{id:'interest',question:'中国平安最近的财报',
      updatedAtISO:new Date().toISOString(),status:'complete',messages:[{role:'user',text:'中国平安最近的财报'}]}]));
  });
  await context.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== base) { external.push(route.request().url()); return route.abort(); }
    if (url.pathname === '/api/market/snapshot') return route.fulfill({json:{source:'测试行情快照',
      retrievedAt: phase === 'old' ? '2020-01-01T12:00:00+08:00' : new Date().toISOString(),
      indices:[{name:'上证指数',pct:phase === 'down' ? -2 : 2.16},{name:'创业板指',pct:phase === 'down' ? -4 : 6.4}],
      stocks:[{code:'600519',name:'贵州茅台',pct:-2.27},{code:'601318',name:'中国平安',pct:3}],
      summary:phase === 'down' ? {up:500,down:4500,flat:10} : {up:4667,down:779,flat:132}}});
    return route.continue();
  });
  const page=await context.newPage(); page.on('pageerror',e=>errors.push(e.message));
  const count=async()=> (await (await context.request.get(base+'/api/test/calls')).json()).calls;
  try {
    const before=await count();
    await page.goto(base+'/#/agent',{waitUntil:'networkidle'});
    await page.locator('.ag-prompt-reason').filter({hasText:'4667'}).waitFor();
    assert.match(await page.locator('#agSuggested').innerText(),/贵州茅台/);
    assert.match(await page.locator('#agSuggested').innerText(),/中国平安/);
    assert.equal(await page.locator('.ag-prompt-list button').count(),3);
    assert.match(await page.locator('.ag-prompt-list button').first().innerText(),/普涨/);
    await page.screenshot({path:path.join(ARTIFACTS,'suggestions-up-'+width+'.png')});
    const first=await page.locator('.ag-prompt-list button').first().getAttribute('data-example');
    await page.locator('#agQuestion').fill('保留这份草稿');
    await page.locator('[data-suggestions-next]').click();
    assert.notEqual(await page.locator('.ag-prompt-list button').first().getAttribute('data-example'),first);
    assert.equal(await page.locator('#agQuestion').inputValue(),'保留这份草稿');
    await page.locator('.ag-prompt-list button').first().click();
    await page.locator('.modal [data-no]').click();
    assert.equal(await page.locator('#agQuestion').inputValue(),'保留这份草稿');
    const question=await page.locator('.ag-prompt-list button').first().getAttribute('data-example');
    await page.locator('.ag-prompt-list button').first().click();
    await page.locator('.modal [data-yes]').click();
    assert.equal(await page.locator('#agQuestion').inputValue(),question);
    assert.equal(await count(),before,'recommendations, rotation and filling never invoke a model');
    await noOverflow(page);
    phase='down'; await page.reload({waitUntil:'networkidle'});
    await page.locator('.ag-prompt-list button').first().filter({hasText:'下跌'}).waitFor();
    await page.screenshot({path:path.join(ARTIFACTS,'suggestions-down-'+width+'.png')});
    phase='old'; await page.reload({waitUntil:'networkidle'});
    await page.locator('.ag-prompt-context').filter({hasText:'缓存或较早'}).waitFor({state:'attached'});
    assert.match(await page.locator('.ag-prompt-list button').first().innerText(),/回看/);
    checks.push({width,check:'market-aware and saved-interest questions, batch rotation, draft confirmation, no model call and stale data notice',pass:true});
  } finally {await context.close();}
}

(async () => {
  try {
    const base = await ready();
    browser = await chromium.launch({ headless: true, ...LAUNCH });
    if (!marketOnly) for (const [width, height] of [[1536, 702], [1440, 960], [1440, 720], [1280, 620], [1024, 468],
      [1100, 560], [960, 640], [768, 600], [844, 390], [390, 844], [390, 600], [320, 568]]) {
      await checkLayout(base, width, height);
    }
    if (!layoutOnly && !frameOnly && !marketOnly) {
      await checkBacktest(base, 1440);
      await checkBacktest(base, 390);
    }
    if (!layoutOnly && !frameOnly && !backtestOnly && !marketOnly) {
      await checkContextualSuggestions(base, 1440);
      await checkContextualSuggestions(base, 390);
      await checkInlineComposer(base, 1440);
      await checkInlineComposer(base, 390);
      await checkMarkdownStream(base, 1440);
      await checkMarkdownStream(base, 390);
      for (const width of [1440, 1280, 390]) await checkWidth(base, width);
      await checkNeoData(base);
      await checkTeam(base, 1440);
      await checkTeam(base, 390);
      await checkResearchTimeout(base);
      await checkSkillsAndConfiguration(base);
    }
    if (marketOnly) {
      for (const width of [1440, 1280, 390]) await checkWidth(base, width);
      await checkTeam(base, 1440);
      await checkTeam(base, 390);
    }
    if (!layoutOnly && !backtestOnly) {
      await checkMarketFrame(base, 1440);
      await checkMarketFrame(base, 390);
    }
    assert.deepEqual(errors, [], 'no browser console errors');
    assert.deepEqual(external, [], 'the browser gate must be entirely offline');
    const report = { mockOnly: true, paidModelCalls: 0, widths: [1440, 1280, 390], checks, layoutChecks, errors, externalRequests: external };
    fs.writeFileSync(path.join(ARTIFACTS, layoutOnly ? 'layout-report.json' : 'report.json'), JSON.stringify(report, null, 2));
    const failure = path.join(ARTIFACTS, layoutOnly ? 'layout-failure.json' : 'failure.json');
    if (fs.existsSync(failure)) fs.unlinkSync(failure);
    console.log(JSON.stringify(report));
  } catch (error) {
    fs.writeFileSync(path.join(ARTIFACTS, layoutOnly ? 'layout-failure.json' : 'failure.json'), JSON.stringify({ message: error.message, checks, layoutChecks, errors }));
    console.error(error);
    process.exitCode = 1;
  } finally {
    if (browser) await browser.close();
    fixture.kill();
  }
})();
