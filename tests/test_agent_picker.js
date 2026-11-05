const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const test = require('node:test');
const path = require('node:path');
const flush = () => new Promise(resolve => setImmediate(resolve));
function setup() {
  const calls = [], picks = [], events = {};
  const menu = { hidden:true, innerHTML:'', delegated:{}, addEventListener:(name, fn)=>{ events[name]=fn; }, querySelector:()=>null, querySelectorAll:()=>[] };
  const trigger = { attributes:{}, setAttribute(k,v){this.attributes[k]=v;}, focus(){this.focused=true;} };
  const TA = { esc:s=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])), icon:()=>'',
    on:(root,_event,selector,fn)=>{root.delegated[selector]=fn;}, services:{call(name,payload){return new Promise((resolve,reject)=>calls.push({name,payload,resolve,reject}));}} };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../src/assets/js/core/agent-picker.js'),'utf8'),{window:{TA},URL});
  const picker=TA.agentPicker.create({ menu, trigger, isActive:()=>true, getState:()=>({executor:{type:'agent',id:'default-assistant'},skills:[]}),
    onPick:(kind,entry)=>{picks.push({kind,id:entry.id});}, onClose(){} });
  return {picker,menu,trigger,calls,picks,events};
}
test('opening categories loads inline choices without navigating or executing a model', async()=>{
  const app=setup();
  app.picker.open('teams');
  assert.equal(app.menu.hidden,false);
  assert.equal(app.calls[0].name,'market.catalog.list');
  assert.equal(app.calls[0].payload.kind,'teams');
  assert.match(app.menu.innerHTML,/正在加载/);
  app.calls[0].resolve({items:[{id:'full-research',name:'完整专家团',available:true,selectable:true,status:'available'}]});
  await flush();
  assert.match(app.menu.innerHTML,/data-picker-entry="full-research"/);
  assert.doesNotMatch(app.menu.innerHTML,/href=|data-skill-chip/);
  app.menu.delegated['[data-picker-entry]']({}, {getAttribute:name=>name==='data-picker-entry'?'full-research':'teams'});
  await flush();
  assert.deepEqual(app.picks,[{kind:'teams',id:'full-research'}]);
  assert.equal(app.calls.length,1);
});
test('unavailable capabilities remain inert and errors have an inline retry',async()=>{
  const app=setup();app.picker.open('mcp');app.calls[0].reject(new Error('PRIVATE_ERROR'));
  await flush();
  assert.match(app.menu.innerHTML,/data-picker-retry/);assert.doesNotMatch(app.menu.innerHTML,/PRIVATE_ERROR/);
  app.menu.delegated['[data-picker-retry]']();
  app.calls[1].resolve({items:[{id:'qq-mail',name:'QQ 邮箱',available:false,status:'unadapted',statusLabel:'待接入'}]});
  await flush();
  assert.match(app.menu.innerHTML,/disabled/);
  app.menu.delegated['[data-picker-entry]']({}, {getAttribute:name=>name==='data-picker-entry'?'qq-mail':'mcp'});
  assert.equal(app.picks.length,0);
  app.events.keydown({key:'Escape',preventDefault(){},stopPropagation(){}});
  assert.equal(app.menu.hidden,true);assert.equal(app.trigger.focused,true);
});
test('a late response cannot reopen a closed picker',async()=>{
  const app=setup();app.picker.open('tools');app.picker.close();
  app.calls[0].resolve({items:[]});await flush();
  assert.equal(app.menu.hidden,true);
});

test('the composer offers whole teams and standalone agents without exposing internal members', async()=>{
  const app=setup(); app.picker.open('teams');
  app.calls[0].resolve({items:[
    {id:'full-research',name:'完整专家团',runMode:'workflow',available:true,selectable:true,status:'available'},
    {id:'analysts',name:'内部分析团队',runMode:'team_context',status:'in_team'}
  ]}); await flush();
  assert.match(app.menu.innerHTML,/data-picker-entry="full-research"/);
  assert.doesNotMatch(app.menu.innerHTML,/内部分析团队/);
  app.menu.delegated['[data-picker-kind]']({}, {getAttribute:()=> 'agents'});
  app.calls[1].resolve({items:[
    {id:'default-assistant',name:'普通问答',status:'available',available:true,selectable:true},
    {id:'ta-bull',name:'内部多头研究员',status:'in_team',source:{id:'tradingagents'}}
  ]}); await flush();
  assert.match(app.menu.innerHTML,/data-picker-entry="default-assistant"/);
  assert.doesNotMatch(app.menu.innerHTML,/内部多头研究员/);
});

test('a category opens a right-hand panel without growing or replacing the category list', async()=>{
  const app=setup();
  app.picker.open('teams');
  app.calls[0].resolve({items:[{id:'full-research',name:'完整专家团',available:true,selectable:true,status:'available'}]});
  await flush();
  const html=app.menu.innerHTML;
  assert.match(html,/class="ag-picker-main"/);
  assert.match(html,/class="ag-picker-submenu"/);
  assert.match(html,/id="agPicker-teams"/);
  assert.match(html,/data-picker-entry="full-research"/);
  assert.equal((html.match(/data-picker-kind=/g)||[]).length,5,
    'the category list keeps exactly five stable rows');
  assert.match(html,/ag-picker-category active/);

  app.menu.delegated['[data-picker-kind]']({}, {getAttribute:()=> 'agents'});
  await flush();
  assert.equal(app.calls[1].payload.kind,'agents');
  app.calls[1].resolve({items:[{id:'default-assistant',name:'默认助手',available:true,selectable:true,status:'available'}]});
  await flush();
  assert.match(app.menu.innerHTML,/id="agPicker-agents"/);
  assert.doesNotMatch(app.menu.innerHTML,/id="agPicker-teams"/,
    'switching category only replaces the right-hand content');
  assert.equal((app.menu.innerHTML.match(/data-picker-kind=/g)||[]).length,5);
});
