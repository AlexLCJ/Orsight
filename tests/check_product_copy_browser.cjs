/* Product-wide interface copy audit; preserve data, controls and source timestamps. */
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
const reportDir = path.join(root, ".cache/product-copy-browser/run-" + stamp);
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
    state: ["#themeSwitch", "#amImportFile"].includes(selector)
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
(async()=>{
 try {
  base=await start();
  browser=await chromium.launch({executablePath:process.env.TA_CHROMIUM||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',headless:true});
  const context=await browser.newContext({viewport:{width:1440,height:1000}});
  await context.route('**/*',r=>{if(r.request().url().startsWith(base))r.continue();else{external.push(r.request().url());r.abort();}});
  page=await context.newPage();page.on('pageerror',e=>errors.push(e.message));page.on('console',m=>{if(m.type()==='error')consoleErrors.push(m.text());});
  const routes=[['/market/dashboard','.live-updated-at'],['/market/watchlist','#addLiveInput'],['/market/heatmap','.live-updated-at'],['/market/alerts','#main .page-title'],['/stock/600519','#sdTerminal'],['/screener','#runScreen'],['/screener/templates','#main .page-title'],['/screener/result','#resSub'],['/strategies','.strategy-card'],['/strategies/new','#stName'],['/strategies/st_1','#stName'],['/factors','#fGrid'],['/factors/builder','#fbName'],['/factors/combine','#main .page-title'],['/factors/mine','#main .page-title'],['/backtest','#btJobsHost'],['/backtest/new','#btCode'],['/backtest/workbench','#wbStrategyTrigger'],['/trade','#quickOrder'],['/trade/positions','#posTable'],['/trade/records','#recTable'],['/trade/analysis','#attrChart'],['/agent','#agQuestion'],['/agent/config','#agCfgSave'],['/agent/market?tab=teams','#amResults'],['/agent/market?tab=skills','#amImportFile'],['/agent/market?tab=mcp','#amResults'],['/settings','#themeSwitch'],['/account','#logoutBtn'],['/notifications','#ntList']];
  const audit=[];
  const banned=['全程点选，不用写代码','选股只是第一步','点选即可定义完整交易模式','拿来就能用，参数可以随便改','这里配置了哪些模型','模型 API 共用一套','问答同步保存在本机服务','顶部为最新报价；图表为来源历史口径','预警依赖行情源轮询','浏览与选择不产生模型用量','未设置条件 · 点击右上角'];
  for(const [route,selector] of routes){
   await check(route+' 标题与正文无常驻解释性副文案',async()=>{
    await go(route,selector);await page.waitForTimeout(400);
    assert.equal(await page.locator('#main .page-sub').count(),0);
    const text=await page.locator('#main').innerText();for(const copy of banned)assert.ok(!text.includes(copy),copy);
    assert.ok(!text.includes('页面渲染出错'));
    audit.push({route,title:await page.title(),text:text.slice(0,3500)});
    if(route==='/screener')await shot('screener');
    if(route==='/strategies') {assert.equal(await page.locator('.strategy-card').count(),5);await shot('strategies');}
    if(route==='/agent/config'){assert.equal(await page.locator('.ag-config-aside').count(),0);await shot('api-config');}
    if(route==='/stock/600519')assert.equal(await page.locator('.sd-foot-help').count(),0);
   });
  }
  await check('保留市场更新时间、业务元数据与字段标签',async()=>{
   await go('/market/dashboard','.live-updated-at');assert.ok(await page.locator('.live-updated-at time').getAttribute('datetime'));
   await go('/screener/result','#resSub');assert.ok((await page.locator('#resSub').innerText()).includes('只'));
   await go('/trade/positions','#posTable');assert.ok((await page.locator('.page-meta').innerText()).includes('持仓市值'));
   await go('/agent/config','#agCfgSave');assert.ok(await page.locator('#agCfgKey').count());assert.equal(await page.locator('#agCfgError').getAttribute('role'),'alert');
  });
  await check('390px 核心页面浅深主题、按钮可用且无整体溢出',async()=>{
   await page.setViewportSize({width:390,height:844});
   for(const [route,selector] of [['/screener','#runScreen'],['/strategies','.strategy-card'],['/agent/config','#agCfgSave']]){
    await go(route,selector);assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),route);
   }
   await go('/settings','#themeSwitch');await page.locator('label.switch').first().click();
   await go('/strategies','.strategy-card');await shot('strategies-mobile-dark');
  });
  await check('零页面/控制台异常，模拟记录未变成空白',async()=>{
   assert.deepEqual(errors,[]);assert.deepEqual(consoleErrors,[]);assert.deepEqual(external,[]);
   const docs=(await api('workspace')).data.documents;assert.equal(docs.strategies.value.length,5);assert.equal(docs.backtests.value.length,5);
  });
  fs.writeFileSync(path.join(reportDir,'pages.json'),JSON.stringify(audit,null,2));
 }catch(e){console.error(e.stack);if(page)await shot('failure').catch(()=>{});process.exitCode=1;}
 finally{
  fs.writeFileSync(path.join(reportDir,'report.json'),JSON.stringify({checks,passed:checks.filter(x=>x.pass).length,total:checks.length,errors,consoleErrors,external},null,2));
  if(browser)await browser.close();await stop();fs.rmSync(fixtureDir,{recursive:true,force:true});console.log('REPORT '+path.relative(root,reportDir)+'/report.json');
 }
})();
