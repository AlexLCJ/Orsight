/* ==========================================================
   pages/backtest.js — 策略回测（列表 / 新建 / 报告 / 可信度体检 / 对比）
   M4 模块核心，面向普通股民，强调「可验证 + 可信度体检」
   ========================================================== */
(function (global) {
  'use strict';
  var TA = global.TA, fmt = TA.fmt;
  var P = TA.pages = TA.pages || {};

  /* ---------------------------------------------------------
     模块级状态
     --------------------------------------------------------- */
  var runningProgress = {};   // 列表页运行中回测的进度
  var listTimer = null;      // 防止重复开定时器
  var compareSel = [];       // 对比页已选 id

  /* ---------------------------------------------------------
     通用小工具
     --------------------------------------------------------- */
  function parseHashQuery() {
    var h = location.hash.split('?')[1] || '';
    var out = {};
    h.split('&').forEach(function (p) {
      if (!p) return;
      var kv = p.split('=');
      out[decodeURIComponent(kv[0])] = decodeURIComponent(kv[1] || '');
    });
    return out;
  }

  function dirClass(v) { return Number(v) > 0 ? 'up' : (Number(v) < 0 ? 'down' : 'flat'); }
  function pct(v) { return fmt.pct(Number(v), 2); }
  function pct1(v) { return fmt.pct(Number(v), 1); }

  function statusTag(st) {
    if (st === 'running') return '<span class="tag warn">运行中</span>';
    if (st === 'failed') return '<span class="tag red">失败</span>';
    return '<span class="tag green">已完成</span>';
  }

  function rangeFromYears(n) {
    var end = new Date(), start = new Date();
    start.setFullYear(start.getFullYear() - n);
    return { start: fmt.date(start), end: fmt.date(end) };
  }

  function credColor(level) {
    return level === 'high' ? 'var(--down)' : (level === 'low' ? 'var(--up)' : 'var(--warn)');
  }
  function credText(level) {
    return level === 'high' ? '高' : (level === 'low' ? '低' : '中');
  }

  /* ==========================================================
     4.1 我的回测（列表）
     ========================================================== */
  /* ==========================================================
     4.1 我的回测（真实任务来自 Python 服务；旧 Demo 单独隔离）
     ========================================================== */
  var JOB_STATE = { queued: '排队中', running: '运行中', succeeded: '已完成', failed: '失败', cancelled: '已取消' };
  function jobTag(state) {
    if (state === 'succeeded') return '<span class="tag green">已完成</span>';
    if (state === 'running') return '<span class="tag warn">运行中</span>';
    if (state === 'queued') return '<span class="tag gray">排队中</span>';
    if (state === 'cancelled') return '<span class="tag gray">已取消</span>';
    return '<span class="tag red">失败</span>';
  }
  function rate(v, digits) { return (Number(v) * 100).toFixed(digits === undefined ? 2 : digits) + '%'; }
  function pp(v) { var n = Number(v); return (isFinite(n) && n > 0 ? '+' : '') + (isFinite(n) ? n.toFixed(2) : '—') + ' 个百分点'; }
  function money(v) { return '¥' + Number(v || 0).toLocaleString('zh-CN', { maximumFractionDigits: 0 }); }
  function shortTime(value) { return String(value || '').replace('T', ' ').slice(0, 16); }

  function stockName(code) {
    var stock = TA.mock.stocks().filter(function (item) { return item.code === code; })[0];
    return stock ? stock.name : '';
  }

  function jobRow(job) {
    var summary = job.summary || null;
    var total = summary ? '<span class="' + dirClass(summary.totalReturn) + '">' + rate(summary.totalReturn) + '</span>' : '—';
    var params = job.params || {};
    var name = stockName(String(job.code || ''));
    var range = (job.range || {});
    return '<tr>' +
      '<td class="bt-col-status">' + jobTag(job.state) + '</td>' +
      '<td class="bt-col-name"><div class="bt-name-line"><b>' + TA.esc(name || job.code || '') + '</b>' +
        '<span class="bt-code">' + TA.esc(job.code || '') + '</span></div>' +
        '<div class="bt-rule-line">' + TA.esc(params.strategy || 'ma_cross_v1') + ' · MA' +
        TA.esc(String(params.fast)) + '/' + TA.esc(String(params.slow)) + '</div></td>' +
      '<td class="bt-col-range">' + TA.esc(range.start || '') + ' ~ ' + TA.esc(range.end || '') + '</td>' +
      '<td class="num bt-col-number">' + total + '</td>' +
      '<td class="num bt-col-number">' + (summary ? rate(summary.maxDrawdown) : '—') + '</td>' +
      '<td class="num bt-col-number">' + (summary ? summary.tradeCount : '—') + '</td>' +
      '<td class="bt-col-date">' + TA.esc(shortTime(job.createdAt)) + '</td>' +
      '<td class="bt-col-actions"><div class="bt-row-actions"><a href="#/backtest/report/' + job.jobId + '">报告</a>' +
        '<a href="#/backtest/code/' + job.jobId + '">代码</a></div></td>' +
    '</tr>';
  }

  function jobCard(job) {
    var summary = job.summary || null;
    var params = job.params || {};
    var name = stockName(String(job.code || ''));
    var range = job.range || {};
    return '<article class="bt-job-card">' +
      '<div class="bt-job-card-top"><span>' + jobTag(job.state) + '</span>' +
        '<div class="bt-row-actions"><a href="#/backtest/report/' + job.jobId + '">报告</a>' +
        '<a href="#/backtest/code/' + job.jobId + '">代码</a></div></div>' +
      '<div class="bt-job-card-name"><b>' + TA.esc(name || job.code || '') + '</b>' +
        '<span class="bt-code">' + TA.esc(job.code || '') + '</span></div>' +
      '<div class="bt-job-card-rule">' + TA.esc(params.strategy || 'ma_cross_v1') + ' · MA' +
        TA.esc(String(params.fast)) + '/' + TA.esc(String(params.slow)) + ' · ' +
        TA.esc(range.start || '') + ' ~ ' + TA.esc(range.end || '') + '</div>' +
      '<div class="bt-job-card-metrics">' +
        '<div><small>总收益</small><b class="' + (summary ? dirClass(summary.totalReturn) : '') + '">' +
          (summary ? rate(summary.totalReturn) : '—') + '</b></div>' +
        '<div><small>最大回撤</small><b>' + (summary ? rate(summary.maxDrawdown) : '—') + '</b></div>' +
        '<div><small>交易</small><b>' + (summary ? summary.tradeCount : '—') + '</b></div>' +
      '</div>' +
      '<div class="bt-job-card-date">创建 ' + TA.esc(shortTime(job.createdAt)) + '</div>' +
    '</article>';
  }

  function jobTable(jobs, emptyText) {
    if (!jobs.length) return '<div class="tbl-empty">' + TA.esc(emptyText) + '</div>';
    return '<div class="table-wrap bt-jobs-wrap"><table class="tbl bt-jobs-table"><thead><tr>' +
      '<th class="bt-col-status">状态</th><th class="bt-col-name">标的 / 规则</th><th class="bt-col-range">区间</th>' +
      '<th class="num bt-col-number">总收益</th><th class="num bt-col-number">最大回撤</th><th class="num bt-col-number">交易</th>' +
      '<th class="bt-col-date">创建</th><th class="bt-col-actions">操作</th>' +
      '</tr></thead><tbody>' + jobs.map(jobRow).join('') + '</tbody></table></div>' +
      '<div class="bt-jobs-mobile">' + jobs.map(jobCard).join('') + '</div>';
  }

  P.backtestList = function () {
    return {
      html:
        '<div class="crumbs"><a href="#/backtest">回测</a></div>' +
        '<div class="page-head"><div class="ph-left">' +
          '<div class="page-title">我的回测</div>' +
          '<div class="page-sub">真实任务由本机 Python 服务计算；页面只展示服务端保存的结果</div>' +
        '</div><div class="page-actions">' +
          '<a class="btn btn-default" href="#/backtest/compare">策略对比</a>' +
          '<a class="btn btn-primary" href="#/backtest/new" id="goNew">' + TA.icon('plus') + '新建回测</a>' +
        '</div></div>' +
        '<div class="card mb16"><div class="card-head"><span class="ct">真实回测任务</span>' +
          '<span class="ch-hint">数据源：腾讯财经前复权日线 · 失败不会回退演示数据</span></div>' +
          '<div class="card-body flush" id="btJobsHost"><div class="tbl-empty">正在读取本机回测任务…</div></div></div>',
      mount: function (root) {
        var host = root.querySelector('#btJobsHost');
        var disposed = function () { return !root.isConnected || !host || !host.isConnected; };
        var timer = null;
        function stop() { if (timer) { clearTimeout(timer); timer = null; } }
        function render(jobs) {
          if (disposed()) return;
          host.innerHTML = jobTable(jobs, '还没有真实回测任务。点右上角“新建回测”提交第一项。');
          var running = jobs.some(function (job) { return job.state === 'queued' || job.state === 'running'; });
          stop();
          if (running) timer = setTimeout(load, 1500);
        }
        function failure(error) {
          if (disposed()) return;
          stop();
          host.innerHTML = '<div class="notice danger" style="margin:12px"><span class="n-icon">' + TA.icon('alert') +
            '</span><div>本机回测服务不可用：' + TA.esc(error.message || '未知错误') +
            ' <button class="btn btn-ghost btn-sm" id="btRetry">重试</button></div></div>';
          var retry = root.querySelector('#btRetry');
          if (retry) retry.addEventListener('click', load);
        }
        function load() {
          stop();
          if (disposed()) return;
          TA.services.call('backtest.job.list', { limit: 50 }).then(function (data) {
            render((data && data.jobs) || []);
          }).catch(failure);
        }
        load();
      }
    };
  };

  /* ==========================================================
     4.2 新建回测
     ========================================================== */
  var FEE_DEFAULT = { commission: 2.5, stamp: 1, slippage: 0.1 };   // 万分之 / 千分之 / %
  var newState = null;

  /* ==========================================================
     4.2 新建回测（真实任务，有限 schema：单标的日线均线交叉）
     ========================================================== */
  var MA_RULE = 'ma_cross_v1';

  function newClientId() {
    return 'btq-' + Date.now().toString(36) + '-' + Math.random().toString(16).slice(2, 10);
  }

  function queueBody() {
    return '<div class="bt-queue">' +
      '<div class="tl-item" id="btQ1"><div class="tl-t">已创建任务</div><div class="tl-d" id="btQ1d">等待服务确认…</div></div>' +
      '<div class="tl-item" id="btQ2"><div class="tl-t">取数与计算</div><div class="tl-d" id="btQ2d">腾讯财经前复权日线 → 本地确定性引擎</div></div>' +
      '<div class="tl-item" id="btQ3"><div class="tl-t">保存结果与 Notebook</div><div class="tl-d" id="btQ3d">结果、净值、交易与日志写入本机</div></div>' +
      '<div class="notice" id="btQNotice" hidden></div>' +
      '<div class="row gap8" style="justify-content:flex-end;margin-top:12px">' +
        '<button class="btn btn-default" id="btQCancel">取消任务</button>' +
        '<button class="btn btn-default" id="btQClose">关闭</button></div></div>';
  }

  P.backtestNew = function () {
    var today = new Date(), from = new Date();
    from.setFullYear(today.getFullYear() - 2);
    var html =
      '<div class="crumbs"><a href="#/backtest">回测</a><span class="sep">/</span><span>新建回测</span></div>' +
      '<div class="page-head"><div class="ph-left">' +
        '<div class="page-title">新建回测</div>' +
        '<div class="page-sub">首版只支持一个固定规则：单只 A 股日线均线交叉，参数可调，代码不可任意执行</div>' +
      '</div><div class="page-actions"><a class="btn btn-default" href="#/backtest">取消</a></div></div>' +
      '<div class="editor-layout"><div>' +
        '<div class="card mb16"><div class="card-head"><span class="ct">标的与区间</span></div><div class="card-body">' +
          '<div class="row gap12 wrap">' +
            '<div style="flex:1;min-width:200px"><div class="field-label">股票代码 <span class="req">*</span></div>' +
              '<input class="input" id="btCode" inputmode="numeric" maxlength="6" value="600519" placeholder="例如 600519">' +
              '<div class="field-error">请输入六位沪深京 A 股代码</div></div>' +
            '<div style="flex:2;min-width:260px" class="field" id="fDate"><div class="field-label">回测区间 <span class="req">*</span></div>' +
              '<div class="row gap8 wrap"><input class="input" id="dateStart" type="date" value="' + fmt.date(from) + '" style="width:160px">' +
              '<span class="text-muted">~</span><input class="input" id="dateEnd" type="date" value="' + fmt.date(today) + '" style="width:160px">' +
              '<span class="chip-wrap"><span class="chip" data-range="1">近 1 年</span><span class="chip" data-range="3">近 3 年</span></span></div>' +
              '<div class="field-error">请填写完整日期，且结束日期晚于开始日期</div></div>' +
          '</div></div></div>' +
        '<div class="card mb16"><div class="card-head"><span class="ct">规则与资金</span>' +
          '<span class="ch-hint">信号收盘确认，下一交易日开盘成交；整手 100 股</span></div><div class="card-body">' +
          '<div class="row gap12 wrap">' +
            '<div style="flex:1;min-width:140px"><div class="field-label">快线 MA</div><input class="input" id="fast" type="number" min="2" max="120" value="5"></div>' +
            '<div style="flex:1;min-width:140px"><div class="field-label">慢线 MA</div><input class="input" id="slow" type="number" min="3" max="250" value="20"></div>' +
            '<div style="flex:1;min-width:180px"><div class="field-label">初始资金 <span class="req">*</span></div>' +
              '<div class="input-affix prefix"><span class="affix">¥</span><input class="input" id="capital" type="number" min="1000" step="1000" value="1000000"></div>' +
              '<div class="field-error">初始资金至少 1,000 元</div></div>' +
            '<div style="flex:1;min-width:180px"><div class="field-label">指数基准（可选）</div>' +
              '<select class="select" id="benchmark"><option value="">不对比指数</option></select>' +
              '<div class="text-xs muted mt8">首版只接通沪深300；指数为价格指数，不含分红与费用</div></div>' +
          '</div></div></div>' +
        '<div class="card mb16"><div class="card-head"><span class="ct">费用与滑点</span></div><div class="card-body">' +
          '<div class="row gap12 wrap">' +
            '<div style="flex:1;min-width:140px"><div class="field-label">佣金（bp，每边最低 5 元）</div><input class="input" id="commissionBps" type="number" min="0" max="100" step="0.5" value="3"></div>' +
            '<div style="flex:1;min-width:140px"><div class="field-label">印花税（bp，仅卖出）</div><input class="input" id="stampDutyBps" type="number" min="0" max="100" step="0.5" value="5"></div>' +
            '<div style="flex:1;min-width:140px"><div class="field-label">滑点（bp，双边）</div><input class="input" id="slippageBps" type="number" min="0" max="100" step="0.5" value="2"></div>' +
          '</div></div></div>' +
        '<div class="card mb16"><div class="card-head"><span class="ct">数据范围</span>' +
          '<span class="ch-hint">只使用日线快照里真实存在的字段；不在列表里的字段不要引用</span></div>' +
          '<div class="card-body" id="btDataScope"><div class="muted text-sm">正在读取数据范围…</div></div></div>' +
        '<div class="notice"><span class="n-icon">' + TA.icon('info') + '</span><div>' +
          '数据来自腾讯财经<b>前复权日线</b>；取数或校验失败会直接标记任务失败，<b>不会</b>回退演示数据。' +
          '未建模涨跌停、停牌与除权除息；结果不构成投资建议。</div></div>' +
        '<div class="sticky-actions"><span class="muted text-sm">' + TA.icon('clock') + ' 本机计算，通常几秒完成</span>' +
          '<span class="spacer"></span><button class="btn btn-primary" id="startBtn">' + TA.icon('play') + '开始回测</button></div>' +
      '</div>' +
      '<div class="preview-panel"><div class="pp-head"><div class="ct">配置摘要</div><div class="text-xs muted mt8" id="btSummary">—</div></div>' +
        '<div class="pp-body" id="btSummaryBody"></div>' +
        '<div class="card-foot col" style="align-items:stretch;gap:8px">' +
          '<button class="btn btn-primary btn-block" id="startBtn2">' + TA.icon('play') + '开始回测</button>' +
          '<button class="btn btn-default btn-block" id="resetAll">' + TA.icon('refresh') + '重置配置</button>' +
        '</div></div></div>';

    return {
      html: html,
      mount: function (root) {
        function $(id) { return root.querySelector('#' + id); }
        function field(id) { return root.querySelector('#' + id); }
        function number(id, fallback) { var v = Number(field(id).value); return isFinite(v) ? v : fallback; }

        function payload() {
          return {
            clientRequestId: newClientId(),
            code: String(field('btCode').value || '').trim(),
            start: field('dateStart').value,
            end: field('dateEnd').value,
            capital: number('capital', 1000000),
            fast: number('fast', 5),
            slow: number('slow', 20),
            commissionBps: number('commissionBps', 3),
            stampDutyBps: number('stampDutyBps', 5),
            slippageBps: number('slippageBps', 2),
            benchmark: field('benchmark').value || undefined
          };
        }

        function benchmarkName() {
          var select = field('benchmark');
          if (!select || !select.value) return '不对比指数';
          var option = select.options[select.selectedIndex];
          return option ? option.text : select.value;
        }

        function summary() {
          var p = payload();
          $('btSummary').textContent = p.code + ' · ' + p.start + ' ~ ' + p.end;
          $('btSummaryBody').innerHTML =
            '<div class="pp-row"><span>规则</span><b>MA' + TA.esc(String(p.fast)) + ' / MA' + TA.esc(String(p.slow)) + ' 交叉</b></div>' +
            '<div class="pp-row"><span>成交</span><b>次日开盘 · 整手</b></div>' +
            '<div class="pp-row"><span>资金</span><b>' + money(p.capital) + '</b></div>' +
            '<div class="pp-row"><span>费用</span><b>' + p.commissionBps + ' / ' + p.stampDutyBps + ' / ' + p.slippageBps + ' bp</b></div>' +
            '<div class="pp-row"><span>指数基准</span><b>' + TA.esc(benchmarkName()) + '</b></div>' +
            '<div class="pp-row"><span>数据</span><b>腾讯前复权日线</b></div>';
        }

        function validate(p) {
          root.querySelectorAll('.field.invalid').forEach(function (f) { f.classList.remove('invalid'); });
          var ok = true;
          if (!/^\d{6}$/.test(p.code)) { $('btCode').closest('.card-body').querySelectorAll('.field-error').forEach(function (e) { e.style.display = ''; }); ok = false; }
          if (!p.start || !p.end || new Date(p.end) <= new Date(p.start)) { $('fDate').classList.add('invalid'); ok = false; }
          if (!(p.capital >= 1000)) { $('capital').closest('div').classList.add('invalid'); ok = false; }
          if (!(p.fast >= 2 && p.slow > p.fast)) { ok = false; TA.ui.toast({ title: '快线需小于慢线', desc: '例如 5 / 20', type: 'error' }); }
          if (!/^\d{6}$/.test(p.code)) TA.ui.toast({ title: '请输入六位 A 股代码', type: 'error' });
          else if (!ok && p.start && p.end) TA.ui.toast({ title: '请检查回测区间与资金', type: 'error' });
          return ok;
        }

        function setBusy(busy) {
          ['startBtn', 'startBtn2'].forEach(function (id) { var b = $(id); if (b) b.disabled = busy; });
        }

        function openQueue(jobId) {
          TA.ui.modal({
            title: '回测任务', sub: jobId, size: 'sm', maskClose: false, body: queueBody(),
            onMount: function (node, close) {
              var stopped = false, timer = null;
              function step(id, state, text) {
                var item = node.querySelector(id);
                if (!item) return;
                item.classList.toggle('done', state === 'done');
                item.classList.toggle('active', state === 'active');
                var detail = item.querySelector('.tl-d');
                if (text) detail.textContent = text;
              }
              function stop() { stopped = true; if (timer) clearTimeout(timer); }
              function fail(job) {
                stop();
                var notice = node.querySelector('#btQNotice');
                notice.hidden = false;
                notice.className = 'notice danger';
                notice.innerHTML = '<span class="n-icon">' + TA.icon('alert') + '</span><div>' +
                  TA.esc(((job.error || {}).message) || '回测失败') + '（' + TA.esc(((job.error || {}).code) || 'ERROR') + '）<br>' +
                  '<a href="#/backtest">返回列表</a> 可查看运行日志。</div>';
                setBusy(false);
              }
              function paint(job) {
                step('#btQ1', 'done', '已创建 ' + shortTime(job.createdAt));
                if (job.state === 'queued') { step('#btQ2', 'active', '排队中…'); return; }
                step('#btQ2', job.state === 'running' ? 'active' : 'done', job.state === 'running' ? '正在取数并计算…' : '已完成');
                if (job.state === 'succeeded') step('#btQ3', 'active', '正在保存结果与 Notebook…');
                else step('#btQ3', job.state === 'failed' ? 'active' : 'idle', job.state === 'succeeded' ? '' : '等待计算完成');
              }
              function tick() {
                if (stopped || !node.isConnected) return;
                TA.services.call('backtest.job.get', { id: jobId }).then(function (data) {
                  if (stopped || !node.isConnected) return;
                  var job = data.job;
                  paint(job);
                  if (job.state === 'succeeded') {
                    stop();
                    close();
                    TA.router.go('/backtest/report/' + jobId);
                    return;
                  }
                  if (job.state === 'failed' || job.state === 'cancelled') return fail(job);
                  timer = setTimeout(tick, 1200);
                }).catch(function (error) { fail({ error: { message: error.message, code: error.code } }); });
              }
              node.querySelector('#btQClose').addEventListener('click', function () { stop(); close(); });
              node.querySelector('#btQCancel').addEventListener('click', function () {
                TA.services.call('backtest.job.cancel', { id: jobId }).then(function () { stop(); close(); TA.router.reload(); })
                  .catch(function (error) { TA.ui.toast({ title: '取消失败：' + error.message, type: 'error' }); });
              });
              tick();
            }
          });
        }

        function submit() {
          var p = payload();
          if (!validate(p)) return;
          setBusy(true);
          TA.services.call('backtest.job.create', p).then(function (data) {
            if (!data || !data.job || !data.job.jobId) throw new Error('回测服务返回无效任务');
            openQueue(data.job.jobId);
          }).catch(function (error) {
            setBusy(false);
            TA.ui.toast({ title: '无法创建回测', desc: (error.detail && error.detail.message) || error.message, type: 'error' });
          });
        }

        ['btCode', 'dateStart', 'dateEnd', 'capital', 'fast', 'slow', 'commissionBps', 'stampDutyBps', 'slippageBps']
          .forEach(function (id) { field(id).addEventListener('input', summary); });
        field('benchmark').addEventListener('change', summary);
        root.querySelectorAll('.chip[data-range]').forEach(function (chip) {
          chip.addEventListener('click', function () {
            var years = Number(chip.getAttribute('data-range'));
            var end = new Date(), begin = new Date();
            begin.setFullYear(end.getFullYear() - years);
            field('dateStart').value = fmt.date(begin);
            field('dateEnd').value = fmt.date(end);
            summary();
          });
        });
        // Render the machine-readable data scope so users see what can and cannot be
        // computed before they submit a strategy.
        TA.services.call('backtest.status').then(function (data) {
          var select = root.querySelector('#benchmark');
          if (select && data && Array.isArray(data.benchmarks)) {
            var current = select.value;
            select.innerHTML = '<option value="">不对比指数</option>' + data.benchmarks.map(function (item) {
              return '<option value="' + TA.esc(item.id) + '">' + TA.esc(item.name) + '</option>';
            }).join('');
            select.value = data.benchmarks.some(function (item) { return item.id === current; }) ? current : '';
            summary();
          }
          var box = root.querySelector('#btDataScope');
          var contract = data && data.contract;
          if (!box || !contract || !contract.fields) return;
          var fields = contract.fields.map(function (field) {
            return '<li><b>' + TA.esc(field.label) + '</b> · ' + TA.esc(field.unit) +
              (field.adjustment && field.adjustment !== '—' ? ' · ' + TA.esc(field.adjustment) : '') +
              (field.used ? ' · <span class="tag green">本次使用</span>' : '') + '</li>';
          }).join('');
          var excluded = (contract.excluded || []).map(function (item) {
            return '<li>' + TA.esc(item.category) + '：' + TA.esc(item.examples) + '</li>';
          }).join('');
          box.innerHTML = '<div class="row gap12 wrap">' +
            '<div style="flex:1;min-width:260px"><b class="text-sm">可用字段</b><ul class="muted text-sm">' + fields + '</ul></div>' +
            '<div style="flex:1;min-width:260px"><b class="text-sm">不在数据范围（不要引用）</b><ul class="muted text-sm">' + excluded + '</ul></div>' +
            '</div>';
        }).catch(function () {
          var box = root.querySelector('#btDataScope');
          if (box) box.innerHTML = '<div class="muted text-sm">数据范围读取失败；本回测仍只使用日线开高低收与成交量。</div>';
        });
        $('startBtn').addEventListener('click', submit);
        $('startBtn2').addEventListener('click', submit);
        $('resetAll').addEventListener('click', function () { TA.router.reload(); });
        summary();
      }
    };
  };

  /* ==========================================================
     4.3 回测报告
     ========================================================== */
  /* ==========================================================
     4.3 回测报告：真实任务读取后端结果；旧 bt_1~bt_5 明确标为演示
     ========================================================== */
  function metricTile(label, value, cls) {
    return '<div style="flex:1;min-width:120px"><div class="text-xs muted">' + TA.esc(label) +
      '</div><div style="font-size:20px;font-weight:600;margin-top:4px" class="' + (cls || '') + '">' + TA.esc(value) + '</div></div>';
  }

  function reportHead(title, sub) {
    return '<div class="crumbs"><a href="#/backtest">回测</a><span class="sep">/</span><span>' + TA.esc(title) + '</span></div>' +
      '<div class="page-head"><div class="ph-left"><div class="page-title">' + TA.esc(title) + '</div>' +
      '<div class="page-sub">' + TA.esc(sub) + '</div></div><div class="page-actions" id="btReportActions">' +
      '<a class="btn btn-default" href="#/backtest">返回列表</a></div></div>';
  }

  function notFoundReport(id) {
    return { html: '<div class="crumbs"><a href="#/backtest">回测</a></div>' +
      '<div class="notice danger mt16"><span class="n-icon">' + TA.icon('alert') + '</span><div>未找到该回测（' + TA.esc(id) + '）。</div></div>' };
  }

  function removedExampleReport(id) {
    return { html: reportHead('示例已移除', id) +
      '<div class="notice warn mt16"><span class="n-icon">' + TA.icon('info') + '</span><div>' +
      '旧的合成数据示例 <b>' + TA.esc(id) + '</b> 已从回测列表移除，不再作为演示结果提供。' +
      '当前回测页只展示本机真实任务；如需验证，请新建一次真实回测。' +
      '<div class="mt12"><a class="btn btn-primary btn-sm" href="#/backtest/new">新建回测</a>' +
      '<a class="btn btn-default btn-sm ml8" href="#/backtest">返回我的回测</a></div></div></div>' };
  }

  function sourceLine(job) {
    var source = (job && job.source) || {};
    if (!/^sd_[0-9a-f]{12}$/.test(source.draftId || '')) return '';
    var version = source.draftVersion ? ' v' + TA.esc(String(source.draftVersion)) : '';
    var session = /^[\w-]{1,64}$/.test(source.sessionId || '') ? source.sessionId : '';
    var back = session ? ' · <a href="#/agent?run=' + encodeURIComponent('srv-' + session) + '">回到原对话追问</a>' : '';
    var strategy = source.strategyId
      ? ' · 原策略「' + TA.esc(String(source.strategyName || source.strategyId)) + '」' +
        (source.strategyVersion ? '（版本 ' + TA.esc(String(source.strategyVersion)) + '）' : '')
      : '';
    return '<div class="text-xs muted mt8">来源：投研智能助手策略草案' + version + strategy + ' · 确认编号 ' +
      TA.esc(String(source.confirmationId || '')) + back + '</div>';
  }

  function realReport(id, version) {
    return {
      html: reportHead('回测报告', id) + '<div id="btReportBody"><div class="card"><div class="card-body">正在读取回测结果…</div></div></div>',
      mount: function (root) {
        var body = root.querySelector('#btReportBody');
        var actions = root.querySelector('#btReportActions');
        var timer = null, stopped = false;
        function stop() { stopped = true; if (timer) { clearTimeout(timer); timer = null; } }
        function alive() { return !stopped && root.isConnected && body && body.isConnected; }

        function failureCard(title, detail, retry) {
          body.innerHTML = '<div class="notice danger"><span class="n-icon">' + TA.icon('alert') + '</span><div><b>' + TA.esc(title) + '</b><br>' +
            TA.esc(detail || '') + (retry ? ' <button class="btn btn-ghost btn-sm" id="btReportRetry">重试</button>' : '') + '</div></div>';
          var button = root.querySelector('#btReportRetry');
          if (button) button.addEventListener('click', load);
        }

        function waiting(job) {
          body.innerHTML = '<div class="card"><div class="card-body"><div class="row gap12"><span class="spinner"></span>' +
            '<div><b>' + TA.esc(JOB_STATE[job.state] || job.state) + '</b><div class="muted text-sm mt8">任务由本机服务执行；完成后自动刷新。</div>' +
            '<div class="text-xs muted mt8">' + TA.esc(job.jobId) + ' · ' + TA.esc(job.code || '') + '</div></div></div>' +
            '<div class="mt16"><button class="btn btn-default btn-sm" id="btCancelJob">取消任务</button></div></div></div>';
          var cancel = root.querySelector('#btCancelJob');
          if (cancel) cancel.addEventListener('click', function () {
            TA.services.call('backtest.job.cancel', { id: id }).then(function () { TA.router.reload(); })
              .catch(function (error) { TA.ui.toast({ title: '取消失败：' + error.message, type: 'error' }); });
          });
          timer = setTimeout(load, 1500);
        }

        function failureJob(job) {
          // The job is terminal: clear any pending poll, then keep the page alive so the
          // run log (loaded below) can still render.
          if (timer) { clearTimeout(timer); timer = null; }
          var error = job.error || {};
          failureCard('回测失败' + (error.code ? '（' + error.code + '）' : ''), error.message || '没有可用结果', false);
          TA.services.call('backtest.job.log', { id: id }).then(function (data) {
            if (!alive() || !data || !data.log) return;
            body.innerHTML += '<div class="card mt16"><div class="card-head"><span class="ct">运行日志</span></div>' +
              '<div class="card-body"><pre id="btLog" style="white-space:pre-wrap;font-size:12px;max-height:320px;overflow:auto;margin:0">' +
              TA.esc(String(data.log).slice(-8000)) + '</pre></div></div>';
          }).catch(function () {});
        }

        function render(job, result) {
          var metrics = result.metrics || {};
          var data = job.data || {};
          var index = result.index || null;
          var indexed = index && metrics.indexReturn !== undefined;
          var comparison = result.comparison || {};
          var notebook = job.notebook || {};
          var modified = notebook.modified === true || (notebook.workingSha256 && notebook.originalSha256 &&
            notebook.workingSha256 !== notebook.originalSha256);
          var experiments = Array.isArray(job.experiments) && job.experiments.length
            ? job.experiments : [{ version: 'v1', label: '原始版本', customCode: false }];
          var currentVersion = job.selectedVersion || 'v1';
          var currentExperiment = experiments.filter(function (item) { return item.version === currentVersion; })[0] ||
            experiments[0];
          var selectedExp = currentExperiment || {};
          var versionSelect = '<label class="text-xs muted">实验版本 <select id="btExperimentVersion">' +
            experiments.map(function (item) {
              return '<option value="' + TA.esc(item.version) + '"' + (item.version === currentVersion ? ' selected' : '') + '>' +
                TA.esc(item.label || item.version) + (item.customCode ? ' · 自定义代码' : '') + '</option>';
            }).join('') + '</select></label>';
          actions.innerHTML = versionSelect +
            '<a class="btn btn-default" href="#/backtest/code/' + id + (selectedExp.customCode ? '?version=' + encodeURIComponent(selectedExp.version) : '') + '">代码查看</a>' +
            '<button class="btn btn-default" id="btImportExperiment">保存 Lab 运行结果</button>' +
            '<button class="btn btn-default" id="btDownload">下载 Notebook</button>' +
            '<button class="btn btn-default" id="btSaveVersion">另存新版本</button>' +
            '<a class="btn btn-primary" href="#/backtest/new">新建回测</a>';
          var versionNote = selectedExp.customCode
            ? '<div class="notice mb16"><span class="n-icon">' + TA.icon('info') + '</span><div><b>自定义代码版本 ' +
              TA.esc(selectedExp.label || selectedExp.version) + '。</b>以下指标来自你在 Lab 中修改并运行后导入的 Notebook，' +
              '不是后端原始引擎重算；参数/费用栏仍显示原始任务参数，自定义代码的实际参数以 Notebook 为准。' +
              '原始版本和原始结果仍保留。</div></div>'
            : '';
          body.innerHTML = versionNote +
            '<div class="card mb16"><div class="card-head"><span class="ct">本次运行' +
              (selectedExp.customCode ? ' · ' + TA.esc(selectedExp.label || selectedExp.version) : '') + '</span>' +
              '<span class="ch-hint">' + (selectedExp.customCode ? '自定义代码 · ' +
                (selectedExp.matchesOriginal ? '结果与原始一致' : '结果与原始不同') :
                (modified ? '工作副本已修改，结果仍对应原始版本' : '原始版本')) + '</span></div>' +
              '<div class="card-body"><div class="row gap12 wrap">' +
                metricTile('标的', String(job.code || '')) +
                metricTile('区间', (job.range.start || '') + ' ~ ' + (job.range.end || '')) +
                metricTile('规则', 'MA' + (job.params.fast || '') + '/' + (job.params.slow || '')) +
                metricTile('费用', (job.params.commissionBps || 0) + '/' + (job.params.stampDutyBps || 0) + '/' + (job.params.slippageBps || 0) + 'bp') +
              '</div><div class="text-xs muted mt8">使用字段：' + TA.esc((data.fields || ['date', 'open', 'close']).join(' / ')) + '</div>' +
              '<div class="text-xs muted mt12">数据：' + TA.esc(data.source || '') + ' · ' + TA.esc(data.adjustment || '') +
                ' · 起始 ' + TA.esc((data.returned || {}).first || '') + ' · 截止 ' + TA.esc(data.asOf || '') +
                ' · 抓取 ' + TA.esc(shortTime(data.retrievedAt)) +
                ' · ' + TA.esc(String(data.barCount || '')) + ' 条（区间内 ' + TA.esc(String((data.returned || {}).inRangeBars || '')) + '）</div>' +
              '<div class="text-xs muted mt8">数据 hash ' + TA.esc(String(data.hash || '').slice(0, 16)) +
                ' · 结果 hash ' + TA.esc(String(result.resultHash || '').slice(0, 16)) +
                ' · 引擎 ' + TA.esc((job.versions || {}).engine || '') + '</div>' +
              (indexed ? '<div class="text-xs muted mt8"><b>指数基准：' + TA.esc(index.name) + '</b> · ' +
                TA.esc(index.adjustment || '') + ' · ' + TA.esc(index.source || '') +
                ' · 截止 ' + TA.esc(index.asOf || '') + ' · 快照 hash ' + TA.esc(String(index.hash || '').slice(0, 16)) +
                ' · 比较区间 ' + TA.esc(comparison.start || '') + ' ~ ' + TA.esc(comparison.end || '') +
                ' · 指数为价格指数，不含成分分红与费用</div>' : '') +
              sourceLine(job) + '</div></div>' +
            '<div class="card mb16"><div class="card-head"><span class="ct">核心指标</span>' +
              '<span class="ch-hint">不含样本外检验，不构成投资建议</span></div><div class="card-body">' +
              '<div class="row gap12 wrap">' +
                metricTile('总收益', rate(metrics.totalReturn), dirClass(metrics.totalReturn)) +
                metricTile('年化', rate(metrics.annualizedReturn), dirClass(metrics.annualizedReturn)) +
                metricTile('最大回撤', rate(metrics.maxDrawdown)) +
                metricTile('同标的买入持有', rate(metrics.benchmarkReturn), dirClass(metrics.benchmarkReturn)) +
                (indexed ? metricTile('指数（' + index.name + '）', rate(metrics.indexReturn), dirClass(metrics.indexReturn)) : '') +
                (indexed ? metricTile('策略相对指数', pp(metrics.returnDifferencePct), dirClass(metrics.returnDifferencePct)) : '') +
                metricTile('交易笔数', String(metrics.tradeCount)) +
                metricTile('胜率', rate(metrics.winRate, 1)) +
                metricTile('持仓天数', String(metrics.exposureDays)) +
                metricTile('期末权益', money(metrics.finalEquity)) +
              '</div></div></div>' +
            '<div class="card mb16"><div class="card-head"><span class="ct">净值曲线</span>' +
              '<span class="ch-hint">' + (indexed ? '策略 / 同标的买入持有 / 指数基准' : '策略（蓝） / 买入持有基准（灰）') + '</span></div>' +
              '<div class="card-body"><div id="btEquityChart" style="height:300px"></div></div></div>' +
            '<div class="card mb16"><div class="card-head"><span class="ct">成交明细</span>' +
              '<span class="ch-hint">共 ' + (result.trades || []).length + ' 笔</span></div><div class="card-body flush">' +
              (result.trades && result.trades.length ? '<div class="table-wrap"><table class="tbl"><thead><tr>' +
                '<th>买入日</th><th>买入价</th><th>卖出日</th><th>卖出价</th><th>股数</th><th>持有</th><th>盈亏</th><th>收益率</th>' +
                '</tr></thead><tbody>' + result.trades.slice(0, 300).map(function (trade) {
                  return '<tr><td>' + TA.esc(trade.entryDate) + '</td><td class="num">' + Number(trade.entryPrice).toFixed(2) +
                    '</td><td>' + TA.esc(trade.exitDate) + '</td><td class="num">' + Number(trade.exitPrice).toFixed(2) +
                    '</td><td class="num">' + trade.shares + '</td><td class="num">' + trade.holdDays + '</td>' +
                    '<td class="num ' + dirClass(trade.pnl) + '">' + money(trade.pnl) + '</td>' +
                    '<td class="num ' + dirClass(trade.returnPct) + '">' + rate(trade.returnPct) + '</td></tr>';
                }).join('') + '</tbody></table></div>' : '<div class="tbl-empty">区间内没有完成一笔交易</div>') +
              (result.openPosition ? '<div class="card-body"><b>期末仍持仓：</b>' + TA.esc(result.openPosition.entryDate) +
                ' · ' + Number(result.openPosition.entryPrice).toFixed(2) + ' × ' + result.openPosition.shares + ' 股</div>' : '') +
              '</div></div>' +
            (result.notes && result.notes.length ? '<div class="notice warn mb16"><span class="n-icon">' + TA.icon('alert') +
              '</span><div>' + result.notes.map(function (line) { return TA.esc(line); }).join('<br>') + '</div></div>' : '') +
            '<div class="card mb16"><div class="card-head"><span class="ct">已知限制</span></div><div class="card-body"><ul class="muted text-sm">' +
              (result.limits || []).map(function (line) { return '<li>' + TA.esc(line) + '</li>'; }).join('') + '</ul></div></div>' +
            '<div class="card"><div class="card-head"><span class="ct">运行日志</span></div><div class="card-body"><pre id="btLog" style="white-space:pre-wrap;font-size:12px;max-height:240px;overflow:auto;margin:0">读取中…</pre></div></div>';

          var chart = root.querySelector('#btEquityChart');
          if (chart && TA.charts && result.equity && result.equity.length) {
            var palette = TA.charts.colors.palette;
            var series = [
              { name: '策略', data: result.equity.map(function (point) { return point.equity; }), color: palette[0] },
              { name: '同标的买入持有', data: result.equity.map(function (point) { return point.benchmark; }), color: palette[3] }
            ];
            if (indexed) series.push({ name: index.name, data: result.equity.map(function (point) { return point.index; }),
              color: palette[4] || palette[2] });
            TA.charts.line(chart, {
              height: 300,
              labels: result.equity.map(function (point) { return point.date; }),
              series: series,
              formatY: function (value) { return (value / 10000).toFixed(1) + '万'; }
            });
          }
          var versionBox = root.querySelector('#btExperimentVersion');
          if (versionBox) versionBox.addEventListener('change', function () {
            TA.router.go('/backtest/report/' + id + (versionBox.value && versionBox.value !== 'v1'
              ? '?version=' + encodeURIComponent(versionBox.value) : ''));
          });
          var importExperiment = root.querySelector('#btImportExperiment');
          if (importExperiment) importExperiment.addEventListener('click', function () {
            importExperiment.disabled = true;
            TA.services.call('backtest.experiment.import', { id: id }).then(function (data) {
              var version = data && data.experiment && data.experiment.version;
              if (!version) throw new Error('服务未返回新版本');
              TA.ui.toast({ title: '已保存实验版本 ' + version,
                desc: '原始版本与原始结果未被覆盖；正在切换到新版本。', type: 'success' });
              TA.router.go('/backtest/report/' + id + '?version=' + encodeURIComponent(version));
            }).catch(function (error) {
              importExperiment.disabled = false;
              var detail = error && error.detail && typeof error.detail === 'object' ? error.detail : {};
              TA.ui.toast({ title: '没有保存实验版本',
                desc: (detail.message || error.message || '请先在 Lab 修改并运行当前 Notebook，再重试。'),
                type: 'error' });
            });
          });
          var download = root.querySelector('#btDownload');
          if (download) download.addEventListener('click', function () {
            TA.services.call('backtest.notebook.download', { id: id }).then(function (data) {
              if (data && data.url) window.location.href = data.url;
            }).catch(function (error) { TA.ui.toast({ title: '下载失败：' + error.message, type: 'error' }); });
          });
          var saveVersion = root.querySelector('#btSaveVersion');
          if (saveVersion) saveVersion.addEventListener('click', function () {
            TA.services.call('backtest.notebook.version', { id: id, note: '用户另存' }).then(function () {
              TA.ui.toast({ title: '已另存新版本', desc: '原始 Notebook 与结果未被覆盖', type: 'success' });
              TA.router.reload();
            }).catch(function (error) { TA.ui.toast({ title: '保存失败：' + error.message, type: 'error' }); });
          });
          TA.services.call('backtest.job.log', { id: id }).then(function (data) {
            var log = root.querySelector('#btLog');
            if (log && data && typeof data.log === 'string') log.textContent = data.log.slice(-8000);
          }).catch(function () {});
        }

        function load() {
          if (alive()) timer = null;
          if (stopped || !root.isConnected) return;
          TA.services.call('backtest.experiment.get', { id: id, version: version || undefined }).then(function (data) {
            if (!alive()) return;
            if (!data || !data.result || !data.job) throw new Error('回测结果格式不正确');
            stop();
            render(data.job, data.result);
          }).catch(function (error) {
            if (!alive()) return;
            if (error.code === 'HTTP_409') {
              return TA.services.call('backtest.job.get', { id: id }).then(function (data) {
                if (!alive()) return;
                var job = data.job;
                if (job.state === 'queued' || job.state === 'running') return waiting(job);
                if (job.state === 'failed' || job.state === 'cancelled') return failureJob(job);
                failureCard('暂时没有结果', '任务状态为 ' + job.state, true);
              });
            }
            failureCard('无法读取回测结果', (error.detail && error.detail.message) || error.message, true);
          });
        }
        load();
      }
    };
  }

  P.backtestReport = function (params) {
    var id = String((params && params.id) || '');
    var version = String((params && params.version) || '');
    if (/^bt_[0-9a-f]{12}$/.test(id)) return realReport(id, version);
    if (/^bt_[1-5]$/.test(id)) return removedExampleReport(id);
    return notFoundReport(id);
  };

  /* ==========================================================
     4.4 可信度体检
     ========================================================== */
  P.backtestCred = function (params) {
    var id = params.id;
    var real = /^bt_[0-9a-f]{12}$/.test(String(id));
    if (!real) {
      return { html: '<div class="crumbs"><a href="#/backtest">回测</a></div>' +
        '<div class="notice ' + (/^bt_[1-5]$/.test(id) ? 'warn' : 'danger') + ' mt16"><span class="n-icon">' + TA.icon('info') + '</span><div>' +
        (/^bt_[1-5]$/.test(id) ? '该合成示例已移除，不再提供可信度体检。' : '未找到该回测（' + TA.esc(id) + '）。') + '</div></div>' };
    }
    return { html: '<div class="crumbs"><a href="#/backtest">回测</a></div>' +
      '<div class="notice mt16"><span class="n-icon">' + TA.icon('info') + '</span><div>' +
      '可信度体检尚未接入真实回测任务。请回到<a href="#/backtest/report/' + TA.esc(id) + '">回测报告</a>查看数据来源、样本区间与已知限制。</div></div>' };
  }

  P.backtestCompare = function () {
    var q = parseHashQuery();
    var all = TA.store.backtests();
    if (q.ids) {
      compareSel = q.ids.split(',').filter(function (x) { return x; });
    } else if (!compareSel.length && all.length) {
      compareSel = all.slice(0, 2).map(function (x) { return x.id; });
    }

    var html =
      '<div class="crumbs"><a href="#/backtest">回测</a><span class="sep">/</span><span>策略对比</span></div>' +
      '<div class="page-head"><div class="ph-left">' +
        '<div class="page-title">策略对比</div>' +
        '<div class="page-sub">并排比较多个回测的核心指标与收益曲线（最多选 4 个）</div>' +
      '</div><div class="page-actions">' +
        '<a class="btn btn-default" href="#/backtest/new">' + TA.icon('plus') + '新建回测</a>' +
      '</div></div>';

    html += '<div class="bt-compare-layout">' +
      '<div class="card bt-sel-panel"><div class="card-head"><span class="ct">选择回测</span>' +
        '<span class="ch-hint">已选 ' + compareSel.length + '/4</span></div>' +
        '<div class="card-body flush"><div class="bt-sel-list" id="selList">' +
          all.map(function (b) {
            var on = compareSel.indexOf(b.id) >= 0;
            return '<div class="bt-sel-card' + (on ? ' selected' : '') + '" data-id="' + b.id + '">' +
              '<span class="bt-check">' + (on ? TA.svg('check') : '') + '</span>' +
              '<span class="bt-sel-main"><span class="nm">' + TA.esc(b.name) + '</span>' +
                '<span class="cd muted">' + TA.esc(b.pool) + ' · ' + pct((b.metrics || {}).total) + '</span></span>' +
              (on ? '<span class="tag green">已选</span>' : '<span class="tag gray">可选</span>') +
            '</div>';
          }).join('') +
        '</div></div></div>' +
      '<div class="bt-cmp-result" id="cmpResult"></div>' +
    '</div>';

    return {
      html: html,
      mount: function (root) {
        function renderResult() {
          var sel = compareSel.map(function (id) {
            for (var i = 0; i < all.length; i++) { if (all[i].id === id) return all[i]; }
            return null;
          }).filter(function (x) { return x; });

          var box = root.querySelector('#cmpResult');
          if (sel.length < 2) {
            box.innerHTML = TA.ui.empty({
              icon: 'gitBranch', title: '至少选择 2 个回测',
              desc: '在左侧勾选至少 2 个回测，即可并排比较指标并叠加收益曲线。'
            });
            return;
          }

          // 最优值：每行取最大（回撤为负，最大=最浅，视为更优）
          var best = {};
          CMP_METRICS.forEach(function (mt) {
            var vals = sel.map(function (b) { return (b.metrics || {})[mt.key]; });
            best[mt.key] = Math.max.apply(null, vals);
          });

          var table = '<div class="table-wrap mb16"><table class="tbl"><thead><tr>' +
            '<th>指标</th>' + sel.map(function (b) {
              return '<th>' + TA.esc(b.name) + '</th>';
            }).join('') + '</tr></thead><tbody>' +
            CMP_METRICS.map(function (mt) {
              return '<tr><td class="muted">' + mt.title + '</td>' + sel.map(function (b) {
                var v = (b.metrics || {})[mt.key];
                var isBest = (v === best[mt.key]);
                return '<td class="num ' + (isBest ? 'bt-best' : '') + '">' + mt.fmt(v) + (isBest ? ' <span class="tag green">最优</span>' : '') + '</td>';
              }).join('') + '</tr>';
            }).join('') + '</tbody></table></div>';

          var chart = '<div class="card"><div class="card-head"><span class="ct">收益曲线叠加</span>' +
            '<span class="ch-hint">策略净值（起点归一化到 1）</span></div>' +
            '<div class="card-body"><div id="cmpChart" style="height:280px"></div></div></div>';

          box.innerHTML = table + chart;

          var palette = TA.charts.colors.palette;
          TA.charts.line(box.querySelector('#cmpChart'), {
            height: 280,
            series: sel.map(function (b, i) {
              return { name: b.name, data: b.equity, color: palette[i % palette.length] };
            }),
            labels: sel[0].labels, formatY: function (v) { return v.toFixed(2); }
          });
        }

        TA.on(root, 'click', '.bt-sel-card', function (e, t) {
          var id = t.getAttribute('data-id');
          var idx = compareSel.indexOf(id);
          if (idx >= 0) { compareSel.splice(idx, 1); }
          else {
            if (compareSel.length >= 4) { TA.ui.toast({ title: '最多对比 4 个回测', type: 'warn' }); return; }
            compareSel.push(id);
          }
          root.querySelectorAll('.bt-sel-card').forEach(function (c) {
            var on = compareSel.indexOf(c.getAttribute('data-id')) >= 0;
            c.classList.toggle('selected', on);
            c.querySelector('.bt-check').innerHTML = on ? TA.svg('check') : '';
            var tag = c.querySelector('.tag');
            tag.className = 'tag ' + (on ? 'green' : 'gray');
            tag.textContent = on ? '已选' : '可选';
          });
          root.querySelector('.ch-hint').textContent = '已选 ' + compareSel.length + '/4';
          renderResult();
        });

        renderResult();
      }
    };
  };

  /* 原生 JupyterLab 启动入口：这里只展示连接状态，编辑器由 Lab 提供。 */
  P.backtestCode = function (params) {
    var id = params.id;
    var experimentVersion = String((params && params.version) || '');
    if (/^bt_[1-5]$/.test(String(id))) {
      return { html: '<div class="crumbs"><a href="#/backtest">回测</a></div>' +
        '<div class="notice warn mt16"><span class="n-icon">' + TA.icon('info') + '</span><div>' +
        '旧的合成示例 <b>' + TA.esc(id) + '</b> 已移除，不再提供 Notebook 入口。' +
        '<div class="mt12"><a class="btn btn-primary btn-sm" href="#/backtest/new">新建真实回测</a></div></div></div>' };
    }
    return {
      html: '<div class="bt-lab-entry" id="btLabWorkspace"><header class="bt-lab-head"><div><a href="#/backtest">' + TA.icon('arrowLeft', 'sm') +
        '返回我的回测</a><h1>代码查看</h1><p>' + TA.esc(id) + '</p></div><div class="bt-lab-tools"><span class="bt-lab-label">JUPYTERLAB · NOTEBOOK</span>' +
        '<a class="btn btn-default btn-sm" id="btLabStandalone" target="_blank" rel="noopener" hidden>独立窗口打开</a></div></header>' +
        '<section class="bt-lab-connection" aria-labelledby="btLabTitle"><div class="bt-lab-mark" aria-hidden="true">' + TA.icon('fileText', 'lg') + '</div>' +
        '<h2 id="btLabTitle">正在打开 JupyterLab</h2><p id="btLabStatus" role="status">正在查找这次回测对应的 Notebook…</p>' +
        '<div class="bt-lab-meta"><span>回测 ID<strong>' + TA.esc(id) + '</strong></span><span>编辑器<strong>原生 JupyterLab</strong></span>' +
        (experimentVersion ? '<span>实验版本<strong>' + TA.esc(experimentVersion) + '</strong></span>' : '') +
        '<span>文件格式<strong>.ipynb</strong></span></div>' +
        '<p class="bt-lab-note">接入后直接进入完整的 JupyterLab 工作台，查看代码、参数和运行输出。</p>' +
        '<div class="bt-lab-actions"><button class="btn btn-default" id="btLabRetry" disabled>重新连接</button><a class="btn btn-primary" href="#/backtest">返回回测列表</a></div></section><div class="bt-lab-host" id="btLabHost"></div></div>',
      mount: function (root) {
        // main 会被路由复用；只允许当前页面实例及其最新请求挂载 Lab。
        var workspace = root.querySelector('#btLabWorkspace');
        var host = root.querySelector('#btLabHost');
        var requestVersion = 0;
        var retry = root.querySelector('#btLabRetry');
        function openLab() {
          var version = ++requestVersion;
          retry.disabled = true;
          root.querySelector('#btLabTitle').textContent = '正在打开 JupyterLab';
          root.querySelector('#btLabStatus').textContent = '正在查找这次回测对应的 Notebook…';
          TA.services.call('backtest.job.get', { id: id }).then(function (data) {
            if (!data || !data.job || !workspace.isConnected) return;
            var job = data.job;
            root.querySelector('.bt-lab-head p').textContent =
              (job.code || id) + ' · ' + ((job.range || {}).start || '') + ' ~ ' + ((job.range || {}).end || '');
          }).catch(function () {});
        TA.services.call('backtest.lab.open', { backtestId: id, version: experimentVersion || undefined }).then(function (result) {
            if (!workspace.isConnected || version !== requestVersion) return;
            if (!result || result.status !== 'ready' || result.backtestId !== id || !result.launchUrl) {
              throw new Error(result && result.message || '这次回测尚未关联可用的 Notebook');
            }
            var url = new URL(result.launchUrl, location.href);
            if (url.origin !== location.origin || !/^\/(?:jupyter\/)?lab\//.test(url.pathname) || url.username || url.password) {
              throw new Error('JupyterLab 地址配置无效，请检查后端配置');
            }
            workspace.classList.add('ready');
            var frame = document.createElement('iframe');
            frame.className = 'bt-lab-frame';
            frame.title = '原生 JupyterLab Notebook';
            frame.src = url.href;
            host.replaceChildren(frame);
            var standalone = root.querySelector('#btLabStandalone');
            standalone.href = url.href;
            standalone.hidden = false;
          }).catch(function (error) {
            if (!workspace.isConnected || version !== requestVersion) return;
            root.querySelector('#btLabTitle').textContent = error.code === 'HTTP_501' ? '项目 Lab 环境未就绪' : 'JupyterLab 尚未就绪';
            var hint = (error.detail && error.detail.hint) ||
              '先运行一次 `python setup_env.py lab`，再重新启动 `python main.py`；启动不会自动联网安装。';
            root.querySelector('#btLabStatus').textContent = error.code === 'HTTP_501'
              ? hint
              : (error.code === 'HTTP_404'
                ? '这次回测还没有生成 Notebook（任务可能未完成或已失败）。'
                : (error.message || '连接失败，请稍后重试'));
            retry.disabled = false;
          });
        }
        retry.addEventListener('click', openLab);
        openLab();
      }
    };
  };

})(window);
