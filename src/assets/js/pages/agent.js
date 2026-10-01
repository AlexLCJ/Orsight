/* ==========================================================
   Agent Demo：自然语言投研入口、插件目录、研究流水、表现追踪
   Pi 与真实数据尚未接入；页面不生成虚构行情或收益。
   ========================================================== */
(function (global) {
  'use strict';
  var TA = global.TA;
  var P = TA.pages = TA.pages || {};

  var EXAMPLES = [
    { icon: 'activity', title: '市场发生了什么', text: '今天半导体板块为什么下跌？有哪些支持和反对的解释？' },
    { icon: 'fileText', title: '研究一家公司', text: '帮我研究宁德时代最近的财报和公告，列出主要风险。' },
    { icon: 'sliders', title: '验证投资想法', text: '低估值、高 ROE 的选股方法过去有效吗？先形成规则再回测。' }
  ];
  var MODES = {
    screener: {
      name: '说话选股', label: '描述你的选股想法', placeholder: '例如：找最近放量突破 60 日新高、主力资金流入的股票…',
      welcome: '想找什么样的股票？', description: '用自然语言描述条件，在这里与 Agent 讨论并确认规则。',
      examples: [
        { title: '量价条件', text: '帮我找连续三天缩量下跌后反弹的股票，并说明筛选条件。' },
        { title: '基本面条件', text: '找市值 500 亿以上、ROE 大于 15% 的股票，并整理成可编辑的筛选规则。' },
        { title: '股息条件', text: '找股息率超过 4%、市盈率低于 15 倍的银行股。' }
      ]
    },
    factors: {
      name: '信号研究', label: '描述你的信号想法', placeholder: '例如：研究资金流入与股价企稳能否组成有效信号…',
      welcome: '想研究什么信号？', description: '描述方向，让 Agent 整理假设、数据来源和验证方法。',
      examples: [
        { title: '动量信号', text: '研究放量突破与主力资金流入能否组成选股信号，并说明如何回测。' },
        { title: '质量信号', text: '研究高 ROE 与低估值组合信号的假设和失效风险。' }
      ]
    },
    research: {
      name: '研报问答', label: '输入你的研报问题', placeholder: '例如：最近的研报如何看待这家公司的盈利变化？…',
      welcome: '想从研报中了解什么？', description: '在 Agent 中提出问题，查看带来源的研究结果。',
      examples: [
        { title: '对比观点', text: '比较最近研报对宁德时代盈利前景的不同看法，并标注来源。' },
        { title: '梳理风险', text: '整理最近银行板块研报提及的主要风险，并给出原文出处。' }
      ]
    }
  };
  var PLUGINS = [
    { icon: 'activity', name: '行情与板块', type: '数据工具', phase: 'P0', desc: '查询市场、板块、个股行情。', input: '市场、标的、日期', output: '数值、数据时间、来源' },
    { icon: 'barChart', name: '公司与财务', type: '数据工具', phase: 'P0', desc: '获取公司事实和财务指标。', input: '股票代码、报告期', output: '指标、单位、报告期、原始出处' },
    { icon: 'fileText', name: '公告与资讯', type: '资料工具', phase: 'P0', desc: '检索公告、新闻与授权资料。', input: '标的、主题、时间范围', output: '原文链接、发布时间、检索片段' },
    { icon: 'sliders', name: '策略草案', type: '工作流工具', phase: 'P1', desc: '把想法整理成可编辑规则。', input: '投资想法、对象、约束', output: '规则草案、缺失参数、确认状态' },
    { icon: 'barChart2', name: '回测连接', type: '工作流工具', phase: 'P1', desc: '提交经用户确认的规则。', input: '已确认规则、数据范围、费用参数', output: 'Python 任务、代码、日志、交易记录' },
    { icon: 'tool', name: '外部数据适配', type: '扩展接入', phase: '候选', desc: '将核验过的 API 或 MCP 转为受限工具。', input: '授权后的服务配置', output: '统一的权限、来源、时间和错误状态' }
  ];
  var SKILLS = [
    { id: 'market-brief', icon: 'activity', name: '市场速览', desc: '梳理行情变化和不同解释' },
    { id: 'company-research', icon: 'fileText', name: '公司研究', desc: '从财务和公告寻找证据' },
    { id: 'strategy-review', icon: 'sliders', name: '策略验证', desc: '先整理规则，再交给回测' }
  ];
  var MODELS = [
    { id: 'pi-default', name: 'Pi 默认模型', detail: '由服务端配置' },
    { id: 'qwen3', name: 'Qwen3', detail: '示例 · 需接入 API' },
    { id: 'minicpm5-2b', name: 'MiniCPM 5 2B', detail: '示例 · 需接入 API' }
  ];
  var clearHistoryMedia = null;

  function pageHead(title, sub, action) {
    return '<div class="page-head"><div class="ph-left"><div class="page-title">' + title + '</div><div class="page-sub">' + sub +
      '</div></div><div class="page-actions">' + (action || '') + '</div></div>';
  }
  function crumbs(name) {
    return '<div class="crumbs"><a href="#/agent">投研智能助手</a><span class="sep">/</span><span>' + name + '</span></div>';
  }
  function records() {
    var list = TA.store.get('agentResearchRuns', []);
    return Array.isArray(list) ? list : [];
  }
  function saveRecord(record) {
    TA.store.update('agentResearchRuns', function (list) {
      list = Array.isArray(list) ? list : [];
      return [record].concat(list.filter(function (item) { return item.id !== record.id; })).slice(0, 80);
    }, []);
  }
  function intentOf(question) {
    if (/回测|策略|选股方法|交易规则|均线|验证|有效吗/.test(question)) return '策略验证';
    if (/公司|财报|基本面|宁德时代|贵州茅台|比亚迪|[036]\d{5}/.test(question)) return '公司研究';
    if (/研报|公告|新闻|资讯|文章/.test(question)) return '资料问答';
    return '市场研究';
  }
  function planFor(intent) {
    if (intent === '策略验证') return ['澄清股票池、规则和时间范围', '形成可编辑的策略草案', '用户确认后交给现有回测模块'];
    if (intent === '公司研究') return ['确认公司与报告期', '查询财务、公告与行情来源', '整理支持、反对证据和风险'];
    if (intent === '资料问答') return ['确定材料与时间范围', '查找原文和发布时间', '对照原文整理观点与缺口'];
    return ['确认市场、板块与日期', '查询行情及同期资料', '整理解释、反例与风险'];
  }
  function statusText(status) {
    return { disconnected: '接口待接入', submitted: '已提交', clarification: '等待补充', complete: '研究完成' }[status] || '待处理';
  }
  function statusTag(status) {
    return '<span class="tag ' + (status === 'complete' ? 'green' : status === 'disconnected' ? 'warn' : 'gray') + '">' + statusText(status) + '</span>';
  }
  function modelById(id, options) {
    options = options || MODELS;
    return options.filter(function (item) { return item.id === id; })[0] || options[0];
  }
  function capabilityById(kind, id) {
    return (kind === 'skill' ? SKILLS : PLUGINS).filter(function (item) {
      return (item.id || item.name) === id;
    })[0] || null;
  }
  function historyGroup(record) {
    var date = new Date(record.updatedAtISO || record.createdAtISO || record.createdAt);
    if (isNaN(date.getTime())) return '更早';
    var today = new Date(); today.setHours(0, 0, 0, 0);
    var days = Math.floor((today.getTime() - new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()) / 86400000);
    if (days <= 0) return '今天';
    if (days === 1) return '昨天';
    if (days < 7) return '最近 7 天';
    return '更早';
  }
  function historyListHtml(activeId, query) {
    var list = records();
    var keyword = String(query || '').trim().toLowerCase();
    if (keyword) list = list.filter(function (record) { return String(record.question || '').toLowerCase().indexOf(keyword) >= 0; });
    if (!list.length) return '<div class="ag-rail-empty">' + (keyword ? '没有找到相关对话' : '还没有对话。<br>从右侧输入一个问题开始。') + '</div>';
    var previousGroup = '';
    return list.map(function (record) {
      var group = historyGroup(record);
      var heading = group === previousGroup ? '' : '<div class="ag-history-group">' + group + '</div>';
      previousGroup = group;
      var active = record.id === activeId;
      return heading + '<a class="ag-history-item' + (active ? ' active' : '') + '" href="#/agent?run=' + encodeURIComponent(record.id) +
        '" title="' + TA.esc(record.question) + '"' + (active ? ' aria-current="page"' : '') + '><span>' + TA.esc(record.question) +
        '</span><small>' + TA.esc(record.intent || '投研对话') + '</small></a>';
    }).join('');
  }
  function reportHtml(report) {
    if (!report || !Array.isArray(report.sources) || !report.sources.length) return '';
    return '<div class="ag-chat-report"><p>' + TA.esc(report.summary || '') + '</p><div class="ag-chat-sources"><b>资料来源</b>' +
      report.sources.map(function (source) {
        var title = TA.esc(source.title || source.name || '资料来源');
        var url = /^https?:\/\//.test(source.url || '') ? source.url : '';
        return url ? '<a href="' + TA.esc(url) + '" target="_blank" rel="noopener noreferrer">' + title + TA.icon('externalLink', 'sm') + '</a>' : '<span>' + title + '</span>';
      }).join('') + '</div></div>';
  }
  function recordMessages(record) {
    if (Array.isArray(record.messages) && record.messages.length) return record.messages;
    // 旧版 Demo 只有一条问题；按原状态兼容显示，避免本地记录丢失。
    var out = [{ role: 'user', text: record.question, capabilities: [] }];
    if (record.clarification) out.push({ role: 'assistant', kind: 'clarification', text: record.clarification });
    else if (record.report && Array.isArray(record.report.sources) && record.report.sources.length)
      out.push({ role: 'assistant', kind: 'report', report: record.report });
    else if (record.status === 'disconnected') out.push({ role: 'assistant', kind: 'unavailable', intent: record.intent });
    return out;
  }
  function chosenHtml(capabilities) {
    if (!Array.isArray(capabilities) || !capabilities.length) return '';
    return '<div class="ag-turn-tags">' + capabilities.map(function (entry) {
      var item = capabilityById(entry.kind, entry.id);
      return item ? '<span>' + (entry.kind === 'skill' ? 'Skill · ' : '插件 · ') + TA.esc(item.name) + '</span>' : '';
    }).join('') + '</div>';
  }
  function assistantHtml(message) {
    if (message.kind === 'unavailable') {
      return '<div class="ag-answer-title">Pi 服务尚未接入</div><p>问题已保存在本地。以下处理路径仅用于界面演示，尚未调用模型或真实数据。</p>' +
        '<div class="ag-answer-plan"><span>计划的研究步骤</span>' + planFor(message.intent || '市场研究').map(function (step, index) {
          return '<div><i>' + (index + 1) + '</i>' + TA.esc(step) + '</div>';
        }).join('') + '</div>';
    }
    if (message.kind === 'clarification') return '<div class="ag-answer-title">需要补充信息</div><p>' + TA.esc(message.text) + '</p>';
    if (message.kind === 'report') return '<div class="ag-answer-title">研究结果</div>' + reportHtml(message.report);
    if (message.kind === 'pending') return '<div class="ag-answer-title">请求已提交</div><p>服务已接收请求，等待研究任务返回。接入后可在这里显示步骤与证据。</p>';
    return '<div class="ag-answer-title">回复</div><p>' + TA.esc(message.text || '') + '</p>';
  }
  function feedHtml(record, busy, mode) {
    var config = MODES[mode];
    if (!record) return '<div class="ag-chat-welcome"><h1>' + (config ? config.welcome : '今天想研究什么？') + '</h1>' +
      '<p>' + (config ? config.description : '从一个问题开始，慢慢找到值得相信的证据。') + '</p>' +
      '<div class="ag-prompt-label">可以试着问</div><div class="ag-prompt-list">' + (config ? config.examples : EXAMPLES).map(function (example) {
        return '<button type="button" data-example="' + TA.esc(example.text) + '"><span>' +
          '<b>' + example.title + '</b><small>' + TA.esc(example.text) + '</small></span>' + TA.icon('chevronRight', 'sm') + '</button>';
      }).join('') + '</div></div>';
    var messages = recordMessages(record).slice();
    if (busy) messages.push({ role: 'assistant', kind: 'loading' });
    return '<div class="ag-conversation"><div class="ag-conversation-date">本地研究记录 · ' + TA.esc(record.createdAt) + '</div>' +
      messages.map(function (message) {
        if (message.role === 'user') return '<div class="ag-turn ag-turn-user"><div class="ag-user-message">' + TA.esc(message.text) +
          '</div>' + chosenHtml(message.capabilities) + '</div>';
        return '<div class="ag-turn ag-turn-assistant"><span class="ag-agent-avatar">研</span><div class="ag-agent-message">' +
          (message.kind === 'loading' ? '<div class="ag-loading"><i></i><i></i><i></i></div>' : assistantHtml(message)) + '</div></div>';
      }).join('') + '</div>';
  }
  function toolsListHtml(kind, selected) {
    var list = kind === 'skill' ? SKILLS : PLUGINS;
    return list.map(function (item) {
      var id = item.id || item.name;
      var checked = selected.some(function (entry) { return entry.kind === kind && entry.id === id; });
      return '<button type="button" class="ag-tool-row' + (checked ? ' selected' : '') + '" data-cap-kind="' + kind + '" data-cap-id="' + TA.esc(id) +
        '" aria-pressed="' + checked + '"><span class="ag-tool-icon">' + TA.icon(item.icon, 'sm') + '</span><span class="ag-tool-copy"><b>' +
        TA.esc(item.name) + '</b><small>' + TA.esc(item.desc) + '</small></span><span class="ag-tool-state">' +
        (checked ? TA.icon('check', 'sm') : (kind === 'skill' ? 'Skill' : item.phase)) + '</span></button>';
    }).join('');
  }
  function toolMenuHtml(selected) {
    return '<div class="ag-menu-head"><b>添加研究能力</b><small>Demo 选择</small></div>' +
      '<div class="ag-menu-tabs"><button type="button" class="active" data-tool-tab="skill">Skills</button>' +
      '<button type="button" data-tool-tab="plugin">插件</button></div><div class="ag-menu-items" id="agMenuItems">' +
      toolsListHtml('skill', selected) + '</div><div class="ag-menu-foot">选择将随问题提交；工具尚未接入。' +
      '<a href="#/agent/plugins">查看插件目录 ' + TA.icon('arrowRight', 'sm') + '</a></div>';
  }
  function modelMenuHtml(selectedModel, effort, options) {
    return '<div class="ag-menu-head"><b>选择模型</b><small>由服务端接入 API</small></div><div class="ag-menu-items">' +
      options.map(function (item) {
        return '<button type="button" class="ag-model-row' + (item.id === selectedModel ? ' selected' : '') + '" data-model="' + item.id +
          '"><span><b>' + TA.esc(item.name) + '</b><small>' + TA.esc(item.detail) + '</small></span>' +
          (item.id === selectedModel ? TA.icon('check', 'sm') : '') + '</button>';
      }).join('') + '</div><div class="ag-effort"><b>思考强度 <small>接入后由服务端校验</small></b><div>' +
      [['quick', '快速'], ['standard', '标准'], ['deep', '深入']].map(function (item) {
        return '<button type="button" data-effort="' + item[0] + '" class="' + (effort === item[0] ? 'active' : '') + '">' + item[1] + '</button>';
      }).join('') + '</div></div><div class="ag-menu-foot">API 密钥未来保存在服务端，当前页面不收集密钥。</div>';
  }

  P.agentAssistant = function (params) {
    params = params || {};
    var selected = records().filter(function (item) { return item.id === params.run; })[0] || null;
    var mode = params.mode || selected && selected.mode || '';
    var config = MODES[mode];
    var strategy = params.strategy && TA.store.strategies().filter(function (item) { return item.id === params.strategy; })[0];
    var preset = strategy ? '请帮我研究策略「' + strategy.name + '」的假设、风险和需要明确的回测参数。' : '';
    var initialModel = selected && selected.modelId || TA.store.get('agentDemoModel', 'pi-default');
    var initialEffort = selected && selected.reasoningEffort || TA.store.get('agentDemoEffort', 'standard');
    var html = '<div class="ag-stage" id="agStage"><aside class="ag-history-rail" id="agHistoryRail" aria-label="对话历史">' +
      '<div class="ag-rail-head"><div><b>历史对话</b><span>仅保存在本浏览器</span></div>' +
      '<button type="button" class="ag-rail-collapse" id="agRailCollapse" aria-label="收起历史对话" title="收起历史对话">' + TA.icon('layout', 'sm') + '</button></div>' +
      '<button type="button" class="ag-rail-new" id="agNew">' + TA.icon('plus', 'sm') + '新对话</button>' +
      '<label class="ag-rail-search">' + TA.icon('search', 'sm') + '<input id="agHistorySearch" type="search" placeholder="搜索对话" autocomplete="off" aria-label="搜索历史对话"></label>' +
      '<div class="ag-history-list" id="agHistoryList">' + historyListHtml(selected && selected.id, '') + '</div>' +
      '<div class="ag-rail-foot"><span>研究记录</span><a href="#/agent/decisions">查看决策流水 ' + TA.icon('arrowRight', 'sm') + '</a></div></aside>' +
      '<button type="button" class="ag-history-scrim" id="agHistoryScrim" aria-label="关闭历史对话" hidden></button>' +
      '<div class="ag-chat-panel"><header class="ag-chat-header"><div class="ag-chat-heading">' +
      '<button type="button" class="ag-history-toggle" id="agHistoryToggle" aria-label="收起历史对话" aria-controls="agHistoryRail" aria-expanded="true" title="收起历史对话">' + TA.icon('layout') + '</button>' +
      '<div class="ag-chat-identity"><b>' + (config ? config.name : '投研智能助手') + '</b><small>Agent 对话 · 前端演示</small></div></div>' +
      '<div class="ag-chat-head-actions"><a class="ag-ai-config-link" href="#/agent/config" aria-label="AI 配置" title="配置 Pi 模型 API">' + TA.icon('settings', 'sm') + '<span>AI 配置</span></a>' +
      '<button type="button" class="ag-new-chat" id="agHeaderNew">' + TA.icon('plus', 'sm') + '新对话</button></div></header>' +
      '<div class="ag-chat-feed" id="agFeed" aria-live="polite">' + feedHtml(selected, false, mode) + '</div>' +
      '<div class="ag-compose-dock"><div class="ag-compose"><div class="ag-selected" id="agSelected" hidden></div>' +
      '<label class="ag-compose-label" for="agQuestion">' + (config ? config.label : '输入你的投研问题') + '</label><textarea id="agQuestion" rows="2" maxlength="1000" placeholder="' + (config ? config.placeholder : '向投研助手提问，或描述你的投资想法…') + '">' + TA.esc(preset) + '</textarea>' +
      '<div class="ag-compose-toolbar"><div class="ag-compose-left"><div class="ag-menu-anchor"><button type="button" class="ag-add-button" id="agAdd" aria-label="添加 Skill 或插件" aria-expanded="false" aria-controls="agToolsMenu">' + TA.icon('plus', 'lg') + '</button>' +
      '<div class="ag-popover ag-tools-menu" id="agToolsMenu" hidden></div></div><span class="ag-permission">' + TA.icon('shield', 'sm') + '只读研究</span></div>' +
      '<div class="ag-compose-right"><div class="ag-menu-anchor ag-model-anchor"><button type="button" class="ag-model-button" id="agModel" aria-expanded="false" aria-controls="agModelMenu"><span id="agModelName">' +
      TA.esc(modelById(initialModel).name) + '</span><span class="ag-effort-label" id="agEffortName">' + ({ quick: '快速', standard: '标准', deep: '深入' }[initialEffort] || '标准') + '</span>' + TA.icon('chevronDown', 'sm') + '</button>' +
      '<div class="ag-popover ag-model-menu" id="agModelMenu" hidden></div></div><button type="button" class="ag-mic-button" id="agMic" aria-label="语音输入（待接入）" title="语音输入待接入">' + TA.icon('mic') + '</button>' +
      '<button type="button" class="ag-send-button" id="agSend" aria-label="发送问题" title="发送问题">' + TA.icon('arrowUp') + '</button></div></div></div>' +
      '<div class="ag-compose-hint">前端演示 · 模型和数据尚未接入，研究内容请核对原始来源</div></div></div></div>';
    return { html: html, mount: function (root) {
      var stage = root.querySelector('#agStage');
      var feed = root.querySelector('#agFeed');
      var historyList = root.querySelector('#agHistoryList');
      var historySearch = root.querySelector('#agHistorySearch');
      var historyToggle = root.querySelector('#agHistoryToggle');
      var railCollapse = root.querySelector('#agRailCollapse');
      var historyScrim = root.querySelector('#agHistoryScrim');
      var input = root.querySelector('#agQuestion');
      var send = root.querySelector('#agSend');
      var add = root.querySelector('#agAdd');
      var toolsMenu = root.querySelector('#agToolsMenu');
      var modelButton = root.querySelector('#agModel');
      var modelMenu = root.querySelector('#agModelMenu');
      var selectedBox = root.querySelector('#agSelected');
      var selectedCapabilities = [];
      var modelId = initialModel;
      var modelOptions = MODELS.slice();
      var effort = initialEffort;
      var busy = false;
      var toolTab = 'skill';
      var historyMedia = global.matchMedia('(max-width: 960px)');
      function renderHistory() {
        historyList.innerHTML = historyListHtml(selected && selected.id, historySearch.value);
      }
      function isNarrow() { return historyMedia.matches; }
      function syncHistoryControl() {
        stage.classList.remove('ag-history-open');
        historyScrim.hidden = true;
        var open = !isNarrow() && !stage.classList.contains('ag-history-collapsed');
        historyToggle.setAttribute('aria-expanded', open ? 'true' : 'false');
        historyToggle.setAttribute('aria-label', open ? '收起历史对话' : '展开历史对话');
        historyToggle.title = open ? '收起历史对话' : '展开历史对话';
      }
      function setHistoryOpen(open) {
        if (isNarrow()) {
          stage.classList.toggle('ag-history-open', open);
          historyScrim.hidden = !open;
          if (open) historySearch.focus();
        } else {
          stage.classList.remove('ag-history-open');
          historyScrim.hidden = true;
          stage.classList.toggle('ag-history-collapsed', !open);
          TA.store.set('agentHistoryCollapsed', !open);
        }
        historyToggle.setAttribute('aria-expanded', open ? 'true' : 'false');
        historyToggle.setAttribute('aria-label', open ? '收起历史对话' : '展开历史对话');
        historyToggle.title = open ? '收起历史对话' : '展开历史对话';
      }
      function resizeInput() {
        input.style.height = 'auto';
        input.style.height = Math.min(input.scrollHeight, 180) + 'px';
        send.disabled = busy || !input.value.trim();
      }
      function closeMenus() {
        toolsMenu.hidden = true; modelMenu.hidden = true;
        add.setAttribute('aria-expanded', 'false'); modelButton.setAttribute('aria-expanded', 'false');
      }
      function renderSelected() {
        selectedBox.hidden = !selectedCapabilities.length;
        selectedBox.innerHTML = selectedCapabilities.map(function (entry) {
          var item = capabilityById(entry.kind, entry.id);
          return item ? '<button type="button" data-remove-cap="' + TA.esc(entry.kind + ':' + entry.id) + '">' +
            TA.esc(item.name) + TA.icon('x', 'sm') + '</button>' : '';
        }).join('');
        toolsMenu.innerHTML = toolMenuHtml(selectedCapabilities);
        if (toolTab !== 'skill') {
          toolsMenu.querySelector('[data-tool-tab="skill"]').classList.remove('active');
          toolsMenu.querySelector('[data-tool-tab="plugin"]').classList.add('active');
          toolsMenu.querySelector('#agMenuItems').innerHTML = toolsListHtml('plugin', selectedCapabilities);
        }
      }
      function renderFeed() {
        feed.innerHTML = feedHtml(selected, busy, mode);
        requestAnimationFrame(function () { if (root.isConnected) feed.scrollTop = feed.scrollHeight; });
      }
      function submit() {
        var question = input.value.trim();
        if (busy || !question) { input.focus(); return; }
        var capabilities = selectedCapabilities.slice();
        var isNew = !selected;
        if (!selected) {
          selected = { id: TA.uid('research'), question: question, intent: config ? config.name : intentOf(question), mode: mode, status: 'submitted',
            createdAt: new Date().toLocaleString('zh-CN', { hour12: false }), createdAtISO: new Date().toISOString(), report: null,
            messages: [{ role: 'user', text: question, capabilities: capabilities }] };
          history.replaceState(null, '', '#/agent' + (mode ? '/' + mode : '') + '?run=' + encodeURIComponent(selected.id));
        }
        selected.modelId = modelId;
        selected.reasoningEffort = effort;
        if (!isNew) {
          selected.messages = recordMessages(selected);
          selected.messages.push({ role: 'user', text: question, capabilities: capabilities });
        }
        selected.status = 'submitted';
        selected.updatedAtISO = new Date().toISOString();
        saveRecord(selected);
        renderHistory();
        busy = true; input.value = ''; selectedCapabilities = [];
        renderSelected(); resizeInput(); renderFeed(); closeMenus();
        var record = selected;
        // 后端接入点：服务端校验模型与能力 ID；API 密钥只保存在服务端。
        TA.services.call('agent.message.send', {
          message: question, localRunId: record.id, sessionId: record.sessionId || null,
          modelId: modelId, reasoningEffort: effort, capabilities: capabilities, mode: mode || 'general'
        }).then(function (result) {
          if (result && result.sessionId) record.sessionId = result.sessionId;
          if (result && result.clarification) {
            record.status = 'clarification'; record.clarification = result.clarification;
            record.messages.push({ role: 'assistant', kind: 'clarification', text: result.clarification });
          } else if (result && result.report && Array.isArray(result.report.sources) && result.report.sources.length) {
            record.status = 'complete'; record.report = result.report;
            record.messages.push({ role: 'assistant', kind: 'report', report: result.report });
          } else {
            record.status = 'submitted';
            record.messages.push({ role: 'assistant', kind: 'pending' });
          }
          saveRecord(record);
        }).catch(function () {
          record.status = 'disconnected';
          record.messages.push({ role: 'assistant', kind: 'unavailable', intent: intentOf(question) });
          saveRecord(record);
        }).finally(function () {
          if (!root.isConnected) return;
          busy = false; resizeInput();
          if (selected && selected.id === record.id) { renderFeed(); renderHistory(); }
        });
      }
      add.addEventListener('click', function (event) {
        event.stopPropagation(); var opening = toolsMenu.hidden; closeMenus();
        if (opening) { toolsMenu.hidden = false; add.setAttribute('aria-expanded', 'true'); }
      });
      modelButton.addEventListener('click', function (event) {
        event.stopPropagation(); var opening = modelMenu.hidden; closeMenus();
        if (opening) { modelMenu.innerHTML = modelMenuHtml(modelId, effort, modelOptions); modelMenu.hidden = false; modelButton.setAttribute('aria-expanded', 'true'); }
      });
      root.addEventListener('click', function (event) {
        if (!event.target.closest('.ag-menu-anchor')) closeMenus();
      });
      root.addEventListener('keydown', function (event) {
        if (event.key === 'Escape') {
          closeMenus();
          if (isNarrow() && stage.classList.contains('ag-history-open')) setHistoryOpen(false);
        }
      });
      TA.on(root, 'click', '[data-tool-tab]', function (event, button) {
        toolTab = button.getAttribute('data-tool-tab');
        TA.$$('.ag-menu-tabs button', toolsMenu).forEach(function (item) { item.classList.toggle('active', item === button); });
        toolsMenu.querySelector('#agMenuItems').innerHTML = toolsListHtml(toolTab, selectedCapabilities);
      });
      TA.on(root, 'click', '[data-cap-kind]', function (event, button) {
        var kind = button.getAttribute('data-cap-kind'); var id = button.getAttribute('data-cap-id');
        var index = selectedCapabilities.findIndex(function (entry) { return entry.kind === kind && entry.id === id; });
        if (index >= 0) selectedCapabilities.splice(index, 1); else selectedCapabilities.push({ kind: kind, id: id });
        renderSelected();
      });
      TA.on(root, 'click', '[data-remove-cap]', function (event, button) {
        var value = button.getAttribute('data-remove-cap');
        selectedCapabilities = selectedCapabilities.filter(function (entry) { return entry.kind + ':' + entry.id !== value; });
        renderSelected();
      });
      TA.on(root, 'click', '[data-model]', function (event, button) {
        modelId = button.getAttribute('data-model'); TA.store.set('agentDemoModel', modelId);
        root.querySelector('#agModelName').textContent = modelById(modelId, modelOptions).name;
        closeMenus();
      });
      TA.on(root, 'click', '[data-effort]', function (event, button) {
        effort = button.getAttribute('data-effort'); TA.store.set('agentDemoEffort', effort);
        root.querySelector('#agEffortName').textContent = { quick: '快速', standard: '标准', deep: '深入' }[effort];
        modelMenu.innerHTML = modelMenuHtml(modelId, effort, modelOptions);
      });
      TA.on(root, 'click', '[data-example]', function (event, button) {
        input.value = button.getAttribute('data-example'); resizeInput(); input.focus();
      });
      historySearch.addEventListener('input', renderHistory);
      historyToggle.addEventListener('click', function () {
        setHistoryOpen(isNarrow() ? !stage.classList.contains('ag-history-open') : stage.classList.contains('ag-history-collapsed'));
      });
      railCollapse.addEventListener('click', function () { setHistoryOpen(false); });
      historyScrim.addEventListener('click', function () { setHistoryOpen(false); });
      function newConversation() { TA.router.go('/agent' + (mode ? '/' + mode : '')); }
      root.querySelector('#agNew').addEventListener('click', newConversation);
      root.querySelector('#agHeaderNew').addEventListener('click', newConversation);
      root.querySelector('#agMic').addEventListener('click', function () {
        TA.ui.toast({ title: '语音输入待接入，请先使用文字提问', type: 'info' });
      });
      send.addEventListener('click', submit);
      input.addEventListener('input', resizeInput);
      input.addEventListener('keydown', function (event) {
        if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) { event.preventDefault(); submit(); }
      });
      // 后端接入点：有模型配置服务后用真实可用列表替换静态演示选项。
      TA.services.call('agent.models.list').then(function (result) {
        var list = Array.isArray(result) ? result : result && result.models;
        if (!root.isConnected || !Array.isArray(list)) return;
        list = list.filter(function (item) { return item && typeof item.id === 'string' && typeof item.name === 'string'; });
        if (!list.length) return;
        modelOptions = list.map(function (item) {
          return { id: item.id, name: item.name, detail: item.detail || '服务端已配置' };
        });
        modelId = modelById(modelId, modelOptions).id;
        root.querySelector('#agModelName').textContent = modelById(modelId, modelOptions).name;
        if (!modelMenu.hidden) modelMenu.innerHTML = modelMenuHtml(modelId, effort, modelOptions);
      }).catch(function () { /* Demo 保留清楚标注的静态示例。 */ });
      if (TA.store.get('agentHistoryCollapsed', false)) stage.classList.add('ag-history-collapsed');
      syncHistoryControl();
      if (clearHistoryMedia) clearHistoryMedia();
      historyMedia.addEventListener('change', syncHistoryControl);
      clearHistoryMedia = function () { historyMedia.removeEventListener('change', syncHistoryControl); };
      renderSelected(); resizeInput();
    } };
  };

  P.agentConfig = function () {
    var providers = [
      { id: 'compatible', name: 'OpenAI 兼容接口', detail: '适合自部署模型和提供兼容接口的服务' },
      { id: 'openai', name: 'OpenAI API', detail: '使用服务端配置的 OpenAI 模型' },
      { id: 'anthropic', name: 'Anthropic API', detail: '使用服务端配置的 Anthropic 模型' }
    ];
    var html = crumbs('AI 配置') +
      '<div class="ag-config-page"><div class="ag-config-title"><div><h1>AI 配置</h1><p>选择 Pi 投研助手使用的模型 API。模型请求由服务端发起。</p></div>' +
      '<a href="#/agent" class="ag-config-back">' + TA.icon('arrowLeft', 'sm') + '返回对话</a></div>' +
      '<div class="ag-config-layout"><section class="ag-config-main" aria-label="模型 API 设置">' +
      '<div class="ag-config-section"><div class="ag-config-section-title"><b>模型 API 提供方</b><span>选择一种接入方式</span></div>' +
      '<div class="ag-provider-list" role="radiogroup" aria-label="模型 API 提供方">' + providers.map(function (item, index) {
        return '<button type="button" class="ag-provider' + (index ? '' : ' selected') + '" role="radio" aria-checked="' + (index ? 'false' : 'true') + '" data-provider="' + item.id + '">' +
          '<span class="ag-provider-mark">' + TA.icon(index ? 'server' : 'cpu', 'sm') + '</span><span class="ag-provider-copy"><b>' + item.name +
          '</b><small>' + item.detail + '</small></span><span class="ag-provider-check">' + TA.icon('check', 'sm') + '</span></button>';
      }).join('') + '</div></div>' +
      '<div class="ag-config-section ag-config-fields"><div class="ag-config-section-title"><b>连接信息</b><span>由后端接入后启用</span></div>' +
      '<label>API 地址<input id="agConfigBaseUrl" type="text" value="由服务端配置" readonly></label>' +
      '<label>模型 ID<input id="agConfigModelId" type="text" value="由服务端返回可用模型" readonly></label>' +
      '<label>API 密钥<input type="password" placeholder="后端接入后填写" disabled autocomplete="off"></label>' +
      '<p>当前 Demo 不接收或保存密钥。正式接入时由服务端加密保存，再提供可选模型给对话页。</p>' +
      '<button type="button" class="ag-config-save" disabled>保存并测试连接 · 待接入</button></div></section>' +
      '<aside class="ag-config-aside"><div class="ag-config-aside-icon">' + TA.icon('cpu') + '</div><h2>Pi 使用你配置的模型</h2>' +
      '<p>用户在对话页选择模型；服务端检查配置与权限，再把模型和受限投研工具交给 Pi 运行。</p>' +
      '<div class="ag-config-flow"><span>模型 API</span>' + TA.icon('arrowRight', 'sm') + '<span>Pi Agent</span>' + TA.icon('arrowRight', 'sm') + '<span>投研对话</span></div>' +
      '<small>当前状态：Pi 服务和模型 API 均未接入。</small></aside></div></div>';
    return { html: html, mount: function (root) {
      TA.on(root, 'click', '[data-provider]', function (event, button) {
        root.querySelectorAll('[data-provider]').forEach(function (item) {
          var active = item === button;
          item.classList.toggle('selected', active);
          item.setAttribute('aria-checked', active ? 'true' : 'false');
        });
        root.querySelector('#agConfigBaseUrl').value = button.getAttribute('data-provider') === 'compatible' ? '由服务端配置兼容接口地址' : '由服务端配置';
      });
    } };
  };

  P.agentPlugins = function () {
    var html = crumbs('Agent 插件') + pageHead('Agent 插件', '按研究任务接入数据与能力；每个工具都要有明确输入、来源和权限。') +
      '<div class="notice info mb16"><span class="n-icon">' + TA.icon('info') + '</span><div><b>这里是插件接入规划。</b> 当前没有运行中的 Pi 工具或外部 MCP；所有卡片均为待接入状态。</div></div>' +
      '<div class="ag-plugin-bar"><b>能力目录 <small>' + PLUGINS.length + ' 项规划</small></b><div class="ag-tabs" role="group" aria-label="插件筛选">' +
        ['全部', '数据工具', '资料工具', '工作流工具', '扩展接入'].map(function (name, index) {
          return '<button type="button" data-filter="' + name + '" class="' + (index ? '' : 'active') + '">' + name + '</button>';
        }).join('') + '</div></div><div class="ag-plugin-grid" id="agPluginGrid"></div>' +
      '<div class="ag-principle">' + TA.icon('shield') + '<div><b>接入原则</b><p>网页用户不能调用 Pi 内置的文件或命令行工具。外部 API 和 MCP 要先核对授权、标的、来源与时间，再作为受限工具开放。</p></div></div>';
    function cards(filter) {
      return PLUGINS.filter(function (item) { return filter === '全部' || item.type === filter; }).map(function (item) {
        return '<article class="ag-plugin-card"><div class="ag-plugin-card-top"><span class="ag-plugin-icon">' + TA.icon(item.icon, 'lg') + '</span>' +
          '<span class="tag gray">待接入 · ' + item.phase + '</span></div><h2>' + item.name + '</h2><small>' + item.type + '</small><p>' + item.desc + '</p>' +
          '<button type="button" data-expand aria-expanded="false">查看输入与返回 ' + TA.icon('chevronDown', 'sm') + '</button>' +
          '<div class="ag-plugin-detail" hidden><div><b>输入</b>' + item.input + '</div><div><b>返回</b>' + item.output + '</div></div></article>';
      }).join('');
    }
    return { html: html, mount: function (root) {
      var grid = root.querySelector('#agPluginGrid');
      grid.innerHTML = cards('全部');
      TA.on(root, 'click', '[data-filter]', function (event, button) {
        TA.$$('.ag-tabs button', root).forEach(function (item) { item.classList.toggle('active', item === button); });
        grid.innerHTML = cards(button.getAttribute('data-filter'));
      });
      TA.on(root, 'click', '[data-expand]', function (event, button) {
        var detail = button.nextElementSibling;
        detail.hidden = !detail.hidden;
        button.setAttribute('aria-expanded', detail.hidden ? 'false' : 'true');
      });
    } };
  };

  P.agentDecisions = function () {
    var list = records();
    var html = crumbs('决策流水') + pageHead('决策流水', '记录研究问题、计划步骤与接口状态。',
      '<a class="btn btn-primary" href="#/agent">' + TA.icon('plus') + '发起研究</a>') +
      '<div class="notice info mb16"><span class="n-icon">' + TA.icon('info') + '</span><div>当前只保存本地提交记录，不展示虚构的买卖决策、评分或收益。</div></div>';
    if (!list.length) return html + TA.ui.empty({ icon: 'list', title: '还没有研究流水',
      desc: '从投研智能助手提交一个问题，便能在这里查看记录。', action: '<a class="btn btn-primary" href="#/agent">去提出问题</a>' });
    return html + '<div class="ag-history">' + list.map(function (record) {
      return '<a class="ag-history-row" href="#/agent?run=' + encodeURIComponent(record.id) + '"><span class="ag-history-icon">' + TA.icon('message') +
        '</span><span class="ag-history-copy"><b>' + TA.esc(record.question) + '</b><small>' + TA.esc(record.createdAt) + ' · ' + TA.esc(record.intent) +
        '</small></span>' + statusTag(record.status) + TA.icon('chevronRight', 'sm') + '</a>';
    }).join('') + '</div>';
  };

  P.agentPerformance = function () {
    var list = records();
    var completed = list.filter(function (item) { return item.status === 'complete'; });
    var sourceCount = completed.reduce(function (total, item) {
      return total + (item.report && Array.isArray(item.report.sources) ? item.report.sources.length : 0);
    }, 0);
    var kinds = ['市场研究', '公司研究', '资料问答', '策略验证'];
    var metrics = [
      ['研究请求', list.length, '本浏览器提交记录'], ['完成研究', completed.length, '实际返回的报告'],
      ['可追溯来源', sourceCount, '报告附带的出处'],
      ['接口待接入', list.filter(function (item) { return item.status === 'disconnected'; }).length, '尚未连接 Pi 服务']
    ];
    return crumbs('表现追踪') + pageHead('表现追踪', '追踪投研任务、证据与可用性；策略收益仍在回测模块验证。') +
      '<div class="notice info mb16"><span class="n-icon">' + TA.icon('info') + '</span><div>以下只统计本浏览器的 Agent 研究记录。Pi 与真实数据尚未接入，没有可宣称的研究质量或交易表现。</div></div>' +
      '<div class="ag-metrics">' + metrics.map(function (item) {
        return '<div><span>' + item[0] + '</span><strong>' + item[1] + '</strong><small>' + item[2] + '</small></div>';
      }).join('') + '</div><div class="ag-performance-grid"><section class="ag-panel"><h2>研究方向分布 <small>本地问题分类</small></h2>' +
        kinds.map(function (kind) {
          var count = list.filter(function (item) { return item.intent === kind; }).length;
          var width = list.length ? Math.round(count / list.length * 100) : 0;
          return '<div class="ag-kind"><span>' + kind + '</span><div><i style="width:' + width + '%"></i></div><b>' + count + '</b></div>';
        }).join('') + '</section><section class="ag-panel"><h2>上线后要评估什么 <small>验收口径</small></h2>' +
        '<div class="ag-quality"><div>' + TA.icon('target') + '<span><b>问题分流</b><small>市场、公司、策略问题是否分对；缺参数是否追问</small></span></div>' +
        '<div>' + TA.icon('link') + '<span><b>证据质量</b><small>关键事实能否点回原文，时间与单位是否正确</small></span></div>' +
        '<div>' + TA.icon('shield') + '<span><b>运行可靠性</b><small>工具成功率、失败说明、中断和费用</small></span></div></div></section></div>' +
      '<div class="ag-perf-foot">验证投资规则的历史表现，请使用<a href="#/backtest">现有回测模块</a>。</div>';
  };

  P.agentLegacy = function () {
    return crumbs('入口已调整') + pageHead('Agent 入口已调整', '现在从投研问题开始，按需连接策略与回测。') +
      TA.ui.empty({ icon: 'message', title: '使用投研智能助手', desc: '旧版交易 Agent 创建与配置流程不再用于当前产品方案。',
        action: '<a class="btn btn-primary" href="#/agent">前往投研智能助手</a>' });
  };
})(window);
