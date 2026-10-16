/* ==========================================================
   services.js — 前端业务服务网关 / 后端与 AI 接口预留

   页面当前默认使用 local 适配器（TA.mock + TA.store）。接入后端时：
     1. TA.services.configure({ mode: 'http', apiBase: '/api', aiBase: '/ai' })
     2. 用 TA.services.register(name, adapter) 替换单项能力；或直接使用 http()
     3. 页面只调用 TA.services.call(name, payload)，无需关心数据来源

   所有服务均返回 Promise，便于未来接入请求、鉴权、取消、重试与任务轮询。
   ========================================================== */
(function (global) {
  'use strict';
  var TA = global.TA;

  var config = {
    mode: 'local',
    apiBase: '',
    aiBase: '',
    timeout: 15000,
    getToken: null
  };
  var adapters = {};
  var listeners = [];

  function serviceError(code, message, detail) {
    var err = new Error(message);
    err.code = code;
    err.detail = detail || null;
    return err;
  }

  function emit(event) {
    listeners.forEach(function (fn) {
      try { fn(event); } catch (e) { /* 观测器不能中断业务 */ }
    });
  }

  function localAdapters() {
    return {
      'market.snapshot': function (p) {
        var market = (p && p.market) || 'A';
        return {
          market: market,
          indices: TA.mock.indices(market),
          summary: TA.mock.marketSummary(market),
          sectors: TA.mock.sectors(),
          source: { kind: 'demo', delaySeconds: 3, updatedAt: new Date().toISOString() }
        };
      },
      'market.search': function (p) { return TA.mock.search((p && p.keyword) || ''); },
      'watchlists.list': function () { return TA.store.watchlists(); },
      'strategies.list': function () { return TA.store.strategies(); },
      'strategies.save': function (p) {
        if (!p || !p.strategy) throw serviceError('INVALID_INPUT', '缺少 strategy');
        return TA.store.update('strategies', function (list) {
          var found = false;
          list = (list || []).map(function (s) {
            if (s.id !== p.strategy.id) return s;
            found = true;
            return p.strategy;
          });
          if (!found) list.push(p.strategy);
          return list;
        });
      },
      'backtests.list': function () { return TA.store.backtests(); },
      'backtests.get': function (p) {
        var list = TA.store.backtests();
        return list.filter(function (b) { return b.id === p.id; })[0] || TA.mock.backtest(p.id);
      },
      'simulation.account': function () { return TA.store.account(); },
      'alerts.list': function () { return TA.store.alerts(); },
      'research.news': function () { return TA.mock.news(); },
      'ai.screener.parse': notConnected('AI_PARSE_NOT_CONNECTED', '自然语言选股接口尚未接入'),
      'ai.factor.generate': notConnected('AI_FACTOR_NOT_CONNECTED', 'AI 因子生成接口尚未接入'),
      'ai.agent.create': notConnected('AI_AGENT_LEGACY', '旧版 Agent 创建接口已停用'),
      'ai.research.ask': notConnected('AI_QA_NOT_CONNECTED', '研报问答接口尚未接入'),
      'agent.session.create': notConnected('AGENT_NOT_CONNECTED', '投研智能助手会话服务尚未接入'),
      'agent.session.list': notConnected('AGENT_NOT_CONNECTED', '历史对话列表尚未接入'),
      'agent.session.get': notConnected('AGENT_NOT_CONNECTED', '历史对话详情尚未接入'),
      // 模型配置由本机 server.py 保存在 .cache/；密钥只提交、不回传，浏览器不持久保存。
      'agent.provider.list': function () {
        return http('agent/providers').then(function (data) { return (data && data.providers) || []; });
      },
      'agent.provider.save': function (p) {
        if (!p || !p.provider) throw serviceError('INVALID_INPUT', '缺少提供方配置');
        return http('agent/providers', { method: 'POST', body: { provider: p.provider } }).then(function (data) { return data.provider; });
      },
      'agent.provider.delete': function (p) {
        if (!p || !p.id) throw serviceError('INVALID_INPUT', '缺少提供方 ID');
        return http('agent/providers/' + encodeURIComponent(p.id), { method: 'DELETE' });
      },
      'agent.provider.test': notConnected('AGENT_NOT_CONNECTED', '模型连接测试尚未接入'),
      'agent.models.list': function () { return http('agent/models'); },
      'agent.config.get': notConnected('AGENT_NOT_CONNECTED', '投研智能助手模型配置旧接口尚未接入'),
      'agent.config.save': notConnected('AGENT_NOT_CONNECTED', '投研智能助手模型配置旧接口尚未接入'),
      'agent.config.test': notConnected('AGENT_NOT_CONNECTED', '模型 API 连接测试尚未接入'),
      // 投研智能助手问答：原样透传页面请求体，字段校验在服务端完成。
      // 超时放宽到 190 秒，避免前端先于服务端的模型超时中断请求。
      'agent.message.send': function (p) {
        return http('agent/message', { method: 'POST', body: p, timeout: 190000 });
      },
      'agent.run.get': notConnected('AGENT_NOT_CONNECTED', '研究任务接口尚未接入'),
      'agent.run.cancel': notConnected('AGENT_NOT_CONNECTED', '研究任务接口尚未接入'),
      'research.report.get': notConnected('AGENT_NOT_CONNECTED', '证据报告接口尚未接入'),
      'strategy.draft.create': notConnected('AGENT_NOT_CONNECTED', '策略草案接口尚未接入'),
      'strategy.draft.confirm': notConnected('AGENT_NOT_CONNECTED', '策略确认接口尚未接入'),
      'backtest.job.create': notConnected('BACKTEST_NOT_CONNECTED', 'Python 回测任务接口尚未接入'),
      'backtest.job.get': notConnected('BACKTEST_NOT_CONNECTED', 'Python 回测任务接口尚未接入'),
      'backtest.job.cancel': notConnected('BACKTEST_NOT_CONNECTED', 'Python 回测任务接口尚未接入'),
      'backtest.experiment.get': notConnected('BACKTEST_NOT_CONNECTED', '回测实验区接口尚未接入'),
      'backtest.lab.open': function (p) {
        if (!p || !p.backtestId) throw serviceError('INVALID_INPUT', '缺少回测 ID');
        return http('backtest/lab?backtestId=' + encodeURIComponent(p.backtestId));
      },
      'backtest.notebook.download': notConnected('BACKTEST_NOT_CONNECTED', 'Notebook 导出接口尚未接入')
    };
  }

  function notConnected(code, message) {
    return function () { throw serviceError(code, message, { retryable: false, mode: config.mode }); };
  }

  function joinUrl(base, path) {
    return String(base || '').replace(/\/$/, '') + '/' + String(path || '').replace(/^\//, '');
  }

  function http(path, options) {
    options = options || {};
    var base = options.ai ? config.aiBase : config.apiBase;
    if (!base) return Promise.reject(serviceError('ENDPOINT_NOT_CONFIGURED', '接口地址尚未配置', { path: path }));
    var headers = { 'Content-Type': 'application/json' };
    var token = typeof config.getToken === 'function' ? config.getToken() : '';
    if (token) headers.Authorization = 'Bearer ' + token;
    Object.keys(options.headers || {}).forEach(function (k) { headers[k] = options.headers[k]; });

    var controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    var timer = controller ? setTimeout(function () { controller.abort(); }, options.timeout || config.timeout) : null;
    return fetch(joinUrl(base, path), {
      method: options.method || 'GET',
      headers: headers,
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
      signal: controller ? controller.signal : undefined
    }).then(function (res) {
      if (timer) clearTimeout(timer);
      return res.text().then(function (text) {
        var data = null;
        if (text) {
          try { data = JSON.parse(text); }
          catch (e) { data = { message: text, raw: text }; }
        }
        if (!res.ok) throw serviceError('HTTP_' + res.status, (data && data.message) || '请求失败', data);
        return data;
      });
    }).catch(function (err) {
      if (timer) clearTimeout(timer);
      if (err && err.name === 'AbortError') throw serviceError('TIMEOUT', '请求超时', { path: path });
      throw err;
    });
  }

  var defaults = localAdapters();
  var Services = TA.services = {
    contracts: {
      marketSnapshot: 'market.snapshot',
      marketSearch: 'market.search',
      strategiesList: 'strategies.list',
      strategySave: 'strategies.save',
      backtestsList: 'backtests.list',
      backtestGet: 'backtests.get',
      simulationAccount: 'simulation.account',
      researchNews: 'research.news',
      aiScreenerParse: 'ai.screener.parse',
      aiFactorGenerate: 'ai.factor.generate',
      aiAgentCreate: 'ai.agent.create',
      aiResearchAsk: 'ai.research.ask',
      agentSessionCreate: 'agent.session.create',
      agentSessionList: 'agent.session.list',
      agentSessionGet: 'agent.session.get',
      agentModelsList: 'agent.models.list',
      agentProviderList: 'agent.provider.list',
      agentProviderSave: 'agent.provider.save',
      agentProviderDelete: 'agent.provider.delete',
      agentProviderTest: 'agent.provider.test',
      agentConfigGet: 'agent.config.get',
      agentConfigSave: 'agent.config.save',
      agentConfigTest: 'agent.config.test',
      agentMessageSend: 'agent.message.send',
      agentRunGet: 'agent.run.get',
      agentRunCancel: 'agent.run.cancel',
      researchReportGet: 'research.report.get',
      strategyDraftCreate: 'strategy.draft.create',
      strategyDraftConfirm: 'strategy.draft.confirm',
      backtestJobCreate: 'backtest.job.create',
      backtestJobGet: 'backtest.job.get',
      backtestJobCancel: 'backtest.job.cancel',
      backtestExperimentGet: 'backtest.experiment.get',
      backtestLabOpen: 'backtest.lab.open',
      backtestNotebookDownload: 'backtest.notebook.download'
    },

    configure: function (next) {
      Object.keys(next || {}).forEach(function (k) {
        if (Object.prototype.hasOwnProperty.call(config, k)) config[k] = next[k];
      });
      return Services;
    },

    register: function (name, adapter) {
      if (typeof adapter !== 'function') throw serviceError('INVALID_ADAPTER', '适配器必须是函数');
      adapters[name] = adapter;
      return function () { delete adapters[name]; };
    },

    call: function (name, payload) {
      var fn = adapters[name] || defaults[name];
      var startedAt = Date.now();
      emit({ type: 'start', name: name, payload: payload || {} });
      if (!fn) return Promise.reject(serviceError('SERVICE_NOT_FOUND', '未注册的服务：' + name));
      return Promise.resolve().then(function () {
        return fn(payload || {}, { config: config, http: http });
      }).then(function (data) {
        emit({ type: 'success', name: name, duration: Date.now() - startedAt });
        return data;
      }).catch(function (err) {
        emit({ type: 'error', name: name, duration: Date.now() - startedAt, error: err });
        throw err;
      });
    },

    http: http,
    onEvent: function (fn) {
      listeners.push(fn);
      return function () { listeners = listeners.filter(function (x) { return x !== fn; }); };
    },
    getConfig: function () {
      return { mode: config.mode, apiBase: config.apiBase, aiBase: config.aiBase, timeout: config.timeout };
    }
  };
})(window);
