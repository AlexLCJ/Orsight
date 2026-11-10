/* Read-only UI acceptance against the service the user actually starts. */
'use strict';
const {chromium}=require(process.env.TA_PLAYWRIGHT_MODULE||'/Users/changjunli/.workbuddy/binaries/node/workspace/node_modules/playwright-core');
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const root=path.resolve(__dirname,'..'),base=process.env.TA_RUNNING_URL||'http://127.0.0.1:8765';
const dir=path.join(root,'.cache/running-product-copy',new Date().toISOString().replace(/[:.]/g,'-'));fs.mkdirSync(dir,{recursive:true});
(async()=>{
 const browser=await chromium.launch({executablePath:process.env.TA_CHROMIUM||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',headless:true});
 let page=await browser.newPage({viewport:{width:1440,height:1000}});const checks=[],errors=[];
 page.on('pageerror',e=>errors.push(e.stack));
 try {
  // Check bytes from the real port, not an isolated fixture or the other worktree.
  for(const asset of ['assets/js/pages/market-live.js','assets/js/pages/screener.js','assets/js/pages/strategies.js','assets/css/pages-market-live.css']){
   const r=await page.request.get(base+'/'+asset);assert.equal(r.status(),200);
   assert.equal(crypto.createHash('sha256').update(await r.body()).digest('hex'),crypto.createHash('sha256').update(fs.readFileSync(path.join(root,'src',asset))).digest('hex'));
  }
  checks.push('served assets match this checkout');
  const routes=['/market/dashboard','/market/watchlist','/market/heatmap','/market/alerts','/stock/600519','/screener','/screener/templates','/screener/result','/strategies','/strategies/new','/strategies/st_1','/factors','/factors/builder','/factors/combine','/factors/mine','/backtest','/backtest/new','/trade','/trade/positions','/trade/records','/trade/analysis','/agent','/agent/config','/agent/market?tab=teams','/agent/market?tab=skills','/agent/market?tab=mcp','/settings','/account','/notifications'];
  const banned=['本次来源返回','尚未与交易所上市名录','行情源未提供逐条交易时间','全程点选，不用写代码','选股只是第一步','点选即可定义完整交易模式','问答同步保存在本机服务','顶部为最新报价；图表为来源历史口径'];
  const pages=[];
  for(const route of routes){
   await page.close();page=await browser.newPage({viewport:{width:1440,height:1000}});page.on('pageerror',e=>errors.push(e.stack));
   await page.goto(base+'/#'+route);await page.waitForSelector('#main .page-title, #main h1, #main .sd-terminal, #main .ag-stage');
   if(route==='/market/dashboard')await page.waitForSelector('.live-updated-at time',{timeout:45000});
   await page.waitForTimeout(250);
   const text=await page.locator('#main').innerText();assert.ok(!text.includes('页面渲染出错'),route);
   assert.equal(await page.locator('#main .page-sub').count(),0,route);
   for(const copy of banned)assert.ok(!text.includes(copy),route+': '+copy);
   if(route==='/market/dashboard'){
    assert.match(await page.locator('.live-updated-at time').innerText(),/^\d{2}-\d{2} \d{2}:\d{2}$/);
    assert.ok(await page.locator('.live-updated-at time').getAttribute('datetime'));
    assert.ok(await page.locator('#refreshLive').isVisible());
    await page.screenshot({path:path.join(dir,'market-desktop.png')});
   }
   if(route==='/strategies') {assert.equal(await page.locator('.strategy-card').count(),5);await page.screenshot({path:path.join(dir,'strategies.png')});}
   if(route==='/screener')await page.screenshot({path:path.join(dir,'screener.png')});
   checks.push(route);pages.push({route,text:text.slice(0,1600)});
  }
  await page.setViewportSize({width:390,height:844});await page.goto(base+'/#/market/dashboard');await page.waitForSelector('.live-updated-at time');
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));await page.screenshot({path:path.join(dir,'market-mobile.png')});checks.push('mobile timestamp and layout');
  assert.deepEqual(errors,[]);checks.push('zero page errors');
  fs.writeFileSync(path.join(dir,'pages.json'),JSON.stringify(pages,null,2));
 }catch(e){await page.screenshot({path:path.join(dir,'failure.png')});process.exitCode=1;console.error(e.stack);}
 finally{fs.writeFileSync(path.join(dir,'report.json'),JSON.stringify({base,root,checks,errors,passed:!process.exitCode},null,2));console.log(JSON.stringify({report:path.join(dir,'report.json'),checks:checks.length,errors}));await browser.close();}
})();
