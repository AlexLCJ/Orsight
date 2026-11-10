'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs'),path=require('node:path');
const script=fs.readFileSync(path.join(__dirname,'../src/assets/js/core/store.js'),'utf8');
function harness(local,stored,imported,options={}){
 const data=new Map(Object.entries(local||{}).map(([k,v])=>[k,JSON.stringify(v)])),requests=[];
 const toasts=[],modals=[],downloads=[],server=structuredClone(stored);
 const TA={esc:value=>String(value).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;'),ui:{toast(value){toasts.push(value)},modal(value){modals.push(value)}}};
 const context={TA,Blob,URL:{createObjectURL(blob){downloads.push({blob});return 'blob:recovery-test'},revokeObjectURL(){}},document:{createElement(){return {click(){downloads.at(-1).clicked=true;downloads.at(-1).filename=this.download}}}},localStorage:{getItem:k=>{if(options.storageUnavailable)throw Error('blocked');return data.get(k)??null},setItem:(k,v)=>{if(options.storageUnavailable||options.setFailure?.(k,v))throw Error('blocked');data.set(k,v)},removeItem:k=>data.delete(k),get length(){return data.size},key:i=>[...data.keys()][i]},fetch:async(url,request)=>{
  const body=request?.body?JSON.parse(request.body):null;requests.push({url,body});
  if(url.endsWith('/import-legacy'))return {ok:true,json:async()=>({documents:structuredClone(imported||stored),imported:[],skipped:[],rejected:options.rejected||{}})};
  if(request?.method==='PUT'){
   const key=url.split('/').at(-1),override=await options.beforeSave?.(key,body);
   if(override)return override;
   if(body.revision!==server[key].revision)return {ok:false,json:async()=>({code:'REVISION_CONFLICT',message:'数据版本冲突'})};
   server[key]={value:body.value,revision:server[key].revision+1,updatedAt:'saved'};
   return {ok:true,json:async()=>({document:structuredClone(server[key])})};
  }
  return {ok:true,json:async()=>({documents:structuredClone(server)})};
 }};context.window=context;vm.runInNewContext(script,context);return {store:TA.store,requests,data,toasts,modals,downloads,server};
}
const docs=value=>({strategies:{value,revision:1,updatedAt:'2026-11-10'}});
test('old browser strategy records migrate before reads and remain recoverable in local storage',async()=>{
 const own=[{id:'my-original',name:'我的策略'}],a=harness({'ta:strategies':own},docs([{id:'st_1'}]),docs(own));
 await a.store.init();assert.equal(a.store.strategies()[0].id,'my-original');
 assert.equal(a.requests[1].url,'/api/workspace/import-legacy');assert.deepEqual(a.requests[1].body.documents.strategies,{value:own,revision:1});
 assert.deepEqual(JSON.parse(a.data.get('ta:strategies')),own);
});
test('existing server state wins over stale browser history while provider settings are excluded',async()=>{
 const server=docs([{id:'sqlite-kept'}]);server.strategies.revision=9;
 const a=harness({'ta:strategies':[{id:'old'}],'ta:providers':[{apiKey:'test-never-send'}],'ta:settings':{theme:'dark'}},server);
 await a.store.init();assert.equal(a.store.strategies()[0].id,'sqlite-kept');
 assert.equal(a.requests[1].body.documents.strategies.revision,9);
 assert.ok(!JSON.stringify(a.requests).includes('test-never-send'));assert.equal(a.store.settings().theme,'dark');
});
test('a fresh browser performs only a workspace read',async()=>{
 const a=harness({},docs([{id:'st_1'}]));await a.store.init();assert.equal(a.requests.length,1);assert.equal(a.store.strategies()[0].id,'st_1');
});

const localCopy=a=>Object.fromEntries([...a.data].map(([key,value])=>[key,JSON.parse(value)]));
const offline=()=>({ok:false,json:async()=>({code:'WORKSPACE_UNAVAILABLE',message:'暂时离线'})});
test('a successful write of another resource cannot hide an earlier unsaved change',async()=>{
 const state=docs([]);state.savedScreens={value:[],revision:1};
 const a=harness({},state,null,{beforeSave:key=>key==='strategies'?offline():null});await a.store.init();
 a.store.saveStrategies([{id:'unsaved'}]);await assert.rejects(a.store.flush(),/离线/);
 a.store.saveSavedScreens([{id:'saved-screen'}]);await assert.rejects(a.store.flush(),/离线/);
 assert.equal(a.server.savedScreens.value[0].id,'saved-screen');assert.equal(a.store.strategies()[0].id,'unsaved');
 assert.ok(a.store.error());
});
test('pending values record their base revision and retry after reload only against that revision',async()=>{
 const a=harness({},docs([]),null,{beforeSave:offline});await a.store.init();
 a.store.saveStrategies([{id:'recover-me'}]);await assert.rejects(a.store.flush());
 const recovery=JSON.parse(a.data.get('ta:workspace_recovery'));
 assert.equal(recovery.documents.strategies.baseRevision,1);
 const b=harness(localCopy(a),docs([]));await b.store.init();await b.store.flush();
 assert.equal(b.store.strategies()[0].id,'recover-me');assert.equal(b.server.strategies.revision,2);
 assert.deepEqual(JSON.parse(b.data.get('ta:workspace_recovery')).documents,{});
});
test('conflicting recovery is archived visibly and remains exportable after new successful edits',async()=>{
 const local={'ta:workspace_recovery':{schemaVersion:1,documents:{strategies:{value:[{id:'old-unsaved'}],baseRevision:1}}}};
 const state=docs([{id:'server-kept'}]);state.strategies.revision=2;
 const a=harness(local,state);await a.store.init();
 assert.equal(a.store.strategies()[0].id,'server-kept');assert.ok(!a.requests.some(r=>r.url.includes('/documents/')));
 assert.equal(a.modals.length,1);assert.match(a.modals[0].body,/readonly/);assert.match(a.modals[0].foot,/data-export/);
 a.store.saveStrategies([{id:'new-edit'}]);await a.store.flush();
 const history=JSON.parse(a.data.get('ta:workspace_recovery_history'));
 assert.equal(history[0].value[0].id,'old-unsaved');assert.equal(history[0].baseRevision,1);
 assert.equal(history[0].serverRevision,2);assert.equal(a.store.legacyExport()['ta:workspace_recovery_history'][0].value[0].id,'old-unsaved');
 const b=harness(localCopy(a),a.server);await b.store.init();assert.equal(b.modals.length,1);
});
test('old recovery values without a known base revision are preserved without overwriting server data',async()=>{
 const a=harness({'ta:workspace_recovery':{strategies:[{id:'pre-revision-recovery'}]}},docs([{id:'server'}]));await a.store.init();
 assert.equal(a.store.strategies()[0].id,'server');assert.equal(a.requests.length,1);
 a.store.saveStrategies([{id:'later'}]);await a.store.flush();
 assert.equal(JSON.parse(a.data.get('ta:workspace_recovery_history'))[0].value[0].id,'pre-revision-recovery');
});
test('edits during an in-flight save use its resulting revision and keep the latest value',async()=>{
 let release,started;const began=new Promise(resolve=>started=resolve),gate=new Promise(resolve=>release=resolve);let count=0;
 const a=harness({},docs([]),null,{beforeSave:async()=>{if(++count===1){started();await gate}}});await a.store.init();
 a.store.saveStrategies([{id:'first'}]);await began;
 a.store.saveStrategies([{id:'second'}]);a.store.saveStrategies([{id:'latest'}]);release();await a.store.flush();
 const writes=a.requests.filter(r=>r.url.includes('/documents/'));
 assert.deepEqual(writes.map(r=>r.body.revision),[1,2]);assert.equal(writes[1].body.value[0].id,'latest');
 assert.equal(a.store.strategies()[0].id,'latest');assert.equal(a.server.strategies.value[0].id,'latest');
 assert.deepEqual(JSON.parse(a.data.get('ta:workspace_recovery')).documents,{});
});
test('a recovery retry that is still offline keeps editable pending data and rejects flush',async()=>{
 const a=harness({'ta:workspace_recovery':{schemaVersion:1,documents:{strategies:{value:[{id:'still-pending'}],baseRevision:1}}}},docs([]),null,{beforeSave:offline});
 await a.store.init();await assert.rejects(a.store.flush(),/离线/);
 assert.equal(a.store.strategies()[0].id,'still-pending');assert.ok(a.data.get('ta:workspace_recovery').includes('still-pending'));
});
test('UI preferences remain readable from memory when localStorage is unavailable',async()=>{
 const a=harness({},docs([]),null,{storageUnavailable:true});await a.store.init();
 a.store.saveSettings({theme:'dark'});assert.equal(a.store.settings().theme,'dark');
});
test('partially rejected legacy migration reports its actual error while retaining usable server records',async()=>{
 const a=harness({'ta:strategies':[{id:'old'}]},docs([{id:'usable'}]),null,{rejected:{watchlists:'自选股票代码不正确'}});
 await a.store.init();assert.equal(a.store.strategies()[0].id,'usable');
 assert.ok(a.toasts.some(toast=>toast.desc.includes('自选股票代码不正确')));
});
test('pending recovery takes priority over an older legacy value for the same resource',async()=>{
 const local={'ta:strategies':[{id:'old-legacy'}],
  'ta:workspace_recovery':{schemaVersion:1,documents:{strategies:{value:[{id:'latest-pending'}],baseRevision:1}}}};
 const migrated=docs([{id:'old-legacy'}]);migrated.strategies.revision=2;
 const a=harness(local,docs([]),migrated);await a.store.init();await a.store.flush();
 assert.equal(a.store.strategies()[0].id,'latest-pending');assert.equal(a.modals.length,0);
 assert.ok(!a.requests.some(request=>request.url.endsWith('/import-legacy')));
 assert.equal(JSON.parse(a.data.get('ta:strategies'))[0].id,'old-legacy');
});
test('an already committed pending value clears recovery without another write or conflict dialog',async()=>{
 const state=docs([{id:'already-saved'}]);state.strategies.revision=2;
 const a=harness({'ta:workspace_recovery':{schemaVersion:1,documents:{strategies:{value:[{id:'already-saved'}],baseRevision:1}}}},state);
 await a.store.init();await a.store.flush();assert.equal(a.requests.length,1);assert.equal(a.modals.length,0);
 assert.deepEqual(JSON.parse(a.data.get('ta:workspace_recovery')).documents,{});
 assert.equal(a.data.has('ta:workspace_recovery_history'),false);
});
test('the recovery dialog exports the preserved copy as JSON',async()=>{
 const state=docs([{id:'server'}]);state.strategies.revision=2;
 const a=harness({'ta:workspace_recovery':{schemaVersion:1,documents:{strategies:{value:[{id:'<old-unsaved>'}],baseRevision:1}}}},state);
 await a.store.init();let exportCopy;
 a.modals[0].onMount({querySelector(){return {addEventListener(type,listener){exportCopy=listener}}}});exportCopy();
 assert.equal(a.downloads[0].clicked,true);assert.equal(a.downloads[0].filename,'workspace-recovery.json');
 assert.equal(JSON.parse(await a.downloads[0].blob.text())[0].value[0].id,'<old-unsaved>');
 assert.match(a.modals[0].body,/&lt;old-unsaved&gt;/);
});
test('a failed history write cannot erase the original durable conflict copy on a later save',async()=>{
 const recovery={schemaVersion:1,documents:{strategies:{value:[{id:'must-survive'}],baseRevision:1}}};
 const state=docs([{id:'server'}]);state.strategies.revision=2;
 const a=harness({'ta:workspace_recovery':recovery},state,null,{setFailure:key=>key==='ta:workspace_recovery_history'});
 await a.store.init();a.store.saveStrategies([{id:'new-edit'}]);await a.store.flush();
 assert.deepEqual(JSON.parse(a.data.get('ta:workspace_recovery')),recovery);
 assert.equal(a.store.legacyExport()['ta:workspace_recovery_history'][0].value[0].id,'must-survive');
});
