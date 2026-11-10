/* ==========================================================
   services.js — 前端业务服务网关 / 后端与 AI 接口预留

   保留原页面服务合同，用户业务状态由 TA.store 接后端数据库。适配器配置：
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
      'ai.screener.parse': notConnected('AI_PARSE_NOT_CONNECTED', '自然语言选股接口尚未接入'),
      'ai.factor.generate': notConnected('AI_FACTOR_NOT_CONNECTED', 'AI 因子生成接口尚未接入'),
      'ai.agent.create': notConnected('AI_AGENT_LEGACY', '旧版 Agent 创建接口已停用'),
      'agent.session.create': notConnected('AGENT_NOT_CONNECTED', '会话由首次发送问题时自动创建'),
      // 服务端对话记录：只含问答文本与来源，不含密钥。
      'agent.session.list': function () {
        return http('agent/sessions').then(function (data) { return (data && data.sessions) || []; });
      },
      'agent.session.get': function (p) {
        if (!p || !/^[\w-]{1,64}$/.test(p.id || '')) throw serviceError('INVALID_INPUT', '会话编号不正确');
        return http('agent/sessions/' + p.id).then(function (data) {
          var session = data && data.session;
          if (session && Array.isArray(data.drafts)) session.strategyDrafts = data.drafts;
          return session;
        });
      },
      'agent.session.delete': function (p) {
        if (!p || !/^[\w-]{1,64}$/.test(p.id || '')) throw serviceError('INVALID_INPUT', '会话编号不正确');
        return http('agent/sessions/' + p.id, { method: 'DELETE' });
      },
      'agent.capability.match': function (p) {
        return http('agent/capabilities/match?text=' + encodeURIComponent((p && p.text) || ''))
          .then(function (data) { return (data && data.matches) || []; });
      },
      'agent.stock.resolve': function (p) {
        return http('agent/resolve?query=' + encodeURIComponent((p && p.query) || ''));
      },
      // Skill 导入：只上传到本机服务做检查；检查通过后仍需用户确认启用。
      'skill.import': function (p) {
        if (!p || typeof p.filename !== 'string' || typeof p.data !== 'string') throw serviceError('INVALID_INPUT', '缺少 Skill 包');
        return http('agent/skills/import', { method: 'POST', body: { filename: p.filename, data: p.data }, timeout: 60000 })
          .then(function (data) { return data && data.skill; });
      },
      'skill.import.approve': function (p) {
        if (!p || !/^imp-[a-z0-9-]{1,60}$/.test(p.id || '')) throw serviceError('INVALID_INPUT', 'Skill 编号不正确');
        return http('agent/skills/imported/' + p.id + '/approve', { method: 'POST', body: { confirmed: true } });
      },
      'skill.import.remove': function (p) {
        if (!p || !/^imp-[a-z0-9-]{1,60}$/.test(p.id || '')) throw serviceError('INVALID_INPUT', 'Skill 编号不正确');
        return http('agent/skills/imported/' + p.id, { method: 'DELETE' });
      },
      // 模型配置由本机 backend/server.py 保存在 .cache/；密钥只提交、不回传，浏览器不持久保存。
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
      // 连接测试：models 只读取模型列表；chat 发送一次 1 Token 的请求，需页面先确认。
      'agent.provider.test': function (p) {
        if (!p || !p.id) throw serviceError('INVALID_INPUT', '缺少提供方 ID');
        var body = { mode: p.mode === 'chat' ? 'chat' : 'models' };
        if (p.model) body.model = p.model;
        if (p.mode === 'chat') body.confirmed = p.confirmed === true;
        return http('agent/providers/' + encodeURIComponent(p.id) + '/test', { method: 'POST', body: body, timeout: 30000 })
          .then(function (data) { return data && data.test; });
      },
      'agent.models.list': function () { return http('agent/models'); },
      'market.catalog.list': function (p) {
        p = p || {};
        return http('agent/market?kind=' + encodeURIComponent(p.kind || 'teams') +
          '&query=' + encodeURIComponent(p.query || '') + '&status=' + encodeURIComponent(p.status || ''));
      },
      'market.catalog.get': function (p) {
        if (!p || !p.kind || !p.id) throw serviceError('INVALID_INPUT', '缺少能力分类或编号');
        return http('agent/market/' + encodeURIComponent(p.kind) + '/' + encodeURIComponent(p.id));
      },
      'market.entry.setEnabled': function (p) {
        if (!p || !p.kind || !p.id || typeof p.enabled !== 'boolean') throw serviceError('INVALID_INPUT', '缺少能力或启用状态');
        return http('agent/market/' + encodeURIComponent(p.kind) + '/' + encodeURIComponent(p.id) + '/enabled',
          { method: 'POST', body: { enabled: p.enabled } });
      },
      // NeoData 凭证只提交到本机 backend/server.py；接口只回传是否已保存与末四位提示。
      'skill.neodata.credential.get': function () { return http('agent/skills/neodata-financial-search/credential'); },
      'skill.neodata.credential.save': function (p) {
        if (!p || typeof p.token !== 'string') throw serviceError('INVALID_INPUT', '缺少凭证');
        return http('agent/skills/neodata-financial-search/credential', { method: 'POST', body: { token: p.token } });
      },
      // 专家团研究：服务端校验确认、模型与标的后才启动；运行状态只读取服务端记录。
      'research.run.create': function (p) {
        p = p || {};
        return http('agent/research/runs', { method: 'POST',
          body: { ticker: p.ticker, tradeDate: p.tradeDate, modelId: p.modelId, confirmed: p.confirmed === true } });
      },
      'research.run.get': function (p) {
        if (!p || !/^run-[0-9a-f]{16}$/.test(p.id || '')) throw serviceError('INVALID_INPUT', '研究任务编号不正确');
        return http('agent/research/runs/' + p.id);
      },
      'research.run.cancel': function (p) {
        if (!p || !/^run-[0-9a-f]{16}$/.test(p.id || '')) throw serviceError('INVALID_INPUT', '研究任务编号不正确');
        return http('agent/research/runs/' + p.id + '/cancel', { method: 'POST', body: {} });
      },
      'skill.neodata.credential.clear': function () {
        return http('agent/skills/neodata-financial-search/credential', { method: 'DELETE' });
      },
      'agent.config.get': notConnected('AGENT_NOT_CONNECTED', '投研智能助手模型配置旧接口尚未接入'),
      'agent.config.save': notConnected('AGENT_NOT_CONNECTED', '投研智能助手模型配置旧接口尚未接入'),
      'agent.config.test': notConnected('AGENT_NOT_CONNECTED', '模型 API 连接测试尚未接入'),
      // 投研智能助手问答：原样透传页面请求体，字段校验在服务端完成。
      // 超时放宽到 190 秒，避免前端先于服务端的模型超时中断请求。
      'agent.message.send': function (p, context) {
        return http('agent/message', { method: 'POST', body: p, timeout: 190000, onDelta: context.onDelta, onStatus: context.onStatus });
      },
      'agent.run.get': notConnected('AGENT_NOT_CONNECTED', '研究任务接口尚未接入'),
      'agent.run.cancel': notConnected('AGENT_NOT_CONNECTED', '研究任务接口尚未接入'),
      // 策略草案：结构化参数由本机服务保存；确认后才调用既有回测任务接口。
      'strategy.draft.create': function (p) {
        p = p || {};
        return http('agent/strategy/drafts', { method: 'POST', body: p }).then(function (data) { return data && data.draft; });
      },
      'strategy.draft.get': function (p) {
        if (!p || !/^sd_[0-9a-f]{12}$/.test(p.id || '')) throw serviceError('INVALID_INPUT', '策略草案编号不正确');
        return http('agent/strategy/drafts/' + p.id).then(function (data) { return data && data.draft; });
      },
      'strategy.draft.list': function (p) {
        if (!p || !/^[\w-]{1,64}$/.test(p.sessionId || '')) throw serviceError('INVALID_INPUT', '会话编号不正确');
        return http('agent/strategy/drafts?sessionId=' + encodeURIComponent(p.sessionId))
          .then(function (data) { return (data && data.drafts) || []; });
      },
      'strategy.draft.confirm': function (p) {
        if (!p || !/^sd_[0-9a-f]{12}$/.test(p.id || '')) throw serviceError('INVALID_INPUT', '策略草案编号不正确');
        return http('agent/strategy/drafts/' + p.id + '/confirm', { method: 'POST',
          body: { version: p.version, params: p.params || {}, confirmed: p.confirmed === true }, timeout: 30000 });
      },
      'backtest.job.create': function (p) {
        return http('backtest/jobs', { method: 'POST', body: p || {}, timeout: 30000 });
      },
      'backtest.job.list': function (p) {
        return http('backtest/jobs?limit=' + encodeURIComponent((p && p.limit) || 50));
      },
      'backtest.job.get': function (p) {
        if (!p || !p.id) throw serviceError('INVALID_INPUT', '缺少回测 ID');
        return http('backtest/jobs/' + encodeURIComponent(p.id));
      },
      'backtest.job.log': function (p) {
        if (!p || !p.id) throw serviceError('INVALID_INPUT', '缺少回测 ID');
        return http('backtest/jobs/' + encodeURIComponent(p.id) + '/log');
      },
      'backtest.job.cancel': function (p) {
        if (!p || !p.id) throw serviceError('INVALID_INPUT', '缺少回测 ID');
        return http('backtest/jobs/' + encodeURIComponent(p.id) + '/cancel', { method: 'POST', body: {} });
      },
      'backtest.experiment.get': function (p) {
        if (!p || !p.id) throw serviceError('INVALID_INPUT', '缺少回测 ID');
        var suffix = p.version && p.version !== 'v1' ? '?version=' + encodeURIComponent(p.version) : '';
        return http('backtest/jobs/' + encodeURIComponent(p.id) + '/result' + suffix);
      },
      'backtest.experiment.import': function (p) {
        if (!p || !p.id) throw serviceError('INVALID_INPUT', '缺少回测 ID');
        return http('backtest/jobs/' + encodeURIComponent(p.id) + '/experiments', { method: 'POST', body: {}, timeout: 30000 });
      },
      'backtest.lab.open': function (p) {
        if (!p || !p.backtestId) throw serviceError('INVALID_INPUT', '缺少回测 ID');
        var version = p.version && p.version !== 'v1' ? '&version=' + encodeURIComponent(p.version) : '';
        return http('backtest/lab?backtestId=' + encodeURIComponent(p.backtestId) + version);
      },
      'backtest.notebook.download': function (p) {
        if (!p || !p.id) throw serviceError('INVALID_INPUT', '缺少回测 ID');
        return Promise.resolve({ url: String(config.apiBase || '').replace(/\/$/, '') + '/backtest/jobs/' +
          encodeURIComponent(p.id) + '/notebook' +
          (p.version ? '?version=' + encodeURIComponent(p.version) : '') });
      },
      'backtest.notebook.version': function (p) {
        if (!p || !p.id) throw serviceError('INVALID_INPUT', '缺少回测 ID');
        return http('backtest/jobs/' + encodeURIComponent(p.id) + '/versions', { method: 'POST', body: { note: (p && p.note) || '' } });
      },
      'backtest.status': function () { return http('backtest/status'); }
      ,
      // ---- 回测工作台（2026-11-05 新增）----
      'backtest.workbench.status': function () { return http('backtest/workbench/status'); },
      'backtest.strategy.list': function () {
        return http('backtest/strategies').then(function (data) { return (data && data.strategies) || []; });
      },
      'backtest.strategy.create': function (p) {
        return http('backtest/strategies', { method: 'POST', body: p || {} }).then(function (data) { return data && data.strategy; });
      },
      'backtest.strategy.get': function (p) {
        if (!p || !/^st_[0-9a-f]{12}$/.test(p.id || '')) throw serviceError('INVALID_INPUT', '策略编号不正确');
        return http('backtest/strategies/' + encodeURIComponent(p.id)).then(function (data) { return data && data.strategy; });
      },
      'backtest.strategy.version': function (p) {
        if (!p || !/^st_[0-9a-f]{12}$/.test(p.id || '') || !/^sv_[0-9a-f]{12}$/.test(p.sourceVersionId || '')) {
          throw serviceError('INVALID_INPUT', '策略版本编号不正确');
        }
        return http('backtest/strategies/' + encodeURIComponent(p.id) + '/versions/' +
          encodeURIComponent(p.sourceVersionId)).then(function (data) { return data && data.version; });
      },
      'backtest.strategy.saveVersion': function (p) {
        if (!p || !/^st_[0-9a-f]{12}$/.test(p.id || '')) throw serviceError('INVALID_INPUT', '策略编号不正确');
        return http('backtest/strategies/' + encodeURIComponent(p.id) + '/versions', {
          method: 'POST', body: { code: p.code, note: p.note || '' }, timeout: 30000
        });
      },
      'backtest.validate': function (p) {
        return http('backtest/validate', { method: 'POST', body: { code: (p && p.code) || '' }, timeout: 30000 });
      },
      'backtest.workbench.job.create': function (p) {
        return http('backtest/workbench/jobs', { method: 'POST', body: p || {}, timeout: 30000 });
      },
      'backtest.workbench.context': function (p) {
        if (!p || !/^bt_[0-9a-f]{12}$/.test(p.id || '')) throw serviceError('INVALID_INPUT', '回测编号不正确');
        return http('backtest/jobs/' + encodeURIComponent(p.id) + '/workbench');
      },
      'backtest.exportUrl': function (p) {
        if (!p || !/^bt_[0-9a-f]{12}$/.test(p.id || '')) throw serviceError('INVALID_INPUT', '回测编号不正确');
        var base = String(config.apiBase || '').replace(/\/$/, '');
        return base + '/backtest/jobs/' + encodeURIComponent(p.id) + '/export?kind=' +
          encodeURIComponent(p.kind || 'fills');
      }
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
    if (options.onDelta) headers.Accept = 'application/x-ndjson';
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
      if (res.ok && options.onDelta && res.headers && /application\/x-ndjson/i.test(res.headers.get('Content-Type') || '')) {
        return readAgentStream(res, options.onDelta, options.onStatus);
      }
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
      if (err && err.name === 'AbortError') throw serviceError('TIMEOUT', '请求超时', { path: path });
      throw err;
    }).finally(function () {
      if (timer) clearTimeout(timer);
    });
  }

  async function readAgentStream(response, onDelta, onStatus) {
    if (!response.body || typeof response.body.getReader !== 'function') throw serviceError('AGENT_BAD_RESPONSE', '流式响应不可读');
    var reader = response.body.getReader(), decoder = new TextDecoder(), buffer = '', size = 0, textSize = 0;
    function parse(line) {
      var event;
      try { event = JSON.parse(line); } catch (_) { throw serviceError('AGENT_BAD_RESPONSE', '流式响应格式不正确'); }
      if (!event || typeof event !== 'object') throw serviceError('AGENT_BAD_RESPONSE', '流式响应格式不正确');
      if (event.type === 'delta') {
        if (typeof event.text !== 'string' || (textSize += event.text.length) > 200000) throw serviceError('AGENT_BAD_RESPONSE', '流式正文过长或格式不正确');
        onDelta(event.text);
      } else if (event.type === 'status') {
        if (typeof event.label !== 'string' || event.label.length > 200) throw serviceError('AGENT_BAD_RESPONSE', '进度格式不正确');
        if (onStatus) onStatus({ phase: event.phase, label: event.label });
      } else if (event.type === 'error') {
        throw serviceError('HTTP_' + (event.status || 502), '回答生成中断', event.data);
      } else if (event.type === 'result') {
        if (!event.data || typeof event.data !== 'object') throw serviceError('AGENT_BAD_RESPONSE', '缺少最终回答');
        return event.data;
      } else if (event.type !== 'start') throw serviceError('AGENT_BAD_RESPONSE', '未知流式事件');
      return null;
    }
    try {
      for (;;) {
        var part = await reader.read();
        if (part.value) {
          size += part.value.byteLength;
          if (size > 8 * 1024 * 1024) throw serviceError('AGENT_BAD_RESPONSE', '流式响应过长');
          buffer += decoder.decode(part.value, { stream: true });
        }
        if (part.done) buffer += decoder.decode();
        var newline;
        while ((newline = buffer.indexOf('\n')) !== -1) {
          var line = buffer.slice(0, newline); buffer = buffer.slice(newline + 1);
          if (line.trim()) { var result = parse(line); if (result) return result; }
        }
        if (buffer.length > 2 * 1024 * 1024 || part.done) throw serviceError('AGENT_BAD_RESPONSE', '连接已中断，回答尚未完成');
      }
    } finally {
      try { await reader.cancel(); } catch (_) { /* preserve the original failure */ }
      reader.releaseLock();
    }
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
      aiScreenerParse: 'ai.screener.parse',
      aiFactorGenerate: 'ai.factor.generate',
      aiAgentCreate: 'ai.agent.create',
      agentSessionCreate: 'agent.session.create',
      agentSessionList: 'agent.session.list',
      agentSessionGet: 'agent.session.get',
      agentSessionDelete: 'agent.session.delete',
      agentCapabilityMatch: 'agent.capability.match',
      agentStockResolve: 'agent.stock.resolve',
      skillImport: 'skill.import',
      skillImportApprove: 'skill.import.approve',
      skillImportRemove: 'skill.import.remove',
      agentModelsList: 'agent.models.list',
      marketCatalogList: 'market.catalog.list',
      marketCatalogGet: 'market.catalog.get',
      marketEntrySetEnabled: 'market.entry.setEnabled',
      neodataCredentialGet: 'skill.neodata.credential.get',
      neodataCredentialSave: 'skill.neodata.credential.save',
      neodataCredentialClear: 'skill.neodata.credential.clear',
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
      strategyDraftCreate: 'strategy.draft.create',
      strategyDraftGet: 'strategy.draft.get',
      strategyDraftList: 'strategy.draft.list',
      strategyDraftConfirm: 'strategy.draft.confirm',
      backtestJobCreate: 'backtest.job.create',
      backtestJobList: 'backtest.job.list',
      backtestJobGet: 'backtest.job.get',
      backtestJobLog: 'backtest.job.log',
      backtestJobCancel: 'backtest.job.cancel',
      backtestExperimentGet: 'backtest.experiment.get',
      backtestExperimentImport: 'backtest.experiment.import',
      backtestLabOpen: 'backtest.lab.open',
      backtestNotebookDownload: 'backtest.notebook.download',
      backtestNotebookVersion: 'backtest.notebook.version',
      backtestStatus: 'backtest.status',
      backtestWorkbenchStatus: 'backtest.workbench.status',
      backtestStrategyList: 'backtest.strategy.list',
      backtestStrategyCreate: 'backtest.strategy.create',
      backtestStrategyGet: 'backtest.strategy.get',
      backtestStrategyVersion: 'backtest.strategy.version',
      backtestStrategySaveVersion: 'backtest.strategy.saveVersion',
      backtestValidate: 'backtest.validate',
      backtestWorkbenchJobCreate: 'backtest.workbench.job.create',
      backtestWorkbenchContext: 'backtest.workbench.context',
      backtestExportUrl: 'backtest.exportUrl'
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

    call: function (name, payload, options) {
      var fn = adapters[name] || defaults[name];
      var startedAt = Date.now();
      emit({ type: 'start', name: name, payload: payload || {} });
      if (!fn) return Promise.reject(serviceError('SERVICE_NOT_FOUND', '未注册的服务：' + name));
      return Promise.resolve().then(function () {
        return fn(payload || {}, { config: config, http: http, onDelta: options && options.onDelta, onStatus: options && options.onStatus });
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
