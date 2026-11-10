/* Read-only acceptance for the canonical running product, not a second preview. */
'use strict';
const {chromium}=require(process.env.TA_PLAYWRIGHT_MODULE||'/Users/changjunli/.workbuddy/binaries/node/workspace/node_modules/playwright-core');
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const base=process.env.TA_RUNNING_URL||'http://127.0.0.1:8765';
const dir=path.resolve(__dirname,'../.cache/unified-startup-browser',new Date().toISOString().replace(/[:.]/g,'-'));fs.mkdirSync(dir,{recursive:true});
(async()=>{
 const browser=await chromium.launch({executablePath:process.env.TA_CHROMIUM||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',headless:true});
 const page=await browser.newPage({viewport:{width:1440,height:1000}}),checks=[],errors=[];let posts=0;
 page.on('pageerror',e=>errors.push(e.message));page.on('request',r=>{if(['POST','PUT','DELETE'].includes(r.method()) && !r.url().endsWith('/api/backtest/validate'))posts++;});
 async function check(name,fn){await fn();checks.push(name);console.log('PASS '+name);}
 try {
  let jobs,job;
  await check('actual API exposes workbench and preserves both histories',async()=>{
   const status=await (await page.request.get(base+'/api/backtest/workbench/status')).json();assert.equal(status.available,true);
   jobs=(await (await page.request.get(base+'/api/backtest/jobs?limit=50')).json()).jobs;
   const expected=['bt_074398e5c4e6','bt_7f4cd501d071','bt_c2589b8231cb','bt_5a088eff6085','bt_f24458522f04','bt_35c22029dcf7','bt_3977ab9ae749','bt_847d5e2e4f9d','bt_b653721deb4e'];
   expected.forEach(id=>assert.ok(jobs.some(j=>j.jobId===id),id));job=jobs.find(j=>j.jobId==='bt_35c22029dcf7');
  });
  await check('top-level backtest opens history, then row opens the same run in workbench',async()=>{
   await page.goto(base+'/#/backtest');await page.waitForSelector('[data-bt-open]');
   assert.ok((await page.locator('#main .page-title').innerText()).includes('历史回测'));
   assert.equal(await page.locator('a[href="#/backtest/compare"]').count(),0);
   await page.waitForFunction(()=>document.getAnimations().every(a=>a.effect.getTiming().iterations===Infinity || a.playState!=='running'));await page.screenshot({animations:'disabled',path:path.join(dir,'history.png')});
   await page.locator('[data-bt-open="'+job.jobId+'"]').click();await page.waitForSelector('#wbResults [data-bt-chart] canvas');
   assert.ok(page.url().includes(job.jobId));assert.ok(await page.locator('#wbEditor textarea').isVisible());
  });
  await check('compact parameters, visible metrics and designed strategy/run pickers',async()=>{
   assert.equal(await page.locator('#wbStrategyTrigger').evaluate(n=>n.tagName),'BUTTON');
   assert.equal(await page.locator('#wbHistoryTrigger').evaluate(n=>n.tagName),'BUTTON');
   assert.equal(await page.locator('#wbParamDetails').evaluate(n=>n.open),false);
   assert.ok((await page.locator('#wbRunHead').innerText()).includes('总收益'));
   await page.waitForFunction(()=>document.getAnimations().every(a=>a.effect.getTiming().iterations===Infinity || a.playState!=='running'));await page.screenshot({animations:'disabled',path:path.join(dir,'workbench.png')});
   await page.locator('#wbHistoryTrigger').click();assert.equal(await page.locator('#wbHistoryTrigger').getAttribute('aria-expanded'),'true');await page.keyboard.press('Escape');
  });
  await check('NAV uses market Canvas engine and smoothly zooms without replacing canvas',async()=>{
   const host=page.locator('#wbResults [data-bt-chart]');await host.scrollIntoViewIfNeeded();
   await page.evaluate(()=>{const h=document.querySelector('#wbResults [data-bt-chart]');window.originalCanvas=h.querySelector('canvas');});
   const count=Number(await host.getAttribute('data-visible-count')),box=await host.boundingBox();
   await page.mouse.move(box.x+box.width*.6,box.y+box.height*.4);await page.mouse.wheel(0,-240);await page.waitForTimeout(600);
   assert.ok(Number(await host.getAttribute('data-visible-count'))<count);
   assert.equal(await page.evaluate(()=>document.querySelector('#wbResults [data-bt-chart] canvas')===window.originalCanvas),true);
   assert.equal(await page.evaluate(()=>document.querySelector('#wbResults').__btBacktestResults.state.chart.engine instanceof TA.StockChart),true);
   await page.locator('[data-bt-chart-reset]').click();
  });
  await check('frozen price candles and buy/sell markers open from this run',async()=>{
   await page.locator('[data-bt-trade-chart]').first().click();await page.waitForSelector('[data-trade-candle]');
   assert.ok(await page.locator('[data-trade-marker]').count());assert.ok(await page.locator('[data-trade-row]').count());
   await page.waitForFunction(()=>document.getAnimations().every(a=>a.effect.getTiming().iterations===Infinity || a.playState!=='running'));await page.screenshot({animations:'disabled',path:path.join(dir,'trades.png')});await page.locator('[data-trade-close]').click();
  });
  await check('five original strategy cards remain, market keeps compact update time',async()=>{
   await page.goto(base+'/#/strategies');await page.waitForSelector('.strategy-card');assert.equal(await page.locator('.strategy-card').count(),5);
   await page.goto(base+'/#/market/dashboard');await page.waitForSelector('.live-updated-at time');assert.ok(!(await page.locator('#main').innerText()).includes('本次来源返回'));
  });
  await check('zero writes, model calls or page exceptions',async()=>{assert.equal(posts,0);assert.deepEqual(errors,[]);});
 }catch(e){process.exitCode=1;console.error(e.stack);await page.waitForFunction(()=>document.getAnimations().every(a=>a.effect.getTiming().iterations===Infinity || a.playState!=='running'));await page.screenshot({animations:'disabled',path:path.join(dir,'failure.png')});}
 finally{fs.writeFileSync(path.join(dir,'report.json'),JSON.stringify({base,checks,errors,posts,passed:!process.exitCode},null,2));console.log('REPORT '+dir);await browser.close();}
})();
