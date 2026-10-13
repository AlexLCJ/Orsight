/* 投研对话入口：模型选择与研究流程选择彼此独立。 */
(function (global) {
  'use strict';
  var TA = global.TA;
  var P = TA.pages = TA.pages || {};

  var EXAMPLES = [
    { icon: 'activity', title: '市场发生了什么', text: '今天半导体板块为什么下跌？有哪些支持和反对的解释？' },
    { icon: 'fileText', title: '研究一家公司', text: '帮我研究宁德时代最近的财报和公告，列出主要风险。' },
    { icon: 'sliders', title: '验证投资想法', text: '低估值、高 ROE 的选股方法过去有效吗？先形成规则再回测。' }
  ];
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
  // 模型提供方预设：均按 OpenAI 兼容接口接入；地址可改，模型名以各平台控制台为准。
  var PROVIDER_PRESETS = [
    { id: 'deepseek', name: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1', example: 'deepseek-chat' },
    { id: 'qwen', name: '通义千问', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', example: 'qwen-plus' },
    { id: 'kimi', name: 'Kimi', baseUrl: 'https://api.moonshot.cn/v1', example: 'moonshot-v1-8k' },
    { id: 'glm', name: '智谱 GLM', baseUrl: 'https://open.bigmodel.cn/api/paas/v4', example: 'glm-4-plus' },
    { id: 'custom', name: '自定义接口', baseUrl: '', example: '本地或自部署服务的模型名' }
  ];
  var HARNESS_LABEL = { pi: '基础研究 · Pi', tradingagents: '深度投研 · TradingAgents' };
  var clearHistoryMedia = null;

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
  function modelById(id, options) {
    options = options || [];
    return options.filter(function (item) { return item.id === id; })[0] || options[0] || null;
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
    else if (record.status === 'disconnected') out.push({ role: 'assistant', kind: 'unavailable', intent: record.intent, harnessId: record.harnessId });
    return out;
  }
  function chosenHtml(capabilities, harnessId, modelName) {
    capabilities = Array.isArray(capabilities) ? capabilities : [];
    return '<div class="ag-turn-tags"><span>' + HARNESS_LABEL[harnessId === 'tradingagents' ? 'tradingagents' : 'pi'] + '</span>' +
      (modelName ? '<span>模型 · ' + TA.esc(modelName) + '</span>' : '') + capabilities.map(function (entry) {
      var item = capabilityById(entry.kind, entry.id);
      return item ? '<span>' + (entry.kind === 'skill' ? 'Skill · ' : '插件 · ') + TA.esc(item.name) + '</span>' : '';
    }).join('') + '</div>';
  }
  function assistantHtml(message) {
    if (message.kind === 'unavailable') {
      return '<div class="ag-answer-title">' + (message.harnessId === 'tradingagents' ? 'TradingAgents 深度投研服务尚未接入' : 'Pi 研究服务尚未接入') +
        '</div><p>问题已保存在本地。以下处理路径仅用于界面演示，尚未调用模型或真实数据。</p>' +
        '<div class="ag-answer-plan"><span>计划的研究步骤</span>' + planFor(message.intent || '市场研究').map(function (step, index) {
          return '<div><i>' + (index + 1) + '</i>' + TA.esc(step) + '</div>';
        }).join('') + '</div>';
    }
    if (message.kind === 'clarification') return '<div class="ag-answer-title">需要补充信息</div><p>' + TA.esc(message.text) + '</p>';
    if (message.kind === 'report') return '<div class="ag-answer-title">研究结果</div>' + reportHtml(message.report);
    if (message.kind === 'pending') return '<div class="ag-answer-title">请求已提交</div><p>服务已接收请求，等待研究任务返回。接入后可在这里显示步骤与证据。</p>';
    return '<div class="ag-answer-title">回复</div><p>' + TA.esc(message.text || '') + '</p>';
  }
  function feedHtml(record, busy) {
    if (!record) return '<div class="ag-chat-welcome"><h1>今天想研究什么？</h1>' +
      '<p>从一个问题开始，慢慢找到值得相信的证据。</p>' +
      '<div class="ag-prompt-label">可以试着问</div><div class="ag-prompt-list">' + EXAMPLES.map(function (example) {
        return '<button type="button" data-example="' + TA.esc(example.text) + '"><span>' +
          '<b>' + example.title + '</b><small>' + TA.esc(example.text) + '</small></span>' + TA.icon('chevronRight', 'sm') + '</button>';
      }).join('') + '</div></div>';
    var messages = recordMessages(record).slice();
    if (busy) messages.push({ role: 'assistant', kind: 'loading' });
    return '<div class="ag-conversation"><div class="ag-conversation-date">本地研究记录 · ' + TA.esc(record.createdAt) + '</div>' +
      messages.map(function (message) {
        if (message.role === 'user') return '<div class="ag-turn ag-turn-user"><div class="ag-user-message">' + TA.esc(message.text) +
          '</div>' + chosenHtml(message.capabilities, message.harnessId, message.modelName) + '</div>';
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
    return '<div class="ag-menu-head"><b>研究技能</b><small>Demo 选择</small></div><div class="ag-menu-items" id="agMenuItems">' +
      toolsListHtml('skill', selected) + '</div><div class="ag-menu-foot">选择将随问题提交；工具尚未接入。' +
      '<a href="#/agent/config?section=plugins">在 AI 配置查看插件 ' + TA.icon('arrowRight', 'sm') + '</a></div>';
  }
  function modelMenuHtml(selectedModel, effort, options) {
    return '<div class="ag-menu-head"><b>选择模型</b><small>来自 AI 配置</small></div><div class="ag-menu-items">' +
      (options.length ? options.map(function (item) {
        return '<button type="button" class="ag-model-row' + (item.id === selectedModel ? ' selected' : '') + '" data-model="' + TA.esc(item.id) +
          '"><span><b>' + TA.esc(item.name) + '</b><small>' + TA.esc(item.detail) + '</small></span>' +
          (item.id === selectedModel ? TA.icon('check', 'sm') : '') + '</button>';
      }).join('') : '<p class="ag-model-empty">还没有配置模型。<br>到 AI 配置添加 DeepSeek、通义千问、智谱 GLM 等模型 API，这里就会列出对应模型。</p>') +
      '</div><div class="ag-effort"><b>思考强度 <small>接入后由服务端校验</small></b><div>' +
      [['quick', '快速'], ['standard', '标准'], ['deep', '深入']].map(function (item) {
        return '<button type="button" data-effort="' + item[0] + '" class="' + (effort === item[0] ? 'active' : '') + '">' + item[1] + '</button>';
      }).join('') + '</div></div><div class="ag-menu-foot"><a href="#/agent/config">' + (options.length ? '管理模型' : '去添加模型') + ' ' + TA.icon('arrowRight', 'sm') +
      '</a><span>研究流程由左下角「深度投研」切换，与模型选择无关。</span></div>';
  }

  P.agentAssistant = function (params) {
    params = params || {};
    var selected = records().filter(function (item) { return item.id === params.run; })[0] || null;
    var strategy = params.strategy && TA.store.strategies().filter(function (item) { return item.id === params.strategy; })[0];
    var preset = strategy ? '请帮我研究策略「' + strategy.name + '」的假设、风险和需要明确的回测参数。' : '';
    var initialModel = selected && selected.modelId || TA.store.get('agentDemoModel', '');
    var initialEffort = selected && selected.reasoningEffort || TA.store.get('agentDemoEffort', 'standard');
    var initialHarness = selected && selected.harnessId === 'tradingagents' ? 'tradingagents' : 'pi';
    var html = '<div class="ag-stage" id="agStage"><aside class="ag-history-rail" id="agHistoryRail" aria-label="对话历史">' +
      '<div class="ag-rail-head"><div><b>历史对话</b><span>仅保存在本浏览器</span></div>' +
      '<button type="button" class="ag-rail-collapse" id="agRailCollapse" aria-label="收起历史对话" title="收起历史对话">' + TA.icon('layout', 'sm') + '</button></div>' +
      '<button type="button" class="ag-rail-new" id="agNew">' + TA.icon('plus', 'sm') + '新对话</button>' +
      '<label class="ag-rail-search">' + TA.icon('search', 'sm') + '<input id="agHistorySearch" type="search" placeholder="搜索对话" autocomplete="off" aria-label="搜索历史对话"></label>' +
      '<div class="ag-history-list" id="agHistoryList">' + historyListHtml(selected && selected.id, '') + '</div>' +
      '<div class="ag-rail-foot"><span>研究记录仅保存在本浏览器</span></div></aside>' +
      '<button type="button" class="ag-history-scrim" id="agHistoryScrim" aria-label="关闭历史对话" hidden></button>' +
      '<div class="ag-chat-panel"><header class="ag-chat-header"><div class="ag-chat-heading">' +
      '<button type="button" class="ag-history-toggle" id="agHistoryToggle" aria-label="收起历史对话" aria-controls="agHistoryRail" aria-expanded="true" title="收起历史对话">' + TA.icon('layout') + '</button>' +
      '<div class="ag-chat-identity"><b>投研智能助手</b><small id="agHarnessLabel">研究流程：' + HARNESS_LABEL[initialHarness] + ' · 前端演示</small></div></div>' +
      '<div class="ag-chat-head-actions"><a class="ag-ai-config-link" href="#/agent/config" aria-label="AI 配置" title="配置模型 API">' + TA.icon('settings', 'sm') + '<span>AI 配置</span></a>' +
      '<button type="button" class="ag-new-chat" id="agHeaderNew">' + TA.icon('plus', 'sm') + '新对话</button></div></header>' +
      '<div class="ag-chat-feed" id="agFeed" aria-live="polite">' + feedHtml(selected, false) + '</div>' +
      '<div class="ag-compose-dock"><div class="ag-compose"><div class="ag-selected" id="agSelected" hidden></div>' +
      '<label class="ag-compose-label" for="agQuestion">输入你的投研问题</label><textarea id="agQuestion" rows="2" maxlength="1000" placeholder="向投研助手提问，或描述你的投资想法…">' + TA.esc(preset) + '</textarea>' +
      '<div class="ag-compose-toolbar"><div class="ag-compose-left"><div class="ag-menu-anchor"><button type="button" class="ag-add-button" id="agAdd" aria-label="添加研究技能" aria-expanded="false" aria-controls="agToolsMenu">' + TA.icon('plus', 'lg') + '</button>' +
      '<div class="ag-popover ag-tools-menu" id="agToolsMenu" hidden></div></div>' +
      '<button type="button" class="ag-harness-toggle' + (initialHarness === 'tradingagents' ? ' active' : '') + '" id="agHarness" aria-pressed="' + (initialHarness === 'tradingagents') + '" title="切换研究流程：开启后由 Pi 基础研究改为 TradingAgents 多角色深度投研，模型不变">深度投研</button>' +
      '<span class="ag-permission">' + TA.icon('shield', 'sm') + '只读研究</span></div>' +
      '<div class="ag-compose-right"><div class="ag-menu-anchor ag-model-anchor"><button type="button" class="ag-model-button" id="agModel" aria-expanded="false" aria-controls="agModelMenu"><span id="agModelName">' +
      '未配置模型</span><span class="ag-effort-label" id="agEffortName">' + ({ quick: '快速', standard: '标准', deep: '深入' }[initialEffort] || '标准') + '</span>' + TA.icon('chevronDown', 'sm') + '</button>' +
      '<div class="ag-popover ag-model-menu" id="agModelMenu" hidden></div></div><button type="button" class="ag-mic-button" id="agMic" aria-label="语音输入（待接入）" title="语音输入待接入">' + TA.icon('mic') + '</button>' +
      '<button type="button" class="ag-send-button" id="agSend" aria-label="发送问题" title="发送问题">' + TA.icon('arrowUp') + '</button></div></div></div>' +
      '<div class="ag-compose-hint" id="agComposeHint">前端演示 · 模型和数据尚未接入，研究内容请核对原始来源</div></div></div></div>';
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
      var harnessButton = root.querySelector('#agHarness');
      var toolsMenu = root.querySelector('#agToolsMenu');
      var modelButton = root.querySelector('#agModel');
      var modelMenu = root.querySelector('#agModelMenu');
      var selectedBox = root.querySelector('#agSelected');
      var selectedCapabilities = [];
      var modelId = '';
      var modelOptions = [];
      var harnessId = initialHarness;
      var effort = initialEffort;
      var busy = false;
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
      }
      function renderFeed() {
        feed.innerHTML = feedHtml(selected, busy);
        requestAnimationFrame(function () { if (root.isConnected) feed.scrollTop = feed.scrollHeight; });
      }
      function renderHarness() {
        var deep = harnessId === 'tradingagents';
        harnessButton.classList.toggle('active', deep);
        harnessButton.setAttribute('aria-pressed', deep ? 'true' : 'false');
        root.querySelector('#agHarnessLabel').textContent = '研究流程：' + HARNESS_LABEL[harnessId] + ' · 前端演示';
        root.querySelector('#agComposeHint').textContent = deep
          ? '深度投研 · 改用 TradingAgents 多角色研究流程（待接入），仍使用你选择的模型'
          : '基础研究 · Pi 工具调用流程（待接入）；模型来自 AI 配置，数据尚未接入';
      }
      function submit() {
        var question = input.value.trim();
        if (busy || !question) { input.focus(); return; }
        if (!modelId) { modelMenu.innerHTML = modelMenuHtml(modelId, effort, modelOptions); modelMenu.hidden = false; modelButton.setAttribute('aria-expanded', 'true'); return; }
        var capabilities = selectedCapabilities.slice();
        var requestedHarness = harnessId;
        var chosenModel = modelById(modelId, modelOptions);
        var userMessage = { role: 'user', text: question, capabilities: capabilities, harnessId: requestedHarness,
          modelName: chosenModel ? chosenModel.label : '' };
        var isNew = !selected;
        if (!selected) {
          selected = { id: TA.uid('research'), question: question, intent: intentOf(question), harnessId: requestedHarness, status: 'submitted',
            createdAt: new Date().toLocaleString('zh-CN', { hour12: false }), createdAtISO: new Date().toISOString(), report: null,
            messages: [userMessage] };
          history.replaceState(null, '', '#/agent?run=' + encodeURIComponent(selected.id));
        }
        selected.modelId = modelId;
        selected.reasoningEffort = effort;
        if (!isNew) {
          selected.messages = recordMessages(selected);
          selected.messages.push(userMessage);
        }
        selected.harnessId = requestedHarness;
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
          modelId: modelId, reasoningEffort: effort, capabilities: capabilities,
          harnessId: requestedHarness, mode: requestedHarness === 'tradingagents' ? 'deep_research' : 'general'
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
          record.messages.push({ role: 'assistant', kind: 'unavailable', intent: intentOf(question), harnessId: requestedHarness });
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
      harnessButton.addEventListener('click', function () {
        harnessId = harnessId === 'pi' ? 'tradingagents' : 'pi';
        renderHarness();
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
      function newConversation() { TA.router.go('/agent'); }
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
      // 模型列表只由配置服务提供；未接入时不展示任何虚构的模型选项。
      TA.services.call('agent.models.list').then(function (result) {
        var list = Array.isArray(result) ? result : result && result.models;
        if (!root.isConnected || !Array.isArray(list)) return;
        list = list.filter(function (item) { return item && typeof item.id === 'string' && typeof item.name === 'string'; });
        modelOptions = list.filter(function (item) { return item.available !== false && item.configured !== false; }).map(function (item) {
          return { id: item.id, name: item.name,
            detail: item.detail || (item.providerName ? item.providerName + (item.hasKey === false ? ' · 未填密钥' : ' · 连接待测试') : '服务端已配置'),
            label: item.providerName ? item.providerName + ' · ' + item.name : item.name };
        });
        var activeModel = modelById(initialModel, modelOptions);
        modelId = activeModel ? activeModel.id : '';
        root.querySelector('#agModelName').textContent = activeModel ? activeModel.name : '未配置模型';
        if (!modelMenu.hidden) modelMenu.innerHTML = modelMenuHtml(modelId, effort, modelOptions);
        resizeInput();
      }).catch(function () { /* 未接入时保持空模型列表。 */ });
      if (TA.store.get('agentHistoryCollapsed', false)) stage.classList.add('ag-history-collapsed');
      syncHistoryControl();
      if (clearHistoryMedia) clearHistoryMedia();
      historyMedia.addEventListener('change', syncHistoryControl);
      clearHistoryMedia = function () { historyMedia.removeEventListener('change', syncHistoryControl); };
      renderSelected(); renderHarness(); resizeInput();
    } };
  };

  function pluginCardsHtml() {
    return PLUGINS.map(function (item) {
      return '<article class="ag-plugin-card"><div class="ag-plugin-card-top"><span class="ag-plugin-icon">' + TA.icon(item.icon, 'lg') + '</span>' +
        '<span class="tag gray">待接入 · ' + item.phase + '</span></div><h3>' + item.name + '</h3><small>' + item.type + '</small><p>' + item.desc + '</p>' +
        '<button type="button" data-expand aria-expanded="false">查看输入与返回 ' + TA.icon('chevronDown', 'sm') + '</button>' +
        '<div class="ag-plugin-detail" hidden><div><b>输入</b>' + item.input + '</div><div><b>返回</b>' + item.output + '</div></div></article>';
    }).join('');
  }

  function presetOf(type) {
    return PROVIDER_PRESETS.filter(function (item) { return item.id === type; })[0] || PROVIDER_PRESETS[PROVIDER_PRESETS.length - 1];
  }
  function providerListHtml(list) {
    if (!list.length) return '<div class="ag-provider-empty">' + TA.icon('cpu') + '<div><b>还没有配置模型</b>' +
      '<p>在下方选择 DeepSeek、通义千问、Kimi、智谱 GLM 或自定义接口，填写模型名称后保存。</p></div></div>';
    return list.map(function (item) {
      return '<div class="ag-provider-item"><span class="ag-provider-mark">' + TA.icon(item.type === 'custom' ? 'server' : 'cpu', 'sm') + '</span>' +
        '<div class="ag-provider-item-main"><div class="ag-provider-item-title"><b>' + TA.esc(item.name) + '</b>' +
        (item.hasKey ? '<span class="tag green">密钥已保存 ' + TA.esc(item.keyHint) + '</span>' : '<span class="tag warn">未填密钥</span>') +
        '<span class="tag gray">连接待测试</span></div>' +
        '<small>' + TA.esc(item.baseUrl) + '</small><div class="ag-model-chips">' + item.models.map(function (model) {
          return '<span>' + TA.esc(model) + '</span>';
        }).join('') + '</div></div><div class="ag-provider-item-actions">' +
        '<button type="button" data-edit-provider="' + TA.esc(item.id) + '">' + TA.icon('edit', 'sm') + '编辑</button>' +
        '<button type="button" class="danger" data-delete-provider="' + TA.esc(item.id) + '">' + TA.icon('trash', 'sm') + '删除</button></div></div>';
    }).join('');
  }
  function providerFormHtml(editing) {
    var preset = presetOf(editing ? editing.type : PROVIDER_PRESETS[0].id);
    return '<div class="ag-config-section-title"><b>' + (editing ? '编辑：' + TA.esc(editing.name) : '添加模型 API') + '</b><span>均按 OpenAI 兼容接口接入</span></div>' +
      '<div class="ag-provider-list ag-provider-grid" role="radiogroup" aria-label="模型提供方">' + PROVIDER_PRESETS.map(function (item) {
        var active = item.id === preset.id;
        return '<button type="button" class="ag-provider' + (active ? ' selected' : '') + '" role="radio" aria-checked="' + active + '" data-provider="' + item.id + '">' +
          '<span class="ag-provider-mark">' + TA.icon(item.id === 'custom' ? 'server' : 'cpu', 'sm') + '</span><span class="ag-provider-copy"><b>' + item.name +
          '</b><small>' + (item.baseUrl ? '官方地址已预填' : '本地 / 自部署') + '</small></span><span class="ag-provider-check">' + TA.icon('check', 'sm') + '</span></button>';
      }).join('') + '</div>' +
      '<label>显示名称<input id="agCfgName" type="text" maxlength="40" value="' + TA.esc(editing ? editing.name : preset.name) + '" autocomplete="off"></label>' +
      '<label>API 地址<input id="agCfgBaseUrl" type="url" maxlength="200" value="' + TA.esc(editing ? editing.baseUrl : preset.baseUrl) +
        '" placeholder="例如 http://127.0.0.1:8000/v1" autocomplete="off"></label>' +
      '<label>模型名称<textarea id="agCfgModels" rows="3" placeholder="每行一个，例如 ' + TA.esc(preset.example) + '">' +
        TA.esc(editing ? editing.models.join('\n') : '') + '</textarea><small>同一提供方可填多个模型，以平台控制台显示的名称为准；对话页会逐个列出。</small></label>' +
      '<label>API 密钥<input id="agCfgKey" type="password" maxlength="500" autocomplete="new-password" spellcheck="false" placeholder="' +
        (editing && editing.hasKey ? '已保存（' + TA.esc(editing.keyHint) + '），留空则保持不变' : '粘贴平台提供的 API Key；本地模型不需要可留空') + '">' +
        '<small>密钥只保存在你本机的 TradingAssistant/.cache/agent_providers.json（不进 Git），不写入浏览器存储，保存后页面不再显示明文。</small></label>' +
      (editing && editing.hasKey ? '<label class="ag-config-check"><input type="checkbox" id="agCfgClearKey">清除已保存的密钥</label>' : '') +
      '<p class="ag-config-error" id="agCfgError" role="alert" hidden></p>' +
      '<div class="ag-config-actions"><button type="button" class="ag-config-save" id="agCfgSave">' + (editing ? '保存修改' : '保存') + '</button>' +
      '<button type="button" class="ag-config-secondary" disabled title="模型连接测试尚未接入">测试连接 · 待接入</button>' +
      (editing ? '<button type="button" class="ag-config-cancel" id="agCfgCancel">取消编辑</button>' : '') + '</div>' +
      '<p>配置由本机 server.py 保存；当前还不会发起模型请求，研究流程接入后再使用这些配置。</p>';
  }

  P.agentConfig = function (params) {
    var html = crumbs('AI 配置') +
      '<div class="ag-config-page"><div class="ag-config-title"><div><h1>AI 配置</h1><p>在这里添加大模型 API，例如 DeepSeek、通义千问、智谱 GLM。这里配置了哪些模型，对话页的「选择模型」就只列出哪些。</p></div>' +
      '<div class="ag-config-title-actions"><button type="button" id="agJumpPlugins" class="ag-config-jump">' + TA.icon('tool', 'sm') + 'Agent 插件</button>' +
      '<a href="#/agent" class="ag-config-back">' + TA.icon('arrowLeft', 'sm') + '返回对话</a></div></div>' +
      '<div class="ag-config-layout"><section class="ag-config-main" aria-label="模型 API 设置">' +
      '<div class="ag-config-section"><div class="ag-config-section-title"><b>已配置的模型</b><span id="agProviderCount"></span></div>' +
      '<div class="ag-provider-saved" id="agProviderList"></div></div>' +
      '<div class="ag-config-section ag-config-fields" id="agProviderForm"></div></section>' +
      '<aside class="ag-config-aside"><div class="ag-config-aside-icon">' + TA.icon('cpu') + '</div><h2>模型和研究流程是两回事</h2>' +
      '<p><b>模型</b>是回答问题的大模型，在这里配置，对话页「选择模型」里挑。</p>' +
      '<p><b>研究流程</b>决定 Agent 怎么做研究，在对话页左下角「深度投研」切换：关闭时用 Pi 基础研究（按问题调用工具），开启时改用 TradingAgents 多角色深度投研。两种流程都使用你选的模型。</p>' +
      '<div class="ag-config-flow"><span>模型</span><span>+</span><span>研究流程</span>' + TA.icon('arrowRight', 'sm') + '<span>投研对话</span></div>' +
      '<small>当前状态：模型连接与两套研究流程均待后端接入。</small></aside></div>' +
      '<section class="ag-config-plugins" id="agConfigPlugins" aria-labelledby="agPluginsTitle">' +
      '<div class="ag-config-plugins-head"><div><span>PI / TOOLS</span><h2 id="agPluginsTitle">Agent 插件</h2>' +
      '<p>这些是计划交给 Pi 的受限研究能力。接入前先明确数据来源、输入和返回内容。</p></div>' +
      '<small>' + PLUGINS.length + ' 项规划 · 当前均未接入</small></div>' +
      '<div class="ag-plugin-grid">' + pluginCardsHtml() + '</div>' +
      '<div class="ag-principle">' + TA.icon('shield') + '<div><b>接入原则</b><p>外部 API 和 MCP 需要核对授权、来源与时间，再作为受限工具开放。</p></div></div>' +
      '</section></div>';
    return { html: html, mount: function (root) {
      var providers = [];
      var editing = null;
      var type = PROVIDER_PRESETS[0].id;
      // #main 跨路由复用，事件绑在每次重建的页面节点上，避免重复进入后监听叠加。
      var page = root.querySelector('.ag-config-page');
      var form = root.querySelector('#agProviderForm');
      function renderList() {
        return TA.services.call('agent.provider.list').then(function (list) {
          if (!root.isConnected) return;
          providers = Array.isArray(list) ? list : [];
          var count = providers.reduce(function (sum, item) { return sum + item.models.length; }, 0);
          root.querySelector('#agProviderCount').textContent = providers.length ? providers.length + ' 个提供方 · ' + count + ' 个模型' : '对话页暂无可选模型';
          root.querySelector('#agProviderList').innerHTML = providerListHtml(providers);
        }).catch(function (error) {
          if (!root.isConnected) return;
          root.querySelector('#agProviderCount').textContent = '读取失败';
          root.querySelector('#agProviderList').innerHTML = '<div class="ag-provider-empty">' + TA.icon('alert') + '<div><b>无法读取模型配置</b><p>' +
            TA.esc(error.message) + '。请通过 python server.py 启动后再打开本页。</p></div></div>';
        });
      }
      function renderForm() {
        form.innerHTML = providerFormHtml(editing);
        type = editing ? editing.type : PROVIDER_PRESETS[0].id;
      }
      function showError(message) {
        var box = form.querySelector('#agCfgError');
        box.textContent = message || '';
        box.hidden = !message;
      }
      TA.on(page, 'click', '[data-provider]', function (event, button) {
        var previous = presetOf(type), next = presetOf(button.getAttribute('data-provider'));
        var name = form.querySelector('#agCfgName'), baseUrl = form.querySelector('#agCfgBaseUrl');
        type = next.id;
        form.querySelectorAll('[data-provider]').forEach(function (item) {
          var active = item === button;
          item.classList.toggle('selected', active);
          item.setAttribute('aria-checked', active ? 'true' : 'false');
        });
        // 只替换仍是上一个预设默认值的字段，保留用户手动输入。
        if (!name.value.trim() || name.value === previous.name) name.value = next.name;
        if (!baseUrl.value.trim() || baseUrl.value === previous.baseUrl) baseUrl.value = next.baseUrl;
        form.querySelector('#agCfgModels').placeholder = '每行一个，例如 ' + next.example;
        showError('');
      });
      TA.on(page, 'click', '#agCfgSave', function () {
        var provider = {
          id: editing ? editing.id : TA.uid('prov'), type: type,
          name: form.querySelector('#agCfgName').value, baseUrl: form.querySelector('#agCfgBaseUrl').value,
          models: form.querySelector('#agCfgModels').value.split(/[\n,，]/),
          apiKey: form.querySelector('#agCfgKey').value,
          clearKey: !!(form.querySelector('#agCfgClearKey') || {}).checked
        };
        var wasEditing = !!editing;
        TA.services.call('agent.provider.save', { provider: provider }).then(function (saved) {
          editing = null;
          renderForm();
          renderList();
          TA.ui.toast({ title: wasEditing ? '已保存修改' : '已添加 ' + saved.name, desc: '对话页「选择模型」中可以看到 ' + saved.models.length + ' 个模型', type: 'success' });
        }).catch(function (error) { showError(error.message); });
      });
      TA.on(page, 'click', '#agCfgCancel', function () { editing = null; renderForm(); });
      TA.on(page, 'click', '[data-edit-provider]', function (event, button) {
        var id = button.getAttribute('data-edit-provider');
        editing = providers.filter(function (item) { return item.id === id; })[0] || null;
        renderForm();
        form.scrollIntoView({ behavior: 'smooth', block: 'start' });
      });
      TA.on(page, 'click', '[data-delete-provider]', function (event, button) {
        var id = button.getAttribute('data-delete-provider');
        var item = providers.filter(function (p) { return p.id === id; })[0];
        if (!item) return;
        TA.ui.confirm({
          title: '删除「' + item.name + '」？', danger: true, okText: '删除',
          message: '删除后，对话页不再显示它的 ' + item.models.length + ' 个模型；已有对话记录不受影响。'
        }).then(function (ok) {
          if (!ok) return;
          TA.services.call('agent.provider.delete', { id: id }).then(function () {
            if (editing && editing.id === id) { editing = null; renderForm(); }
            renderList();
            TA.ui.toast({ title: '已删除', type: 'success' });
          });
        });
      });
      renderForm();
      renderList();
      TA.on(page, 'click', '[data-expand]', function (event, button) {
        var detail = button.nextElementSibling;
        detail.hidden = !detail.hidden;
        button.setAttribute('aria-expanded', detail.hidden ? 'false' : 'true');
      });
      root.querySelector('#agJumpPlugins').addEventListener('click', function () {
        root.querySelector('#agConfigPlugins').scrollIntoView({ behavior: 'smooth', block: 'start' });
      });
      if (params && params.section === 'plugins') {
        requestAnimationFrame(function () { root.querySelector('#agConfigPlugins').scrollIntoView({ block: 'start' }); });
      }
    } };
  };

})(window);
