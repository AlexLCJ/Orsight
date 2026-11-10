/* 策略草案卡：助手提出 → 用户核对/修改 → 明确确认 → 既有真实回测任务 → 结果回到对话。
   卡片只展示服务端保存的草案与任务状态，不自行计算收益。 */
(function (global) {
  'use strict';
  var TA = global.TA;

  var STATUS = {
    collecting: { label: '待补充参数', cls: 'collecting' },
    ready: { label: '待确认', cls: 'ready' },
    unsupported: { label: '当前不支持', cls: 'unsupported' },
    invalid: { label: '参数需调整', cls: 'invalid' },
    confirmed: { label: '已确认', cls: 'confirmed' }
  };
  var JOB_STATE = { queued: '排队中', running: '运行中', succeeded: '已完成', failed: '失败', cancelled: '已取消' };
  var TERMINAL = { succeeded: true, failed: true, cancelled: true };

  function text(value) { return typeof value === 'string' ? value : ''; }
  function num(value) {
    var n = Number(value);
    return isFinite(n) ? n : 0;
  }
  function points(value) {
    var n = Number(value);
    return (isFinite(n) ? (n > 0 ? '+' : '') + n.toFixed(2) : '—') + ' 个百分点';
  }
  function pct(value, digits) {
    var n = Number(value);
    if (!isFinite(n)) return '—';
    return (n * 100).toFixed(digits === undefined ? 2 : digits) + '%';
  }
  function money(value) { return '¥' + num(value).toLocaleString('zh-CN', { maximumFractionDigits: 0 }); }
  function dirClass(value) { return num(value) > 0 ? 'up' : (num(value) < 0 ? 'down' : 'flat'); }
  function fieldValue(params, key) {
    var value = params && params[key];
    return value === undefined || value === null ? '' : String(value);
  }
  function fieldsHtml(draft, index) {
    var params = draft.params || {};
    var fast = params.fast === undefined ? '' : ' min="2" max="120" step="1"';
    var slow = params.slow === undefined ? '' : ' min="3" max="250" step="1"';
    var currentBenchmark = fieldValue(params, 'benchmark');
    var benchmarkSelect = '<select data-sd-field="benchmark" data-sd-card="' + index + '">' +
      '<option value="">不对比指数</option>' +
      (Array.isArray(draft.benchmarkOptions) ? draft.benchmarkOptions : []).map(function (option) {
        return '<option value="' + TA.esc(option.id) + '"' + (option.id === currentBenchmark ? ' selected' : '') + '>' +
          TA.esc(option.name) + '</option>';
      }).join('') + '</select>';
    return '<div class="sd-fields">' +
      '<label class="sd-field"><span>股票代码</span><input type="text" inputmode="numeric" maxlength="6" data-sd-field="code" data-sd-card="' + index +
        '" value="' + TA.esc(fieldValue(params, 'code')) + '" placeholder="例如 600519"></label>' +
      '<label class="sd-field"><span>开始日期</span><input type="date" data-sd-field="start" data-sd-card="' + index +
        '" value="' + TA.esc(fieldValue(params, 'start')) + '"></label>' +
      '<label class="sd-field"><span>结束日期</span><input type="date" data-sd-field="end" data-sd-card="' + index +
        '" value="' + TA.esc(fieldValue(params, 'end')) + '"></label>' +
      '<label class="sd-field"><span>快线 MA</span><input type="number"' + fast + ' data-sd-field="fast" data-sd-card="' + index +
        '" value="' + TA.esc(fieldValue(params, 'fast')) + '"></label>' +
      '<label class="sd-field"><span>慢线 MA</span><input type="number"' + slow + ' data-sd-field="slow" data-sd-card="' + index +
        '" value="' + TA.esc(fieldValue(params, 'slow')) + '"></label>' +
      '<label class="sd-field"><span>初始资金（元）</span><input type="number" min="1000" step="1000" data-sd-field="capital" data-sd-card="' + index +
        '" value="' + TA.esc(fieldValue(params, 'capital')) + '"></label>' +
      '<label class="sd-field"><span>佣金（bp）</span><input type="number" min="0" max="100" step="0.5" data-sd-field="commissionBps" data-sd-card="' + index +
        '" value="' + TA.esc(fieldValue(params, 'commissionBps')) + '"></label>' +
      '<label class="sd-field"><span>印花税（bp）</span><input type="number" min="0" max="100" step="0.5" data-sd-field="stampDutyBps" data-sd-card="' + index +
        '" value="' + TA.esc(fieldValue(params, 'stampDutyBps')) + '"></label>' +
      '<label class="sd-field"><span>滑点（bp）</span><input type="number" min="0" max="100" step="0.5" data-sd-field="slippageBps" data-sd-card="' + index +
        '" value="' + TA.esc(fieldValue(params, 'slippageBps')) + '"></label>' +
      '<label class="sd-field"><span>指数基准（可选）</span>' + benchmarkSelect + '</label>' +
      '</div>';
  }

  function jobHtml(draft, index) {
    var jobId = text(draft.jobId);
    if (!/^bt_[0-9a-f]{12}$/.test(jobId)) return '';
    var job = draft.job && draft.job.jobId === jobId ? draft.job : null;
    var note = draft.jobVersion && draft.jobVersion !== draft.version
      ? '<p class="sd-job-note">上面这张任务对应草案 v' + TA.esc(String(draft.jobVersion)) + '；草案已修改，重新确认会创建新任务，旧结果不会被覆盖。</p>' : '';
    if (!job) {
      return '<div class="sd-job"><div class="sd-job-head"><b>真实回测任务</b><span class="sd-badge running">读取中</span></div>' +
        note + '<p class="sd-muted">正在读取 ' + TA.esc(jobId) + ' 的任务状态…</p></div>';
    }
    var state = JOB_STATE[job.state] ? job.state : 'running';
    var head = '<div class="sd-job-head"><b>真实回测任务</b><span class="sd-badge ' + state + '">' + JOB_STATE[state] + '</span></div>' +
      note + '<p class="sd-muted">' + TA.esc(job.code || '') + ' · ' + TA.esc(((job.range || {}).start || '')) + ' ~ ' +
      TA.esc(((job.range || {}).end || '')) + ' · ' + TA.esc(jobId) + '</p>';
    if (state === 'queued' || state === 'running') {
      return '<div class="sd-job">' + head + '<div class="sd-progress" role="status"><span class="spinner"></span>' +
        (state === 'queued' ? '任务已排队，等待取数与计算…' : '正在取数并计算真实回测结果…') +
        '</div></div>';
    }
    if (state === 'failed' || state === 'cancelled') {
      var error = job.error || {};
      return '<div class="sd-job">' + head + '<div class="ag-answer-error" role="alert"><div class="ag-answer-title">' +
        (state === 'cancelled' ? '任务已取消' : '回测未完成') + '</div><p>' + TA.esc(error.message || '任务没有生成结果') +
        (error.code ? '（' + TA.esc(error.code) + '）' : '') + '</p></div>' +
        '<div class="sd-actions"><button type="button" class="btn btn-default btn-sm" data-wb-open="' + jobId + '">查看运行详情</button>' +
        '<a class="btn btn-default btn-sm" href="#/backtest/report/' + jobId + '">旧版任务日志</a></div></div>';
    }
    var summary = job.summary || {};
    return '<div class="sd-job">' + head +
      '<div class="sd-metrics">' +
        '<div><span>总收益</span><b class="' + dirClass(summary.totalReturn) + '">' + pct(summary.totalReturn) + '</b></div>' +
        '<div><span>最大回撤</span><b>' + pct(summary.maxDrawdown) + '</b></div>' +
        '<div><span>同标的买入持有</span><b class="' + dirClass(summary.benchmarkReturn) + '">' + pct(summary.benchmarkReturn) + '</b></div>' +
        (summary.indexReturn === undefined ? '' : '<div><span>指数（' +
          TA.esc(text((job.benchmark || {}).name) || '基准') + '）</span><b class="' + dirClass(summary.indexReturn) + '">' +
          pct(summary.indexReturn) + '</b></div>') +
        (summary.returnDifferencePct === undefined ? '' : '<div><span>策略相对指数</span><b class="' +
          dirClass(summary.returnDifferencePct) + '">' + TA.esc(points(summary.returnDifferencePct)) + '</b></div>') +
        '<div><span>交易笔数</span><b>' + (summary.tradeCount === undefined ? '—' : summary.tradeCount) + '</b></div>' +
        '<div><span>胜率</span><b>' + pct(summary.winRate, 1) + '</b></div>' +
        '<div><span>期末权益</span><b>' + money(summary.finalEquity) + '</b></div>' +
      '</div>' +

      '<div class="sd-actions">' +
        '<button type="button" class="btn btn-primary btn-sm" data-wb-open="' + jobId + '">查看完整结果</button>' +
        '<a class="btn btn-default btn-sm" href="#/backtest/workbench?job=' + jobId + '">展开工作台</a>' +
        '<a class="btn btn-ghost btn-sm" href="#/backtest/report/' + jobId + '">查看完整报告</a>' +
        '<a class="btn btn-ghost btn-sm" href="#/backtest/code/' + jobId + '">代码查看</a>' +
        '<button type="button" class="btn btn-default btn-sm" data-followup-backtest="' + jobId + '" data-followup-label="' +
          TA.esc(text(job.code) || jobId) + '">' + TA.icon('message', 'sm') + '基于这次结果追问</button>' +
      '</div></div>';
  }

  function cardHtml(draft, index) {
    if (!draft || typeof draft !== 'object' || !/^sd_[0-9a-f]{12}$/.test(text(draft.draftId))) {
      return '<div class="ag-answer-title">策略草案</div><p>草案数据不可用，请重新描述回测想法。</p>';
    }
    var status = STATUS[draft.status] ? draft.status : 'collecting';
    var editable = status === 'collecting' || status === 'ready' || status === 'invalid';
    var jobNote = draft.confirmation && status === 'confirmed'
      ? '<p class="sd-muted">已确认草案 v' + TA.esc(String(draft.version)) + '，确认编号 ' +
        TA.esc(text(draft.confirmation.confirmationId)) + '。修改参数后原确认失效。</p>' : '';
    var html = '<div class="sd-card" data-sd-card-root="' + index + '" data-sd-draft="' + TA.esc(draft.draftId) + '">' +
      '<div class="sd-head"><div><b>策略草案 · ' + TA.esc(draft.rule && draft.rule.name || '均线交叉') + '</b>' +
        '<small>仅单只 A 股日线 · 草案 v' + TA.esc(String(draft.version)) + (draft.source && draft.source.kind === 'strategy'
          ? ' · 来自我的策略「' + TA.esc(text(draft.source.strategyName) || '未命名') + '」' +
            (text(draft.source.strategyVersion) ? '（版本 ' + TA.esc(draft.source.strategyVersion) + '）' : '') : '') + '</small></div>' +
        '<span class="sd-badge ' + status + '">' + STATUS[status].label + '</span></div>';
    if (status === 'unsupported' && Array.isArray(draft.unsupported) && draft.unsupported.length) {
      html += '<div class="sd-warn"><b>这条规则不在当前真实回测范围</b><ul>' +
        draft.unsupported.map(function (item) { return '<li>' + TA.esc(text(item)) + '</li>'; }).join('') +
        '</ul><p>没有把条件悄悄改成默认均线，也没有创建任务。当前只支持：' + TA.esc(text(draft.rule && draft.rule.scope)) + '</p></div>';
    }
    if (editable) {
      html += fieldsHtml(draft, index);
      if (Array.isArray(draft.missingLabels) && draft.missingLabels.length) {
        html += '<div class="sd-missing"><b>还需补充：</b>' + draft.missingLabels.map(function (item) {
          return '<span>' + TA.esc(text(item)) + '</span>';
        }).join('') + '<small>可以直接在卡片里填写，或继续用一句话补充。</small></div>';
      }
      if (Array.isArray(draft.issues) && draft.issues.length) {
        html += '<div class="sd-invalid"><b>参数需要调整：</b><ul>' + draft.issues.map(function (item) {
          return '<li>' + TA.esc(text(item)) + '</li>';
        }).join('') + '</ul></div>';
      }
      if (Array.isArray(draft.defaultLabels) && draft.defaultLabels.length) {
        html += '<p class="sd-defaults">未指定的' + draft.defaultLabels.map(function (item) { return TA.esc(text(item)); }).join('、') +
          '使用了可修改的默认值。</p>';
      }
      if (/^bt_[0-9a-f]{12}$/.test(text(draft.jobId))) {
        html += '<p class="sd-job-note">上一版本已创建真实任务 <a href="#/backtest/report/' + TA.esc(draft.jobId) +
          '">' + TA.esc(draft.jobId) + '</a>；修改参数后重新确认会创建新任务，旧结果不会被覆盖。</p>';
      }
      html += '<div class="sd-actions">' +
        '<button type="button" class="btn btn-default btn-sm" data-sd-save="' + index + '">保存修改</button>' +
        (draft.canConfirm ? '<button type="button" class="btn btn-primary btn-sm" data-sd-confirm="' + index + '">确认并创建真实回测</button>' :
          '<button type="button" class="btn btn-primary btn-sm" disabled title="补齐或修正参数后才能确认">确认并创建真实回测</button>') +
        '<span class="sd-muted">确认前不会运行回测，也不会产生模型费用。</span></div>';
    } else if (status === 'confirmed') {
      html += jobNote + '<div class="sd-summary">' +
        '<span>标的 <b>' + TA.esc(fieldValue(draft.params, 'code')) + '</b></span>' +
        '<span>区间 <b>' + TA.esc(fieldValue(draft.params, 'start')) + ' ~ ' + TA.esc(fieldValue(draft.params, 'end')) + '</b></span>' +
        '<span>规则 <b>MA' + TA.esc(fieldValue(draft.params, 'fast')) + '/' + TA.esc(fieldValue(draft.params, 'slow')) + '</b></span>' +
        '<span>指数基准 <b>' + TA.esc(draft.benchmark ? draft.benchmark.name : '不对比') + '</b></span>' +
        '<span>资金 <b>' + money(draft.params.capital) + '</b></span></div>' +
        jobHtml(draft, index) +
        '<div class="sd-actions"><button type="button" class="btn btn-default btn-sm" data-sd-edit="' + index + '">修改参数并重新确认</button></div>';
    } else {
      html += jobHtml(draft, index);
    }
    return html + '</div>';
  }

  TA.strategyDraft = {
    cardHtml: cardHtml,
    isTerminal: function (job) { return !!job && !!TERMINAL[job.state]; },
    statusLabel: function (status) { return STATUS[status] ? STATUS[status].label : status; }
  };
})(window);
