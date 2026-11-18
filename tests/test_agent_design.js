const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const test = require('node:test');
function design() {
  const c = vm.createContext({ window: {} });
  vm.runInContext(fs.readFileSync('src/assets/js/core/utils.js', 'utf8'), c);
  vm.runInContext(fs.readFileSync('src/assets/js/components/agent-design.js', 'utf8'), c);
  return c.window.TA.agentDesign;
}
const entry = {
  id: 'ta-news',
  kind: 'agents',
  name: '新闻分析师',
  summary: '分析新闻',
  icon: 'newspaper',
  sourceId: 'tradingagents',
  executorTeamId: 'full-research',
  status: 'in_team',
  inputs: ['研究日期'],
  outputs: ['事件报告'],
  teams: [{ id: 'analysts' }],
  blueprint: {
    group: 'analysts',
    mode: 'tool-loop',
    source: 'news.py',
    reportKey: 'news_report',
    tools: [
      {
        id: 'get_news',
        name: '公司新闻',
        description: 'News',
        source: 'tools.py:1',
        parameters: [
          { name: 'trade_date', type: 'str', injected: true, from: 'trade_date' },
          { name: 'start_date', type: 'str', injected: false }
        ]
      }
    ],
    blocks: [
      {
        id: 'task',
        name: '研究任务',
        kind: 'TASK',
        text: 'Read {current_date} <script>',
        variables: ['current_date'],
        source: 'news.py'
      }
    ]
  }
};
test('employee card has independent body, use action and prompt/tool links', () => {
  const html = design().card(entry, { node: true });
  assert.match(html, /data-work-node="model"/);
  assert.match(html, /data-design-use="ta-news"/);
  assert.match(html, /data-agent-tab="prompt"/);
  assert.match(html, /data-agent-tab="tools"/);
  let depth = 0;
  for (const tag of html.match(/<\/?button\b[^>]*>/g)) {
    depth += tag.startsWith('</') ? -1 : 1;
    assert.ok(depth <= 1, 'actions must not be nested buttons');
  }
});
test('flow and tool inspectors distinguish loops, injection and escaped source templates', () => {
  const d = design();
  assert.match(d.flow(entry), /ToolMessage/);
  assert.match(d.inspector(entry, 'tool:get_news'), /研究任务/);
  assert.match(d.inspector(entry, 'tool:get_news'), /模型参数/);
  assert.match(d.prompt(entry, 'task', 'blocks'), /&lt;script&gt;/);
  assert.match(d.prompt(entry, 'task', 'blocks'), /<mark>\{current_date\}<\/mark>/);
  const pref = JSON.parse(JSON.stringify(entry));
  pref.blueprint.mode = 'prefetch';
  assert.doesNotMatch(d.flow(pref), /ToolMessage/);
  assert.match(d.flow(pref), /资料预取/);
});
