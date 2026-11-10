/* Original UI + SQLite persistence gate. Samples remain synthetic. */
"use strict";
const { chromium } = require(
  process.env.TA_PLAYWRIGHT_MODULE ||
    "/Users/changjunli/.workbuddy/binaries/node/workspace/node_modules/playwright-core",
);
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");
const readline = require("node:readline");
const root = path.resolve(__dirname, "..");
const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const reportDir = path.join(root, ".cache/workspace-storage-browser/run-" + stamp);
fs.mkdirSync(reportDir, { recursive: true });
const fixtureDir = path.join(reportDir, "fixture");
fs.mkdirSync(fixtureDir);
const checks = [],
  errors = [],
  consoleErrors = [],
  external = [];
let child, browser, page, base;
async function start() {
  child = spawn(
    process.env.TA_TEST_PYTHON || "python3",
    ["-m", "tests.real_data_browser_fixture"],
    {
      cwd: root,
      env: {
        ...process.env,
        TA_BROWSER_FIXTURE_DIR: fixtureDir,
        TA_KEEP_BROWSER_FIXTURE: "1",
      },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  const log = fs.createWriteStream(path.join(reportDir, "fixture.log"), {
    flags: "a",
  });
  child.stderr.pipe(log);
  return await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("fixture timeout")), 45000);
    const lines = readline.createInterface({ input: child.stdout });
    lines.on("line", (line) => {
      log.write(line + "\n");
      const match = line.match(/READY port=(\d+)/);
      if (match) {
        clearTimeout(timer);
        resolve("http://127.0.0.1:" + match[1]);
      }
    });
    child.on("exit", (code) => {
      clearTimeout(timer);
      reject(new Error("fixture exited " + code));
    });
  });
}
async function stop() {
  if (child && child.exitCode === null) {
    const c = child;
    await new Promise((resolve) => {
      c.once("exit", resolve);
      c.kill("SIGTERM");
    });
  }
}
async function check(name, fn) {
  try {
    await fn();
    checks.push({ name, pass: true });
    console.log("PASS " + name);
  } catch (e) {
    checks.push({ name, pass: false, error: e.stack });
    throw e;
  }
}
async function go(route, selector) {
  await page.goto(base + "/#" + route);
  await page.waitForSelector(selector || "#main", {
    state: ["#themeSwitch"].includes(selector)
      ? "attached"
      : "visible",
  });
  if (selector === "#realPageBody") await page.waitForTimeout(150);
}
async function api(route, options) {
  const result = await page.request.fetch(base + "/api/" + route, options);
  return { status: result.status(), data: await result.json() };
}
async function shot(name) {
  await page.screenshot({
    path: path.join(reportDir, name + ".png"),
    fullPage: false,
  });
}
(async () => {
  try {
    base = await start();
    browser = await chromium.launch({executablePath:process.env.TA_CHROMIUM || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',headless:true});
    const context = await browser.newContext({viewport:{width:1440,height:1000},reducedMotion:'reduce'});
    await context.route('**/*', route => {
      if(route.request().url().startsWith(base) || route.request().url()==='about:blank') route.continue();
      else {external.push(route.request().url());route.abort();}
    });
    page = await context.newPage();
    page.on('pageerror',e=>errors.push(e.message));
    page.on('console',m=>{if(m.type()==='error')consoleErrors.push(m.text());});
    await check('首次导入原有五个策略和五条模拟回测，数据库保存原编号与数值',async()=>{
      const result=await api('workspace');assert.equal(result.status,200);
      const docs=result.data.documents;
      assert.deepEqual(docs.strategies.value.map(s=>s.id),['st_1','st_2','st_3','st_4','st_5']);
      assert.deepEqual(docs.backtests.value.map(s=>s.id),['bt_1','bt_2','bt_3','bt_4','bt_5']);
      assert.equal(docs.strategies.value[0].ret,23.6);
      assert.ok(fs.existsSync(path.join(fixtureDir,'workspace.sqlite3')));
    });
    await check('旧浏览器清单包含 removable 可迁入，损坏的其他项不阻止迁移',async()=>{
      const original=(await api('workspace')).data.documents.watchlists.value;
      const legacy=JSON.parse(JSON.stringify(original));legacy[1].name='浏览器保留清单';
      const ctx=await browser.newContext({viewport:{width:1440,height:1000}});
      await ctx.route('**/*',route=>route.request().url().startsWith(base)?route.continue():route.abort());
      await ctx.addInitScript(({lists})=>{
        localStorage.setItem('ta:watchlists',JSON.stringify(lists));
        localStorage.setItem('ta:savedScreens',JSON.stringify(['damaged-record']));
      },{lists:legacy});
      const old=await ctx.newPage();await old.goto(base+'/#/market/watchlist');
      await old.waitForSelector('#addLiveInput');
      const migrated=(await api('workspace')).data.documents;
      assert.equal(migrated.watchlists.value[1].name,'浏览器保留清单');
      assert.equal(migrated.watchlists.value[0].removable,false);
      assert.equal(migrated.savedScreens.value.length,3);
      assert.deepEqual(await old.evaluate(()=>JSON.parse(localStorage.getItem('ta:savedScreens'))),['damaged-record']);
      const write=await api('workspace/documents/watchlists',{method:'PUT',data:{value:original,revision:migrated.watchlists.revision}});
      assert.equal(write.status,200);await ctx.close();
    });
    await check('原来的五张策略卡、指标、编辑与送回测入口恢复',async()=>{
      await go('/strategies','.strategy-card');
      assert.equal(await page.locator('.strategy-card').count(),5);
      for(const name of ['回踩均线买入法','低估值轮动（月度）','网格交易（沪深300ETF）','超跌反弹快打','均线金叉（MA5/20）'])assert.ok((await page.locator('#main').innerText()).includes(name));
      assert.equal(await page.locator('.real-strategy').count(),0);
      assert.equal(await page.locator('[data-act="edit"]').count(),5);
      await shot('strategies-original');
    });
    await check('原开关操作写入 SQLite，刷新后保留',async()=>{
      const writes=[];
      const listener=request=>{if(request.url().includes('/api/workspace/documents/strategies'))writes.push(request.postDataJSON().value[0].status);};
      page.on('request',listener);
      await page.locator('[data-act="toggle"][data-id="st_1"]').click();
      await page.evaluate(()=>TA.store.flush());
      page.off('request',listener);
      assert.deepEqual(writes,['off'],'one switch action must make one write');
      assert.equal((await api('workspace')).data.documents.strategies.value[0].status,'off');
      await page.reload();await page.waitForSelector('.strategy-card');
      assert.equal(await page.locator('[data-act="toggle"][data-id="st_1"] input').isChecked(),false);
    });
    await check('复制与删除仍使用原界面，修改同步到数据库',async()=>{
      await page.locator('[data-act="copy"][data-id="st_1"]').click();
      await page.evaluate(()=>TA.store.flush());
      await page.waitForFunction(()=>document.querySelectorAll('.strategy-card').length===6);
      const copy=(await api('workspace')).data.documents.strategies.value.find(s=>s.id!=='st_1' && s.name==='回踩均线买入法 副本');
      assert.ok(copy);
      await page.locator('[data-act="del"][data-id="'+copy.id+'"]').click();
      await page.locator('.modal [data-yes]').click();
      await page.evaluate(()=>TA.store.flush());
      await page.waitForFunction(()=>document.querySelectorAll('.strategy-card').length===5);
    });
    await check('原策略编辑器保存后，代码策略工作台与旧卡片互不覆盖',async()=>{
      await page.locator('[data-act="edit"][data-id="st_1"]').click();
      await page.waitForSelector('#stName');
      await page.locator('#stName').fill('回踩均线买入法 · 保存验收');
      await page.locator('#saveStrategy').click();await page.evaluate(()=>TA.store.flush());
      await page.waitForSelector('.strategy-card');
      assert.equal((await api('workspace')).data.documents.strategies.value[0].name,'回踩均线买入法 · 保存验收');
    });
    await check('选股、因子、模拟账户、设置恢复原页面，不出现数据库概览卡',async()=>{
      for(const [route,selector] of [['/screener','#runScreen'],['/factors','#fGrid'],['/trade','#quickOrder'],['/account','#logoutBtn'],['/settings','#themeSwitch']]){
        await go(route,selector);
        const text=await page.locator('#main').innerText();
        assert.ok(!/SQLite|本机单用户|持久存储|本机账户与数据|额度|配额/.test(text),route);
        await shot(route.slice(1));
      }
      const a=(await api('workspace')).data.documents.account;
      const saved=await page.evaluate(async()=>{const a=TA.store.account();a.cash=123456.78;TA.store.saveAccount(a);await TA.store.flush();return a.cash;});
      assert.equal(saved,123456.78);
      assert.ok(a.value.positions.length>0);
    });
    await check('刷新与服务重启后，策略编辑、模拟账户及五条样例仍保留',async()=>{
      await page.goto('about:blank');await stop();base=await start();
      await go('/strategies','.strategy-card');
      const d=(await api('workspace')).data.documents;
      assert.equal(d.strategies.value.length,5);
      assert.equal(d.backtests.value.length,5);
      assert.equal(d.strategies.value[0].name,'回踩均线买入法 · 保存验收');
      assert.equal(d.account.value.cash,123456.78);
    });
    await check('已有新回测工作台保留，首页继续进入行情',async()=>{
      await go('/backtest/workbench','#wbStrategyTrigger');
      assert.equal(await page.locator('#wbStrategyTrigger').count(),1);
      await page.goto(base+'/');
      await page.waitForFunction(()=>location.hash==='#/market/dashboard' && document.querySelector('#main').innerText.includes('行情看板'));
    });
    await check('行情页移除常驻来源长句与统计说明，更新时间在标题右侧',async()=>{
      const text=await page.locator('#main').innerText();
      assert.ok(!text.includes('本次来源返回'));
      assert.ok(!text.includes('行情源未提供逐条交易时间'));
      assert.equal(await page.locator('.live-dashboard-head .page-sub').count(),0);
      assert.equal(await page.locator('.live-updated-at time').getAttribute('datetime'),await page.evaluate(()=>new Date(TA.marketLive.snapshot().retrievedAt).toISOString()));
      const title=await page.locator('.live-dashboard-head .page-title').boundingBox();
      const stamp=await page.locator('.live-updated-at').boundingBox();
      assert.ok(stamp.x>title.x+title.width);
      assert.ok(Math.abs((stamp.y+stamp.height/2)-(title.y+title.height/2))<15);
      await shot('market-updated-at');
    });
    await check('旧快照保留原更新时间，并用紧凑状态区分',async()=>{
      const before=await page.locator('.live-updated-at time').getAttribute('datetime');
      await page.evaluate(()=>{TA.marketLive.snapshot().stale=true;TA.router.reload();});
      await page.waitForSelector('.live-updated-at.stale');
      assert.ok((await page.locator('.live-updated-at').innerText()).includes('旧快照'));
      assert.equal(await page.locator('.live-updated-at time').getAttribute('datetime'),before);
      await page.evaluate(()=>{TA.marketLive.snapshot().stale=false;TA.router.reload();});
      await page.waitForSelector('.live-updated-at:not(.stale)');
      await page.evaluate(()=>{TA.marketLive.snapshot().retrievedAt=null;TA.router.reload();});
      await page.waitForFunction(()=>document.querySelector('.live-updated-at').textContent.includes('时间未知'));
      assert.equal(await page.locator('.live-updated-at time').getAttribute('datetime'),null);
      await page.evaluate(value=>{TA.marketLive.snapshot().retrievedAt=value;TA.router.reload();},before);
      await page.waitForSelector('.live-updated-at time[datetime]');
    });
    await check('原策略卡在窄屏可用，浅深主题与 API 配置入口可用',async()=>{
      await page.setViewportSize({width:390,height:844});
      await go('/strategies','.strategy-card');
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
      await shot('strategies-mobile');
      await go('/settings','#themeSwitch');await page.locator('label.switch').first().click();
      await page.reload();await page.waitForSelector('#themeSwitch',{state:'attached'});
      assert.equal(await page.locator('html').getAttribute('data-theme'),'dark');
      await go('/market/dashboard','.live-updated-at');
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
      await shot('market-updated-at-mobile');
      await go('/agent/config','#agProviderList');
      assert.ok(!(await page.locator('#main').innerText()).includes('额度'));
    });
    await check('零页面异常，所有验证运行于隔离数据目录',async()=>{
      assert.deepEqual(errors,[]);assert.deepEqual(external,[]);assert.deepEqual(consoleErrors,[]);
    });
  } catch(e) {
    console.error(e.stack);if(page)await shot('failure').catch(()=>{});process.exitCode=1;
  } finally {
    fs.writeFileSync(path.join(reportDir,'report.json'),JSON.stringify({checks,passed:checks.filter(x=>x.pass).length,total:checks.length,errors,consoleErrors,external},null,2));
    if(browser)await browser.close();await stop();fs.rmSync(fixtureDir,{recursive:true,force:true});
    console.log('REPORT '+path.relative(root,reportDir)+'/report.json');
  }
})();
