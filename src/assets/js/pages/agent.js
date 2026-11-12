/* 投研对话入口：模型选择与研究流程选择彼此独立。 */
(function (global) {
  'use strict';
  var TA = global.TA;
  var P = TA.pages = TA.pages || {};

  function recommended(snapshot, sessions, batch) {
    return TA.agentSuggestions.build({ snapshot: snapshot, records: records(), sessions: sessions,
      watchlists: TA.store.get('watchlists', []), follows: TA.store.get('follows', {}), batch: batch });
  }
  function suggestionsHtml(pack) {
    return '<div class="ag-prompt-head"><span class="ag-prompt-label">可以试着问</span>' +
      '<button type="button" class="ag-prompt-refresh" data-suggestions-next aria-label="换一组推荐问题">换一组' + TA.icon('refresh', 'sm') + '</button></div>' +
      '<p class="ag-prompt-context">' + TA.esc(pack.notice) + '</p><div class="ag-prompt-list" role="group" aria-label="推荐问题">' +
      pack.items.map(function (suggestion) {
        return '<button type="button" data-example="' + TA.esc(suggestion.text) + '" title="' + TA.esc(suggestion.text) + '"><span>' +
          '<b>' + TA.esc(suggestion.title) + '</b><small class="ag-prompt-question">' + TA.esc(suggestion.text) + '</small>' +
          '<small class="ag-prompt-reason">' + TA.esc(suggestion.reason) + '</small></span>' + TA.icon('chevronRight', 'sm') + '</button>';
      }).join('') + '</div>';
  }
  // 模型提供方预设：均按 OpenAI 兼容接口接入；地址可改，模型名以各平台控制台为准。
  var PROVIDER_PRESETS = [
    { id: 'deepseek', name: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1', example: 'deepseek-chat' },
    { id: 'qwen', name: '通义千问', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', example: 'qwen-plus' },
    { id: 'kimi', name: 'Kimi', baseUrl: 'https://api.moonshot.cn/v1', example: 'moonshot-v1-8k' },
    { id: 'glm', name: '智谱 GLM', baseUrl: 'https://open.bigmodel.cn/api/paas/v4', example: 'glm-4-plus' },
    { id: 'custom', name: '自定义接口', baseUrl: '', example: '本地或自部署服务的模型名' }
  ];
  var HARNESS_LABEL = { pi: '基础问答', tradingagents: '深度投研 · TradingAgents' };
  var EFFORT_LEVEL = { quick: 'off', standard: 'medium', deep: 'high' };
  var ERROR_COPY = {
    NO_PROVIDER: { title: '尚未配置可用模型', text: '请在 AI 配置中添加模型或补全密钥，再选择该模型发送。' },
    AGENT_NOT_CONNECTED: { title: '问答服务未连接', text: '请确认统一入口 main.py 正在运行；服务恢复后再发送问题。' },
    TIMEOUT: { title: '等待回答超时', text: '请稍后检查再重试。超时不代表后台已经停止，重试可能产生额外模型用量。' },
    AUTH_FAILED: { title: '模型密钥或权限有误', text: '请在 AI 配置中核对密钥、接口地址和模型访问权限。' },
    RATE_LIMITED: { title: '模型请求过于频繁', text: '服务商暂时限制了请求频率，请稍后再试，不要连续重复发送。' },
    QUOTA_EXCEEDED: { title: '模型额度不足', text: '请到模型服务商检查余额或调用额度，处理后再发送。' },
    FORBIDDEN: { title: '当前页面不允许发送请求', text: '请从统一入口显示的本机工作台地址打开页面后重试。' },
    SESSION_BUSY: { title: '上一条问题仍在处理中', text: '请等待已有请求结束后再发送；当前页面不会自动重试。' },
    SESSION_POOL_FULL: { title: '问答服务暂时繁忙', text: '当前运行中的会话较多，请等待部分请求结束后再试。' },
    AGENT_BAD_RESPONSE: { title: '未收到有效回答', text: '服务返回的内容无法显示为回答，请稍后重试或检查模型配置。' },
    MODE_NOT_CONNECTED: { title: '所选研究能力尚未接入', text: '请改用基础问答；当前请求不能视为已执行深度研究或插件。' },
    INVALID_REQUEST: { title: '问题或请求参数不符合要求', text: '请检查问题长度和所选配置，修改后再发送。' },
    INVALID_MODEL: { title: '所选模型不可用', text: '请重新打开模型列表或到 AI 配置检查该模型。' },
    INVALID_EXECUTOR: { title: '所选执行者不可用', text: '请返回能力市场，重新选择已接入的执行者；没有调用模型。' },
    INVALID_CAPABILITY: { title: '所选研究能力不可用', text: '请返回能力市场核对技能与工具；没有调用模型。' },
    PROVIDER_UNAVAILABLE: { title: '模型服务暂时无法回答', text: '请检查服务商状态及模型配置后再试；可点「重新编辑问题」修改后再发。' },
    SKILL_NOT_CONFIGURED: { title: 'NeoData 还没有有效凭证', text: '请在能力市场的 NeoData 详情中填写凭证，或在输入框上方取消本条使用；没有调用模型。' },
    SKILL_AUTH_FAILED: { title: 'NeoData 凭证已失效', text: '请在能力市场更新凭证后再发送；没有调用模型。' },
    SKILL_UNAVAILABLE: { title: 'NeoData 金融数据暂时不可用', text: '请检查网络后重试，或取消本条使用 NeoData；没有调用模型，也没有改用模型记忆作答。' },
    SKILL_NO_RESULT: { title: 'NeoData 没有找到可用数据', text: '请换成更具体的金融数据问法，或取消本条使用 NeoData 后再问；没有调用模型。' },
    RUN_BUSY: { title: '已有专家团研究在运行', text: '请等待它完成，或在运行卡片上停止后再开始新的研究。' },
    RESEARCH_NOT_READY: { title: '专家团研究环境未就绪', text: '请在项目目录运行 python setup_env.py research，再重启 main.py；没有调用模型。' },
    SKILL_DISABLED: { title: '所选 Skill 已停用', text: '请到能力市场重新打开，或取消本条使用；没有调用模型。' },
    SKILL_PENDING_REVIEW: { title: '所选 Skill 尚未审核启用', text: '请到能力市场查看检查结果并确认启用；没有调用模型。' },
    DUPLICATE_IN_PROGRESS: { title: '这条消息正在处理中', text: '同一条消息不会重复调用模型，请稍后用“取回结果”查看。' },
    TEAM_DISABLED: { title: '完整投研专家团已停用', text: '请在能力市场重新打开后再开始研究；没有调用模型。' },
    LAST_ANALYST: { title: '没有可用的分析师', text: '请在能力市场至少启用一位分析师；没有调用模型。' },
    REQUEST_FAILED: { title: '请求未完成', text: '请检查本机服务或网络后再试；页面不会自动重发问题。' }
  };
  var clearHistoryMedia = null;

  function errorInfo(error) {
    error = error || {};
    var detail = error.detail && typeof error.detail === 'object' ? error.detail : {};
    var code = typeof detail.code === 'string' ? detail.code : (typeof error.code === 'string' ? error.code : '');
    code = code.toUpperCase();
    var message = typeof error.message === 'string' ? error.message : '';
    if (code === 'ENDPOINT_NOT_CONFIGURED') code = 'AGENT_NOT_CONNECTED';
    if (code === 'HTTP_408' || code === 'HTTP_504' || error.name === 'AbortError') code = 'TIMEOUT';
    if (code === 'MODEL_NOT_FOUND' || code === 'NO_MODEL') code = 'INVALID_MODEL';
    if (code === 'INVALID_API_KEY' || code === 'AUTHENTICATION_ERROR') code = 'AUTH_FAILED';
    if (code === 'INSUFFICIENT_QUOTA') code = 'QUOTA_EXCEEDED';
    if (code === 'PROVIDER_UNAVAILABLE' || code === 'AGENT_ERROR' || /^HTTP_/.test(code)) {
      // Inspect provider errors only to choose fixed copy; never render or save the raw message.
      if (/insufficient[_ -]quota|quota[_ -]exceeded|余额不足|额度不足|billing[_ -]hard[_ -]limit/i.test(message)) code = 'QUOTA_EXCEEDED';
      else if (code === 'HTTP_401' || code === 'HTTP_403' || /\b(?:401|403)\b|invalid[_ -]api[_ -]key|authentication[_ -]error|unauthorized/i.test(message)) code = 'AUTH_FAILED';
      else if (code === 'HTTP_429' || /\b429\b|rate[_ -]limit/i.test(message)) code = 'RATE_LIMITED';
      else if (code === 'HTTP_504' || /\b(?:408|504)\b|timed? out|timeout/i.test(message)) code = 'TIMEOUT';
      else if (code === 'HTTP_400' || code === 'HTTP_413') code = 'INVALID_REQUEST';
      else if (code === 'HTTP_503') code = 'AGENT_NOT_CONNECTED';
    }
    if (!Object.prototype.hasOwnProperty.call(ERROR_COPY, code)) code = 'REQUEST_FAILED';
    return { code: code, title: ERROR_COPY[code].title, text: ERROR_COPY[code].text };
  }
  function hasAnswer(report) {
    return report && typeof report === 'object' && !Array.isArray(report) &&
      ((typeof report.detail === 'string' && report.detail.trim()) ||
       (typeof report.summary === 'string' && report.summary.trim()));
  }
  function crumbs(name) {
    return '<div class="crumbs"><a href="#' + TA.esc(TA.agentContext.returnPath()) + '">投研智能助手</a><span class="sep">/</span><span>' + name + '</span></div>';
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
    return options.filter(function (item) { return item.id === id; })[0] || (!id && options[0]) || null;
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
  function serverOnly(sessions) {
    var local = {};
    records().forEach(function (record) { if (record.sessionId) local[record.sessionId] = true; });
    return (Array.isArray(sessions) ? sessions : []).filter(function (item) {
      return item && typeof item.sessionId === 'string' && /^[\w-]{1,64}$/.test(item.sessionId) && !local[item.sessionId];
    }).map(function (item) {
      return { id: 'srv-' + item.sessionId, question: typeof item.title === 'string' && item.title ? item.title : '服务端对话',
        intent: '服务端记录 · ' + (item.messageCount || 0) + ' 条', updatedAtISO: item.updatedAt, server: true };
    });
  }
  function historyListHtml(activeId, query, sessions) {
    var list = records().concat(serverOnly(sessions)).sort(function (a, b) {
      return String(b.updatedAtISO || b.createdAtISO || '').localeCompare(String(a.updatedAtISO || a.createdAtISO || ''));
    });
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
  function usedHtml(meta) {
    meta = meta || {};
    var tags = [];
    (Array.isArray(meta.skillsUsed) ? meta.skillsUsed : []).forEach(function (item) {
      if (!item || typeof item.name !== 'string') return;
      tags.push((item.kind === 'method' ? '方法 Skill · ' : '数据 Skill · ') + item.name +
        (typeof item.version === 'string' && item.version ? ' ' + item.version : '') + (item.imported ? '（导入）' : ''));
    });
    (Array.isArray(meta.toolsUsed) ? meta.toolsUsed : []).forEach(function (item) {
      if (!item || typeof item.name !== 'string') return;
      var stocks = Array.isArray(item.stocks) ? item.stocks.map(function (s) { return s && typeof s.name === 'string' ? s.name : ''; }).filter(Boolean) : [];
      tags.push('工具 · ' + item.name + (item.status === 'ok' ? (stocks.length ? '（' + stocks.slice(0, 5).join('、') + '）' : '')
        : '（' + (item.reason || (item.status === 'partial' ? '部分资料未取得' : '暂未取得数据')) + '）'));
    });
    if (typeof meta.contextRunId === 'string') tags.push('引用专家团报告');
    if (meta.contextRestored) tags.push('已从本机记录恢复上下文');
    if (meta.replayed) tags.push('同一消息的已保存结果，未重复调用模型');
    return tags.length ? '<details class="ag-used"><summary>查看资料与方法' + TA.icon('chevronDown', 'sm') + '</summary><div>' +
      tags.map(function (tag) { return '<span>' + TA.esc(tag) + '</span>'; }).join('') + '</div></details>' : '';
  }
  function reportHtml(report, meta) {
    if (!hasAnswer(report)) return '';
    var text = typeof report.detail === 'string' && report.detail.trim() ? report.detail : report.summary;
    var sources = Array.isArray(report.sources) ? report.sources.filter(function (source) {
      return source && typeof source === 'object' && !Array.isArray(source);
    }) : [];
    var hasData = sources.some(function (source) { return source && source.type === 'data'; });
    var hasReport = sources.some(function (source) { return source && source.type === 'report'; });
    return '<div class="ag-chat-report">' + usedHtml(meta) + '<div class="ag-answer-notice">' + (hasData
      ? '模型基于本次检索资料整理 · 数据来自第三方服务，请以来源与检索时间为准'
      : (hasReport ? '模型基于专家团报告解释 · 报告由模型生成，未经独立核查'
        : '模型回答 · 未经外部资料核查，不代表已查询实时行情或公告')) + '</div>' +
      '<div class="ag-answer-body ag-markdown">' + TA.markdown.render(text) + '</div>' +
      (sources.length ? '<div class="ag-chat-sources"><b>来源记录（未核查）</b>' + sources.map(function (source) {
        var title = TA.esc(typeof source.title === 'string' ? source.title : (typeof source.name === 'string' ? source.name : '来源记录'));
        var url = typeof source.url === 'string' && /^https?:\/\/[^\s<>"']+$/i.test(source.url) ? source.url : '';
        return url ? '<a href="' + TA.esc(url) + '" target="_blank" rel="noopener noreferrer">' + title + TA.icon('externalLink', 'sm') + '</a>' : '<span>' + title + '</span>';
      }).join('') + '</div>' : '') + '</div>';
  }
  function recordMessages(record) {
    if (Array.isArray(record.messages) && record.messages.length) return record.messages;
    // 旧版 Demo 只有一条问题；按原状态兼容显示，避免本地记录丢失。
    var out = [{ role: 'user', text: record.question, capabilities: [] }];
    if (record.clarification) out.push({ role: 'assistant', kind: 'clarification', text: record.clarification });
    else if (hasAnswer(record.report))
      out.push({ role: 'assistant', kind: 'report', report: record.report });
    else if (record.status === 'failed') out.push({ role: 'assistant', kind: 'error', errorCode: record.errorCode, question: record.question });
    else if (record.status === 'disconnected') out.push({ role: 'assistant', kind: 'unavailable', intent: record.intent, harnessId: record.harnessId });
    return out;
  }
  // One draft can be updated by later turns in the same conversation. Only the last
  // message for a draftId may render an operable card; earlier messages become a
  // read-only note so a stale form never stays clickable next to the current one.
  function latestDraftIndexes(messages) {
    var latest = {};
    (Array.isArray(messages) ? messages : []).forEach(function (message, index) {
      if (message && message.kind === 'draft' && message.draft && typeof message.draft.draftId === 'string') {
        latest[message.draft.draftId] = { index: index, version: message.draft.version };
      }
    });
    return latest;
  }

  function chosenHtml(capabilities, harnessId, modelName, executorName, skillNames) {
    capabilities = Array.isArray(capabilities) ? capabilities : [];
    return '<div class="ag-turn-tags"><span>' + TA.esc(executorName || HARNESS_LABEL[harnessId === 'tradingagents' ? 'tradingagents' : 'pi']) + '</span>' +
      (modelName ? '<span>模型 · ' + TA.esc(modelName) + '</span>' : '') +
      (Array.isArray(skillNames) ? skillNames : []).map(function (name) {
        return typeof name === 'string' ? '<span>Skill · ' + TA.esc(name) + '</span>' : '';
      }).join('') + capabilities.map(function (entry) {
      return entry && typeof entry.id === 'string' ? '<span>历史选择（未执行） · ' + TA.esc(entry.id) + '</span>' : '';
    }).join('') + '</div>';
  }
  var RECOVERABLE = { TIMEOUT: true, REQUEST_FAILED: true, AGENT_NOT_CONNECTED: true, DUPLICATE_IN_PROGRESS: true, AGENT_BAD_RESPONSE: true };
  function assistantHtml(message, index, latestDrafts) {
    if (message.kind === 'stream' || message.kind === 'partial') {
      return '<div class="ag-answer-title">' + (message.kind === 'stream' ? '正在回答' : '未完成的回答') + '</div>' +
        '<div class="ag-answer-body ag-markdown' + (message.kind === 'stream' ? ' ag-stream-body' : '') + '"' +
        (message.kind === 'stream' ? ' aria-busy="true"' : '') + '>' + TA.markdown.render(message.text) + '</div>';
    }
    if (message.kind === 'error') {
      var info = errorInfo({ code: message.errorCode });
      var recover = RECOVERABLE[info.code] && typeof message.clientMessageId === 'string';
      return '<div class="ag-answer-error" role="alert" data-error-code="' + info.code + '"><div class="ag-answer-title">' +
        info.title + '</div><p>' + info.text + '</p><p class="ag-error-retry-note">' + (recover
          ? '“取回结果”使用同一消息编号：服务端已完成就直接返回保存的回答，不会重复调用模型；未完成时才会重新发送。'
          : '重试由你手动发送，可能再次产生模型用量。') + '</p>' +
        '<div class="ag-error-actions">' + (recover ? '<button type="button" class="ag-edit-failed" data-retry-same="' + index + '">取回结果</button>' : '') +
        '<button type="button" class="ag-edit-failed" data-edit-failed="' + index + '">重新编辑问题</button></div></div>';
    }
    if (message.kind === 'config') {
      return '<div class="ag-answer-title">能力设置</div><p>' + TA.esc(message.text || '') + '</p>' +
        (typeof message.link === 'string' && /^#\/agent\/market[\w/?=&%.-]*$/.test(message.link)
          ? '<a class="ag-inline-link" href="' + TA.esc(message.link) + '">' + TA.esc(message.linkText || '打开能力市场') + TA.icon('chevronRight', 'sm') + '</a>' : '') +
        '';
    }
    if (message.kind === 'choose') {
      var list = Array.isArray(message.candidates) ? message.candidates.filter(function (c) {
        return c && /^\d{6}$/.test(c.code || '') && typeof c.name === 'string';
      }) : [];
      return '<div class="ag-answer-title">请确认要研究的公司</div><p>“' + TA.esc(message.text || '') + '”匹配到多家公司，选择后会再次显示费用确认。</p>' +
        '<div class="ag-choose">' + list.map(function (c) {
          return '<button type="button" data-pick-ticker="' + c.code + '"><b>' + TA.esc(c.name) + '</b><small>' + c.code + ' · ' + TA.esc(c.exchange || '') + '</small></button>';
        }).join('') + '</div>';
    }
    if (message.kind === 'unavailable') {
      return '<div class="ag-answer-title">历史请求未完成</div><p>旧版记录没有保留具体失败原因。问题仍在本地记录中，可重新编辑后手动发送；重试可能产生模型用量。</p>';
    }
    if (message.kind === 'clarification') return '<div class="ag-answer-title">需要补充信息</div><p>' + TA.esc(message.text) + '</p>';
    if (message.kind === 'draft') {
      var draft = message.draft;
      var lead = '<p class="sd-lead">' + TA.esc(message.text || (draft && draft.message) || '') + '</p>';
      if (!draft || typeof draft.draftId !== 'string') {
        return '<div class="ag-answer-title">策略草案</div>' + lead;
      }
      var newest = latestDrafts && latestDrafts[draft.draftId];
      if (newest && newest.index !== index) {
        return '<div class="ag-answer-title">策略草案</div>' + lead +
          '<div class="sd-history" role="note"><b>这份草案已更新</b><span>已由下方草案 v' +
          TA.esc(String(newest.version === undefined ? '' : newest.version)) +
          ' 取代。参数、保存与确认请使用下方最新卡片；旧任务与旧结果仍保留。</span></div>';
      }
      return '<div class="ag-answer-title">策略草案</div>' + lead +
        TA.strategyDraft.cardHtml(draft, index) +
        '';
    }
    if (message.kind === 'report') return '<div class="ag-answer-title">模型回答</div>' + reportHtml(message.report, message);
    if (message.kind === 'research') return TA.agentResearch.cardHtml(message.run, index);
    if (message.kind === 'pending') return '<div class="ag-answer-title">请求已提交</div><p>服务已接收请求，等待研究任务返回。接入后可在这里显示步骤与证据。</p>';
    return '<div class="ag-answer-title">回复</div><p>' + TA.esc(message.text || '') + '</p>';
  }
  function feedHtml(record, busy, progress, suggestions) {
    if (!record) return '<div class="ag-chat-welcome"><div class="ag-brand-eyebrow"><span class="orsight-symbol" aria-hidden="true"></span><span class="ag-brand-wordmark"><span>ORSIGHT</span><span>观序</span></span></div>' +
      '<h1>看见规律，判断有据。</h1>' +
      '<p>AI Research. Informed Decisions.</p>' +
      '<div class="ag-suggested" id="agSuggested">' + suggestionsHtml(suggestions || recommended(null, [], 0)) + '</div></div>';
    var messages = recordMessages(record).slice();
    if (busy && (!messages.length || messages[messages.length - 1].kind !== 'stream')) messages.push({ role: 'assistant', kind: 'loading' });
    var latestDrafts = latestDraftIndexes(messages);
    return '<div class="ag-conversation"><div class="ag-conversation-date">本地研究记录 · ' + TA.esc(record.createdAt) + '</div>' +
      messages.map(function (message, index) {
        if (message.role === 'user') return '<div class="ag-turn ag-turn-user"><div class="ag-user-message">' + TA.esc(message.text) +
          '</div>' + chosenHtml(message.capabilities, message.harnessId, message.modelName, message.executorName, message.skillNames) + '</div>';
        return '<div class="ag-turn ag-turn-assistant"><span class="ag-agent-avatar">研</span><div class="ag-agent-message">' +
          (message.kind === 'loading' ? '<div class="ag-response-status" role="status"><span class="ag-status-dot" aria-hidden="true"></span><span id="agResponseStatus">' +
            TA.esc(progress || '正在准备回答…') + '</span></div>' : assistantHtml(message, index, latestDrafts)) + '</div></div>';
      }).join('') + '</div>';
  }
  function modelMenuHtml(selectedModel, effort, options) {
    return '<div class="ag-menu-head"><b>选择模型</b><small>来自 AI 配置</small></div><div class="ag-menu-items">' +
      (options.length ? options.map(function (item) {
        return '<button type="button" class="ag-model-row' + (item.id === selectedModel ? ' selected' : '') + '" data-model="' + TA.esc(item.id) +
          '"><span><b>' + TA.esc(item.name) + '</b><small>' + TA.esc(item.detail) + '</small></span>' +
          (item.id === selectedModel ? TA.icon('check', 'sm') : '') + '</button>';
      }).join('') : '<p class="ag-model-empty">还没有配置模型。<br>到 AI 配置添加 DeepSeek、通义千问、智谱 GLM 等模型 API，这里就会列出对应模型。</p>') +
      '</div><div class="ag-menu-foot"><a href="#/agent/config">' + (options.length ? '管理模型' : '去添加模型') + ' ' + TA.icon('arrowRight', 'sm') +
      '</a><span>执行者与研究方法在能力市场选择，共用这里的模型。</span></div>';
  }
  function effortMenuHtml(effort) {
    var labels = { quick: '快速', standard: '标准', deep: '深入' };
    var detail = { quick: '轻量问答与快速解释', standard: '平衡速度与推理', deep: '复杂研究，思考更充分' };
    return '<div class="ag-effort-panel"><div class="ag-effort-head"><span class="ag-effort-eyebrow">REASONING</span><b>思考强度</b>' +
      '<span class="ag-effort-current" id="agEffortMenuName">' + (labels[effort] || '标准') + '</span></div>' +
      '<p>控制模型投入的推理深度，不改变数据范围或回测参数；最终由服务端校验。</p>' +
      '<div class="ag-effort-options" role="group" aria-label="思考强度">' +
      [['quick', '快速', '更快'], ['standard', '标准', '平衡'], ['deep', '深入', '更充分']].map(function (item) {
        return '<button type="button" class="ag-effort-choice' + (effort === item[0] ? ' selected' : '') + '" data-effort="' + item[0] +
          '" aria-pressed="' + (effort === item[0] ? 'true' : 'false') + '" title="' + detail[item[0]] + '"><i></i><b>' + item[1] +
          '</b><small>' + item[2] + '</small></button>';
      }).join('') + '</div><div class="ag-effort-foot"><span>更快</span><span>更深入</span></div></div>';
  }

  P.agentAssistant = function (params) {
    params = params || {};
    var selected = records().filter(function (item) { return item.id === params.run; })[0] || null;
    var strategy = params.strategy && TA.store.strategies().filter(function (item) { return item.id === params.strategy; })[0];
    var preset = strategy ? '请帮我研究策略「' + strategy.name + '」的假设、风险和需要明确的回测参数。' : '';
    var composerParams = params;
    preset = TA.agentContext.readDraft(composerParams, preset);
    var executor = TA.agentContext.takeSelection(params) || (selected && selected.executor) ||
      (selected && selected.harnessId === 'tradingagents'
        ? { type: 'team', id: 'full-research', name: '完整投研专家团' }
        : { type: 'agent', id: 'default-assistant', name: '投研智能助手' });
    var initialModel = selected && selected.modelId || TA.store.get('agentDemoModel', '');
    var initialEffort = selected && selected.reasoningEffort || TA.store.get('agentDemoEffort', 'standard');
    var suggestionSnapshot = TA.marketLive ? TA.marketLive.snapshot() : null;
    var suggestionBatch = 0;
    var suggestions = recommended(suggestionSnapshot, [], suggestionBatch);
    if (!Object.prototype.hasOwnProperty.call(EFFORT_LEVEL, initialEffort)) initialEffort = 'standard';
    var html = '<div class="ag-stage" id="agStage"><aside class="ag-history-rail" id="agHistoryRail" aria-label="对话历史">' +
      '<div class="ag-rail-head"><div><b>历史对话</b></div>' +
      '<button type="button" class="ag-rail-collapse" id="agRailCollapse" aria-label="收起历史对话" title="收起历史对话">' + TA.icon('layout', 'sm') + '</button></div>' +
      '<button type="button" class="ag-rail-new" id="agNew">' + TA.icon('plus', 'sm') + '新对话</button>' +
      '<label class="ag-rail-search">' + TA.icon('search', 'sm') + '<input id="agHistorySearch" type="search" placeholder="搜索对话" autocomplete="off" aria-label="搜索历史对话"></label>' +
      '<div class="ag-history-list" id="agHistoryList">' + historyListHtml(selected && selected.id, '') + '</div>' +
      '<div class="ag-rail-foot"><a class="ag-market-entry" href="#/agent/market?tab=teams">' + TA.icon('grid', 'sm') + '<b>能力市场</b></a></div></aside>' +
      '<button type="button" class="ag-history-scrim" id="agHistoryScrim" aria-label="关闭历史对话" hidden></button>' +
      '<div class="ag-chat-panel"><header class="ag-chat-header"><div class="ag-chat-heading">' +
      '<button type="button" class="ag-history-toggle" id="agHistoryToggle" aria-label="收起历史对话" aria-controls="agHistoryRail" aria-expanded="true" title="收起历史对话">' + TA.icon('layout') + '</button>' +
      '<div class="ag-chat-identity"><b>投研智能助手</b><small id="agHarnessLabel">基础问答 · 模型回答</small></div></div>' +
      '<div class="ag-chat-head-actions"><a class="ag-ai-config-link ag-market-shortcut" href="#/agent/market?tab=teams" aria-label="能力市场">' + TA.icon('grid', 'sm') + '<span>能力市场</span></a>' +
      '<a class="ag-ai-config-link" href="#/agent/config" aria-label="AI 配置" title="配置模型 API">' + TA.icon('settings', 'sm') + '<span>AI 配置</span></a>' +
      '<button type="button" class="ag-new-chat" id="agHeaderNew">' + TA.icon('plus', 'sm') + '新对话</button></div></header>' +
      '<div class="ag-chat-feed" id="agFeed" aria-live="polite">' + feedHtml(selected, false, '', suggestions) + '</div>' +
      '<div class="ag-compose-dock"><div class="ag-compose ag-prompt">' +
      '<div class="ag-compose-chips" id="agComposeChips" hidden></div>' +
      '<label class="ag-compose-label" for="agQuestion">输入你的投研问题</label><textarea id="agQuestion" rows="1" maxlength="1000" placeholder="向投研助手提问，或描述你的投资想法…">' + TA.esc(preset) + '</textarea>' +
      '<div class="ag-submit-notice" id="agSubmitNotice" role="alert" hidden></div>' +
      '<div class="ag-compose-toolbar"><div class="ag-compose-left"><div class="ag-menu-anchor"><button type="button" class="ag-add-button" id="agAdd" aria-label="浏览研究能力" aria-expanded="false" aria-controls="agToolsMenu">' + TA.icon('plus', 'lg') + '</button>' +
      '<div class="ag-popover ag-tools-menu" id="agToolsMenu" role="dialog" aria-label="选择研究能力" hidden></div></div>' +
      '<button type="button" class="ag-harness-toggle" id="agHarness" aria-expanded="false" aria-controls="agToolsMenu"><span id="agModeName">普通问答</span>' + TA.icon('chevronDown', 'sm') + '</button>' +
      '</div>' +
      '<div class="ag-compose-right"><div class="ag-menu-anchor ag-model-anchor"><button type="button" class="ag-model-button" id="agModel" aria-expanded="false" aria-controls="agModelMenu"><span id="agModelName">' +
      '未配置模型</span>' + TA.icon('chevronDown', 'sm') + '</button>' +
      '<div class="ag-popover ag-model-menu" id="agModelMenu" hidden></div></div>' +
      '<div class="ag-menu-anchor ag-effort-anchor"><button type="button" class="ag-effort-button" id="agEffort" aria-expanded="false" aria-controls="agEffortMenu" title="调整思考强度">' +
      TA.icon('sparkles', 'sm') + '<span class="ag-effort-label" id="agEffortName">' + ({ quick: '快速', standard: '标准', deep: '深入' }[initialEffort] || '标准') + '</span>' + TA.icon('chevronDown', 'sm') + '</button>' +
      '<div class="ag-popover ag-effort-menu" id="agEffortMenu" hidden></div></div>' +
      '<button type="button" class="ag-send-button" id="agSend" aria-label="发送问题" title="发送问题">' + TA.icon('arrowUp') + '</button></div></div></div></div></div></div>';
    return { html: html, mount: function (root) {
      var stage = root.querySelector('#agStage');
      var feed = root.querySelector('#agFeed');
      var historyList = root.querySelector('#agHistoryList');
      var historySearch = root.querySelector('#agHistorySearch');
      var historyToggle = root.querySelector('#agHistoryToggle');
      var railCollapse = root.querySelector('#agRailCollapse');
      var historyScrim = root.querySelector('#agHistoryScrim');
      var input = root.querySelector('#agQuestion');
      input.value = preset;
      var submitNotice = root.querySelector('#agSubmitNotice');
      var send = root.querySelector('#agSend');
      var add = root.querySelector('#agAdd');
      var toolsMenu = root.querySelector('#agToolsMenu');
      var modelButton = root.querySelector('#agModel');
      var modelMenu = root.querySelector('#agModelMenu');
      var effortButton = root.querySelector('#agEffort');
      var effortMenu = root.querySelector('#agEffortMenu');
      var composeChips = root.querySelector('#agComposeChips');
      var modeButton = root.querySelector('#agHarness');
      var modelId = '';
      var modelOptions = [];
      var effort = initialEffort;
      var busy = false;
      var responseStatus = '';
      var modelLoadError = null;
      var activeSkills = [];
      var skillRequest = 0;
      var skillModes = {};
      var serverSessions = [];
      function updateSuggestions(force) {
        if (!isActive() || selected || params.run || params.draft) return;
        var node = root.querySelector('#agSuggested');
        var focused = node && node.contains && global.document && node.contains(global.document.activeElement);
        if (focused && !force) return;
        suggestions = recommended(suggestionSnapshot, serverSessions, suggestionBatch);
        if (node) {
          node.innerHTML = suggestionsHtml(suggestions);
          if (force && node.querySelector) node.querySelector('[data-suggestions-next]').focus();
        }
      }
      function refreshSuggestionMarket() {
        if (!isActive() || selected || params.run || params.draft || !TA.marketLive) return;
        var request = global.document && global.document.hidden ? Promise.resolve() : TA.marketLive.ensure().then(function (snapshot) {
          suggestionSnapshot = snapshot;
          updateSuggestions();
        }).catch(function () {
          if (suggestionSnapshot) suggestionSnapshot = Object.assign({}, suggestionSnapshot, { stale: true });
          updateSuggestions();
        });
        request.finally(function () {
          if (isActive() && !selected) setTimeout(refreshSuggestionMarket, 180000);
        });
      }
      var followRun = null;
      var followBacktest = null;
      var historyMedia = global.matchMedia('(max-width: 960px)');
      function isActive() { return root.isConnected && root.querySelector('#agStage') === stage; }
      function showNotice(info) {
        submitNotice.textContent = info ? info.title + '。' + info.text : '';
        submitNotice.hidden = !info;
      }
      function renderHistory() {
        historyList.innerHTML = historyListHtml(selected && selected.id, historySearch.value, serverSessions);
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
        input.style.height = Math.min(input.scrollHeight, 160) + 'px';
        send.disabled = busy || !input.value.trim();
        add.disabled = busy; modeButton.disabled = busy;
        if (effortButton) effortButton.disabled = busy;
      }
      function closeMenus() {
        picker.close(); modelMenu.hidden = true; effortMenu.hidden = true;
        add.setAttribute('aria-expanded', 'false'); modelButton.setAttribute('aria-expanded', 'false');
        effortButton.setAttribute('aria-expanded', 'false');
      }
      function triggered(skill) {
        var text = input.value.toLowerCase();
        return skill.triggers.some(function (word) { return word && text.indexOf(word.toLowerCase()) >= 0; });
      }
      function skillOn(skill) {
        var mode = skillModes[skill.id];
        if (mode === 'on') return true;
        if (mode === 'off') return false;
        return skill.kind === 'data' || triggered(skill);
      }
      function chosenSkills() {
        if (TA.agentResearch.isTeam(executor) || executor.id !== 'default-assistant') return [];
        return activeSkills.filter(skillOn);
      }
      var picker = TA.agentPicker.create({ menu: toolsMenu, trigger: add, isActive: isActive,
        getState: function () { return { executor: executor, skills: chosenSkills(), followRun: followRun }; },
        onClose: function () { modeButton.setAttribute('aria-expanded', 'false'); },
        onPick: chooseCapability });
      function renderComposeChips() {
        var chips = [];
        if (!TA.agentResearch.isTeam(executor) && executor.id === 'default-assistant') {
          chosenSkills().forEach(function (skill) {
            if (skillModes[skill.id] === 'on') chips.push({ label: skill.name, kind: skill.kind === 'method' ? '方法' : '数据', skill: skill.id });
          });
        }
        if (followRun) chips.push({ label: '报告 · ' + followRun.label, kind: '引用', context: 'run' });
        if (followBacktest) chips.push({ label: '回测 · ' + followBacktest.label, kind: '引用', context: 'backtest' });
        if (!chips.length) { composeChips.hidden = true; composeChips.innerHTML = ''; return; }
        composeChips.hidden = false;
        composeChips.innerHTML = chips.map(function (chip) {
          return '<span class="ag-compose-chip"><small>' + TA.esc(chip.kind) + '</small><b>' + TA.esc(chip.label) + '</b>' +
            '<button type="button" data-chip-' + (chip.skill ? 'skill="' + TA.esc(chip.skill) : 'context="' + TA.esc(chip.context)) +
            '" aria-label="移除' + TA.esc(chip.label) + '">&times;</button></span>';
        }).join('');
      }
      function renderComposer() {
        var count = chosenSkills().length;
        add.classList.toggle('has-selection', count > 0 || !!followRun);
        add.setAttribute('aria-label', count ? '添加能力，已选 ' + count + ' 项' : '添加研究能力');
        if (effortButton) {
          effortButton.setAttribute('data-level', effort);
          effortButton.classList.toggle('is-deep', effort === 'deep');
          root.querySelector('#agEffortName').textContent = { quick: '快速', standard: '标准', deep: '深入' }[effort] || '标准';
        }
        renderComposeChips();
        renderHarness();
        picker.render();
        TA.agentContext.remember(composerParams, executor, !!selected);
      }
      function chooseCapability(kind, entry) {
        if (busy) return;
        if (kind === 'skills') {
          var skill = activeSkills.filter(function (item) { return item.id === entry.id; })[0];
          if (!skill) {
            skill = { id: entry.id, name: entry.name, kind: entry.executor === 'method' ? 'method' : 'data',
              triggers: Array.isArray(entry.triggers) ? entry.triggers.filter(function (t) { return typeof t === 'string'; }) : [] };
            activeSkills.push(skill);
          }
          skillModes[skill.id] = skillOn(skill) ? 'off' : 'on'; renderComposer(); return;
        }
        if (kind === 'tools') {
          return TA.services.call('market.entry.setEnabled', { kind: kind, id: entry.id, enabled: entry.enabled !== true })
            .then(function () { return { reload: true }; });
        }
        var type = kind === 'teams' ? 'team' : 'agent';
        var changed = executor.type !== type || executor.id !== entry.id;
        var original = selected;
        var confirmation = selected && changed ? TA.ui.confirm({ title: '在新对话中使用？',
          message: '原对话会保留，未发送的内容会带到新对话。', okText: '切换并保留草稿' }) : Promise.resolve(true);
        return confirmation.then(function (ok) {
          if (!ok || !isActive() || busy || selected !== original) return;
          if (selected && changed) {
            TA.agentContext.saveDraft(composerParams, input.value);
            selected = null; composerParams = {};
            TA.agentContext.saveDraft(composerParams, input.value);
            history.replaceState(null, '', '#/agent'); renderFeed(); renderHistory();
          }
          executor = { type: type, id: entry.id, name: entry.name, version: entry.version };
          followRun = null; skillModes = {}; showNotice(null);
          loadSkills(); renderComposer(); resizeInput(); input.focus();
          return { close: true };
        });
      }
      var overviewRequests = {};
      function hydrateOverviews() {
        if (!selected || !isActive()) return;
        recordMessages(selected).forEach(function (message) {
          var run = message && message.kind === 'research' ? message.run : null;
          if (!run || typeof run.id !== 'string' || run.overview || overviewRequests[run.id] ||
              !TA.agentResearch.isTerminal(run)) return;
          overviewRequests[run.id] = true;
          TA.services.call('research.run.get', { id: run.id }).then(function (data) {
            if (!isActive() || !data || !data.run || !data.run.overview || !selected) return;
            var current = recordMessages(selected).filter(function (item) {
              return item && item.kind === 'research' && item.run && item.run.id === run.id;
            })[0];
            if (!current) return;
            current.run = data.run;
            saveRecord(selected);
            renderFeed();
          }).catch(function () {});
        });
      }
      function renderFeed() {
        var follow = !feed.clientHeight || feed.scrollHeight - feed.scrollTop - feed.clientHeight < 100;
        feed.innerHTML = feedHtml(selected, busy, responseStatus, suggestions);
        requestAnimationFrame(function () { if (isActive() && follow) feed.scrollTop = feed.scrollHeight; });
        hydrateOverviews();
      }
      function renderHarness() {
        var team = TA.agentResearch.isTeam(executor);
        var deep = !team && (executor.id !== 'default-assistant' || executor.type !== 'agent');
        var picked = !deep && !team ? chosenSkills() : [];
        var data = picked.some(function (skill) { return skill.kind === 'data'; });
        var methods = picked.filter(function (skill) { return skill.kind === 'method'; });
        root.querySelector('#agModeName').textContent = team ? executor.name : '普通问答';
        modeButton.title = team ? executor.name + ' · 切换对话方式' : '切换对话方式';
        modeButton.classList.toggle('active', team);
        input.placeholder = team ? '输入公司名称或股票代码…' : '向投研助手提问，或描述你的投资想法…';
        root.querySelector('#agHarnessLabel').textContent = team ? executor.name
          : (deep ? executor.name + ' · 待接入' : (followBacktest ? '追问真实回测结果 · ' + followBacktest.id
            : (followRun ? '追问专家团报告' : (data ? '基础问答 · 先查 NeoData 金融数据' : '基础问答 · 模型回答'))) +
            (methods.length ? ' · 方法：' + methods.map(function (m) { return m.name; }).join('、') : ''));
      }
      function researchMessages() {
        return selected ? recordMessages(selected).filter(function (m) { return m.kind === 'research' && m.run; }) : [];
      }
      var pollTimer = null;
      function pollResearch() {
        clearTimeout(pollTimer);
        var active = researchMessages().filter(function (m) { return !TA.agentResearch.isTerminal(m.run); });
        if (!active.length || !isActive()) return;
        var record = selected;
        pollTimer = setTimeout(function () {
          Promise.all(active.map(function (m) {
            return TA.services.call('research.run.get', { id: m.run.id }).then(function (data) {
              if (data && data.run && data.run.id === m.run.id) m.run = data.run;
            }).catch(function () {});
          })).then(function () {
            if (!isActive() || selected !== record) return;
            record.status = active.every(function (m) { return TA.agentResearch.isTerminal(m.run); }) ? 'complete' : 'running';
            saveRecord(record);
            // Keep expanded role reports open across refreshes.
            var open = feed.querySelectorAll ? Array.prototype.map.call(feed.querySelectorAll('details[open][data-role]'), function (d) {
              return d.getAttribute('data-role');
            }) : [];
            var openAgent = feed.querySelector ? feed.querySelector('[data-agent-drawer][data-agent-open]') : null;
            var openAgentRole = openAgent ? openAgent.getAttribute('data-agent-open') : '';
            var top = feed.scrollTop;
            feed.innerHTML = feedHtml(selected, busy);
            open.forEach(function (role) {
              var node = feed.querySelector('details[data-role="' + role + '"]');
              if (node) node.open = true;
            });
            if (openAgentRole) {
              var agentNode = feed.querySelector('[data-agent-role="' + openAgentRole + '"]');
              if (agentNode) agentNode.click();
            }
            feed.scrollTop = top;
            pollResearch();
          });
        }, 2500);
      }
      var draftTimer = null;
      function draftMessages() {
        if (!selected) return [];
        var messages = recordMessages(selected);
        var latest = latestDraftIndexes(messages);
        return messages.filter(function (message, index) {
          return message.kind === 'draft' && message.draft && message.draft.draftId &&
            latest[message.draft.draftId] && latest[message.draft.draftId].index === index;
        });
      }
      function readDraftParams(index) {
        var card = feed.querySelector('[data-sd-card-root="' + index + '"]');
        if (!card || typeof card.querySelectorAll !== 'function') return null;
        var params = {};
        Array.prototype.forEach.call(card.querySelectorAll('[data-sd-field]'), function (input) {
          var key = input.getAttribute('data-sd-field');
          if (!key) return;
          // An empty benchmark is an explicit "no index", so it must be sent to clear
          // a previous selection; other empty fields keep their current draft value.
          if (key === 'benchmark') params[key] = input.value;
          else if (input.value !== '') params[key] = input.value;
        });
        return params;
      }
      function draftAt(index) {
        var message = selected && recordMessages(selected)[index];
        return message && message.kind === 'draft' ? message : null;
      }
      function updateDraftCard(index, draft, job) {
        var message = draftAt(index);
        if (!message || !draft) return;
        message.draft = draft;
        message.text = draft.message || message.text;
        if (job && job.jobId) message.draft.job = job;
        saveRecord(selected);
        renderFeed();
        pollDrafts();
      }
      function pollDrafts() {
        clearTimeout(draftTimer);
        if (!selected) return;
        var record = selected;
        var pending = draftMessages().filter(function (m) {
          return m.draft.jobId && (!m.draft.job || !TA.strategyDraft.isTerminal(m.draft.job));
        });
        if (!pending.length) return;
        draftTimer = setTimeout(function () {
          Promise.all(pending.map(function (m) {
            return TA.services.call('backtest.job.get', { id: m.draft.jobId }).then(function (data) {
              if (data && data.job && data.job.jobId === m.draft.jobId) m.draft.job = data.job;
            }).catch(function () {});
          })).then(function () {
            if (!isActive() || selected !== record) return;
            saveRecord(record);
            renderFeed();
            pollDrafts();
          });
        }, 1800);
      }
      function saveDraft(index, button) {
        var message = draftAt(index), params = readDraftParams(index), record = selected;
        if (!message || !params) return;
        button.disabled = true;
        TA.services.call('strategy.draft.create', {
          draftId: message.draft.draftId, sessionId: selected.sessionId || null, params: params,
          source: message.draft.source && message.draft.source.kind === 'strategy' ? message.draft.source : undefined
        }).then(function (draft) {
          if (!isActive() || selected !== record) return;
          updateDraftCard(index, draft);
          TA.ui.toast({ title: '草案已保存', desc: '修改参数后需要重新确认，旧任务与旧结果不会被覆盖。', type: 'success' });
        }).catch(function (error) {
          button.disabled = false;
          var detail = error && error.detail && typeof error.detail === 'object' ? error.detail : {};
          showNotice({ title: '草案没有保存', text: typeof detail.message === 'string' && detail.message ? detail.message : '请确认本机服务正在运行。' });
        });
      }
      function confirmDraft(index, button) {
        var message = draftAt(index), params = readDraftParams(index);
        if (!message || !params) return;
        var p = message.draft.params || {}, code = params.code || p.code || '', start = params.start || p.start || '',
          end = params.end || p.end || '', fast = params.fast || p.fast || '', slow = params.slow || p.slow || '';
        var benchmark = (message.draft.benchmarkOptions || []).filter(function (item) {
          return item.id === params.benchmark;
        })[0];
        TA.ui.confirm({
          title: '确认并创建真实回测？',
          message: '标的 ' + TA.esc(code) + '，区间 ' + TA.esc(start) + ' ~ ' + TA.esc(end) + '，MA' + TA.esc(fast) + '/' + TA.esc(slow) +
            ' 交叉，指数基准 ' + TA.esc(benchmark ? benchmark.name : '不对比') +
            '。<br><br>确认后会在本机用腾讯财经前复权日线真实计算，并保存任务、报告与 Notebook。' +
            '取数失败或参数校验不通过会直接报错，不会回退演示数据。',
          okText: '确认并创建'
        }).then(function (ok) {
          if (!ok || !isActive()) return;
          button.disabled = true;
          TA.services.call('strategy.draft.confirm', {
            id: message.draft.draftId, version: message.draft.version, params: params, confirmed: true
          }).then(function (data) {
            if (!isActive()) return;
            updateDraftCard(index, data && data.draft, data && data.job);
            showNotice(null);
            if (data && data.reused) TA.ui.toast({ title: '已复用同一确认任务', desc: '相同草案版本重复确认不会创建第二个回测任务。', type: 'info' });
          }).catch(function (error) {
            button.disabled = false;
            var detail = error && error.detail && typeof error.detail === 'object' ? error.detail : {};
            showNotice({ title: '回测任务没有创建', text: typeof detail.message === 'string' && detail.message ? detail.message : '请检查本机服务后重试；当前没有创建任务。' });
          });
        });
      }
      function reopenDraft(index, button) {
        var message = draftAt(index);
        if (!message) return;
        button.disabled = true;
        TA.services.call('strategy.draft.create', {
          draftId: message.draft.draftId, sessionId: selected.sessionId || null,
          params: message.draft.params || {}, reopen: true
        }).then(function (draft) {
          if (!isActive()) return;
          updateDraftCard(index, draft);
        }).catch(function (error) {
          button.disabled = false;
          var detail = error && error.detail && typeof error.detail === 'object' ? error.detail : {};
          showNotice({ title: '暂时无法修改草案', text: typeof detail.message === 'string' && detail.message ? detail.message : '请稍后重试。' });
        });
      }
      function loadDraftRecord(draftId) {
        TA.services.call('strategy.draft.get', { id: draftId }).then(function (draft) {
          if (!isActive() || !draft || !draft.draftId) return;
          var existing = records().filter(function (item) { return item.draftId === draft.draftId; })[0];
          if (existing) {
            // Re-opening the same draft URL must not create a second local history entry.
            existing.messages = recordMessages(existing).map(function (message) {
              return message.kind === 'draft' && message.draft && message.draft.draftId === draft.draftId
                ? Object.assign({}, message, { draft: draft, text: draft.message }) : message;
            });
            existing.updatedAtISO = new Date().toISOString();
            saveRecord(existing);
            selected = existing; composerParams = { draft: draft.draftId };
            renderFeed(); renderHistory(); pollDrafts(); return;
          }
          var name = draft.source && draft.source.strategyName ? '「' + draft.source.strategyName + '」' : '';
          var record = { id: TA.uid('draft'), question: '策略草案' + name, intent: '策略验证', status: 'complete',
            createdAt: new Date().toLocaleString('zh-CN', { hour12: false }), createdAtISO: new Date().toISOString(),
            sessionId: draft.sessionId || undefined, draftId: draft.draftId, fromStrategyDraft: !draft.sessionId,
            executor: { type: 'agent', id: 'default-assistant', name: '投研智能助手' },
            messages: [
              { role: 'user', text: '把策略' + (name || '草案') + '送回测', capabilities: [], executorName: '投研智能助手' },
              { role: 'assistant', kind: 'draft', draft: draft, text: draft.message }
            ] };
          saveRecord(record);
          selected = record; composerParams = { draft: draft.draftId };
          renderFeed(); renderHistory(); pollDrafts();
        }).catch(function (error) {
          var detail = error && error.detail && typeof error.detail === 'object' ? error.detail : {};
          showNotice({ title: '无法打开策略草案', text: typeof detail.message === 'string' && detail.message ? detail.message : '请确认本机服务正在运行。' });
        });
      }
      function resolveAndResearch(question) {
        if (TA.agentResearch.validTicker(question)) { submitResearch(question); return; }
        busy = true; resizeInput();
        TA.services.call('agent.stock.resolve', { query: question }).then(function (data) {
          if (!isActive()) return;
          var list = data && Array.isArray(data.candidates) ? data.candidates.filter(function (c) {
            return c && /^\d{6}$/.test(c.code || '') && typeof c.name === 'string';
          }) : [];
          if (list.length === 1) { busy = false; submitResearch(list[0].code, list[0].name); return; }
          if (!list.length) {
            showNotice({ title: '没有识别到要研究的股票', text: '请输入 A 股公司全称或 6 位代码；美股/港股请直接输入代码（如 AAPL、0700.HK）。' });
            return;
          }
          addLocalTurn(question, { role: 'assistant', kind: 'choose', text: question.slice(0, 60), candidates: list.slice(0, 8) });
          input.value = ''; TA.agentContext.saveDraft(composerParams, '');
        }).catch(function (error) {
          var detail = error && error.detail && typeof error.detail === 'object' ? error.detail : {};
          showNotice({ title: '无法识别公司名称', text: typeof detail.message === 'string' && detail.message ? detail.message : '请直接输入 6 位股票代码。' });
        }).finally(function () { if (isActive()) { busy = false; resizeInput(); } });
      }
      function submitResearch(ticker, displayName) {
        var tradeDate = TA.agentResearch.today();
        if (!TA.agentResearch.validTicker(ticker)) {
          showNotice({ title: '股票代码格式不正确', text: 'A 股填 6 位代码（如 600519），美股/港股填代码（如 AAPL、0700.HK）。' });
          return;
        }
        var chosenModel = modelById(modelId, modelOptions);
        var label = displayName ? displayName + '（' + ticker + '）' : ticker;
        var aShare = /^\d{6}(?:\.(?:SS|SZ|SH))?$/i.test(String(ticker || ''));
        TA.ui.confirm({
          title: '开始完整投研专家团研究？',
          message: '将用「' + TA.esc(chosenModel ? chosenModel.label : modelId) + '」运行 TradingAgents 四团队流程，研究 ' + TA.esc(label) +
            '（截至 ' + TA.esc(tradeDate) + '）。本次最多 60 次模型调用，请求输出上限 4096 Token/次，30 分钟触发停止，模型 SDK 自动重试已关闭。' +
            '费用按模型和数据服务商规则计算，金额未知；可随时停止，但已经发出的请求仍可能计费。' +
            (aShare ? '' : '\n\n注意：本次是非 A 股标的。专家团对 A 股使用东方财富/腾讯数据；美股/港股仍走上游 Yahoo/FRED，当前环境若 Yahoo 限流或未配置 FRED API Key，会出现资料缺口。需要完整数据时请优先使用 6 位 A 股代码。'),
          okText: '确认并开始'
        }).then(function (ok) {
          if (!ok || !isActive()) return;
          busy = true; resizeInput();
          TA.services.call('research.run.create', { ticker: ticker, tradeDate: tradeDate, modelId: modelId, confirmed: true }).then(function (data) {
            if (!data || !data.run || typeof data.run.id !== 'string') throw new Error('Invalid run');
            var userMessage = { role: 'user', text: label + '（截至 ' + tradeDate + '）', capabilities: [], executorName: executor.name,
              modelName: chosenModel ? chosenModel.label : '' };
            if (!selected) {
              selected = { id: TA.uid('research'), question: '专家团研究 ' + label, intent: '公司研究', status: 'running',
                createdAt: new Date().toLocaleString('zh-CN', { hour12: false }), createdAtISO: new Date().toISOString(), messages: [] };
              history.replaceState(null, '', '#/agent?run=' + encodeURIComponent(selected.id));
            } else selected.messages = recordMessages(selected);
            selected.executor = executor; selected.modelId = modelId; selected.status = 'running';
            selected.updatedAtISO = new Date().toISOString();
            selected.messages.push(userMessage, { role: 'assistant', kind: 'research', run: data.run });
            saveRecord(selected); renderHistory();
            TA.agentContext.saveDraft(composerParams, '');
            composerParams = { run: selected.id };
            input.value = '';
            renderFeed(); pollResearch();
          }).catch(function (error) {
            var detail = error && error.detail && typeof error.detail === 'object' ? error.detail : {};
            var info = errorInfo(error);
            showNotice(typeof detail.message === 'string' && detail.message ? { title: info.title, text: detail.message } : info);
          }).finally(function () { if (isActive()) { busy = false; resizeInput(); } });
        });
      }
      function ensureRecord(question) {
        if (selected) { selected.messages = recordMessages(selected); return false; }
        selected = { id: TA.uid('research'), question: question, intent: intentOf(question), harnessId: 'pi', status: 'submitted',
          createdAt: new Date().toLocaleString('zh-CN', { hour12: false }), createdAtISO: new Date().toISOString(), report: null, messages: [] };
        history.replaceState(null, '', '#/agent?run=' + encodeURIComponent(selected.id));
        return true;
      }
      function addLocalTurn(question, reply) {
        ensureRecord(question);
        selected.messages.push({ role: 'user', text: question, capabilities: [], executorName: executor.name }, reply);
        selected.updatedAtISO = new Date().toISOString();
        if (!selected.status || selected.status === 'submitted') selected.status = 'complete';
        saveRecord(selected); renderHistory();
        composerParams = { run: selected.id };
        renderFeed();
      }
      var CONFIG_VERB = /(启用|开启|打开|停用|关闭|禁用|关掉)/;
      function configIntent(question) {
        if (/(导入|上传|安装).{0,12}(skill|技能)/i.test(question)) return 'import';
        if (question.length > 60 || !CONFIG_VERB.test(question)) return '';
        return /^\s*(请|帮我|麻烦|给我)?\s*(把)?\s*(启用|开启|打开|停用|关闭|禁用|关掉)/.test(question) ||
          /(启用|开启|打开|停用|关闭|禁用|关掉).{0,24}(skill|技能|工具|专家团|分析师|agent|方法)/i.test(question) ? 'toggle' : '';
      }
      function configReply(question, text, link, linkText) {
        addLocalTurn(question, { role: 'assistant', kind: 'config', text: text, link: link, linkText: linkText });
      }
      function handleConfig(question, intent) {
        input.value = ''; TA.agentContext.saveDraft(composerParams, ''); resizeInput();
        if (intent === 'import') {
          configReply(question, '导入 Skill 需要上传 .zip 包：在能力市场的 Skills 页点“导入 Skill”，系统会先检查文件、脚本和权限，你确认后才会启用。包内脚本不会被保存或执行。',
            '#/agent/market?tab=skills', '去能力市场导入 Skill 包');
          return;
        }
        var wanted = !/(停用|关闭|禁用|关掉)/.test(question);
        busy = true; resizeInput();
        TA.services.call('agent.capability.match', { text: question }).then(function (matches) {
          if (!isActive()) return;
          matches = (Array.isArray(matches) ? matches : []).filter(function (m) {
            return m && typeof m.id === 'string' && /^[a-z][a-z0-9-]{0,63}$/.test(m.id) && typeof m.name === 'string' &&
              ['skills', 'tools', 'teams', 'agents'].indexOf(m.kind) >= 0;
          });
          var target = matches.filter(function (m) { return m.toggleable; })[0] || matches[0];
          if (!target) {
            configReply(question, '没有找到你说的能力。可以在能力市场查看全部 Skill、工具和专家团，或换成目录里的名称再试，例如“启用财报业绩解读”。',
              '#/agent/market?tab=skills', '查看全部能力');
            return;
          }
          var link = '#/agent/market/' + target.kind + '/' + target.id;
          if (!target.toggleable) {
            configReply(question, target.status === 'pending_review' ? '「' + target.name + '」已导入但尚未审核，请先在详情页查看检查结果并确认启用。'
              : '「' + target.name + '」不能单独启用或停用：' + (target.statusReason || '它是流程必需部分或尚未接入。'), link, '查看「' + target.name + '」');
            return;
          }
          if (target.enabled === wanted) {
            configReply(question, '「' + target.name + '」已经是' + (wanted ? '启用' : '停用') + '状态，无需修改。', link, '查看详情');
            return;
          }
          busy = false;
          return TA.ui.confirm({
            title: (wanted ? '启用' : '停用') + '「' + target.name + '」？',
            message: TA.esc(target.summary || '') + '<br><br>权限：' + TA.esc((Array.isArray(target.permissions) ? target.permissions : []).join('；')) +
              '<br>只修改本机能力开关，不调用模型。', okText: wanted ? '确认启用' : '确认停用', danger: !wanted
          }).then(function (ok) {
            if (!isActive()) return;
            if (!ok) { configReply(question, '已取消，「' + target.name + '」的设置没有改变。'); return; }
            return TA.services.call('market.entry.setEnabled', { kind: target.kind, id: target.id, enabled: wanted }).then(function () {
              configReply(question, '已' + (wanted ? '启用' : '停用') + '「' + target.name + '」。' + (target.kind === 'skills'
                ? (wanted ? '可在输入框的添加菜单中按单条问题选用。' : '新问题不会再使用它。') : '新任务会按新设置执行。'), link, '查看详情');
              loadSkills();
            });
          });
        }).catch(function (error) {
          var detail = error && error.detail && typeof error.detail === 'object' ? error.detail : {};
          configReply(question, '设置没有完成：' + (typeof detail.message === 'string' && detail.message ? detail.message : '请确认本机服务正在运行后重试。'),
            '#/agent/market?tab=skills', '打开能力市场');
        }).finally(function () { if (isActive()) { busy = false; resizeInput(); } });
      }
      function newClientId() {
        var bytes = new Uint8Array(12), i;
        if (global.crypto && global.crypto.getRandomValues) global.crypto.getRandomValues(bytes);
        else for (i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
        return 'msg-' + Array.prototype.map.call(bytes, function (b) { return ('0' + b.toString(16)).slice(-2); }).join('');
      }
      function submit() {
        var question = input.value.trim();
        if (busy || !question) { input.focus(); return; }
        var team = TA.agentResearch.isTeam(executor);
        var intent = !team ? configIntent(question) : '';
        if (intent) { showNotice(null); handleConfig(question, intent); return; }
        if (!team && (executor.type !== 'agent' || executor.id !== 'default-assistant')) {
          showNotice(errorInfo({ code: 'MODE_NOT_CONNECTED' })); return;
        }
        if (!modelId) {
          showNotice(modelLoadError || errorInfo({ code: 'NO_PROVIDER' }));
          modelMenu.innerHTML = modelMenuHtml(modelId, effort, modelOptions); modelMenu.hidden = false;
          modelButton.setAttribute('aria-expanded', 'true'); return;
        }
        if (team) { showNotice(null); resolveAndResearch(question); return; }
        showNotice(null);
        var chosenModel = modelById(modelId, modelOptions);
        var skills = chosenSkills();
        var userMessage = { role: 'user', text: question, capabilities: [], harnessId: 'pi',
          executorName: executor.name, modelName: chosenModel ? chosenModel.label : '', clientMessageId: newClientId(),
          skillIds: skills.map(function (skill) { return skill.id; }), contextRunId: followRun ? followRun.id : undefined,
          contextBacktestId: followBacktest ? followBacktest.id : undefined,
          skillNames: skills.map(function (skill) { return skill.name; })
            .concat(followRun ? ['追问报告 · ' + followRun.label] : [])
            .concat(followBacktest ? ['追问回测 · ' + followBacktest.label] : []) };
        ensureRecord(question);
        selected.messages.push(userMessage);
        TA.agentContext.saveDraft(composerParams, '');
        composerParams = { run: selected.id };
        TA.agentContext.saveDraft(composerParams, '');
        input.value = '';
        skillModes = {};
        sendQuestion(userMessage);
      }
      function sendQuestion(userMessage) {
        var record = selected;
        record.modelId = modelId;
        record.executor = executor;
        record.reasoningEffort = effort;
        record.harnessId = 'pi';
        record.status = 'submitted';
        record.updatedAtISO = new Date().toISOString();
        saveRecord(record);
        renderHistory();
        busy = true;
        responseStatus = '正在准备回答…';
        renderComposer(); resizeInput(); renderFeed(); closeMenus();
        // 后端接入点：服务端校验模型与能力 ID；API 密钥只保存在服务端。同一 clientMessageId 不会重复执行。
        var payload = {
          message: userMessage.text, localRunId: record.id, sessionId: record.sessionId || null, clientMessageId: userMessage.clientMessageId,
          modelId: modelId, reasoningEffort: EFFORT_LEVEL[effort], capabilities: [],
          executorType: 'agent', executorId: 'default-assistant', skillIds: userMessage.skillIds || [],
          harnessId: 'pi', mode: 'general'
        };
        if (userMessage.contextRunId) payload.contextRunId = userMessage.contextRunId;
        if (userMessage.contextBacktestId) payload.contextBacktestId = userMessage.contextBacktestId;
        // A draft created by 我的策略 is not attached to a conversation yet; send its id
        // once so the service can attach this session. Chat-created drafts are found by
        // the service from the parsed parameters instead of hijacking every message.
        if (record.draftId && record.fromStrategyDraft) payload.draftId = record.draftId;
        var partial = null, framePending = false, finished = false;
        function onDelta(text) {
          if (finished || typeof text !== 'string' || !text) return;
          if (!partial) {
            partial = { role: 'assistant', kind: 'stream', text: '' };
            record.messages.push(partial);
            if (isActive() && selected && selected.id === record.id) renderFeed();
          }
          partial.text += text;
          if (framePending) return;
          framePending = true;
          requestAnimationFrame(function () {
            framePending = false;
            if (finished || !isActive() || !selected || selected.id !== record.id) return;
            var body = feed.querySelector('.ag-stream-body');
            var follow = !feed.clientHeight || feed.scrollHeight - feed.scrollTop - feed.clientHeight < 100;
            if (body) body.innerHTML = TA.markdown.render(partial.text);
            if (follow) feed.scrollTop = feed.scrollHeight;
          });
        }
        function finishPartial(keep) {
          finished = true;
          if (!partial) return;
          if (keep) partial.kind = 'partial';
          else record.messages = record.messages.filter(function (item) { return item !== partial; });
        }
        TA.services.call('agent.message.send', payload, { onDelta: onDelta, onStatus: function (status) {
          if (finished || !isActive() || !selected || selected.id !== record.id || !status || typeof status.label !== 'string') return;
          responseStatus = status.label;
          var node = feed.querySelector('#agResponseStatus');
          if (node) node.textContent = responseStatus;
        } }).then(function (result) {
          if (result && result.sessionId) record.sessionId = result.sessionId;
          if (record.fromStrategyDraft) record.fromStrategyDraft = false;
          if (result && result.strategyDraft && result.strategyDraft.draftId) {
            finishPartial(false);
            record.status = 'complete';
            record.draftId = result.strategyDraft.draftId;
            record.messages.push({ role: 'assistant', kind: 'draft',
              draft: result.strategyDraft, text: result.strategyDraft.message });
          } else if (result && typeof result.clarification === 'string' && result.clarification.trim()) {
            finishPartial(false);
            record.status = 'clarification'; record.clarification = result.clarification;
            record.messages.push({ role: 'assistant', kind: 'clarification', text: result.clarification });
          } else if (result && result.status !== 'failed' && hasAnswer(result.report)) {
            finishPartial(false);
            record.status = 'complete'; record.report = result.report;
            record.messages.push({ role: 'assistant', kind: 'report', report: result.report,
              skillsUsed: result.skillsUsed, toolsUsed: result.toolsUsed, contextRestored: result.contextRestored === true,
              replayed: result.replayed === true, contextRunId: result.contextRunId });
          } else {
            var invalid = new Error('Invalid answer');
            invalid.code = 'AGENT_BAD_RESPONSE';
            throw invalid;
          }
          delete record.errorCode;
          saveRecord(record);
        }).catch(function (error) {
          finishPartial(true);
          var info = errorInfo(error);
          record.status = 'failed'; record.errorCode = info.code;
          record.messages.push({ role: 'assistant', kind: 'error', errorCode: info.code, question: userMessage.text,
            clientMessageId: userMessage.clientMessageId });
          // 发出的问题留在对话记录中；失败时由「重新编辑问题」手动带回，不再自动回填输入框。
          saveRecord(record);
        }).finally(function () {
          if (!isActive()) return;
          busy = false; resizeInput();
          if (selected && selected.id === record.id) { renderFeed(); renderHistory(); pollDrafts(); }
        });
      }
      function loadSkills() {
        var request = ++skillRequest;
        if (executor.type !== 'agent' || executor.id !== 'default-assistant') { activeSkills = []; renderComposer(); return; }
        TA.services.call('market.catalog.list', { kind: 'skills', status: 'available' }).then(function (result) {
          if (!isActive() || request !== skillRequest || !result || !Array.isArray(result.items)) return;
          activeSkills = result.items.filter(function (item) {
            return item && item.executor && item.enabled === true && item.status === 'available' &&
              typeof item.id === 'string' && /^[a-z][a-z0-9-]{0,63}$/.test(item.id) && typeof item.name === 'string';
          }).map(function (item) {
            return { id: item.id, name: item.name.slice(0, 40), kind: item.executor === 'method' ? 'method' : 'data',
              triggers: Array.isArray(item.triggers) ? item.triggers.filter(function (t) { return typeof t === 'string'; }).slice(0, 40) : [] };
          });
          picker.invalidate('skills'); renderComposer();
        }).catch(function () {});
      }
      function loadServerRecord(sessionId) {
        TA.services.call('agent.session.get', { id: sessionId }).then(function (session) {
          if (!isActive() || !session || !Array.isArray(session.messages)) return;
          var drafts = {};
          (Array.isArray(session.strategyDrafts) ? session.strategyDrafts : []).forEach(function (draft) {
            if (draft && /^sd_[0-9a-f]{12}$/.test(draft.draftId || '')) drafts[draft.draftId] = draft;
          });
          var record = { id: 'srv-' + sessionId, sessionId: sessionId, question: session.title || '服务端对话', intent: '服务端记录',
            status: 'complete', createdAt: new Date(session.createdAt || Date.now()).toLocaleString('zh-CN', { hour12: false }),
            createdAtISO: session.createdAt, updatedAtISO: session.updatedAt,
            executor: { type: 'agent', id: 'default-assistant', name: '投研智能助手' }, messages: [] };
          session.messages.forEach(function (m) {
            if (!m || typeof m.text !== 'string') return;
            if (m.role === 'user') record.messages.push({ role: 'user', text: m.text, capabilities: [], executorName: '投研智能助手' });
            else if (m.role === 'assistant' && drafts[m.draftId]) {
              record.messages.push({ role: 'assistant', kind: 'draft', draft: drafts[m.draftId], text: m.text });
            } else if (m.role === 'assistant') record.messages.push({ role: 'assistant', kind: 'report',
              report: { detail: m.text, sources: Array.isArray(m.sources) ? m.sources : [] }, skillsUsed: m.skillsUsed, toolsUsed: m.toolsUsed });
          });
          if (!record.messages.length) return;
          saveRecord(record);
          selected = record; composerParams = { run: record.id };
          renderFeed(); renderHistory(); pollDrafts();
        }).catch(function () { showNotice({ title: '无法读取服务端对话', text: '该记录可能已被删除，请从历史列表重新选择。' }); });
      }
      add.addEventListener('click', function (event) {
        event.stopPropagation(); var opening = toolsMenu.hidden; closeMenus();
        if (opening) picker.open();
      });
      modeButton.addEventListener('click', function (event) {
        event.stopPropagation(); var opening = toolsMenu.hidden; closeMenus();
        if (opening) { picker.open('teams'); modeButton.setAttribute('aria-expanded', 'true'); }
      });
      modelButton.addEventListener('click', function (event) {
        event.stopPropagation(); var opening = modelMenu.hidden; closeMenus();
        if (opening) { modelMenu.innerHTML = modelMenuHtml(modelId, effort, modelOptions); modelMenu.hidden = false; modelButton.setAttribute('aria-expanded', 'true'); }
      });
      effortButton.addEventListener('click', function (event) {
        event.stopPropagation(); var opening = effortMenu.hidden; closeMenus();
        if (opening) {
          effortMenu.innerHTML = effortMenuHtml(effort);
          effortMenu.hidden = false;
          effortButton.setAttribute('aria-expanded', 'true');
        }
      });
      stage.addEventListener('click', function (event) {
        if (!event.target.closest('.ag-menu-anchor')) closeMenus();
      });
      stage.addEventListener('keydown', function (event) {
        if (event.key === 'Escape') {
          var returnFocus = !modelMenu.hidden ? modelButton : !effortMenu.hidden ? effortButton : !toolsMenu.hidden ? add : null;
          closeMenus(); if (returnFocus) returnFocus.focus();
          if (isNarrow() && stage.classList.contains('ag-history-open')) setHistoryOpen(false);
        }
      });
      TA.on(stage, 'click', '[data-cancel-run]', function (event, button) {
        button.disabled = true;
        TA.services.call('research.run.cancel', { id: button.getAttribute('data-cancel-run') }).then(function () {
          pollResearch();
        }).catch(function () { button.disabled = false; });
      });
      TA.on(stage, 'click', '[data-agent-role]', function (event, button) {
        var card = button.closest ? button.closest('[data-run-card]') : null;
        if (!card) return;
        var drawer = card.querySelector('[data-agent-drawer]');
        if (!drawer) return;
        var html = TA.agentResearch.agentPanelHtml(card.getAttribute('data-run-card'), button.getAttribute('data-agent-role'));
        if (!html) return;
        event.preventDefault();
        var empty = card.querySelector('[data-agent-empty]');
        if (empty) empty.hidden = true;
        drawer.innerHTML = html;
        drawer.hidden = false;
        drawer.setAttribute('data-agent-open', button.getAttribute('data-agent-role'));
        Array.prototype.forEach.call(card.querySelectorAll('[data-agent-role]'), function (node) {
          node.setAttribute('aria-expanded', node === button ? 'true' : 'false');
        });
      });
      TA.on(stage, 'click', '[data-agent-close]', function (event, button) {
        event.preventDefault();
        var drawer = button.closest ? button.closest('[data-agent-drawer]') : null;
        if (drawer) {
          drawer.hidden = true;
          drawer.removeAttribute('data-agent-open');
          var card = drawer.closest ? drawer.closest('[data-run-card]') : null;
          if (card) {
            var empty = card.querySelector('[data-agent-empty]');
            if (empty) empty.hidden = false;
            Array.prototype.forEach.call(card.querySelectorAll('[data-agent-role]'), function (node) {
              node.setAttribute('aria-expanded', 'false');
            });
          }
        }
      });
      TA.on(stage, 'click', '[data-clear-followup]', function () { followRun = null; followBacktest = null; renderComposer(); });
      TA.on(stage, 'click', '[data-followup-run]', function (event, button) {
        var id = button.getAttribute('data-followup-run');
        if (busy || !/^run-[0-9a-f]{16}$/.test(id || '')) return;
        followRun = { id: id, label: (button.getAttribute('data-followup-label') || '研究报告').slice(0, 30) };
        executor = { type: 'agent', id: 'default-assistant', name: '投研智能助手' };
        loadSkills(); renderComposer(); input.focus();
        showNotice({ title: '已切换为基于报告追问', text: '下一条问题会引用该专家团报告回答，不会重新运行研究；可在输入框的添加菜单中取消引用。' });
      });
      TA.on(stage, 'click', '[data-sd-save]', function (event, button) {
        saveDraft(Number(button.getAttribute('data-sd-save')), button);
      });
      TA.on(stage, 'click', '[data-sd-confirm]', function (event, button) {
        confirmDraft(Number(button.getAttribute('data-sd-confirm')), button);
      });
      TA.on(stage, 'click', '[data-wb-open]', function (event, button) {
        event.preventDefault();
        if (TA.backtestWorkbench && typeof TA.backtestWorkbench.openPanel === 'function') {
          TA.backtestWorkbench.openPanel(button.getAttribute('data-wb-open'));
        }
      });
      TA.on(stage, 'click', '[data-sd-edit]', function (event, button) {
        reopenDraft(Number(button.getAttribute('data-sd-edit')), button);
      });
      TA.on(stage, 'click', '[data-followup-backtest]', function (event, button) {
        var id = button.getAttribute('data-followup-backtest');
        if (busy || !/^bt_[0-9a-f]{12}$/.test(id || '')) return;
        if (followBacktest && followBacktest.id === id) {
          followBacktest = null; showNotice(null); renderComposer(); return;
        }
        followBacktest = { id: id, label: (button.getAttribute('data-followup-label') || id).slice(0, 30) };
        followRun = null;
        executor = { type: 'agent', id: 'default-assistant', name: '投研智能助手' };
        loadSkills(); renderComposer(); input.focus();
        showNotice({ title: '已引用这次真实回测', text: '下一条问题只解释该任务的参数、指标、交易与日志，不会重跑回测，也不会改写程序计算的数值；再点一次按钮可取消。' });
      });
      TA.on(stage, 'click', '[data-pick-ticker]', function (event, button) {
        var code = button.getAttribute('data-pick-ticker');
        if (busy || !/^\d{6}$/.test(code || '')) return;
        var name = (button.querySelector('b') || {}).textContent || '';
        if (!TA.agentResearch.isTeam(executor)) executor = { type: 'team', id: 'full-research', name: '完整投研专家团' };
        renderComposer();
        submitResearch(code, name);
      });
      TA.on(stage, 'click', '[data-retry-same]', function (event, button) {
        if (busy || !selected) return;
        var index = Number(button.getAttribute('data-retry-same'));
        var messages = recordMessages(selected), failure = messages[index];
        if (!failure || failure.kind !== 'error' || typeof failure.clientMessageId !== 'string') return;
        var original = messages.filter(function (m) { return m.role === 'user' && m.clientMessageId === failure.clientMessageId; })[0];
        if (!original) return;
        if (!modelId) { showNotice(errorInfo({ code: 'NO_PROVIDER' })); return; }
        selected.messages = messages.filter(function (m, i) { return i !== index; });
        sendQuestion(original);
      });
      TA.on(stage, 'click', '[data-model]', function (event, button) {
        var chosen = modelById(button.getAttribute('data-model'), modelOptions);
        if (!chosen) { showNotice(errorInfo({ code: 'INVALID_MODEL' })); return; }
        modelId = chosen.id; TA.store.set('agentDemoModel', modelId);
        modelLoadError = null;
        root.querySelector('#agModelName').textContent = chosen.name;
        showNotice(null);
        closeMenus();
      });
      TA.on(stage, 'click', '[data-edit-failed]', function (event, button) {
        if (busy || !selected) return;
        var index = Number(button.getAttribute('data-edit-failed'));
        var message = isFinite(index) && Math.floor(index) === index && index >= 0 && recordMessages(selected)[index];
        if (!message || message.kind !== 'error' || typeof message.question !== 'string') return;
        input.value = message.question; TA.agentContext.saveDraft(composerParams, input.value); resizeInput(); input.focus();
      });
      TA.on(stage, 'click', '[data-effort]', function (event, button) {
        var next = button.getAttribute('data-effort');
        if (!Object.prototype.hasOwnProperty.call(EFFORT_LEVEL, next)) return;
        effort = next; TA.store.set('agentDemoEffort', effort);
        closeMenus(); renderComposer(); input.focus();
      });
      TA.on(stage, 'click', '[data-chip-skill]', function (event, button) {
        var id = button.getAttribute('data-chip-skill');
        if (!id) return;
        event.preventDefault(); skillModes[id] = 'off'; renderComposer(); input.focus();
      });
      TA.on(stage, 'click', '[data-chip-context]', function (event, button) {
        var kind = button.getAttribute('data-chip-context');
        event.preventDefault();
        if (kind === 'run') followRun = null;
        if (kind === 'backtest') followBacktest = null;
        renderComposer(); input.focus();
      });
      TA.on(stage, 'click', '[data-example]', function (event, button) {
        if (busy) return;
        var question = button.getAttribute('data-example');
        var draft = input.value, record = selected;
        var confirm = draft.trim() && draft !== question ? TA.ui.confirm({ title: '替换当前草稿？',
          message: '输入框中已有未发送的内容。选择这个问题会替换草稿。', okText: '使用推荐问题' }) : Promise.resolve(true);
        confirm.then(function (ok) {
          if (!ok || !isActive() || busy || selected !== record || input.value !== draft) return;
          input.value = question; TA.agentContext.saveDraft(composerParams, input.value); resizeInput(); input.focus();
        });
      });
      TA.on(stage, 'click', '[data-suggestions-next]', function () { suggestionBatch += 1; updateSuggestions(true); });
      historySearch.addEventListener('input', renderHistory);
      historyToggle.addEventListener('click', function () {
        setHistoryOpen(isNarrow() ? !stage.classList.contains('ag-history-open') : stage.classList.contains('ag-history-collapsed'));
      });
      railCollapse.addEventListener('click', function () { setHistoryOpen(false); });
      historyScrim.addEventListener('click', function () { setHistoryOpen(false); });
      function newConversation() {
        TA.agentContext.saveDraft({}, '');
        TA.store.set('agentMarketSelection', null);
        TA.router.go('/agent');
      }
      root.querySelector('#agNew').addEventListener('click', newConversation);
      root.querySelector('#agHeaderNew').addEventListener('click', newConversation);
      send.addEventListener('click', submit);
      input.addEventListener('input', function () {
        TA.agentContext.saveDraft(composerParams, input.value); resizeInput();
        if (activeSkills.some(function (skill) { return skill.kind === 'method'; })) renderComposer();
      });
      input.addEventListener('keydown', function (event) {
        if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) { event.preventDefault(); submit(); }
      });
      // 模型列表只由配置服务提供；未接入时不展示任何虚构的模型选项。
      TA.services.call('agent.models.list').then(function (result) {
        var list = Array.isArray(result) ? result : result && result.models;
        if (!isActive()) return;
        if (!Array.isArray(list)) {
          var invalid = new Error('Invalid model list'); invalid.code = 'AGENT_BAD_RESPONSE'; throw invalid;
        }
        modelLoadError = null;
        list = list.filter(function (item) { return item && typeof item.id === 'string' && typeof item.name === 'string'; });
        modelOptions = list.filter(function (item) { return item.available !== false && item.configured !== false; }).map(function (item) {
          return { id: item.id, name: item.name,
            detail: item.detail || (item.providerName ? item.providerName + (item.hasKey === false ? ' · 未填密钥' : ({
              ok: ' · 连接正常', failed: ' · 上次测试失败', missing: ' · 模型不在服务列表中' }[item.status] || ' · 连接待测试')) : '服务端已配置'),
            label: item.providerName ? item.providerName + ' · ' + item.name : item.name };
        });
        var activeModel = modelById(initialModel, modelOptions);
        modelId = activeModel ? activeModel.id : '';
        if (activeModel) showNotice(null);
        else if (initialModel && modelOptions.length) {
          modelLoadError = errorInfo({ code: 'INVALID_MODEL' });
          showNotice(modelLoadError);
        }
        root.querySelector('#agModelName').textContent = activeModel ? activeModel.name : '未配置模型';
        if (!modelMenu.hidden) modelMenu.innerHTML = modelMenuHtml(modelId, effort, modelOptions);
        resizeInput();
      }).catch(function (error) {
        if (!isActive()) return;
        modelLoadError = errorInfo(error);
        showNotice(modelLoadError);
      });
      if (TA.store.get('agentHistoryCollapsed', false)) stage.classList.add('ag-history-collapsed');
      syncHistoryControl();
      if (clearHistoryMedia) clearHistoryMedia();
      historyMedia.addEventListener('change', syncHistoryControl);
      clearHistoryMedia = function () { historyMedia.removeEventListener('change', syncHistoryControl); };
      // 已启用且凭证有效的数据 Skill 默认用于新问题；目录读取失败时不显示，也不阻断基础问答。
      loadSkills();
      TA.services.call('agent.session.list').then(function (list) {
        if (!isActive()) return;
        serverSessions = Array.isArray(list) ? list : [];
        renderHistory();
        updateSuggestions();
      }).catch(function () {});
      if (!selected && typeof params.run === 'string' && /^srv-[\w-]{1,64}$/.test(params.run)) loadServerRecord(params.run.slice(4));
      if (!selected && typeof params.draft === 'string' && /^sd_[0-9a-f]{12}$/.test(params.draft)) loadDraftRecord(params.draft);
      renderComposer(); resizeInput(); hydrateOverviews(); pollResearch(); pollDrafts();
      updateSuggestions(); refreshSuggestionMarket();
    } };
  };

  function presetOf(type) {
    return PROVIDER_PRESETS.filter(function (item) { return item.id === type; })[0] || PROVIDER_PRESETS[PROVIDER_PRESETS.length - 1];
  }
  function testTagHtml(test) {
    if (!test || typeof test !== 'object') return '<span class="tag gray">连接待测试</span>';
    var when = test.at ? new Date(test.at).toLocaleString('zh-CN', { hour12: false }) : '';
    return '<span class="tag ' + (test.ok ? 'green' : 'red') + '" title="' + TA.esc((typeof test.message === 'string' ? test.message : '') + (when ? ' · ' + when : '')) + '">' +
      (test.ok ? (test.mode === 'chat' ? '对话测试通过' : '连接正常') : '测试失败') + '</span>' +
      (typeof test.message === 'string' ? '<small class="ag-test-result ' + (test.ok ? 'ok' : 'bad') + '">' + TA.esc(test.message) +
        (typeof test.latencyMs === 'number' ? ' · ' + Math.round(test.latencyMs) + ' ms' : '') + (when ? ' · ' + TA.esc(when) : '') + '</small>' : '');
  }
  function providerListHtml(list) {
    if (!list.length) return '<div class="ag-provider-empty">' + TA.icon('cpu') + '<div><b>还没有配置模型</b>' +
      '</div></div>';
    return list.map(function (item) {
      return '<div class="ag-provider-item"><span class="ag-provider-mark">' + TA.icon(item.type === 'custom' ? 'server' : 'cpu', 'sm') + '</span>' +
        '<div class="ag-provider-item-main"><div class="ag-provider-item-title"><b>' + TA.esc(item.name) + '</b>' +
        (item.hasKey ? '<span class="tag green">密钥已保存 ' + TA.esc(item.keyHint) + '</span>' : '<span class="tag warn">未填密钥</span>') +
        testTagHtml(item.lastTest) + '</div>' +
        '<small>' + TA.esc(item.baseUrl) + '</small><div class="ag-model-chips">' + item.models.map(function (model) {
          return '<span>' + TA.esc(model) + '</span>';
        }).join('') + '</div></div><div class="ag-provider-item-actions">' +
        '<button type="button" data-test-provider="' + TA.esc(item.id) + '" title="读取模型列表，通常不产生费用">' + TA.icon('activity', 'sm') + '测试连接</button>' +
        '<button type="button" data-chat-test-provider="' + TA.esc(item.id) + '" title="发送一次 1 Token 的请求，会产生极少用量">' + TA.icon('message', 'sm') + '对话测试</button>' +
        '<button type="button" data-edit-provider="' + TA.esc(item.id) + '">' + TA.icon('edit', 'sm') + '编辑</button>' +
        '<button type="button" class="danger" data-delete-provider="' + TA.esc(item.id) + '">' + TA.icon('trash', 'sm') + '删除</button></div></div>';
    }).join('');
  }
  function providerFormHtml(editing) {
    var preset = presetOf(editing ? editing.type : PROVIDER_PRESETS[0].id);
    return '<div class="ag-config-section-title"><b>' + (editing ? '编辑：' + TA.esc(editing.name) : '添加模型 API') + '</b></div>' +
      '<div class="ag-provider-list ag-provider-grid" role="radiogroup" aria-label="模型提供方">' + PROVIDER_PRESETS.map(function (item) {
        var active = item.id === preset.id;
        return '<button type="button" class="ag-provider' + (active ? ' selected' : '') + '" role="radio" aria-checked="' + active + '" data-provider="' + item.id + '">' +
          '<span class="ag-provider-mark">' + TA.icon(item.id === 'custom' ? 'server' : 'cpu', 'sm') + '</span><span class="ag-provider-copy"><b>' + item.name +
          '</b><small>' + (item.baseUrl ? '' : '本地 / 自部署') + '</small></span><span class="ag-provider-check">' + TA.icon('check', 'sm') + '</span></button>';
      }).join('') + '</div>' +
      '<label>显示名称<input id="agCfgName" type="text" maxlength="40" value="' + TA.esc(editing ? editing.name : preset.name) + '" autocomplete="off"></label>' +
      '<label>API 地址<input id="agCfgBaseUrl" type="url" maxlength="200" value="' + TA.esc(editing ? editing.baseUrl : preset.baseUrl) +
        '" placeholder="例如 http://127.0.0.1:8000/v1" autocomplete="off"></label>' +
      '<label>模型名称<textarea id="agCfgModels" rows="3" placeholder="每行一个，例如 ' + TA.esc(preset.example) + '">' +
        TA.esc(editing ? editing.models.join('\n') : '') + '</textarea></label>' +
      '<label>API 密钥<input id="agCfgKey" type="password" maxlength="500" autocomplete="new-password" spellcheck="false" placeholder="' +
        (editing && editing.hasKey ? '已保存（' + TA.esc(editing.keyHint) + '），留空则保持不变' : 'API Key') + '">' +
        '</label>' +
      (editing && editing.hasKey ? '<label class="ag-config-check"><input type="checkbox" id="agCfgClearKey">清除已保存的密钥</label>' : '') +
      '<p class="ag-config-error" id="agCfgError" role="alert" hidden></p>' +
      '<div class="ag-config-actions"><button type="button" class="ag-config-save" id="agCfgSave">' + (editing ? '保存修改' : '保存') + '</button>' +
      (editing ? '<button type="button" class="ag-config-cancel" id="agCfgCancel">取消编辑</button>' : '') + '</div>' +
      '';
  }

  P.agentConfig = function (params) {
    if (params && params.section === 'plugins') {
      return { html: '', mount: function () { TA.router.go('/agent/market?tab=tools', true); } };
    }
    var html = crumbs('AI 配置') +
      '<div class="ag-config-page"><div class="ag-config-title"><div><h1>AI 配置</h1></div>' +
      '<div class="ag-config-title-actions"><a href="#' + TA.esc(TA.agentContext.returnPath()) + '" class="ag-config-back">' + TA.icon('arrowLeft', 'sm') + '返回对话</a></div></div>' +
      '<div class="ag-config-layout"><section class="ag-config-main" aria-label="模型 API 设置">' +
      '<div class="ag-config-section"><div class="ag-config-section-title"><b>已配置的模型</b><span id="agProviderCount"></span></div>' +
      '<div class="ag-provider-saved" id="agProviderList"></div></div>' +
      '<div class="ag-config-section ag-config-fields" id="agProviderForm"></div></section>' +
      '</div></div>';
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
            TA.esc(error.message) + '。请通过 python main.py（或 python -m backend.server）启动后再打开本页。</p></div></div>';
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
      function runTest(id, mode) {
        var item = providers.filter(function (p) { return p.id === id; })[0];
        if (!item) return;
        var go = mode === 'chat' ? TA.ui.confirm({
          title: '对「' + item.name + '」发送一次测试请求？',
          message: '将用模型「' + TA.esc(item.models[0] || '') + '」发送一条只要求回复 1 个 Token 的消息，用来确认模型名称和权限可用；会产生极少的服务商用量。',
          okText: '发送测试'
        }) : Promise.resolve(true);
        go.then(function (ok) {
          if (!ok || !root.isConnected) return;
          page.querySelectorAll('[data-test-provider],[data-chat-test-provider]').forEach(function (b) { b.disabled = true; });
          TA.ui.toast({ title: '正在测试「' + item.name + '」…', type: 'info' });
          TA.services.call('agent.provider.test', { id: id, mode: mode, model: item.models[0], confirmed: mode === 'chat' }).then(function (test) {
            if (!root.isConnected) return;
            TA.ui.toast({ title: test && test.ok ? '测试通过' : '测试未通过', desc: test && test.message, type: test && test.ok ? 'success' : 'error' });
            renderList();
          }).catch(function (error) {
            var detail = error && error.detail && typeof error.detail === 'object' ? error.detail : {};
            TA.ui.toast({ title: '测试未完成', desc: typeof detail.message === 'string' ? detail.message : '请确认本机服务正在运行', type: 'error' });
            renderList();
          });
        });
      }
      TA.on(page, 'click', '[data-test-provider]', function (event, button) { runTest(button.getAttribute('data-test-provider'), 'models'); });
      TA.on(page, 'click', '[data-chat-test-provider]', function (event, button) { runTest(button.getAttribute('data-chat-test-provider'), 'chat'); });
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
    } };
  };

})(window);
