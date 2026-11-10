/* ==========================================================
   pages/backtest-workbench.js — 回测工作台
   - 左侧：策略名称/版本、执行参数、结构化策略参数、可编辑 Python 代码、历史版本
   - 右侧：回测历史、实际参数快照、四类结果（净值/持仓/成交/日志）
   - 流程：校验 → 保存不可变版本 → 明确确认指定代码与参数 → 受控运行 → 同页新结果
   - 助手结果卡通过 TA.backtestWorkbench.openPanel(jobId) 复用同一结果组件
   所有收益与账本只来自服务端保存的任务结果，不在前端计算或补写。
   ========================================================== */
(function (global) {
  'use strict';
  var TA = global.TA, fmt = TA.fmt;
  var P = TA.pages = TA.pages || {};

  var ST = {
    strategy: null, strategies: [], status: null,
    editor: null, draftCode: '', savedCode: '', savedVersion: null,
    versions: [], exec: null, dirty: false,
    jobs: [], selectedId: '', job: null, context: null, result: null,
    requestToken: 0, pollTimer: 0, listTimer: 0, logText: '',
    disposed: false, mobileTab: 'code', running: false
  };
  var DEFAULT_TEMPLATE = [
    '"""均线交叉 · 单只 A 股日线（工作台示例）',
    '',
    'on_bar(ctx) 在每个交易日收盘后调用；ctx 下单会在下一交易日开盘成交。',
    '只使用 ctx 暴露的数据与方法，不读取文件/网络。',
    '"""',
    '',
    'STRATEGY_PARAMS = {',
    '    "fast": 5,',
    '    "slow": 20,',
    '}',
    '',
    '',
    'def on_bar(ctx):',
    '    fast = int(ctx.params.get("fast", 5))',
    '    slow = int(ctx.params.get("slow", 20))',
    '    fast_ma = ctx.ma(fast)',
    '    slow_ma = ctx.ma(slow)',
    '    if fast_ma is None or slow_ma is None:',
    '        return',
    '    if ctx.bars_available < slow + 1:',
    '        return',
    '    prev_fast = ctx.ma(fast, offset=1)',
    '    prev_slow = ctx.ma(slow, offset=1)',
    '    if prev_fast is None or prev_slow is None:',
    '        return',
    '    if prev_fast <= prev_slow and fast_ma > slow_ma:',
    '        if ctx.position["shares"] == 0:',
    '            ctx.order_target_percent(0.98)',
    '            ctx.decision("buy", "MA%d 上穿 MA%d" % (fast, slow))',
    '    elif prev_fast >= prev_slow and fast_ma < slow_ma:',
    '        if ctx.position["shares"] > 0:',
    '            ctx.order_target_percent(0)',
    '            ctx.decision("sell", "MA%d 下穿 MA%d" % (fast, slow))',
    ''
  ].join('\n');

  /* ---------------- 基础工具 ---------------- */
  function $(sel, root) { return (root || document).querySelector(sel); }
  function $$(root, sel) { return Array.prototype.slice.call(root.querySelectorAll(sel)); }
  function esc(s) { return TA.esc(s); }
  function num(v) { var n = Number(v); return isFinite(n) ? n : 0; }
  function money(v) {
    var n = Number(v);
    return '¥' + (isFinite(n) ? n.toLocaleString('zh-CN', { maximumFractionDigits: 0 }) : '—');
  }
  function pct(v, digits) {
    var n = Number(v);
    if (!isFinite(n)) return '—';
    return (n * 100).toFixed(digits === undefined ? 2 : digits) + '%';
  }
  function dirClass(v) { return Number(v) > 0 ? 'up' : (Number(v) < 0 ? 'down' : 'flat'); }
  function shortTime(value) { return String(value || '').replace('T', ' ').slice(0, 16); }
  function today() { return TA.fmt.date(new Date()); }
  function yearsAgo(n) { var d = new Date(); d.setFullYear(d.getFullYear() - n); return TA.fmt.date(d); }
  function defaultExec() {
    return { code: '600519', start: yearsAgo(2), end: today(), capital: 1000000,
      commissionBps: 3, stampDutyBps: 5, slippageBps: 2, benchmark: '' };
  }
  function stateLabel(state) {
    return ({ queued: '排队中', running: '运行中', succeeded: '已完成', failed: '失败',
      cancelled: '已取消' })[state] || state || '—';
  }
  function stateCls(state) {
    return ({ succeeded: 'ok', failed: 'bad', cancelled: 'muted', running: 'run', queued: 'queue' })[state] || 'muted';
  }
  function stageLabel(stage) {
    return ({ queued: '排队中', validating: '校验输入', fetching_data: '获取并冻结行情', running_strategy: '执行策略',
      writing_artifacts: '核对并写入结果', published: '结果已发布', succeeded: '结果已发布',
      failed: '运行失败', cancelled: '已取消' })[stage] || stage || '';
  }
  function strategyId() { return ST.strategy && ST.strategy.strategyId; }
  function currentPage(root, page) { return ST.root === root && ST.pageRoot === page && page && page.isConnected; }
  function storageKey(suffix) { return 'ta_wb_' + (strategyId() || 'none') + '_' + suffix; }
  function readLocal(key, fallback) {
    try { var raw = localStorage.getItem(key); return raw ? JSON.parse(raw) : fallback; } catch (e) { return fallback; }
  }
  function writeLocal(key, value) { try { localStorage.setItem(key, JSON.stringify(value)); } catch (e) { /* 忽略存储失败 */ } }
  function removeLocal(key) { try { localStorage.removeItem(key); } catch (e) { /* 忽略 */ } }
  function newClientId() {
    return 'wb-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
  }
  function errorText(error) {
    if (!error) return '未知错误';
    return (error.detail && (error.detail.message || error.detail.error)) || error.message || '请求失败';
  }
  function toast(title, type) { TA.ui.toast({ title: title, type: type || 'info' }); }

  /* ---------------- 策略参数与代码 ---------------- */
  /* 只解析 STRATEGY_PARAMS 中的标量字面量（不 eval 任意 Python）：支持单/双引号键与值、
     尾随逗号、数字/True/False/None；其它表达式视为不可同步，以源代码为准。 */
  function parseStrategyParams(code) {
    var match = /(^|\n)STRATEGY_PARAMS\s*=\s*(\{[\s\S]*?\})/.exec(String(code || ''));
    if (!match) return { ok: false, reason: '未找到 STRATEGY_PARAMS = { ... }' };
    var body = match[2].slice(1, -1);
    var values = {}, keys = [], invalid = false;
    var token = /(?:"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'|([A-Za-z_][A-Za-z0-9_]*))\s*:\s*(True|False|None|-?\d+(?:\.\d+)?|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')/g;
    var found;
    while ((found = token.exec(body))) {
      var key = found[1] !== undefined ? found[1].replace(/\\(.)/g, '$1') :
        (found[2] !== undefined ? found[2].replace(/\\(.)/g, '$1') : found[3]);
      var raw = found[4], value;
      if (raw === 'True') value = true;
      else if (raw === 'False') value = false;
      else if (raw === 'None') value = null;
      else if (/^-?\d/.test(raw)) value = Number(raw);
      else {
        try {
          value = raw.charAt(0) === '"' ? JSON.parse(raw) : raw.slice(1, -1).replace(/\\(.)/g, '$1');
        } catch (error) { invalid = true; continue; }
      }
      values[key] = value; keys.push(key);
    }
    token.lastIndex = 0;
    var stripped = body.replace(token, '').replace(/[\s,]/g, '');
    if (invalid || stripped) return { ok: false, reason: 'STRATEGY_PARAMS 含暂不支持解析的表达式' };
    if (!keys.length) return { ok: false, reason: 'STRATEGY_PARAMS 中没有可同步的标量参数' };
    return { ok: true, values: values, keys: keys, block: match[2] };
  }

  function replaceStrategyParams(code, values) {
    var parsed = parseStrategyParams(code);
    if (!parsed.ok) return code;
    var lines = parsed.keys.map(function (key) {
      var value = values[key];
      var literal = value === null ? 'None' : typeof value === 'boolean' ? (value ? 'True' : 'False') : JSON.stringify(value);
      return '    ' + JSON.stringify(key) + ': ' + literal;
    });
    return String(code).replace(parsed.block, '{\n' + lines.join(',\n') + '\n}');
  }
  function formatValue(value) {
    if (typeof value === 'number') return String(value);
    if (typeof value === 'boolean') return value ? 'True' : 'False';
    if (value === null) return 'None';
    return String(value);
  }

  /* ---------------- 提示对话框 ---------------- */
  var dialog = null;
  function closeDialog() {
    if (dialog && dialog.parentNode) dialog.parentNode.removeChild(dialog);
    dialog = null;
  }
  function openDialog(options) {
    closeDialog();
    dialog = document.createElement('div');
    dialog.className = 'wb-modal-backdrop';
    dialog.innerHTML = '<div class="wb-modal" role="dialog" aria-modal="true" aria-label="' + esc(options.title) + '">' +
      '<div class="wb-modal-head"><b>' + esc(options.title) + '</b><button type="button" class="wb-icon-btn" data-wb-dialog-close aria-label="关闭">×</button></div>' +
      '<div class="wb-modal-body">' + (options.body || '') + '</div>' +
      '<div class="wb-modal-foot">' +
        '<button type="button" class="btn btn-ghost btn-sm" data-wb-dialog-close>' + esc(options.cancelLabel || '取消') + '</button>' +
        (options.confirmLabel ? '<button type="button" class="btn btn-primary btn-sm" id="wbDialogConfirm">' + esc(options.confirmLabel) + '</button>' : '') +
      '</div></div>';
    (TA.$('#overlayRoot') || document.body).appendChild(dialog);
    $$(dialog, '[data-wb-dialog-close]').forEach(function (button) {
      button.onclick = function () { closeDialog(); if (options.onCancel) options.onCancel(); };
    });
    var confirm = dialog.querySelector('#wbDialogConfirm');
    if (confirm) confirm.onclick = function () {
      confirm.disabled = true;
      options.onConfirm(function () { if (confirm) confirm.disabled = false; });
    };
    return dialog;
  }

  /* ---------------- 编辑器（可替换为 TA.workbenchEditor） ---------------- */
  function createEditor(container, options) {
    if (TA.workbenchEditor && typeof TA.workbenchEditor.create === 'function') {
      return TA.workbenchEditor.create(container, options);
    }
    /* 降级：后端组件未加载时仍允许编辑，但不提供高级高亮 */
    container.innerHTML = '<textarea class="wb-editor-fallback" spellcheck="false" aria-label="' +
      esc(options.ariaLabel || '策略代码') + '"></textarea>';
    var textarea = container.querySelector('textarea');
    textarea.value = options.value || '';
    if (options.readOnly) textarea.readOnly = true;
    textarea.addEventListener('input', function () { if (options.onChange) options.onChange(textarea.value); });
    return {
      getValue: function () { return textarea.value; },
      setValue: function (value) { textarea.value = value; },
      setErrors: function (errors) {
        textarea.classList.toggle('has-error', !!(errors && errors.length));
        textarea.title = (errors || []).map(function (error) { return (error.line || '?') + ': ' + error.message; }).join('\n');
      },
      clearErrors: function () { textarea.classList.remove('has-error'); textarea.title = ''; },
      setDirty: function () {},
      setReadOnly: function (value) { textarea.readOnly = !!value; },
      focus: function () { textarea.focus(); },
      destroy: function () { if (textarea.parentNode) textarea.parentNode.removeChild(textarea); }
    };
  }

  /* ---------------- 结果组件（可替换为 TA.backtestResults） ---------------- */
  function renderResults(container, options) {
    if (TA.backtestResults && typeof TA.backtestResults.render === 'function') {
      TA.backtestResults.render(container, options);
      return;
    }
    /* 降级：只呈现服务端结果的关键可用字段，不补造数据 */
    var result = options.result || {};
    var metrics = result.metrics || {};
    var ledger = result.ledger;
    var availability = options.availability || {};
    var html = '';
    if (availability.ledger === false) {
      html += '<div class="wb-availability warn">此历史版本未记录持仓快照/逐笔成交/策略日志；以下只展示该版本已有的净值与完成交易。</div>';
    }
    html += '<div class="wb-metrics-grid">' +
      '<div><span>总收益</span><b class="' + dirClass(metrics.totalReturn) + '">' + pct(metrics.totalReturn) + '</b></div>' +
      '<div><span>最大回撤</span><b>' + pct(metrics.maxDrawdown) + '</b></div>' +
      '<div><span>年化</span><b>' + pct(metrics.annualizedReturn) + '</b></div>' +
      '<div><span>夏普</span><b>' + (metrics.sharpe === undefined ? '—' : num(metrics.sharpe).toFixed(2)) + '</b></div>' +
      '<div><span>期末权益</span><b>' + money(metrics.finalEquity) + '</b></div>' +
      '<div><span>成交/往返</span><b>' + (metrics.fillCount === undefined ? '—' : metrics.fillCount) + ' / ' +
        (metrics.roundTripCount === undefined ? (metrics.tradeCount === undefined ? '—' : metrics.tradeCount) : metrics.roundTripCount) + '</b></div>' +
      '</div>';
    if (ledger) {
      html += '<div class="wb-fallback-note">已加载账本：' + (ledger.fills || []).length + ' 笔成交、' +
        (ledger.positions || []).length + ' 个持仓快照、' + (ledger.decisions || []).length + ' 条策略决策。</div>';
    }
    container.innerHTML = html;
  }
  function destroyResults(container) {
    if (TA.backtestResults && typeof TA.backtestResults.destroy === 'function') TA.backtestResults.destroy(container);
  }

  /* ---------------- 页面骨架 ---------------- */
  P.backtestWorkbench = function (params) {
    var query = (params && params.$query) || {};
    var html = '<div class="wb-page" id="wbPage">' +
      '<header class="wb-hero wb-object-header">' +
        '<a class="wb-back-icon" href="#/backtest" title="返回历史回测" aria-label="返回历史回测"><svg viewBox="0 0 20 20" aria-hidden="true"><path d="m11 5-5 5 5 5M6 10h10"/></svg></a>' +
        '<span class="wb-header-rule" aria-hidden="true"></span>' +
        '<div class="wb-object-identity"><button type="button" class="wb-strategy-trigger" id="wbStrategyTrigger" aria-label="切换策略" disabled><span>正在读取策略</span></button>' +
          '<h1 class="wb-sr-only" id="wbStrategyTitle">回测工作台</h1>' +
          '<div class="wb-object-state"><span class="wb-version-tag" id="wbVersionChip">未保存</span>' +
          '<span class="wb-save-state" id="wbSavedState"><i></i>已保存</span>' +
          '<span class="wb-chip wb-chip-warn" id="wbDirtyChip" hidden>未保存草稿</span></div></div>' +
        '<div class="wb-object-tools"><details class="wb-strategy-info"><summary title="策略说明与版本信息" aria-label="策略说明与版本信息"><svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="10" cy="10" r="7"/><path d="M10 9v5M10 6v.3"/></svg></summary><div class="wb-info-popover">' +
          '<p class="wb-sub" id="wbStrategyDesc"></p><p class="wb-meta" id="wbSourceMeta"></p></div></details>' +
          '<details class="wb-advanced" id="wbAdvanced"><summary aria-label="高级研究" title="高级研究"><svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="4" cy="10" r="1"/><circle cx="10" cy="10" r="1"/><circle cx="16" cy="10" r="1"/></svg></summary>' +
            '<div class="wb-advanced-body"><p class="wb-advanced-eyebrow">高级研究</p>' +
              '<a class="wb-advanced-link" id="wbNotebook" target="_blank" rel="noopener" aria-disabled="true">导出 Notebook</a>' +
              '<button type="button" class="wb-advanced-link" id="wbLab">打开 JupyterLab</button>' +
              '<p class="wb-advanced-hint" id="wbLabHint">高级研究</p></div>' +
          '</details></div>' +
      '</header>' +
      '<div class="wb-mobile-tabs" id="wbMobileTabs" role="tablist" aria-label="工作台区域">' +
        '<button type="button" role="tab" data-wb-mobile="code" class="active">代码与参数</button>' +
        '<button type="button" role="tab" data-wb-mobile="result">回测结果</button>' +
      '</div>' +
      '<div class="wb-split wb-mobile-code" id="wbSplit">' +
        '<section class="wb-card wb-left" aria-label="策略代码与参数">' +
          '<div class="wb-card-top">' +
            '<div class="wb-tabs" role="tablist">' +
              '<button type="button" data-wb-tab="code" class="active">参数设置</button>' +
              '<button type="button" data-wb-tab="versions">历史版本</button>' +
            '</div>' +
            '<div class="wb-editor-actions">' +
          '<button type="button" class="wb-btn wb-btn-light" id="wbSave">保存版本</button>' +
          '<button type="button" class="wb-btn wb-btn-dark" id="wbRun">' +
            '<svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true" fill="currentColor"><path d="M4.5 2.8v10.4L13 8 4.5 2.8z"/></svg>' +
            '运行回测</button>' +
            '</div>' +
          '</div>' +
          '<div class="wb-pane" data-wb-pane="code">' +
            '<div class="wb-parambar"><div class="wb-exec" id="wbExecParams"></div>' +
            '<details class="wb-param-details" id="wbParamDetails"><summary>更多参数 ⌄</summary><div class="wb-param-popover">' +
              '<div class="wb-fee-params" id="wbFeeParams"></div><div class="wb-strategy" id="wbStrategyParams"></div>' +
            '</div></details></div>' +
            '<div class="wb-code-shell">' +
              '<div class="wb-code-head">' +
                '<span class="wb-code-title">策略代码</span>' +
                '<span class="wb-validate-state" id="wbValidateState">未校验</span>' +
                '<span class="wb-code-hint">Python</span>' +
                '<button type="button" class="wb-text-btn" id="wbValidate">校验</button>' +
              '</div>' +
              '<div class="wb-run-code" id="wbRunCode" hidden></div>' +
              '<div class="wb-editor-wrap" id="wbEditor"></div>' +
              '<div class="wb-errors" id="wbValidateErrors"></div>' +
            '</div>' +
          '</div>' +
          '<div class="wb-pane" data-wb-pane="versions" hidden>' +
            '<div class="wb-versions" id="wbVersions"></div>' +
          '</div>' +
        '</section>' +
        '<div class="wb-divider" id="wbDivider" role="separator" aria-orientation="vertical" tabindex="0" aria-label="拖动调整分栏"><span></span></div>' +
        '<section class="wb-col wb-right" aria-label="本策略回测与结果">' +
          '<div class="wb-history-bar wb-history-picker-bar"><div class="wb-history-caption"><span class="wb-history-label" id="wbHistoryLabel">本策略回测</span><span id="wbHistoryCount" class="wb-count"></span></div>' +
            '<div class="wb-history-list" id="wbHistoryList"><button type="button" class="wb-run-trigger" id="wbHistoryTrigger" aria-label="选择本策略回测" disabled><span>暂无回测</span></button></div>' +
            '<button type="button" class="wb-refresh-button" id="wbHistoryRefresh" aria-label="刷新本策略回测" title="刷新"><svg viewBox="0 0 20 20" aria-hidden="true"><path d="M16 7a6.5 6.5 0 1 0 .2 5M16 3v4h-4"/></svg></button></div>' +
          '<div class="wb-run-view" id="wbRunView">' +
            '<div class="wb-run-empty" id="wbRunEmpty">选择一次回测，或运行当前策略查看结果。</div>' +
            '<div id="wbRunContent" hidden>' +
              '<div class="wb-run-head" id="wbRunHead"></div>' +
              '<div class="wb-run-actions" id="wbRunActions"></div>' +
              '<div class="wb-availability" id="wbRunAvailability" hidden></div>' +
              '<div class="wb-results" id="wbResults"></div>' +
            '</div>' +
          '</div>' +
        '</section>' +
      '</div>' +
      '<div class="wb-toast" id="wbToast" role="status" hidden></div>' +
    '</div>';
    return { html: html, mount: mountWorkbench };
  };

  /* ---------------- 挂载与状态 ---------------- */
  function mountWorkbench(root) {
    if (ST.refs) {
      if (ST.refs.strategyPicker) ST.refs.strategyPicker.destroy();
      if (ST.refs.historyPicker) ST.refs.historyPicker.destroy();
    }
    var refs = {
      strategySelect: $('#wbStrategyTrigger', root), title: $('#wbStrategyTitle', root),
      desc: $('#wbStrategyDesc', root), meta: $('#wbSourceMeta', root),
      versionChip: $('#wbVersionChip', root), dirtyChip: $('#wbDirtyChip', root),
      validateBtn: $('#wbValidate', root), saveBtn: $('#wbSave', root), runBtn: $('#wbRun', root),
      advanced: $('#wbAdvanced', root), notebook: $('#wbNotebook', root), lab: $('#wbLab', root),
      labHint: $('#wbLabHint', root), execParams: $('#wbExecParams', root),
      strategyParams: $('#wbStrategyParams', root), editorWrap: $('#wbEditor', root),
      validateState: $('#wbValidateState', root), validateErrors: $('#wbValidateErrors', root),
      runCode: $('#wbRunCode', root),
      versions: $('#wbVersions', root), historyList: $('#wbHistoryList', root),
      historyCount: $('#wbHistoryCount', root), historyRefresh: $('#wbHistoryRefresh', root),
      runEmpty: $('#wbRunEmpty', root), runContent: $('#wbRunContent', root),
      runHead: $('#wbRunHead', root), runActions: $('#wbRunActions', root),
      availability: $('#wbRunAvailability', root), results: $('#wbResults', root),
      split: $('#wbSplit', root), divider: $('#wbDivider', root),
      mobileTabs: $('#wbMobileTabs', root), toast: $('#wbToast', root)
    };
    var pageRoot = root.querySelector('.wb-page') || root;
    ST.root = root; ST.pageRoot = pageRoot; ST.refs = refs; ST.disposed = false;
    ST.running = false; ST.loadingStrategy = false; ST.saveRequest = (ST.saveRequest || 0) + 1;
    ST.strategy = null; ST.savedVersion = null; ST.savedCode = ''; ST.draftCode = '';
    ST.selectedId = ''; ST.job = null; ST.context = null; ST.result = null; ST.requestToken++;
    ST.exec = readLocal('ta_wb_exec_global', defaultExec());
    var pickers = bindPickers(root, refs);
    bindGlobal(root, refs);
    bindSplit(pageRoot, refs, root);
    loadInitial(root, refs);
    /* 当前页面根节点被路由替换后清理；若状态已属于新的页面实例，则只停掉本页定时器，
       不能销毁新页面的编辑器（同一 document 内 hash 深链切换会创建新的挂载）。 */
    var ownCleanupTimer = global.setInterval(function () {
      if (!pageRoot.isConnected) pickers.forEach(function (picker) { picker.destroy(); });
      if (ST.disposed) { clearInterval(ownCleanupTimer); return; }
      if (ST.pageRoot !== pageRoot) {
        clearInterval(ownCleanupTimer);
        if (!pageRoot.isConnected) { try { destroyResults(refs.results); } catch (error) { /* 仅释放旧页面图表 */ } }
        return;
      }
      if (!pageRoot.isConnected) {
        clearInterval(ownCleanupTimer);
        ST.disposed = true;
        stopPolling();
        destroyEditor();
        try { destroyResults(refs.results); } catch (error) { /* 已有清理 */ }
        closeDialog();
      }
    }, 900);
  }

  function pickerChevron() { return '<svg class="wb-picker-chevron" viewBox="0 0 20 20" aria-hidden="true"><path d="m6 8 4 4 4-4"/></svg>'; }
  function pickerCheck() { return '<svg class="wb-picker-check" viewBox="0 0 20 20" aria-hidden="true"><path d="m5 10 3 3 7-7"/></svg>'; }
  function runRange(job) {
    var range = job.range || {};
    return (range.start || '—').replace(/-/g, '.') + ' — ' + (range.end || '—').replace(/-/g, '.');
  }
  function runReturn(job) {
    var value = job.summary && job.summary.totalReturn;
    var available = typeof value === 'number' && isFinite(value);
    return '<b class="wb-picker-return ' + (available ? dirClass(value) : '') + '">' + (available ? pct(value) : '—') + '</b>';
  }
  function bindPickers(root, refs) {
    refs.strategyPicker = TA.components.workbenchPicker(refs.strategySelect, {
      id: 'wbStrategyMenu', title: '切换策略', searchLabel: '搜索策略', unit: ' 个策略', width: 360,
      optionAttribute: 'data-wb-strategy', onSelect: function (id) { switchStrategy(root, id); },
      renderOption: function (item) {
        return '<span class="wb-strategy-option-icon"><svg viewBox="0 0 20 20" aria-hidden="true"><path d="m4 14 4-5 4 2 4-6M4 5v11h12"/></svg></span><span class="wb-picker-option-main"><b>' + esc(item.label) +
          '</b><span>' + esc(item.version ? '最新 v' + item.version + ' · ' : '') + item.count + ' 次回测</span></span>' + pickerCheck();
      },
      renderTrigger: function (button, item) {
        button.innerHTML = '<span class="wb-strategy-name">' + esc(item ? item.label : '选择策略') + '</span>' + pickerChevron();
      }
    });
    refs.historyPicker = TA.components.workbenchPicker($('#wbHistoryTrigger', root), {
      id: 'wbHistoryMenu', title: '回测记录', searchLabel: '搜索日期、区间或标的', unit: ' 次回测', width: 440, alignEnd: true,
      optionAttribute: 'data-wb-job', onSelect: function (id) { selectJob(root, id); },
      renderOption: function (item) {
        var job = item.job, version = job.strategy && job.strategy.version;
        return '<span class="wb-picker-option-main"><span class="wb-run-option-top"><b>' + esc(shortTime(job.createdAt)) + '</b>' +
          (version ? '<span class="wb-run-version">v' + version + '</span>' : '') +
          '<span class="wb-run-option-status ' + stateCls(job.state) + '"><i></i>' + esc(stateLabel(job.state)) + '</span></span>' +
          '<span class="wb-run-option-bottom"><span>' + esc(runRange(job)) + '</span><span class="wb-run-option-code">' + esc(job.code || (job.params || {}).code || '') + '</span></span></span>' +
          runReturn(job) + pickerCheck();
      },
      renderTrigger: function (button, item) {
        if (!item) { button.innerHTML = '<span class="wb-run-placeholder">尚无回测</span>' + pickerChevron(); return; }
        var job = item.job, version = job.strategy && job.strategy.version;
        button.innerHTML = '<span class="wb-run-trigger-main"><span><b>' + esc(shortTime(job.createdAt)) + '</b>' +
          (version ? '<span class="wb-run-version">v' + version + '</span>' : '') + '</span><small>' + esc(runRange(job)) + '</small></span>' +
          runReturn(job) + pickerChevron();
      }
    });
    return [refs.strategyPicker, refs.historyPicker];
  }
  function renderStrategyPicker(root) {
    if (!ST.refs.strategyPicker) return;
    var items = (ST.strategies || []).map(function (strategy) {
      var version = strategy.strategyId === strategyId() ? ST.savedVersion : strategy.latestVersion;
      return { id: strategy.strategyId, label: strategy.name, search: strategy.name,
        version: version && version.version,
        count: (ST.jobs || []).filter(function (job) { return job.strategy && job.strategy.strategyId === strategy.strategyId; }).length };
    });
    ST.refs.strategyPicker.update(items, strategyId());
  }

  function bindGlobal(root, refs) {
    refs.validateBtn.onclick = function () { validateCode(root, true); };
    refs.saveBtn.onclick = function () { saveVersion(root, { note: '工作台保存' }); };
    refs.runBtn.onclick = function () { openRunConfirm(root); };
    refs.historyRefresh.onclick = function () { loadJobs(root).then(function () { renderHistory(root); }); };
    $$(root, '[data-wb-tab]').forEach(function (button) {
      button.onclick = function () {
        $$(root, '[data-wb-tab]').forEach(function (b) { b.classList.toggle('active', b === button); });
        $$(root, '[data-wb-pane]').forEach(function (pane) {
          pane.hidden = pane.getAttribute('data-wb-pane') !== button.getAttribute('data-wb-tab');
        });
      };
    });
    $$(root, '[data-wb-mobile]').forEach(function (button) {
      button.onclick = function () {
        ST.mobileTab = button.getAttribute('data-wb-mobile');
        $$(root, '[data-wb-mobile]').forEach(function (b) { b.classList.toggle('active', b === button); });
        refs.split.classList.toggle('wb-mobile-code', ST.mobileTab === 'code');
        refs.split.classList.toggle('wb-mobile-result', ST.mobileTab === 'result');
      };
    });
    refs.notebook.addEventListener('click', function (event) {
      if (!refs.notebook.getAttribute('href') || refs.notebook.getAttribute('aria-disabled') === 'true') event.preventDefault();
    });
    refs.lab.onclick = function () { openLab(root); };
    refs.advanced.addEventListener('toggle', function () {
      if (refs.advanced.open) refreshAdvanced(root);
    });
  }

  function bindSplit(root, refs, mainRoot) {
    var saved = readLocal('ta_wb_split_v2', 46);
    root.style.setProperty('--wb-left', Math.min(72, Math.max(36, Number(saved) || 46)) + '%');
    var dragging = false;
    function onMove(event) {
      if (!dragging) return;
      var rect = refs.split.getBoundingClientRect();
      var percent = (event.clientX - rect.left) / rect.width * 100;
      percent = Math.min(72, Math.max(28, percent));
      root.style.setProperty('--wb-left', percent.toFixed(2) + '%');
      writeLocal('ta_wb_split_v2', Math.round(percent));
    }
    function stop() { dragging = false; refs.divider.classList.remove('dragging'); document.body.style.cursor = ''; }
    refs.divider.addEventListener('pointerdown', function (event) {
      dragging = true;
      refs.divider.classList.add('dragging');
      document.body.style.cursor = 'col-resize';
      refs.divider.setPointerCapture && refs.divider.setPointerCapture(event.pointerId);
      event.preventDefault();
    });
    refs.divider.addEventListener('pointermove', onMove);
    refs.divider.addEventListener('pointerup', stop);
    refs.divider.addEventListener('pointercancel', stop);
    refs.divider.addEventListener('dblclick', function () {
      root.style.setProperty('--wb-left', '46%'); writeLocal('ta_wb_split_v2', 46);
    });
  }

  /* ---------------- 初始化 ---------------- */
  function loadInitial(root, refs) {
    setStatus(root, '正在读取工作台接口与策略…');
    var page = ST.pageRoot;
    Promise.all([
      TA.services.call('backtest.workbench.status').catch(function (error) { throw error; }),
      TA.services.call('backtest.strategy.list').catch(function () { return []; }),
      TA.services.call('backtest.status').catch(function () { return null; }),
      TA.services.call('backtest.job.list', { limit: 100 }).catch(function () { return { jobs: [] }; })
    ]).then(function (values) {
      if (!currentPage(root, page)) return;
      ST.status = values[0] || {};
      ST.strategies = values[1] || [];
      ST.legacyStatus = values[2] || null;
      var query = TA.router.query();
      ST.jobs = (values[3] && values[3].jobs) || [];
      var openedJob = ST.jobs.filter(function (job) { return job.jobId === query.job; })[0];
      var wanted = (openedJob && openedJob.strategy && openedJob.strategy.strategyId) || query.strategy || readLocal('ta_wb_strategy', '');
      var chosen = ST.strategies.filter(function (item) { return item.strategyId === wanted; })[0] || ST.strategies[0];
      if (!chosen) return createDefaultStrategy(root);
      return loadStrategy(root, chosen.strategyId).then(function () {
        if (!currentPage(root, page) || strategyId() !== chosen.strategyId) return;
        setStatus(root, '');
        loadJobs(root).then(function () { if (currentPage(root, page) && strategyId() === chosen.strategyId) ensureSelection(root); });
      });
    }).catch(function (error) {
      if (!currentPage(root, page)) return;
      setStatus(root, '工作台接口暂不可用：' + errorText(error), true);
      refs.runEmpty.textContent = '后端工作台接口尚未就绪；页面不会用本地模拟数据替代真实回测。';
    });
  }

  function createDefaultStrategy(root) {
    var page = ST.pageRoot;
    var template = (ST.status && ST.status.template) || {};
    var payload = {
      name: template.name || '均线交叉工作台示例',
      description: template.description || '单只 A 股日线 · MA 快慢线交叉 · 收盘确认、下一交易日开盘成交',
      code: template.code || DEFAULT_TEMPLATE
    };
    return TA.services.call('backtest.strategy.create', payload).then(function (strategy) {
      if (!currentPage(root, page)) return;
      ST.strategies = [strategy];
      return loadStrategy(root, strategy.strategyId).then(function () {
        if (!currentPage(root, page) || strategyId() !== strategy.strategyId) return;
        setStatus(root, '');
        loadJobs(root).then(function () { if (currentPage(root, page) && strategyId() === strategy.strategyId) ensureSelection(root); });
      });
    });
  }

  function currentJobs() {
    var selected = (ST.jobs || []).find(function (job) { return job.jobId === ST.selectedId; });
    if (selected && selected.kind !== 'workbench') return [selected];
    return (ST.jobs || []).filter(function (job) { return job.kind === 'workbench' && job.strategy && job.strategy.strategyId === strategyId(); });
  }
  function clearSelection(root) {
    ST.requestToken++; ST.selectedId = ''; ST.job = null; ST.context = null; ST.result = null;
    destroyResults(ST.refs.results); ST.refs.results.innerHTML = '';
    ST.refs.runContent.hidden = true; ST.refs.runEmpty.hidden = false;
    ST.refs.runEmpty.textContent = '本策略尚无回测';
    ST.refs.runCode.hidden = true; renderHistory(root);
  }
  function ensureSelection(root) {
    var query = TA.router.query();
    var explicit = (ST.jobs || []).find(function (job) { return job.jobId === query.job; });
    if (explicit && (explicit.kind !== 'workbench' || (explicit.strategy && explicit.strategy.strategyId === strategyId()))) {
      if (ST.selectedId !== explicit.jobId) selectJob(root, explicit.jobId);
      return;
    }
    var jobs = currentJobs();
    var saved = readLocal('ta_wb_selected_job_' + strategyId(), '');
    var selected = jobs.find(function (job) { return job.jobId === ST.selectedId; });
    if (!selected) {
      var next = jobs.find(function (job) { return job.jobId === saved; }) || jobs[0];
      if (next) selectJob(root, next.jobId); else clearSelection(root);
    }
  }

  function switchStrategy(root, id) {
    var page = ST.pageRoot;
    if (!id || (id === strategyId() && !(ST.job && ST.job.kind !== 'workbench'))) return;
    ST.requestToken++; ST.selectedId = ''; ST.job = null;
    closeDialog();
    history.replaceState(null, '', '#/backtest/workbench?strategy=' + encodeURIComponent(id));
    writeLocal('ta_wb_strategy', id);
    setStatus(root, '正在切换策略…');
    loadStrategy(root, id).then(function () {
      if (!currentPage(root, page) || strategyId() !== id) return;
      setStatus(root, '');
      showToast(root, '已切换到「' + (ST.strategy.name || id) + '」；各策略草稿分别保存', false);
      loadJobs(root).then(function () { if (currentPage(root, page) && strategyId() === id) ensureSelection(root); });
    }).catch(function (error) {
      if (!currentPage(root, page)) return;
      showToast(root, '切换策略失败：' + errorText(error), true);
    });
  }

  function loadStrategy(root, id) {
    var page = ST.pageRoot;
    var token = ST.strategyRequest = (ST.strategyRequest || 0) + 1;
    ST.loadingStrategy = true; ST.refs.saveBtn.disabled = true; ST.refs.runBtn.disabled = true;
    return TA.services.call('backtest.strategy.get', { id: id }).then(function (strategy) {
      if (!currentPage(root, page) || token !== ST.strategyRequest) return;
      var versions = (strategy && strategy.versions) || [];
      var latest = versions.length ? versions[versions.length - 1] : null;
      var version = latest;
      if (version && !version.code && version.sourceVersionId) {
        return TA.services.call('backtest.strategy.version', { id: id, sourceVersionId: version.sourceVersionId })
          .then(function (full) {
            if (!currentPage(root, page) || token !== ST.strategyRequest) return;
            version = full || version;
            applyStrategy(root, strategy, version);
          });
      }
      applyStrategy(root, strategy, version);
    }).finally(function () {
      if (currentPage(root, page) && token === ST.strategyRequest) {
        ST.loadingStrategy = false; ST.refs.saveBtn.disabled = false; ST.refs.runBtn.disabled = false;
      }
    });
  }

  function applyStrategy(root, strategy, version) {
    var refs = ST.refs;
    ST.strategy = strategy;
    ST.running = false; ST.saveRequest = (ST.saveRequest || 0) + 1; refs.saveBtn.disabled = false;
    refs.runBtn.disabled = false; refs.runBtn.textContent = '运行回测';
    ST.savedCode = (version && version.code) || '';
    var draft = readLocal(storageKey('draft'), null);
    ST.draftCode = draft && typeof draft.code === 'string' ? draft.code : ST.savedCode;
    var backendDefaults = (ST.status && ST.status.executionDefaults) || {};
    ST.exec = draft && draft.exec ? Object.assign(defaultExec(), backendDefaults, draft.exec) :
      Object.assign(defaultExec(), backendDefaults, ST.exec || {});
    ST.dirty = !!draft && draft.dirty === true;
    ST.versions = strategy.versions || [];
    ST.savedVersion = version || null;
    renderStrategyPicker(root);
    refs.title.textContent = strategy.name || '回测工作台';
    refs.desc.textContent = strategy.description || '单只 A 股 · 日线 · 真实历史数据';
    renderExecParams(root);
    buildEditor(root);
    renderStrategyParams(root);
    renderVersions(root);
    renderObjectMeta(root);
    refreshAdvanced(root);
    setDirty(ST.dirty);
    validateCode(root, false);
    loadJobs(root);
  }

  function renderObjectMeta(root) {
    var refs = ST.refs, version = ST.savedVersion;
    var parts = [];
    if (version) {
      parts.push('策略版本 v' + version.version);
      if (version.sourceVersionId) parts.push(version.sourceVersionId.slice(0, 10));
      if (version.createdAt) parts.push(shortTime(version.createdAt));
    }
    parts.push('支持范围：' + ((ST.status && ST.status.scope) || '单只 A 股 · 日线'));
    refs.meta.textContent = parts.join(' · ');
    refs.versionChip.textContent = version ? 'v' + version.version : '未保存';
    refs.versionChip.className = 'wb-version-tag';
    renderStrategyPicker(root);
  }

  function setStatus(root, text, bad) {
    var node = $('#wbSourceMeta', root);
    if (node) {
      node.textContent = text || node.textContent;
      node.classList.toggle('bad', !!bad);
      if (bad && node.closest('details')) node.closest('details').open = true;
    }
  }

  function setDirty(dirty) {
    ST.dirty = !!dirty;
    var refs = ST.refs;
    refs.dirtyChip.hidden = !dirty;
    var savedState = $('#wbSavedState', ST.root); if (savedState) savedState.hidden = !!dirty;
    refs.saveBtn.classList.toggle('has-dirty', dirty);
    if (ST.editor && ST.editor.setDirty) ST.editor.setDirty(dirty);
    persistDraft();
  }

  function persistDraft() {
    if (!strategyId()) return;
    writeLocal(storageKey('draft'), { code: ST.draftCode, exec: ST.exec, dirty: ST.dirty, savedAt: Date.now() });
    writeLocal('ta_wb_exec_global', ST.exec);
  }

  function markDirty() {
    if (!ST.dirty) setDirty(true);
    persistDraft();
  }

  function destroyEditor() {
    if (ST.editor && typeof ST.editor.destroy === 'function') {
      try { ST.editor.destroy(); } catch (error) { /* 忽略 */ }
    }
    ST.editor = null;
  }

  function buildEditor(root) {
    destroyEditor();
    ST.refs.editorWrap.innerHTML = '';
    ST.editor = createEditor(ST.refs.editorWrap, {
      value: ST.draftCode,
      ariaLabel: '策略 Python 源代码',
      onChange: function (value) {
        ST.draftCode = value;
        markDirty();
        scheduleStrategyParams(root);
      }
    });
    ST.refs.editorWrap.classList.add('ready');
    if (ST.dirty) setDirty(true);
    if (ST.editor.setDirty) ST.editor.setDirty(ST.dirty);
  }

  var paramTimer = 0;
  function scheduleStrategyParams(root) {
    if (paramTimer) clearTimeout(paramTimer);
    paramTimer = setTimeout(function () { renderStrategyParams(root); }, 350);
  }

  /* ---------------- 执行参数 ---------------- */
  function renderExecParams(root) {
    var exec = ST.exec;
    var benchmarks = (ST.status && ST.status.benchmarks) || (ST.legacyStatus && ST.legacyStatus.benchmarks) || [];
    if (!benchmarks.length) benchmarks = [{ id: 'csi300', name: '沪深300价格指数' }];
    var benchmarkOptions = '<option value="">不对比指数</option>' + benchmarks.map(function (item) {
      return '<option value="' + esc(item.id) + '"' + (item.id === exec.benchmark ? ' selected' : '') + '>' + esc(item.name) + '</option>';
    }).join('');
    ST.refs.execParams.innerHTML =
      '<div class="wb-exec-row wb-exec-main">' +
        '<div class="wb-inline-field wb-inline-range"><span>时间</span>' +
          '<input id="wbExecStart" class="wb-input wb-f-date" type="date" value="' + esc(exec.start) + '" aria-label="开始日期">' +
          '<em>→</em><input id="wbExecEnd" class="wb-input wb-f-date" type="date" value="' + esc(exec.end) + '" aria-label="结束日期"></div>' +
        inlineField('wbExecCapital', '资金', 'number', exec.capital, 'wb-f-capital', 'min="1000" max="100000000" step="1000"') +
      '</div><div class="wb-exec-row wb-exec-secondary">' +
        inlineField('wbExecCode', '标的', 'text', exec.code, 'wb-f-code', 'maxlength="6" inputmode="numeric"') +
        '<label class="wb-inline-field"><span>基准</span><select id="wbExecBenchmark" class="wb-input wb-f-bench">' + benchmarkOptions + '</select></label>' +
        '<span class="wb-frequency" title="日线收盘确认信号，次日开盘成交">日线 1d</span></div>';
    $('#wbFeeParams', root).innerHTML = '<div class="wb-popover-title">交易成本 <span>单位 bp</span></div>' +
      '<div class="wb-exec-row wb-exec-fees">' +
        inlineField('wbExecCommission', '佣金', 'number', exec.commissionBps, 'wb-f-bp', 'min="0" max="100" step="0.5"') +
        inlineField('wbExecStamp', '印花税', 'number', exec.stampDutyBps, 'wb-f-bp', 'min="0" max="100" step="0.5"') +
        inlineField('wbExecSlippage', '滑点', 'number', exec.slippageBps, 'wb-f-bp', 'min="0" max="100" step="0.5"') + '</div>';
    bindExecParams(root);
  }
  function inlineField(id, label, type, value, cls, extra) {
    return '<label class="wb-inline-field"><span>' + esc(label) + '</span>' +
      '<input id="' + id + '" class="wb-input ' + cls + '" type="' + type + '" value="' +
      esc(String(value === undefined ? '' : value)) + '"' + (extra ? ' ' + extra : '') + '></label>';
  }
  function bindExecParams(root) {
    var exec = ST.exec;
    var mapping = {
      wbExecCode: 'code', wbExecStart: 'start', wbExecEnd: 'end', wbExecCapital: 'capital',
      wbExecCommission: 'commissionBps', wbExecStamp: 'stampDutyBps', wbExecSlippage: 'slippageBps',
      wbExecBenchmark: 'benchmark'
    };
    Object.keys(mapping).forEach(function (id) {
      var input = $('#' + id, root);
      if (!input) return;
      input.addEventListener('input', function () {
        exec[mapping[id]] = input.value;
        persistDraft();
        clearFieldError(input);
      });
      input.addEventListener('change', function () {
        exec[mapping[id]] = input.value;
        persistDraft();
      });
    });
  }
  function clearFieldError(input) {
    input.classList.remove('invalid');
    var small = input.parentNode.querySelector('.wb-field-error');
    if (small) small.remove();
  }
  function setFieldError(input, message) {
    input.classList.add('invalid');
    var host = input.parentNode;
    var node = host.querySelector('.wb-field-error');
    if (!node) { node = document.createElement('small'); node.className = 'wb-field-error'; host.appendChild(node); }
    node.textContent = message;
  }
  function collectExecParams(root) {
    var exec = ST.exec;
    var errors = [];
    var codeInput = $('#wbExecCode', root);
    var startInput = $('#wbExecStart', root);
    var endInput = $('#wbExecEnd', root);
    [codeInput, startInput, endInput].forEach(clearFieldError);
    exec.code = String(exec.code || '').trim();
    if (!/^\d{6}$/.test(exec.code)) { setFieldError(codeInput, '请输入六位 A 股代码'); errors.push('股票代码需为六位数字'); }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(exec.start || '') || !/^\d{4}-\d{2}-\d{2}$/.test(exec.end || '') || exec.start >= exec.end) {
      setFieldError(endInput, '日期范围不正确');
      errors.push('开始/结束日期需为有效日期且结束晚于开始');
    }
    var capital = Number(exec.capital);
    if (!isFinite(capital) || capital < 1000 || capital > 100000000) errors.push('初始资金需在 1,000 ~ 100,000,000 元');
    ['commissionBps', 'stampDutyBps', 'slippageBps'].forEach(function (key) {
      var value = Number(exec[key]);
      if (!isFinite(value) || value < 0 || value > 100) errors.push('费用/滑点需在 0 ~ 100 bp');
    });
    if (errors.length) {
      showToast(root, errors[0], true);
      return null;
    }
    return {
      code: exec.code, start: exec.start, end: exec.end, capital: capital,
      commissionBps: Number(exec.commissionBps), stampDutyBps: Number(exec.stampDutyBps),
      slippageBps: Number(exec.slippageBps), benchmark: exec.benchmark || ''
    };
  }

  /* ---------------- 策略参数 ---------------- */
  function renderStrategyParams(root) {
    var parsed = parseStrategyParams(ST.draftCode);
    var host = ST.refs.strategyParams;
    if (!parsed.ok) {
      host.innerHTML = '<div class="wb-strategy-row"><span class="wb-field-caption">策略参数</span>' +
        '<span class="wb-strategy-empty" title="' + esc(parsed.reason) + '">在代码中编辑 ⓘ</span></div>';
      return;
    }
    host.innerHTML = '<div class="wb-strategy-row"><span class="wb-field-caption">策略参数</span>' +
      parsed.keys.map(function (key) {
        var value = parsed.values[key];
        var type = typeof value === 'number' ? 'number' : 'text';
        return '<label class="wb-param-inline"><span>' + esc(key) + '</span>' +
          '<input class="wb-input wb-f-param" type="' + type + '" data-wb-strategy-param="' +
          esc(key) + '" value="' + esc(formatValue(value)) + '"></label>';
      }).join('') + '</div>';
    $$(host, '[data-wb-strategy-param]').forEach(function (input) {
      input.addEventListener('change', function () {
        var parsedNow = parseStrategyParams(ST.draftCode);
        if (!parsedNow.ok) return;
        var key = input.getAttribute('data-wb-strategy-param');
        var raw = input.value;
        var current = parsedNow.values[key];
        var next = typeof current === 'number' ? Number(raw) : (typeof current === 'boolean' ? /^true$/i.test(raw) : (current === null && raw === 'None' ? null : raw));
        if (typeof current === 'boolean' && !/^(true|false)$/i.test(raw)) { input.classList.add('invalid'); return; }
        if (typeof current === 'number' && !isFinite(next)) { input.classList.add('invalid'); return; }
        input.classList.remove('invalid');
        var values = Object.assign({}, parsedNow.values);
        values[key] = next;
        ST.draftCode = replaceStrategyParams(ST.draftCode, values);
        if (ST.editor) ST.editor.setValue(ST.draftCode, { preserveScroll: true, preserveSelection: true });
        markDirty();
        renderStrategyParams(root);
      });
    });
  }

  /* ---------------- 校验 / 版本 / 运行 ---------------- */
  function setValidationState(root, text, cls) {
    var node = ST.refs.validateState;
    node.textContent = text;
    node.className = 'wb-validate-state ' + (cls || '');
  }
  function validateCode(root, withToast, snapshot) {
    var code = snapshot === undefined ? ST.draftCode : snapshot;
    var page = ST.pageRoot, id = strategyId(), strategyToken = ST.strategyRequest;
    var token = ST.validationRequest = (ST.validationRequest || 0) + 1;
    function current() { return currentPage(root, page) && strategyId() === id && ST.strategyRequest === strategyToken && ST.draftCode === code && ST.validationRequest === token; }
    if (!code.trim()) {
      setValidationState(root, '代码为空', 'bad');
      ST.refs.validateErrors.innerHTML = '<p class="wb-error-line">请输入策略 Python 代码。</p>';
      return Promise.resolve(false);
    }
    setValidationState(root, '校验中…', 'run');
    return TA.services.call('backtest.validate', { code: code }).then(function (report) {
      if (!current()) return false;
      var errors = (report && report.errors) || [];
      if (ST.editor) {
        if (errors.length) ST.editor.setErrors(errors); else ST.editor.clearErrors();
      }
      if (errors.length) {
        setValidationState(root, '校验失败（' + errors.length + ' 处）', 'bad');
        ST.refs.validateErrors.innerHTML = errors.map(function (error) {
          return '<p class="wb-error-line"><b>第 ' + esc(String(error.line || '?')) + ' 行' +
            (error.column ? ':' + esc(String(error.column)) : '') + '</b> ' + esc(error.message) +
            '</p>';
        }).join('');
        return false;
      }
      ST.refs.validateErrors.innerHTML = (report && report.warnings && report.warnings.length)
        ? report.warnings.map(function (warn) { return '<p class="wb-warn-line">' + esc(warn) + '</p>'; }).join('')
        : '';
      setValidationState(root, '校验通过', 'ok');
      ST.refs.validateState.title = '仅语法与接口校验；运行状态在右侧单独显示';
      if (withToast) showToast(root, '语法与接口校验通过；运行状态在右侧任务中单独显示', false);
      return true;
    }).catch(function (error) {
      if (!current()) return false;
      setValidationState(root, '校验接口不可用', 'bad');
      ST.refs.validateErrors.innerHTML = '<p class="wb-error-line">' + esc(errorText(error)) + '</p>';
      return false;
    });
  }

  function saveVersion(root, options) {
    if (ST.loadingStrategy) return Promise.reject(new Error('策略正在切换，请稍候'));
    if (!strategyId()) return Promise.reject(new Error('策略尚未创建'));
    if (ST.running) return Promise.reject(new Error('正在保存，请稍候'));
    var page = ST.pageRoot, id = strategyId(), strategyToken = ST.strategyRequest, code = options && options.code !== undefined ? options.code : ST.draftCode;
    var validated = options && options.skipValidation ? Promise.resolve(true) : validateCode(root, false, code);
    return validated.then(function (ok) {
      if (!ok) throw new Error('代码未通过校验或草稿已变更，请重新操作');
      if (!currentPage(root, page) || strategyId() !== id || ST.strategyRequest !== strategyToken || ST.draftCode !== code) throw new Error('策略或草稿已变更，请重新操作');
      ST.running = true;
      var saveToken = ST.saveRequest = (ST.saveRequest || 0) + 1;
      ST.refs.saveBtn.disabled = true;
      return TA.services.call('backtest.strategy.saveVersion', {
        id: id, code: code, note: (options && options.note) || ''
      }).then(function (data) {
        var version = data && data.version;
        if (!currentPage(root, page) || strategyId() !== id || ST.strategyRequest !== strategyToken) return version;
        ST.savedVersion = version;
        ST.savedCode = code;
        ST.strategy = data && data.strategy ? data.strategy : ST.strategy;
        ST.versions = (ST.strategy && ST.strategy.versions) || ST.versions;
        setDirty(ST.draftCode !== code);
        renderObjectMeta(root);
        renderVersions(root);
        if (data && data.strategy) ST.strategy = data.strategy;
        showToast(root, '已保存策略版本 v' + (version ? version.version : '?') + '；保存不会自动运行', false);
        return version;
      }).finally(function () {
        if (ST.saveRequest === saveToken) {
          ST.running = false;
          if (currentPage(root, page)) ST.refs.saveBtn.disabled = false;
        }
      });
    });
  }

  function renderVersions(root) {
    var host = ST.refs.versions;
    if (!host) return;
    if (!ST.versions.length) { host.innerHTML = '<p class="wb-muted">还没有保存的版本。修改代码后点击“保存新版本”。</p>'; return; }
    host.innerHTML = '<div class="wb-version-list">' + ST.versions.map(function (version, index) {
      var latest = index === ST.versions.length - 1;
      var current = ST.savedVersion && version.sourceVersionId === ST.savedVersion.sourceVersionId;
      return '<div class="wb-version-row' + (current ? ' current' : '') + '" data-version-id="' + esc(version.sourceVersionId) + '">' +
        '<div class="wb-version-main"><b>v' + esc(String(version.version)) + '</b>' +
          '<span class="wb-muted">' + esc(shortTime(version.createdAt)) + '</span>' +
          (latest ? '<span class="wb-chip ok">最新</span>' : '') + (current ? '<span class="wb-chip">当前</span>' : '') +
          (version.note ? '<small>' + esc(version.note) + '</small>' : '') + '</div>' +
        '<div class="wb-version-actions"><button type="button" class="btn btn-ghost btn-sm" data-wb-view-version="' + esc(version.sourceVersionId) + '">查看</button>' +
        '<button type="button" class="btn btn-ghost btn-sm" data-wb-diff-version="' + esc(version.sourceVersionId) + '">差异</button>' +
        '<button type="button" class="btn btn-ghost btn-sm" data-wb-use-version="' + esc(version.sourceVersionId) + '">载入草稿</button></div>' +
        '</div>';
    }).join('') + '</div>';
    $$(host, '[data-wb-view-version]').forEach(function (button) {
      button.onclick = function () { viewVersion(root, button.getAttribute('data-wb-view-version')); };
    });
    $$(host, '[data-wb-use-version]').forEach(function (button) {
      button.onclick = function () { useVersion(root, button.getAttribute('data-wb-use-version')); };
    });
    $$(host, '[data-wb-diff-version]').forEach(function (button) {
      button.onclick = function () { diffVersion(root, button.getAttribute('data-wb-diff-version')); };
    });
  }

  /* 简单行级差异：当前工作草稿 vs 已保存版本；只呈现增删，不把它当完整 diff 工具 */
  function lineDiff(before, after) {
    var a = String(before || '').split('\n'), b = String(after || '').split('\n');
    if (a.length > 600 || b.length > 600) return [{ type: 'same', text: '（代码过长，已跳过大范围行级差异；请查看文件内容）' }];
    var n = a.length, m = b.length;
    var dp = [];
    for (var i = 0; i <= n; i++) { dp[i] = []; for (var j = 0; j <= m; j++) dp[i][j] = 0; }
    for (i = n - 1; i >= 0; i--) for (j = m - 1; j >= 0; j--) {
      dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
    var rows = [], x = 0, y = 0;
    while (x < n && y < m) {
      if (a[x] === b[y]) { rows.push({ type: 'same', text: a[x] }); x++; y++; }
      else if (dp[x + 1][y] >= dp[x][y + 1]) { rows.push({ type: 'del', text: a[x] }); x++; }
      else { rows.push({ type: 'add', text: b[y] }); y++; }
    }
    while (x < n) { rows.push({ type: 'del', text: a[x++] }); }
    while (y < m) { rows.push({ type: 'add', text: b[y++] }); }
    return rows;
  }
  function diffVersion(root, id) {
    var version = findVersion(id);
    if (!version) return;
    var show = function (code) {
      var rows = lineDiff(code, ST.draftCode);
      var changed = rows.filter(function (row) { return row.type !== 'same'; }).length;
      var max = 500, truncated = rows.length > max;
      var body = '<p class="wb-modal-meta">' + esc('v' + version.version) + ' → 当前工作草稿 · ' +
        (changed ? '有 ' + changed + ' 行增删' : '没有差异') + '</p>' +
        '<div class="wb-diff" role="group" aria-label="版本差异">' +
        rows.slice(0, max).map(function (row) {
          var prefix = row.type === 'add' ? '+' : (row.type === 'del' ? '-' : ' ');
          return '<div class="wb-diff-row ' + row.type + '"><span>' + prefix + '</span>' +
            esc(row.text || ' ') + '</div>';
        }).join('') + (truncated ? '<div class="wb-diff-row same"><span>…</span>差异过长，已截断显示</div>' : '') +
        '</div>';
      openDialog({ title: '版本差异 · v' + version.version, body: body, cancelLabel: '关闭' });
    };
    if (typeof version.code === 'string') return show(version.code);
    TA.services.call('backtest.strategy.version', { id: strategyId(), sourceVersionId: id })
      .then(function (full) { show((full && full.code) || ''); })
      .catch(function (error) { show('无法读取该版本代码：' + errorText(error)); });
  }

  function findVersion(id) {
    return ST.versions.filter(function (item) { return item.sourceVersionId === id; })[0] || null;
  }
  function viewVersion(root, id) {
    var version = findVersion(id);
    if (!version) return;
    var show = function (full) {
      openDialog({
        title: '策略版本 v' + version.version,
        body: '<p class="wb-modal-meta">' + esc(shortTime(version.createdAt)) +
          (version.note ? ' · ' + esc(version.note) : '') + '</p>' +
          '<pre class="wb-code-preview" id="wbVersionPreview"></pre>',
        confirmLabel: '载入到当前草稿', cancelLabel: '关闭',
        onConfirm: function (done) { done(); closeDialog(); useVersion(root, id); }
      });
      var pre = document.getElementById('wbVersionPreview');
      if (pre) pre.textContent = full || '';
    };
    if (version.code) return show(version.code);
    TA.services.call('backtest.strategy.version', { id: strategyId(), sourceVersionId: id })
      .then(function (full) { show(full && full.code); })
      .catch(function (error) { show('无法读取该版本代码：' + errorText(error)); });
  }
  function useVersion(root, id) {
    var version = findVersion(id);
    if (!version) return;
    var load = function (code) {
      if (typeof code !== 'string') return;
      ST.draftCode = code;
      if (ST.editor) ST.editor.setValue(code);
      renderStrategyParams(root);
      setDirty(code !== ST.savedCode);
      showToast(root, '已载入 v' + version.version + ' 到草稿；保存新版本后才会用于运行', false);
    };
    if (version.code) load(version.code);
    else TA.services.call('backtest.strategy.version', { id: strategyId(), sourceVersionId: id }).then(function (full) { load(full && full.code); });
  }

  function benchmarkLabel(id) {
    if (!id) return '不对比';
    var list = (ST.status && ST.status.benchmarks) || (ST.legacyStatus && ST.legacyStatus.benchmarks) || [];
    var item = list.filter(function (entry) { return entry.id === id; })[0];
    return item ? item.name : id;
  }

  function openRunConfirm(root) {
    if (ST.loadingStrategy || !strategyId()) { showToast(root, '策略尚未就绪，请稍候', true); return; }
    var params = collectExecParams(root);
    if (!params) return;
    var page = ST.pageRoot, id = strategyId(), strategyToken = ST.strategyRequest, code = ST.draftCode;
    validateCode(root, false, code).then(function (ok) {
      if (!currentPage(root, page) || strategyId() !== id || ST.strategyRequest !== strategyToken || ST.draftCode !== code) return;
      if (!ok) { showToast(root, '代码未通过校验，未提交运行', true); return; }
      var run = function (version) {
        if (!currentPage(root, page) || strategyId() !== id || ST.strategyRequest !== strategyToken || ST.draftCode !== code) { showToast(root, '策略或草稿已变更，请重新运行', true); return; }
        var summary = '<div class="wb-confirm">' +
          '<p class="wb-confirm-lead">即将用<strong>已保存的冻结代码版本</strong>执行一次真实回测。保存版本不等于运行；编辑草稿不会改变本次运行或历史结果。</p>' +
          '<dl class="wb-confirm-list">' +
            '<div><dt>策略</dt><dd>' + esc(ST.strategy.name) + '</dd></div>' +
            '<div><dt>代码版本</dt><dd>v' + esc(String(version.version)) + ' · ' + esc((version.sourceVersionId || '').slice(0, 10)) + '</dd></div>' +
            '<div><dt>代码 hash</dt><dd class="wb-mono">' + esc(version.codeSha256 || '—') + '</dd></div>' +
            '<div><dt>标的/区间</dt><dd>' + esc(params.code) + ' · ' + esc(params.start) + ' ~ ' + esc(params.end) + '</dd></div>' +
            '<div><dt>初始资金</dt><dd>' + money(params.capital) + '</dd></div>' +
            '<div><dt>费用/滑点</dt><dd>佣金 ' + esc(params.commissionBps) + 'bp · 印花税 ' + esc(params.stampDutyBps) + 'bp · 滑点 ' + esc(params.slippageBps) + 'bp</dd></div>' +
            '<div><dt>指数基准</dt><dd>' + esc(benchmarkLabel(params.benchmark)) + '</dd></div>' +
            '<div><dt>执行边界</dt><dd>受控子进程 · 工作目录为任务目录 · 依赖白名单 · 超时与取消限制</dd></div>' +
          '</dl>' +
          '<p class="wb-muted">行情取数与计算都由本机服务完成；失败/取消不会发布成功指标，也不会覆盖旧结果。</p></div>';
        openDialog({
          title: '确认运行指定代码版本', body: summary, confirmLabel: '确认并运行',
          onConfirm: function (done) { done(); closeDialog(); if (currentPage(root, page) && strategyId() === id && ST.strategyRequest === strategyToken) startRun(root, version, params, id); }
        });
      };
      if (ST.dirty || ST.draftCode !== ST.savedCode || !ST.savedVersion) {
        saveVersion(root, { note: '运行前自动保存', skipValidation: true, code: code }).then(run).catch(function (error) {
          showToast(root, errorText(error), true);
        });
      } else {
        run(ST.savedVersion);
      }
    });
  }

  function startRun(root, version, params, id) {
    var page = ST.pageRoot, strategyToken = ST.strategyRequest;
    function current() { return currentPage(root, page) && strategyId() === id && ST.strategyRequest === strategyToken; }
    var payload = {
      clientRequestId: newClientId(),
      strategyId: id,
      sourceVersionId: version.sourceVersionId,
      confirmed: true,
      confirmation: { sourceVersionId: version.sourceVersionId, codeSha256: version.codeSha256 },
      params: params
    };
    ST.refs.runBtn.disabled = true;
    ST.refs.runBtn.textContent = '正在提交…';
    TA.services.call('backtest.workbench.job.create', payload).then(function (data) {
      if (!current()) return;
      var job = (data && data.job) || data;
      if (!job || !job.jobId) throw new Error('任务响应缺少 jobId');
      showToast(root, '已创建回测任务 ' + job.jobId, false);
      return loadJobs(root).then(function () {
        if (!current()) return;
        renderHistory(root);
        return selectJob(root, job.jobId);
      });
    }).catch(function (error) {
      if (!current()) return;
      showToast(root, '运行失败：' + errorText(error), true);
    }).finally(function () {
      if (!current()) return;
      ST.refs.runBtn.disabled = false;
      ST.refs.runBtn.textContent = '运行回测';
    });
  }

  /* ---------------- 回测历史 ---------------- */
  function loadJobs(root) {
    var page = ST.pageRoot;
    return TA.services.call('backtest.job.list', { limit: 100 }).then(function (data) {
      if (!currentPage(root, page)) return (data && data.jobs) || data || [];
      ST.jobs = (data && data.jobs) || data || [];
      renderStrategyPicker(root);
      renderHistory(root);
      schedulePolling(root);
      return ST.jobs;
    }).catch(function (error) {
      showToast(root, '回测记录读取失败：' + errorText(error), true);
      return [];
    });
  }

  function renderHistory(root) {
    if (!ST.refs.historyPicker) return;
    var jobs = currentJobs();
    var selected = jobs.find(function (job) { return job.jobId === ST.selectedId; });
    var legacy = selected && selected.kind !== 'workbench';
    $('#wbHistoryLabel', root).textContent = legacy ? '本次回测' : '本策略回测';
    ST.refs.historyCount.textContent = jobs.length + ' 次';
    ST.refs.historyPicker.update(jobs.map(function (job) {
      var p = job.params || {}, range = job.range || {}, version = job.strategy && job.strategy.version;
      return { id: job.jobId, job: job, search: [shortTime(job.createdAt), range.start, range.end, p.code, version && 'v' + version, stateLabel(job.state)].join(' ') };
    }), ST.selectedId);
  }

  function schedulePolling(root) {
    var page = ST.pageRoot;
    stopPolling();
    var active = (ST.jobs || []).some(function (job) { return job.state === 'queued' || job.state === 'running'; });
    if (!active && !(ST.job && (ST.job.state === 'queued' || ST.job.state === 'running'))) return;
    ST.pollTimer = setTimeout(function () {
      if (ST.disposed || !currentPage(root, page)) return;
      loadJobs(root).then(function () {
        if (currentPage(root, page) && ST.selectedId) refreshSelected(root);
      });
    }, 1800);
  }
  function stopPolling() {
    if (ST.pollTimer) { clearTimeout(ST.pollTimer); ST.pollTimer = 0; }
  }

  function refreshSelected(root) {
    var id = ST.selectedId;
    if (!id) return;
    var token = ++ST.requestToken, page = ST.pageRoot;
    /* 先读任务/上下文/日志；只有 succeeded 才读结果，避免为运行中/失败任务制造 409 噪音 */
    Promise.all([
      TA.services.call('backtest.job.get', { id: id }).catch(function () { return null; }),
      TA.services.call('backtest.workbench.context', { id: id }).catch(function () { return null; }),
      TA.services.call('backtest.job.log', { id: id }).catch(function () { return null; })
    ]).then(function (values) {
      if (token !== ST.requestToken || !currentPage(root, page)) return;
      var job = (values[0] && values[0].job) || (values[0] && values[0].jobId ? values[0] : null);
      if (!job || job.state !== 'succeeded') {
        renderSelected(root, id, values[0], values[1], null, values[2]);
        return;
      }
      return TA.services.call('backtest.experiment.get', { id: id }).then(function (resultValue) {
        if (token !== ST.requestToken || !currentPage(root, page)) return;
        renderSelected(root, id, values[0], values[1], resultValue, values[2]);
      }).catch(function () {
        if (token !== ST.requestToken || !currentPage(root, page)) return;
        renderSelected(root, id, values[0], values[1], null, values[2]);
      });
    });
  }

  function selectJob(root, id) {
    if (!id) return;
    ST.selectedId = id;
    writeLocal('ta_wb_selected_job', id);
    writeLocal('ta_wb_selected_job_' + strategyId(), id);
    history.replaceState(null, '', '#/backtest/workbench?job=' + encodeURIComponent(id));
    ST.refs.runEmpty.hidden = true;
    ST.refs.runContent.hidden = false;
    ST.refs.runHead.innerHTML = '<p class="wb-muted">正在读取运行 ' + esc(id) + '…</p>';
    ST.refs.results.innerHTML = '';
    ST.refs.runActions.innerHTML = '';
    ST.refs.availability.hidden = true;
    renderHistory(root);
    refreshSelected(root);
  }

  function renderSelected(root, id, jobValue, context, resultValue, logValue) {
    var job = (resultValue && resultValue.job) || (jobValue && jobValue.job) || (jobValue && jobValue.jobId ? jobValue : null);
    var result = (resultValue && resultValue.result) || null;
    if (!job) {
      ST.refs.runHead.innerHTML = '<div class="wb-availability bad">没有这个回测任务或任务记录已缺失。</div>';
      return;
    }
    ST.job = job; ST.context = context; ST.result = result;
    ST.logText = (logValue && (logValue.log || logValue.text)) || '';
    var availability = (context && context.availability) || (resultValue && resultValue.availability) ||
      { ledger: !!(result && result.ledger) };
    var strategy = (context && context.strategy) || job.strategy || null;
    var params = (context && context.params) || job.params || {};
    var metrics = (result && result.metrics) || job.summary || {};
    var running = job.state === 'queued' || job.state === 'running';
    var versionText = strategy && strategy.version ? '策略版本 v' + strategy.version : '';
    var benchmark = params.benchmark ? benchmarkLabel(params.benchmark) : '不对比';
    var stage = job.stage ? stageLabel(job.stage) : '';
    ST.refs.runHead.innerHTML =
      '<div class="wb-run-statusline"><b class="wb-overview-title">回测总览</b>' +
        '<span class="wb-history-state ' + stateCls(job.state) + '">' + esc(stateLabel(job.state)) + '</span>' +
        '<span class="wb-run-time">' + (running ? esc(stage) : '') + '</span>' +
        '<details class="wb-run-info"><summary title="本次运行详情">详情</summary><div class="wb-info-popover"><span class="wb-run-id">' + esc(id) + '</span><p>' + esc(params.code || '—') + ' · ' + esc((params.start || '') + ' ~ ' + (params.end || '')) + ' · ' + esc(versionText) + '</p><p>费用合计 ' + (metrics.feesTotal === undefined ? '—' : money(metrics.feesTotal)) + ' · 完成往返 ' + esc(String(metrics.roundTripCount === undefined ? '—' : metrics.roundTripCount)) + ' 次</p></div></details>' +
      '</div>' +
      '<div class="wb-hero-metrics">' +
        heroMetric('总收益', metrics.totalReturn === undefined ? null : pct(metrics.totalReturn), dirClass(metrics.totalReturn)) +
        heroMetric('年化收益', metrics.annualizedReturn === undefined ? null : pct(metrics.annualizedReturn), dirClass(metrics.annualizedReturn)) +
        heroMetric('最大回撤', metrics.maxDrawdown === undefined ? null : pct(metrics.maxDrawdown), '') +
        heroMetric('夏普比率', metrics.sharpe === undefined ? null : num(metrics.sharpe).toFixed(2), '') +
        heroMetric('成交笔数', metrics.fillCount === undefined ? null : String(metrics.fillCount), '') +
        heroMetric('最终权益', metrics.finalEquity === undefined ? null : money(metrics.finalEquity), '') +
      '</div>' +
      '';
    ST.refs.runActions.innerHTML =
      (running ? '<button type="button" class="wb-pill" data-wb-cancel="' + esc(id) + '">取消运行</button>' : '') +
      '<button type="button" class="wb-pill" data-wb-params="1">本次参数</button>' +
      (context && context.source && context.source.available ? '<button type="button" class="wb-pill" data-wb-source="1">运行代码</button>' : '') +
      (job.state === 'succeeded' ? '<button type="button" class="wb-pill" data-wb-rerun="1">再次运行</button>' : '') +
      '<details class="wb-run-more"><summary class="wb-pill">更多 ⌄</summary><div class="wb-info-popover">' +
      (context && context.source && context.source.available ? '<button type="button" class="wb-advanced-link" data-wb-adopt="1">载入到草稿</button>' : '') +
      (job.state === 'succeeded' ? '<a class="wb-advanced-link" href="' + notebookUrl(id) + '" target="_blank" rel="noopener">导出 Notebook</a>' : '') + '</div></details>';
    bindRunActions(root, job, context);
    renderAvailability(root, availability, context, job);
    renderRunCode(root, context, job);
    if (job.state === 'succeeded' && result) {
      ST.refs.results.innerHTML = '';
      renderResults(ST.refs.results, {
        result: result, job: job, strategy: strategy, availability: availability,
        technicalLog: ST.logText, legacy: availability.ledger === false,
        csvUrl: function (kind) { return exportUrl(id, kind); },
        onLookupFill: function (fillId) { showToast(root, '已在结果中定位成交 ' + fillId, false); }
      });
    } else if (job.state === 'failed' || job.state === 'cancelled') {
      ST.refs.results.innerHTML = '<div class="wb-availability wb-fail-card bad"><b>' + (job.state === 'cancelled' ? '本次运行已取消' : '本次运行没有生成结果') + '</b>' +
        '<p>' + esc((job.error && job.error.message) || '服务没有发布成功指标。可以查看运行日志后重试。') + '</p>' +
        (ST.logText ? '<details class="wb-log-details"><summary>查看技术日志</summary><pre>' + esc(ST.logText.slice(0, 8000)) + '</pre></details>' : '') + '</div>';
    } else {
      ST.refs.results.innerHTML = '<div class="wb-loading-card"><span class="wb-loading-dot"></span>任务' + esc(stateLabel(job.state)) +
        '；完成后自动加载结果。可随时取消本次运行。</div>';
    }
    schedulePolling(root);
  }

  function heroMetric(label, value, cls) {
    return '<div class="wb-hero-metric"><span>' + esc(label) + '</span><b class="' + (cls || '') + '">' +
      esc(value === null || value === undefined ? '—' : value) + '</b></div>';
  }

  function openRunParams(context, job) {
    var params = (context && context.params) || job.params || {};
    var rows = [
      ['标的', String(params.code || '—')],
      ['区间', String((params.start || '') + ' ~ ' + (params.end || ''))],
      ['初始资金', money(params.capital)],
      ['佣金', (params.commissionBps === undefined ? '—' : params.commissionBps + ' bp（每边，最低 5 元）')],
      ['印花税', (params.stampDutyBps === undefined ? '—' : params.stampDutyBps + ' bp（仅卖出）')],
      ['滑点', (params.slippageBps === undefined ? '—' : params.slippageBps + ' bp（计入成交价）')],
      ['指数基准', params.benchmark ? benchmarkLabel(params.benchmark) : '不对比'],
      ['策略版本', job.strategy && job.strategy.version ? 'v' + job.strategy.version : '未记录']
    ];
    openDialog({
      title: '本次运行参数', cancelLabel: '关闭',
      body: '<dl class="wb-confirm-list">' + rows.map(function (row) {
        return '<div><dt>' + esc(row[0]) + '</dt><dd>' + esc(row[1]) + '</dd></div>';
      }).join('') + '</dl><p class="wb-modal-meta">参数来自服务端任务的实际执行快照，与左侧草稿分开。</p>'
    });
  }

  function paramChip(label, value) {
    return '<span class="wb-param-chip"><small>' + esc(label) + '</small><b>' + esc(value === undefined || value === null || value === '' ? '—' : String(value)) + '</b></span>';
  }

  /* 历史运行代码：只显示紧凑信息条；查看代码在只读弹层完成，避免与工作草稿混淆 */
  function renderRunCode(root, context, job) {
    var host = ST.refs.runCode;
    if (!host) return;
    var source = (context && context.source) || null;
    if (!source) {
      host.hidden = true;
      host.innerHTML = '';
      return;
    }
    var version = (context && context.strategy && context.strategy.version) ||
      (job.strategy && job.strategy.version) || '';
    host.hidden = false;
    if (!source.available || typeof source.code !== 'string') {
      host.innerHTML = '<div class="wb-run-strip wb-run-strip-muted"><span class="wb-strip-dot"></span>' +
        '<b>本次运行代码未记录</b><span>旧任务没有保存工作台源码版本</span></div>';
      return;
    }
    host.innerHTML = '<div class="wb-run-strip"><span class="wb-strip-dot"></span>' +
      '<b>运行快照</b><span>' + esc(version ? 'v' + version : (source.sourceVersionId || '')) +
      ' · 只读</span>' +
      '<span class="wb-strip-actions"><button type="button" class="wb-text-btn" data-wb-run-view>查看</button>' +
      '<button type="button" class="wb-text-btn" data-wb-run-adopt>载入到草稿</button></span></div>';
    var view = host.querySelector('[data-wb-run-view]');
    if (view) view.onclick = function () { openSourceDialog(context, '本次运行代码'); };
    var adopt = host.querySelector('[data-wb-run-adopt]');
    if (adopt) adopt.onclick = function () {
      ST.draftCode = source.code;
      if (ST.editor) ST.editor.setValue(ST.draftCode);
      renderStrategyParams(root);
      setDirty(ST.draftCode !== ST.savedCode);
      showToast(root, '已载入该运行的冻结代码到工作草稿；保存新版本后才会用于新运行', false);
    };
  }

  function renderAvailability(root, availability, context, job) {
    var node = ST.refs.availability;
    var legacy = job.kind !== 'workbench' && availability && availability.ledger === false;
    if (legacy || (availability && availability.ledger === false && job.state === 'succeeded')) {
      node.hidden = false;
      node.className = 'wb-availability wb-availability-warn';
      node.innerHTML = '<span class="wb-strip-dot warn"></span><div><b>此历史版本未记录新账本</b>' +
        '<p>' + esc((context && availability && availability.message) ||
          (context && context.source && context.source.reason) ||
          '持仓快照、逐笔成交和策略决策日志未记录；页面只展示该运行已有的净值与完成交易，不把缺失当作零成交。') +
        '</p></div>';
    } else if (job.state === 'succeeded') {
      node.hidden = true;
      node.className = 'wb-availability wb-availability-ok';
      node.innerHTML = '<span class="wb-strip-dot"></span><span>结果可用</span>' +
        '<span class="wb-availability-meta">净值、持仓、逐笔成交与策略日志来自同一次运行</span>';
    } else {
      node.hidden = true;
      node.innerHTML = '';
    }
  }

  function bindRunActions(root, job, context) {
    var paramsButton = $('[data-wb-params]', ST.refs.runActions);
    if (paramsButton) paramsButton.onclick = function () { openRunParams(context, job); };
    var cancel = $('[data-wb-cancel]', ST.refs.runActions);
    if (cancel) cancel.onclick = function () {
      TA.services.call('backtest.job.cancel', { id: job.jobId }).then(function () {
        showToast(root, '已请求停止；确认停止前保持“正在停止”', false);
        refreshSelected(root);
      }).catch(function (error) { showToast(root, errorText(error), true); });
    };
    var rerun = $('[data-wb-rerun]', ST.refs.runActions);
    if (rerun) rerun.onclick = function () { openRunConfirm(root); };
    var source = $('[data-wb-source]', ST.refs.runActions);
    if (source) source.onclick = function () {
      openSourceDialog(context, '本次运行代码');
    };
    var adopt = $('[data-wb-adopt]', ST.refs.runActions);
    if (adopt) adopt.onclick = function () {
      if (!context || !context.source || typeof context.source.code !== 'string') return;
      ST.draftCode = context.source.code;
      if (ST.editor) ST.editor.setValue(ST.draftCode);
      renderStrategyParams(root);
      setDirty(ST.draftCode !== ST.savedCode);
      showToast(root, '已载入该运行的冻结代码到草稿；保存新版本后才会用于新运行', false);
    };
  }

  function openSourceDialog(context, title) {
    var code = context && context.source && context.source.code;
    if (typeof code !== 'string') { showToast(ST.root, '该任务没有可读取的源代码记录', true); return; }
    openDialog({
      title: title, body: '<p class="wb-modal-meta">只读代码；编辑草稿与历史运行代码分开，历史结果不会被草稿覆盖。</p>' +
        '<pre class="wb-code-preview">' + esc(code) + '</pre>', cancelLabel: '关闭'
    });
  }

  function notebookUrl(id) {
    return '/api/backtest/jobs/' + encodeURIComponent(id) + '/notebook';
  }
  function exportUrl(id, kind) {
    // 下载链接直接由浏览器打开；不用前端伪造数据
    return '/api/backtest/jobs/' + encodeURIComponent(id) + '/export?kind=' + encodeURIComponent(kind);
  }

  /* ---------------- 高级研究入口 ---------------- */
  function refreshAdvanced(root) {
    var job = ST.job;
    var link = ST.refs.notebook;
    if (job && job.state === 'succeeded') {
      link.setAttribute('href', notebookUrl(job.jobId));
      link.removeAttribute('aria-disabled');
    } else {
      link.setAttribute('href', '#');
      link.setAttribute('aria-disabled', 'true');
    }
    var lab = ST.status && ST.status.lab;
    ST.refs.labHint.textContent = lab && lab.available
      ? 'Lab 已就绪，仅用于逐单元格高级研究；工作台主流程不依赖它。'
      : ((lab && lab.hint) || 'Lab 未连接：不影响工作台查看/编辑/运行；需要逐单元格实验时按提示准备环境。');
  }
  function openLab(root) {
    if (!ST.job || ST.job.state !== 'succeeded') { showToast(root, '先完成一次回测再打开 Notebook', false); return; }
    TA.services.call('backtest.lab.open', { backtestId: ST.job.jobId }).then(function (data) {
      var url = data && (data.launchUrl || data.url);
      if (!url) throw new Error((data && data.message) || '没有可用的 Notebook 地址');
      global.open(url, '_blank', 'noopener');
    }).catch(function (error) {
      showToast(root, 'Lab 暂不可用：' + errorText(error), true);
    });
  }

  /* ---------------- 提示 ---------------- */
  function showToast(root, text, bad) {
    var node = root && root.querySelector('#wbToast');
    if (!node) return;
    node.hidden = false;
    node.textContent = text;
    node.classList.toggle('bad', !!bad);
      if (bad && node.closest('details')) node.closest('details').open = true;
    clearTimeout(node.__timer);
    node.__timer = setTimeout(function () { node.hidden = true; }, 4200);
  }

  /* ---------------- 助手按需面板 ---------------- */
  function openPanel(jobId) {
    if (!/^bt_[0-9a-f]{12}$/.test(jobId || '')) return;
    closePanel();
    var drawer = document.createElement('div');
    drawer.className = 'wb-drawer-backdrop';
    drawer.innerHTML = '<aside class="wb-drawer" role="dialog" aria-modal="true" aria-label="回测完整结果">' +
      '<div class="wb-drawer-head"><div><b>回测完整结果</b><span class="wb-muted">' + esc(jobId) + '</span></div>' +
        '<div class="wb-drawer-actions"><a class="btn btn-ghost btn-sm" href="#/backtest/workbench?job=' + encodeURIComponent(jobId) + '" data-wb-expand>展开工作台</a>' +
        '<button type="button" class="btn btn-ghost btn-sm" data-wb-panel-close>关闭</button></div></div>' +
      '<div class="wb-drawer-tabs"><button type="button" data-wb-panel-tab="result" class="active">结果</button>' +
        '<button type="button" data-wb-panel-tab="code">代码与参数</button></div>' +
      '<div class="wb-drawer-body" data-wb-panel-view="result"><div class="wb-drawer-loading">正在读取该次运行…</div></div>' +
      '<div class="wb-drawer-body" data-wb-panel-view="code" hidden></div>' +
      '</aside>';
    (TA.$('#overlayRoot') || document.body).appendChild(drawer);
    function close() {
      var host = drawer.querySelector('.wb-drawer-results');
      if (host) { try { destroyResults(host); } catch (error) { /* 已有清理 */ } }
      if (drawer.parentNode) drawer.parentNode.removeChild(drawer);
      document.removeEventListener('keydown', escKey);
    }
    drawer.__wbClose = close;
    function escKey(event) { if (event.key === 'Escape') close(); }
    document.addEventListener('keydown', escKey);
    drawer.querySelector('[data-wb-panel-close]').onclick = close;
    drawer.addEventListener('click', function (event) { if (event.target === drawer) close(); });
    $$(drawer, '[data-wb-panel-tab]').forEach(function (button) {
      button.onclick = function () {
        $$(drawer, '[data-wb-panel-tab]').forEach(function (b) { b.classList.toggle('active', b === button); });
        $$(drawer, '[data-wb-panel-view]').forEach(function (view) {
          view.hidden = view.getAttribute('data-wb-panel-view') !== button.getAttribute('data-wb-panel-tab');
        });
      };
    });
    var resultView = drawer.querySelector('[data-wb-panel-view="result"]');
    var codeView = drawer.querySelector('[data-wb-panel-view="code"]');
    Promise.all([
      TA.services.call('backtest.job.get', { id: jobId }).catch(function () { return null; }),
      TA.services.call('backtest.workbench.context', { id: jobId }).catch(function () { return null; }),
      TA.services.call('backtest.experiment.get', { id: jobId }).catch(function () { return null; }),
      TA.services.call('backtest.job.log', { id: jobId }).catch(function () { return null; })
    ]).then(function (values) {
      if (!drawer.parentNode) return;
      var job = (values[2] && values[2].job) || (values[0] && values[0].job) || (values[0] && values[0]) || null;
      var result = (values[2] && values[2].result) || null;
      var context = values[1] || null;
      var availability = (context && context.availability) || (values[2] && values[2].availability) || { ledger: !!(result && result.ledger) };
      if (!job) { resultView.innerHTML = '<div class="wb-availability bad">无法读取该次运行。</div>'; return; }
      resultView.innerHTML = '<div class="wb-panel-summary"><div><span class="wb-history-state ' + stateCls(job.state) + '">' +
        esc(stateLabel(job.state)) + '</span><b>' + esc(job.jobId) + '</b></div>' +
        '<p class="wb-muted">' + esc(((job.range || {}).start || '')) + ' ~ ' + esc(((job.range || {}).end || '')) + ' · ' +
        esc((context && context.strategy && context.strategy.name) || (job.strategy && job.strategy.name) || '') + '</p></div>' +
        '<div class="wb-drawer-results"></div>';
      if (job.state === 'succeeded' && result) {
        var drawerHost = resultView.querySelector('.wb-drawer-results');
        drawerHost.innerHTML = '';
        renderResults(drawerHost, {
          result: result, job: job, strategy: context && context.strategy,
          availability: availability, technicalLog: (values[3] && (values[3].log || values[3].text)) || '',
          legacy: availability.ledger === false,
          csvUrl: function (kind) { return exportUrl(job.jobId, kind); }
        });
      } else {
        resultView.querySelector('.wb-drawer-results').innerHTML = '<div class="wb-availability">' +
          esc(job.state === 'failed' ? '该次运行没有成功结果' : '任务尚未完成，关闭面板后可回工作台继续查看状态') + '</div>';
      }
      var source = (context && context.source) || null;
      codeView.innerHTML = '<div class="wb-panel-summary"><b>本次运行代码与参数</b></div>' +
        (source && source.available ? '<pre class="wb-code-preview">' + esc(source.code || '') + '</pre>' :
          '<div class="wb-availability warn"><b>此历史版本未记录策略源代码</b><p>' +
          esc((source && source.reason) || '旧任务由固定引擎运行，没有保存的源代码版本；可在“历史回测”页面查看原 Notebook。') +
          '</p></div>') +
        '<p class="wb-modal-meta">实际执行参数快照</p><pre class="wb-code-preview">' +
        esc(JSON.stringify(context && context.params || job.params || {}, null, 2)) + '</pre>';
    }).catch(function (error) {
      resultView.innerHTML = '<div class="wb-availability bad">读取失败：' + esc(errorText(error)) + '</div>';
    });
  }
  function closePanel() {
    var node = TA.$('.wb-drawer-backdrop');
    if (!node) return;
    if (node.__wbClose) node.__wbClose();
    else if (node.parentNode) node.parentNode.removeChild(node);
  }

  TA.backtestWorkbench = { openPanel: openPanel, closePanel: closePanel, template: DEFAULT_TEMPLATE };
})(window);
