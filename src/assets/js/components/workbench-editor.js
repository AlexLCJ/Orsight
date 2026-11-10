/* ==========================================================
   workbench-editor.js — 回测工作台 · 代码编辑器组件
   命名空间：TA.workbenchEditor
   样式：assets/css/pages-workbench-editor.css（.wbe 作用域）
   依赖：无（只依赖浏览器 DOM；TA 命名空间不存在时自行创建）

   用法
   ----
   var ed = TA.workbenchEditor.create(container, {
     value: '...',            // 初始 Python 代码（CRLF 会被规范为 LF）
     readOnly: false,         // 只读：仍可选中/复制、查找、显示行号与高亮
     ariaLabel: '策略 Python 代码',
     dirty: false,            // 初始未保存标识
     errors: [{ line: 3, column: 5, message: '...' }],
     tabSize: 4,
     highlightDelay: 140,     // 输入后重新语法高亮的防抖毫秒数
     onChange: function (code, ed) {},        // 用户编辑后触发
     onSave:   function (code, ed) {},        // Ctrl/Cmd+S（组件只回调，不写盘）
     onSelectionChange: function (sel, ed) {} // 光标/选区变化（已去重）
   });

   实例方法
   --------
   getValue()                    当前代码字符串
   setValue(code[, opts])        载入代码；默认清空脏标识与错误并回到开头。
                                 opts: {keepDirty, keepErrors, preserveScroll, preserveSelection}
   getSelection()                {start,end,startLine,startColumn,endLine,endColumn,text,direction}
   insertText(text)              在光标/选区插入文本（空选区即普通插入），返回是否成功
   setErrors([{line,column,message[,severity]}])  错误行背景 + 左侧标记 + 组件内问题列表
   clearErrors()
   gotoLine(line[, column])      跳转并聚焦（行/列从 1 开始）
   focus()
   setReadOnly(bool)
   setDirty(bool) / isDirty()
   openFind() / closeFind()      组件内查找条（Ctrl/Cmd+F 打开、Esc 关闭）
   getStats()                    自检/性能统计（行数、最近一次重高亮耗时等）
   destroy()                     移除 DOM、事件监听与定时器

   键盘
   ----
   Tab / Shift+Tab   缩进 / 反缩进（多行选区按行处理；缩进 4 空格）
   Enter             保持当前行缩进；行尾为 ":" 时额外缩进一级
   Ctrl/Cmd+F        查找；Enter 下一处、Shift+Enter 上一处、Esc 关闭
   Ctrl/Cmd+S        交给 onSave 回调（阻止浏览器保存）

   已知限制
   --------
   - 简单 Python 分词器：支持关键字/字符串/数字/注释/函数名（含跨行三引号字符串），
     不做完整语法解析；非法代码只影响着色，不影响输入。
   - 查找为不区分大小写、非重叠匹配；为避免大文件生成过多节点，最多绘制
     2000 处高亮（计数仍为全部匹配）。
   - 查找输入框为单行，不支持跨行搜索词。
   - 多行缩进/反缩进通过 execCommand('insertText') 尽量保留原生撤销；浏览器不支持时
     回退为直接赋值（该次操作无法撤销）。
   - 行号、当前行、错误行的位置依赖固定行高：页如需覆盖字号/行高，请在 create 之前
     调整 .wbe 的 --wbe-font-size / --wbe-line-height / --wbe-pad-* 变量。
   ========================================================== */
(function (global) {
  'use strict';

  if (!global || !global.document) return;
  var TA = global.TA = global.TA || {};
  var doc = global.document;

  var VERSION = '20261105.1';
  var MAX_MARKS = 2000;          // 单次最多绘制的查找高亮数量（超大匹配时保护 DOM）
  var DEFAULT_TAB_SIZE = 4;
  var DEFAULT_HIGHLIGHT_DELAY = 140;
  var FIND_RENDER_DELAY = 70;
  var ZWSP = '\u200b';

  /* ---------------------------------------------------------
     1. 常量：原生命令用的小图标 / Python 关键字
     --------------------------------------------------------- */
  function svg(inner, size) {
    return '<svg viewBox="0 0 24 24" width="' + (size || 14) + '" height="' + (size || 14) +
      '" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" ' +
      'stroke-linejoin="round" aria-hidden="true">' + inner + '</svg>';
  }
  var ICON = {
    search: svg('<circle cx="11" cy="11" r="7"/><path d="M20 20l-3.8-3.8"/>'),
    up: svg('<path d="M18 15l-6-6-6 6"/>', 13),
    down: svg('<path d="M6 9l6 6 6-6"/>', 13),
    close: svg('<path d="M18 6L6 18M6 6l12 12"/>', 13)
  };

  var KEYWORDS = {};
  ('False None True and as assert async await break class continue def del elif else except ' +
    'finally for from global if import in is lambda nonlocal not or pass raise return try ' +
    'while with yield match case').split(' ').forEach(function (kw) { KEYWORDS[kw] = 1; });

  /* ---------------------------------------------------------
     2. 小工具
     --------------------------------------------------------- */
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function repeat(str, n) {
    var out = '';
    for (var i = 0; i < n; i++) out += str;
    return out;
  }
  function clamp(v, a, b) { return Math.min(b, Math.max(a, v)); }
  function clipSelection(value, max) {
    value = parseInt(value, 10);
    if (!isFinite(value)) return max;
    return clamp(value, 0, max);
  }
  function now() {
    return (global.performance && global.performance.now) ? global.performance.now() : Date.now();
  }
  function normEol(code) {
    return String(code == null ? '' : code).replace(/\r\n?/g, '\n');
  }
  function isWordStart(ch) {
    return (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || ch === '_';
  }
  function mergeOptions(defaults, input) {
    var out = {}, k;
    for (k in defaults) if (Object.prototype.hasOwnProperty.call(defaults, k)) out[k] = defaults[k];
    if (input) for (k in input) if (Object.prototype.hasOwnProperty.call(input, k)) out[k] = input[k];
    return out;
  }
  var uidSeq = 0;
  function uid(prefix) { uidSeq += 1; return prefix + '_' + uidSeq; }

  /* ---------------------------------------------------------
     3. 简单 Python 分词（行级；跨行三引号字符串用 st.triple 保持状态）
        token: [type|null, text]，type ∈ kw / str / num / com / fn
     --------------------------------------------------------- */
  function tokenizeLine(line, st) {
    var out = [];
    var i = 0, n = line.length, plainStart = 0;

    function flushTo(at) {
      if (at > plainStart) out.push([null, line.slice(plainStart, at)]);
    }

    while (i < n) {
      // 跨行三引号字符串的续行
      if (st.triple) {
        var tripleClose = line.indexOf(st.triple, i);
        flushTo(i);
        if (tripleClose === -1) {
          out.push(['str', line.slice(i)]);
          plainStart = n;
          i = n;
        } else {
          out.push(['str', line.slice(i, tripleClose + st.triple.length)]);
          i = tripleClose + st.triple.length;
          plainStart = i;
          st.triple = null;
        }
        continue;
      }

      var ch = line.charAt(i);

      // 注释
      if (ch === '#') {
        flushTo(i);
        out.push(['com', line.slice(i)]);
        plainStart = n;
        i = n;
        break;
      }

      // 字符串（含三引号）
      if (ch === '"' || ch === "'") {
        flushTo(i);
        var three = line.slice(i, i + 3);
        if (three === '"""' || three === "'''") {
          var close = line.indexOf(three, i + 3);
          if (close === -1) {
            out.push(['str', line.slice(i)]);
            plainStart = n;
            i = n;
            st.triple = three;
          } else {
            out.push(['str', line.slice(i, close + 3)]);
            i = close + 3;
            plainStart = i;
          }
          continue;
        }
        var j = i + 1, closed = false;
        while (j < n) {
          var cj = line.charAt(j);
          if (cj === '\\') { j += 2; continue; }
          if (cj === ch) { closed = true; j += 1; break; }
          j += 1;
        }
        if (j > n) j = n;
        out.push(['str', line.slice(i, closed ? j : n)]);
        i = closed ? j : n;
        plainStart = i;
        continue;
      }

      // 装饰器 @name 按函数名着色
      if (ch === '@') {
        var dm = /^@[A-Za-z_]\w*/.exec(line.slice(i));
        if (dm) {
          flushTo(i);
          out.push(['fn', dm[0]]);
          i += dm[0].length;
          plainStart = i;
          continue;
        }
        i += 1;
        continue;
      }

      // 数字（十进制 / 浮点 / 科学计数 / 0x 0b 0o / 下划线分隔）
      if (ch >= '0' && ch <= '9') {
        var nm = /^(?:0[xX][0-9a-fA-F_]+|0[bB][01_]+|0[oO][0-7_]+|\d[\d_]*(?:\.\d[\d_]*)?(?:[eE][+-]?\d+)?)/.exec(line.slice(i));
        if (nm) {
          flushTo(i);
          out.push(['num', nm[0]]);
          i += nm[0].length;
          plainStart = i;
          continue;
        }
        i += 1;
        continue;
      }
      if (ch === '.' && line.charAt(i + 1) >= '0' && line.charAt(i + 1) <= '9') {
        var fm = /^\.\d[\d_]*(?:[eE][+-]?\d+)?/.exec(line.slice(i));
        if (fm) {
          flushTo(i);
          out.push(['num', fm[0]]);
          i += fm[0].length;
          plainStart = i;
          continue;
        }
      }

      // 标识符 / 关键字 / 函数名
      if (isWordStart(ch)) {
        var wm = /^[A-Za-z_]\w*/.exec(line.slice(i));
        var word = wm[0];
        flushTo(i);
        var type = null;
        if (KEYWORDS[word]) {
          type = 'kw';
          st.expectName = (word === 'def' || word === 'class');
        } else if (st.expectName) {
          type = 'fn';
          st.expectName = false;
        } else if (/^\s*\(/.test(line.slice(i + word.length))) {
          type = 'fn';
        }
        out.push([type, word]);
        i += word.length;
        plainStart = i;
        continue;
      }

      // 其余字符（运算符、括号、空白）沿用普通文本
      i += 1;
    }

    if (plainStart < n) out.push([null, line.slice(plainStart)]);
    st.expectName = false; // 不跨行携带 def/class 的命名期待
    return out;
  }

  /* ---------------------------------------------------------
     4. 组件工厂
     --------------------------------------------------------- */
  var WorkbenchEditor = {};

  WorkbenchEditor.create = function (container, options) {
    var host = typeof container === 'string' ? doc.querySelector(container) : container;
    if (!host) throw new Error('TA.workbenchEditor.create: 容器不存在');
    if (host.__taWorkbenchEditor) {
      try { host.__taWorkbenchEditor.destroy(); } catch (e) { /* 忽略旧实例清理异常 */ }
      host.__taWorkbenchEditor = null;
    }

    var opts = mergeOptions({
      value: '',
      readOnly: false,
      ariaLabel: '策略 Python 代码',
      dirty: false,
      errors: null,
      tabSize: DEFAULT_TAB_SIZE,
      highlightDelay: DEFAULT_HIGHLIGHT_DELAY,
      onChange: null,
      onSave: null,
      onSelectionChange: null
    }, options);
    var tabSize = clamp(parseInt(opts.tabSize, 10) || DEFAULT_TAB_SIZE, 1, 8);
    var highlightDelay = clamp(parseInt(opts.highlightDelay, 10) || DEFAULT_HIGHLIGHT_DELAY, 0, 2000);

    var state = {
      destroyed: false,
      readOnly: !!opts.readOnly,
      dirty: false,
      errors: [],
      lines: [''],
      lineCount: 1,
      lineStarts: [0],
      lowerValue: null,
      gutterCount: 0,
      activeLine: 1,
      decoratedLines: [],
      matches: [],
      matchTotal: 0,
      currentMatch: 0,
      findQuery: '',
      findOpen: false,
      highlightTimer: null,
      findTimer: null,
      clipRaf: null,
      composing: false,
      justComposed: false,
      sbW: -1,
      sbH: -1,
      appliedSt: null,
      appliedSl: null,
      lastSelKey: '',
      lastRenderMs: 0,
      lastPlainMs: 0,
      lastInputMs: 0,
      metrics: { lineHeight: 22, padTop: 10, padLeft: 14, padRight: 14, padBottom: 10, charWidth: 7.8 }
    };

    var api;
    var root, gutterEl, gutterInner, hlPre, codeContent, input, linesInner,
      activeLineEl, errorBandsEl, findEl, findInput, findCountEl, problemsEl, problemsCountEl,
      problemsListEl, posEl, dirtyEl, roTagEl, problemsId;

    /* ---------------- 4.1 DOM ---------------- */
    function buildDom() {
      root = doc.createElement('div');
      root.className = 'wbe';
      root.setAttribute('role', 'group');
      root.setAttribute('data-wbe-version', VERSION);
      root.innerHTML = [
        '<div class="wbe-body">',
          '<div class="wbe-gutter" aria-hidden="true"><div class="wbe-gutter-inner"></div></div>',
          '<div class="wbe-code">',
            '<div class="wbe-lines" aria-hidden="true">',
              '<div class="wbe-lines-inner">',
                '<div class="wbe-active-line"></div>',
                '<div class="wbe-error-bands"></div>',
              '</div>',
            '</div>',
            '<pre class="wbe-hl" aria-hidden="true"><code></code></pre>',
            '<textarea class="wbe-input" wrap="off" spellcheck="false" autocomplete="off" ' +
              'autocapitalize="off" autocorrect="off"></textarea>',
            '<div class="wbe-find" hidden>',
              '<span class="wbe-find-icon">' + ICON.search + '</span>',
              '<input class="wbe-find-input" type="text" placeholder="在代码中查找" ' +
                'aria-label="在代码中查找" autocomplete="off" spellcheck="false">',
              '<span class="wbe-find-count" aria-live="polite">0/0</span>',
              '<button type="button" class="wbe-find-btn" data-find="prev" aria-label="上一处" title="上一处（Shift+Enter）">' + ICON.up + '</button>',
              '<button type="button" class="wbe-find-btn" data-find="next" aria-label="下一处" title="下一处（Enter）">' + ICON.down + '</button>',
              '<button type="button" class="wbe-find-btn" data-find="close" aria-label="关闭查找" title="关闭（Esc）">' + ICON.close + '</button>',
            '</div>',
          '</div>',
        '</div>',
        '<div class="wbe-problems" hidden>',
          '<div class="wbe-problems-head">',
            '<span class="wbe-problems-title">问题</span>',
            '<span class="wbe-problems-count"></span>',
          '</div>',
          '<div class="wbe-problems-list" role="list"></div>',
        '</div>',
        '<div class="wbe-status">',
          '<span class="wbe-pos" aria-live="off"></span>',
          '<span class="wbe-status-right">',
            '<span class="wbe-ro-tag" hidden>只读</span>',
            '<span class="wbe-dirty" hidden><i class="wbe-dirty-dot"></i>未保存</span>',
          '</span>',
        '</div>'
      ].join('');

      gutterEl = root.querySelector('.wbe-gutter');
      gutterInner = root.querySelector('.wbe-gutter-inner');
      hlPre = root.querySelector('.wbe-hl');
      codeContent = hlPre.querySelector('code');
      input = root.querySelector('.wbe-input');
      linesInner = root.querySelector('.wbe-lines-inner');
      activeLineEl = root.querySelector('.wbe-active-line');
      errorBandsEl = root.querySelector('.wbe-error-bands');
      findEl = root.querySelector('.wbe-find');
      findInput = root.querySelector('.wbe-find-input');
      findCountEl = root.querySelector('.wbe-find-count');
      problemsEl = root.querySelector('.wbe-problems');
      problemsCountEl = root.querySelector('.wbe-problems-count');
      problemsListEl = root.querySelector('.wbe-problems-list');
      posEl = root.querySelector('.wbe-pos');
      dirtyEl = root.querySelector('.wbe-dirty');
      roTagEl = root.querySelector('.wbe-ro-tag');

      problemsId = uid('wbe-problems');
      problemsListEl.id = problemsId;
      input.setAttribute('aria-label', opts.ariaLabel || '代码编辑器');
      root.setAttribute('aria-label', opts.ariaLabel || '代码编辑器');
      input.setAttribute('aria-multiline', 'true');
      input.setAttribute('aria-describedby', problemsId);
    }

    /* ---------------- 4.2 尺寸与滚动同步 ---------------- */
    function readMetrics() {
      try {
        var cs = global.getComputedStyle(input);
        var lh = parseFloat(cs.lineHeight);
        if (lh > 0) state.metrics.lineHeight = lh;
        state.metrics.padTop = parseFloat(cs.paddingTop) || 0;
        state.metrics.padBottom = parseFloat(cs.paddingBottom) || 0;
        state.metrics.padLeft = parseFloat(cs.paddingLeft) || 0;
        state.metrics.padRight = parseFloat(cs.paddingRight) || 0;
        var font = cs.font;
        if (!font || font.indexOf('px') === -1) {
          font = (cs.fontStyle || 'normal') + ' ' + (cs.fontWeight || '400') + ' ' +
            cs.fontSize + ' ' + cs.fontFamily;
        }
        var canvas = doc.createElement('canvas');
        var ctx = canvas.getContext && canvas.getContext('2d');
        if (ctx) {
          ctx.font = font;
          var w = ctx.measureText('0').width;
          if (w > 0) state.metrics.charWidth = w;
        }
      } catch (e) { /* 保留默认尺寸 */ }
    }

    function syncTransforms() {
      var st = input.scrollTop || 0;
      var sl = input.scrollLeft || 0;
      // 位置没变就不写 style：输入时避免触发大文本层的样式重算（3000 行时约 10ms）
      if (st === state.appliedSt && sl === state.appliedSl) return;
      state.appliedSt = st;
      state.appliedSl = sl;
      // 高亮层是「裁剪框(pre) + 位移内容(code)」，滚动只动内容，避免滚动条区域露出文字
      codeContent.style.transform = 'translate(' + (-sl) + 'px,' + (-st) + 'px)';
      gutterInner.style.transform = 'translateY(' + (-st) + 'px)';
      linesInner.style.transform = 'translateY(' + (-st) + 'px)';
    }

    function syncClip() {
      // 原生 textarea 滚动条占内部空间；把高亮裁剪框缩到同一滚动视口
      var sbW = Math.max(0, input.offsetWidth - input.clientWidth);
      var sbH = Math.max(0, input.offsetHeight - input.clientHeight);
      if (sbW !== state.sbW) {
        state.sbW = sbW;
        hlPre.style.right = sbW + 'px';
      }
      if (sbH !== state.sbH) {
        state.sbH = sbH;
        hlPre.style.bottom = sbH + 'px';
      }
    }

    // 输入时避免同步读取 offsetWidth/clientWidth 触发整块重排：
    // 位移立即执行，裁剪框尺寸延到下一帧再量。
    function scheduleClip() {
      if (!global.requestAnimationFrame) { syncClip(); return; }
      if (state.clipRaf) return;
      state.clipRaf = global.requestAnimationFrame(function () {
        state.clipRaf = null;
        syncClip();
      });
    }

    function syncScroll() {
      syncTransforms();
      scheduleClip();
    }

    function syncScrollNow() {
      syncTransforms();
      syncClip();
    }

    /* ---------------- 4.3 行号 / 语法高亮 / 错误装饰 ---------------- */
    function lineIndexAt(offset) {
      var starts = state.lineStarts;
      var lo = 0, hi = starts.length - 1;
      while (lo < hi) {
        var mid = (lo + hi + 1) >> 1;
        if (starts[mid] <= offset) lo = mid;
        else hi = mid - 1;
      }
      return lo;
    }
    function lineColumnAt(offset) {
      var line = lineIndexAt(offset);
      return { line: line + 1, column: offset - state.lineStarts[line] + 1 };
    }

    function updateGutterWidth() {
      var digits = String(Math.max(1, state.lineCount)).length;
      root.style.setProperty('--wbe-gutter-w', 'calc(' + Math.max(digits, 2) + 'ch + 24px)');
    }

    function buildGutter() {
      var n = state.lineCount;
      if (state.gutterCount === n) return;
      var html = [];
      for (var i = 1; i <= n; i++) {
        html.push('<div class="wbe-ln' + (i === state.activeLine ? ' active' : '') +
          '" data-line="' + i + '">' + i + '</div>');
      }
      gutterInner.innerHTML = html.join('');
      state.gutterCount = n;
      updateGutterWidth();
      state.decoratedLines = []; // 已随 innerHTML 重建清空
      applyErrorDecorations();
    }

    function applyPlainMode() {
      var t0 = now();
      codeContent.textContent = ZWSP + input.value + ZWSP;
      state.lastPlainMs = now() - t0;
    }

    function renderHighlight() {
      if (state.destroyed) return;
      state.highlightTimer = null;
      var t0 = now();
      var lines = state.lines;
      var hits = state.matches;
      var hitPtr = 0;
      var st = { triple: null, expectName: false };
      var parts = [ZWSP];
      var abs = 0;
      var current = state.currentMatch;

      for (var li = 0; li < lines.length; li++) {
        var line = lines[li];
        var lineEnd = abs + line.length;

        // 收集落在本行的查找命中（查找词不含换行，命中不会跨行）
        var lineHits = [];
        while (hitPtr < hits.length && hits[hitPtr].start < lineEnd) {
          lineHits.push({ s: hits[hitPtr].start - abs, e: hits[hitPtr].end - abs, i: hits[hitPtr].index });
          hitPtr += 1;
        }

        parts.push(renderTokens(tokenizeLine(line, st), lineHits, current));
        if (li < lines.length - 1) parts.push('\n');
        abs = lineEnd + 1;
      }
      parts.push(ZWSP); // 末尾零宽字符保证“以换行结尾”也能显示最后一行空行

      codeContent.innerHTML = parts.join('');
      state.lastRenderMs = now() - t0;
    }

    function renderTokens(tokens, lineHits, current) {
      var out = '';
      var pos = 0;
      var h = 0;
      for (var t = 0; t < tokens.length; t++) {
        var type = tokens[t][0];
        var txt = tokens[t][1];
        var tStart = pos, tEnd = pos + txt.length;
        while (h < lineHits.length && lineHits[h].e <= tStart) h += 1;

        var cursor = tStart;
        var k = h;
        var pieces = '';
        while (k < lineHits.length && lineHits[k].s < tEnd) {
          var hit = lineHits[k];
          var hs = Math.max(hit.s, cursor);
          var he = Math.min(hit.e, tEnd);
          if (hs > cursor) pieces += esc(txt.slice(cursor - tStart, hs - tStart));
          if (he > hs) {
            pieces += '<mark class="wbe-hit' + (hit.i === current ? ' current' : '') +
              '" data-hit="' + hit.i + '">' + esc(txt.slice(hs - tStart, he - tStart)) + '</mark>';
          }
          cursor = he;
          k += 1;
        }
        if (cursor < tEnd) pieces += esc(txt.slice(cursor - tStart));
        out += type ? '<span class="wbe-tok-' + type + '">' + pieces + '</span>' : pieces;
        pos = tEnd;
      }
      return out;
    }

    function scheduleHighlight(delay) {
      if (state.highlightTimer) global.clearTimeout(state.highlightTimer);
      state.highlightTimer = global.setTimeout(function () {
        state.highlightTimer = null;
        renderHighlight();
      }, delay == null ? highlightDelay : delay);
    }

    function activeLineTop(line) {
      return state.metrics.padTop + (line - 1) * state.metrics.lineHeight;
    }

    function setActiveLine(line) {
      line = clamp(line, 1, state.lineCount);
      if (line === state.activeLine && activeLineEl.style.top) return;
      var prev = gutterInner.children[state.activeLine - 1];
      if (prev) prev.classList.remove('active');
      var next = gutterInner.children[line - 1];
      if (next) next.classList.add('active');
      state.activeLine = line;
      activeLineEl.style.top = activeLineTop(line) + 'px';
    }

    function applyErrorDecorations() {
      // 清掉上一轮的 gutter 装饰
      var prevLines = state.decoratedLines;
      for (var i = 0; i < prevLines.length; i++) {
        var node = gutterInner.children[prevLines[i] - 1];
        if (node) {
          node.classList.remove('has-error', 'is-warn');
          node.removeAttribute('title');
        }
      }
      state.decoratedLines = [];

      var errs = state.errors;
      if (!errs.length) {
        errorBandsEl.innerHTML = '';
        renderProblems();
        input.removeAttribute('aria-invalid');
        return;
      }
      input.setAttribute('aria-invalid', 'true');

      // 同一行多个错误时：error 优先于 warning；标题合并全部消息
      var byLine = {};
      var order = [];
      for (i = 0; i < errs.length; i++) {
        var e = errs[i];
        var line = clamp(e.line, 1, state.lineCount);
        if (!byLine[line]) {
          byLine[line] = { line: line, severity: e.severity, messages: [] };
          order.push(line);
        }
        if (e.severity === 'error') byLine[line].severity = 'error';
        if (e.message) byLine[line].messages.push(e.message);
      }
      order.sort(function (a, b) { return a - b; });

      var bandHtml = [];
      state.decoratedLines = order;
      for (i = 0; i < order.length; i++) {
        var info = byLine[order[i]];
        var ln = gutterInner.children[info.line - 1];
        if (ln) {
          ln.classList.add(info.severity === 'warning' ? 'is-warn' : 'has-error');
          if (info.messages.length) ln.setAttribute('title', info.messages.join('；'));
        }
        bandHtml.push('<div class="wbe-error-band' + (info.severity === 'warning' ? ' is-warn' : '') +
          '" style="top:' + activeLineTop(info.line) + 'px"></div>');
      }
      errorBandsEl.innerHTML = bandHtml.join('');
      renderProblems();
    }

    function problemsHtml() {
      var out = [];
      for (var i = 0; i < state.errors.length; i++) {
        var e = state.errors[i];
        var line = clamp(e.line, 1, state.lineCount);
        var loc = '行 ' + line + (e.column ? ':' + e.column : '');
        out.push('<button type="button" class="wbe-problem' +
          (e.severity === 'warning' ? ' is-warn' : '') +
          '" role="listitem" data-line="' + line + '" data-column="' + (e.column || 1) + '"' +
          ' title="' + esc(loc + (e.message ? '：' + e.message : '')) + '">' +
          '<span class="wbe-problem-loc">' + esc(loc) + '</span>' +
          '<span class="wbe-problem-msg">' + esc(e.message || '代码错误') + '</span>' +
          '</button>');
      }
      return out.join('');
    }

    function renderProblems() {
      var n = state.errors.length;
      if (!n) {
        problemsEl.hidden = true;
        problemsCountEl.textContent = '';
        problemsListEl.innerHTML = '';
        return;
      }
      problemsEl.hidden = false;
      problemsCountEl.textContent = String(n);
      problemsListEl.innerHTML = problemsHtml();
    }

    /* ---------------- 4.4 输入 / 选区状态 ---------------- */
    function buildLineStarts(lines) {
      var starts = new Array(lines.length);
      var off = 0;
      for (var i = 0; i < lines.length; i++) {
        starts[i] = off;
        off += lines[i].length + 1;
      }
      return starts;
    }

    function updateSource() {
      var t0 = now();
      var text = input.value;
      state.lines = text.split('\n');
      state.lineCount = state.lines.length;
      state.lineStarts = buildLineStarts(state.lines);
      state.lowerValue = null;
      buildGutter();
      applyPlainMode();
      state.lastInputMs = now() - t0;
    }

    function updateSelectionStatus() {
      if (state.destroyed) return;
      var selStart = input.selectionStart;
      var selEnd = input.selectionEnd;
      var a = lineColumnAt(Math.min(selStart, selEnd));
      var b = lineColumnAt(Math.max(selStart, selEnd));
      var key = selStart + ':' + selEnd + ':' + input.selectionDirection;
      var changed = key !== state.lastSelKey;
      state.lastSelKey = key;

      setActiveLine((input.selectionDirection === 'backward' ? a.line : b.line));

      if (selStart === selEnd) {
        posEl.textContent = '行 ' + a.line + '，列 ' + a.column;
      } else {
        posEl.textContent = '行 ' + a.line + '，列 ' + a.column +
          ' – 行 ' + b.line + '，列 ' + b.column + ' · 已选 ' + (selEnd - selStart) + ' 字符';
      }

      if (changed && typeof opts.onSelectionChange === 'function') {
        opts.onSelectionChange(selectionInfo(), api);
      }
    }

    function selectionInfo() {
      var selStart = input.selectionStart;
      var selEnd = input.selectionEnd;
      var a = lineColumnAt(Math.min(selStart, selEnd));
      var b = lineColumnAt(Math.max(selStart, selEnd));
      return {
        start: selStart,
        end: selEnd,
        startLine: a.line,
        startColumn: a.column,
        endLine: b.line,
        endColumn: b.column,
        text: input.value.slice(Math.min(selStart, selEnd), Math.max(selStart, selEnd)),
        direction: input.selectionDirection || 'none'
      };
    }

    function onInput() {
      if (state.destroyed) return;
      updateSource();
      if (state.findOpen) {
        refreshMatches(false);
        updateFindCount();
      }
      scheduleHighlight();
      updateSelectionStatus();
      syncTransforms(); // 光标自动滚动时同步高亮层；不在此处触发布局测量
      if (typeof opts.onChange === 'function') opts.onChange(input.value, api);
    }

    /* ---------------- 4.5 编辑操作（尽量保留原生撤销） ---------------- */
    function editRange(start, end, text) {
      var before = input.value;
      var desired = before.slice(0, start) + text + before.slice(end);
      if (desired === before) return false;

      input.setSelectionRange(start, end);
      var applied = false;
      try { applied = doc.execCommand('insertText', false, text); } catch (e) { applied = false; }

      if (!applied || input.value !== desired) {
        var st = input.scrollTop, sl = input.scrollLeft;
        input.value = desired;
        input.scrollTop = st;
        input.scrollLeft = sl;
        input.setSelectionRange(start + text.length, start + text.length);
        onInput();
      }
      return true;
    }

    function replaceSelection(text) {
      if (state.readOnly) return false;
      return editRange(input.selectionStart, input.selectionEnd, text);
    }

    function handleTab(shift) {
      var v = input.value;
      var s = input.selectionStart;
      var e = input.selectionEnd;
      var lineStart = v.lastIndexOf('\n', s - 1) + 1;

      // 单行、无选区：插入到下一个制表位
      if (!shift && s === e) {
        var col = s - lineStart;
        var need = tabSize - (col % tabSize);
        replaceSelection(repeat(' ', need));
        updateSelectionStatus();
        return;
      }

      // 反缩进且无选区：只处理光标所在行（光标前的前导空白）
      if (shift && s === e) {
        var prefix = v.slice(lineStart, s);
        var m0 = /^[ \t]+/.exec(prefix);
        if (!m0) return;
        var remove = m0[0].charAt(0) === '\t' ? 1 : Math.min(tabSize, m0[0].length);
        editRange(lineStart, lineStart + remove, '');
        updateSelectionStatus();
        return;
      }

      var blockEnd = v.indexOf('\n', e);
      if (blockEnd === -1) blockEnd = v.length;
      // 选区结束正好在行首且不是起点时，不处理最后一行
      if (e > s && v.charAt(e - 1) === '\n') blockEnd = e - 1;

      var block = v.slice(lineStart, blockEnd);
      var lines = block.split('\n');
      var changed = false;
      for (var i = 0; i < lines.length; i++) {
        if (!shift) {
          lines[i] = repeat(' ', tabSize) + lines[i];
          changed = true;
        } else {
          var m = /^[ \t]+/.exec(lines[i]);
          if (!m) continue;
          var cut = m[0].charAt(0) === '\t' ? 1 : Math.min(tabSize, m[0].length);
          lines[i] = lines[i].slice(cut);
          changed = true;
        }
      }
      if (!changed) return;
      var nextBlock = lines.join('\n');
      if (editRange(lineStart, blockEnd, nextBlock)) {
        input.setSelectionRange(lineStart, lineStart + nextBlock.length);
        updateSelectionStatus();
      }
    }

    function handleEnter() {
      var v = input.value;
      var s = input.selectionStart;
      var lineStart = v.lastIndexOf('\n', s - 1) + 1;
      var beforeCursor = v.slice(lineStart, s);
      var indentMatch = /^[ \t]*/.exec(beforeCursor);
      var indent = indentMatch ? indentMatch[0] : '';
      var extra = /:\s*$/.test(beforeCursor) ? repeat(' ', tabSize) : '';
      replaceSelection('\n' + indent + extra);
      updateSelectionStatus();
    }

    /* ---------------- 4.6 查找 ---------------- */
    function findCountText() {
      if (!state.findQuery) return '0/0';
      if (!state.matchTotal) return '无匹配';
      return (state.currentMatch + 1) + '/' + state.matchTotal;
    }

    function updateFindCount() {
      findCountEl.textContent = findCountText();
      findCountEl.classList.toggle('no-hit', !!state.findQuery && !state.matchTotal);
    }

    function refreshMatches(jump) {
      var q = state.findQuery;
      state.matches = [];
      state.matchTotal = 0;
      if (q) {
        var hay = state.lowerValue;
        if (hay == null) {
          hay = state.lowerValue = input.value.toLowerCase();
        }
        var needle = q.toLowerCase();
        var from = 0;
        while (true) {
          var p = hay.indexOf(needle, from);
          if (p === -1) break;
          state.matchTotal += 1;
          if (state.matches.length < MAX_MARKS) {
            state.matches.push({ start: p, end: p + q.length, index: state.matches.length });
          }
          from = p + Math.max(1, needle.length);
        }
      }
      if (state.currentMatch >= state.matches.length) state.currentMatch = 0;
      if (jump && state.matches.length) {
        state.currentMatch = 0;
        focusMatch(0, false);
      }
    }

    function focusMatch(idx, repaint) {
      var m = state.matches[idx];
      if (!m) return;
      input.setSelectionRange(m.start, m.end);
      revealOffset(m.start);
      updateSelectionStatus();
      if (repaint !== false) paintCurrentMatch();
    }

    function paintCurrentMatch() {
      var cur = codeContent.querySelector('mark.wbe-hit.current');
      if (cur) cur.classList.remove('current');
      var next = null;
      try {
        next = codeContent.querySelector('mark.wbe-hit[data-hit="' + state.currentMatch + '"]');
      } catch (e) { next = null; }
      if (!next && state.matches.length) {
        renderHighlight();
        try {
          next = codeContent.querySelector('mark.wbe-hit[data-hit="' + state.currentMatch + '"]');
        } catch (e2) { next = null; }
      }
      if (next) next.classList.add('current');
    }

    function gotoMatch(delta) {
      if (!state.matches.length) return;
      var n = state.matches.length;
      state.currentMatch = ((state.currentMatch + delta) % n + n) % n;
      focusMatch(state.currentMatch);
      updateFindCount();
    }

    function revealOffset(offset) {
      var m = state.metrics;
      var lc = lineColumnAt(offset);
      var lineTop = activeLineTop(lc.line);
      var lineBottom = lineTop + m.lineHeight;
      var viewH = input.clientHeight;
      var viewW = input.clientWidth;
      var st = input.scrollTop;

      if (lineTop < st + m.lineHeight) {
        input.scrollTop = Math.max(0, lineTop - m.padTop);
      } else if (lineBottom > st + viewH - m.padTop) {
        input.scrollTop = Math.max(0, lineBottom - viewH + m.padTop);
      }

      var x = m.padLeft + (lc.column - 1) * m.charWidth;
      var visibleW = viewW - m.padLeft - m.padRight;
      var sl = input.scrollLeft;
      if (x - sl > visibleW - 32) {
        input.scrollLeft = Math.max(0, x - visibleW + 32);
      } else if (x < sl + m.padLeft) {
        input.scrollLeft = Math.max(0, x - 64);
      }
      syncScrollNow();
    }

    function openFind() {
      if (state.destroyed) return;
      state.findOpen = true;
      findEl.hidden = false;
      state.findQuery = findInput.value;
      refreshMatches(false);
      updateFindCount();
      renderHighlight();
      findInput.focus();
      findInput.select();
    }

    function closeFind() {
      if (!state.findOpen) return;
      state.findOpen = false;
      findEl.hidden = true;
      if (state.findTimer) {
        global.clearTimeout(state.findTimer);
        state.findTimer = null;
      }
      state.findQuery = '';
      state.matches = [];
      state.matchTotal = 0;
      state.currentMatch = 0;
      findInput.value = '';
      updateFindCount();
      renderHighlight();
      input.focus();
    }

    function onFindInput() {
      state.findQuery = findInput.value;
      refreshMatches(true);
      updateFindCount();
      if (state.findTimer) global.clearTimeout(state.findTimer);
      state.findTimer = global.setTimeout(function () {
        state.findTimer = null;
        renderHighlight();
      }, FIND_RENDER_DELAY);
    }

    function onFindKeyDown(e) {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        closeFind();
        return;
      }
      if (e.key === 'Enter') {
        e.preventDefault();
        gotoMatch(e.shiftKey ? -1 : 1);
        return;
      }
      if ((e.metaKey || e.ctrlKey) && (e.key === 'f' || e.key === 'F')) {
        e.preventDefault();
        findInput.select();
      }
    }

    /* ---------------- 4.7 事件绑定 ---------------- */
    var bound = [];

    function on(target, evt, fn, opt) {
      if (!target) return;
      target.addEventListener(evt, fn, opt);
      bound.push([target, evt, fn, opt]);
    }

    function onDocSelectionChange() {
      if (state.destroyed) return;
      if (doc.activeElement !== input) return;
      updateSelectionStatus();
    }

    function onKeyDown(e) {
      if (e.isComposing || e.keyCode === 229) return;
      var mod = e.metaKey || e.ctrlKey;

      if (mod && (e.key === 'f' || e.key === 'F')) {
        e.preventDefault();
        openFind();
        return;
      }
      if (mod && (e.key === 's' || e.key === 'S')) {
        e.preventDefault();
        if (typeof opts.onSave === 'function') opts.onSave(input.value, api);
        return;
      }
      if (e.key === 'Escape' && state.findOpen) {
        e.preventDefault();
        closeFind();
        return;
      }
      if (state.readOnly) return;
      if (e.key === 'Tab') {
        e.preventDefault();
        handleTab(e.shiftKey);
        return;
      }
      if (e.key === 'Enter' && !mod && !e.altKey && !e.shiftKey) {
        e.preventDefault();
        handleEnter();
      }
    }

    var resizeObserver = null;

    function observeResize() {
      if (typeof global.ResizeObserver !== 'function' || state.destroyed) return;
      resizeObserver = new global.ResizeObserver(function () {
        if (state.destroyed) return;
        syncTransforms();
        syncClip();
      });
      try { resizeObserver.observe(root); } catch (e) { resizeObserver = null; }
    }

    function bindEvents() {
      on(input, 'input', function () {
        // IME 组字期间由 compositionend 统一收尾，避免重复 onChange 与高亮抖动
        if (state.composing) return;
        if (state.justComposed) { state.justComposed = false; return; }
        onInput();
      });
      on(input, 'keydown', onKeyDown);
      on(input, 'scroll', syncScrollNow);
      on(input, 'mouseup', function () { updateSelectionStatus(); });
      on(input, 'focus', function () { updateSelectionStatus(); });
      on(input, 'compositionstart', function () {
        state.composing = true;
        root.classList.add('is-composing'); // 组字时显示 textarea 原文，避免高亮层文字旧副本
      });
      on(input, 'compositionend', function () {
        state.composing = false;
        root.classList.remove('is-composing');
        state.justComposed = true;
        global.setTimeout(function () { state.justComposed = false; }, 0);
        onInput();
      });
      on(gutterEl, 'click', function (e) {
        var ln = e.target.closest ? e.target.closest('.wbe-ln') : null;
        if (!ln) return;
        api.gotoLine(parseInt(ln.getAttribute('data-line'), 10) || 1, 1);
      });
      on(findInput, 'input', onFindInput);
      on(findInput, 'keydown', onFindKeyDown);
      on(findEl, 'click', function (e) {
        var btn = e.target.closest ? e.target.closest('[data-find]') : null;
        if (!btn) return;
        var act = btn.getAttribute('data-find');
        if (act === 'prev') gotoMatch(-1);
        else if (act === 'next') gotoMatch(1);
        else if (act === 'close') closeFind();
      });
      on(problemsListEl, 'click', function (e) {
        var btn = e.target.closest ? e.target.closest('.wbe-problem') : null;
        if (!btn) return;
        api.gotoLine(parseInt(btn.getAttribute('data-line'), 10) || 1,
          parseInt(btn.getAttribute('data-column'), 10) || 1);
      });
      // selectionchange 用 document 级监听（textarea 的键盘/鼠标选区变化统一入口）
      doc.addEventListener('selectionchange', onDocSelectionChange);
      bound.push([doc, 'selectionchange', onDocSelectionChange, undefined]);
    }

    function unbindEvents() {
      for (var i = 0; i < bound.length; i++) {
        try { bound[i][0].removeEventListener(bound[i][1], bound[i][2], bound[i][3]); } catch (e) { /* noop */ }
      }
      bound.length = 0;
    }

    /* ---------------- 4.8 公开方法 ---------------- */
    function setValue(code, o) {
      o = o || {};
      if (state.highlightTimer) {
        global.clearTimeout(state.highlightTimer);
        state.highlightTimer = null;
      }
      var oldScroll = { top: input.scrollTop, left: input.scrollLeft };
      var oldSel = { start: input.selectionStart, end: input.selectionEnd, dir: input.selectionDirection };
      var oldLine = state.activeLine;
      input.value = normEol(code);
      if (o.preserveSelection) {
        var max = input.value.length;
        var start = clipSelection(oldSel.start, max);
        var end = clipSelection(oldSel.end, max);
        if (oldSel.dir === 'backward') input.setSelectionRange(end, start, 'backward');
        else input.setSelectionRange(start, end);
      } else {
        input.setSelectionRange(0, 0);
      }
      if (o.preserveScroll) {
        input.scrollTop = oldScroll.top;
        input.scrollLeft = oldScroll.left;
      } else {
        input.scrollTop = 0;
        input.scrollLeft = 0;
      }
      state.activeLine = o.preserveSelection ? oldLine : 1;
      state.gutterCount = 0;
      state.appliedSt = null;
      state.appliedSl = null;
      updateSource();
      // 查找状态与代码一起重置
      state.findQuery = '';
      state.matches = [];
      state.matchTotal = 0;
      state.currentMatch = 0;
      if (state.findOpen) findInput.value = '';
      updateFindCount();
      renderHighlight();
      syncScroll();
      updateSelectionStatus();
      if (!o.keepErrors) clearErrors();
      if (!o.keepDirty) setDirty(false);
      return api;
    }

    function setErrors(list) {
      var out = [];
      if (list && list.length) {
        for (var i = 0; i < list.length; i++) {
          var e = list[i];
          if (e == null) continue;
          if (typeof e === 'number') {
            out.push({ line: e, column: null, message: '', severity: 'error' });
            continue;
          }
          if (typeof e === 'string') {
            out.push({ line: 1, column: null, message: e, severity: 'error' });
            continue;
          }
          var line = parseInt(e.line, 10);
          if (!isFinite(line) || line < 1) line = 1;
          var col = e.column == null ? null : clamp(parseInt(e.column, 10) || 1, 1, 1000000);
          out.push({
            line: line,
            column: col,
            message: e.message == null ? '' : String(e.message),
            severity: (e.severity === 'warning' || e.severity === 'warn') ? 'warning' : 'error'
          });
        }
        out.sort(function (a, b) { return a.line - b.line; });
      }
      state.errors = out;
      applyErrorDecorations();
      return api;
    }

    function clearErrors() { return setErrors([]); }

    function setDirty(flag) {
      state.dirty = !!flag;
      root.classList.toggle('is-dirty', state.dirty);
      dirtyEl.hidden = !state.dirty;
      return api;
    }

    function setReadOnly(flag) {
      state.readOnly = !!flag;
      input.readOnly = state.readOnly;
      input.setAttribute('aria-readonly', String(state.readOnly));
      root.classList.toggle('is-readonly', state.readOnly);
      roTagEl.hidden = !state.readOnly;
      return api;
    }

    function gotoLine(line, column) {
      line = clamp(parseInt(line, 10) || 1, 1, state.lineCount);
      var lineLen = state.lines[line - 1].length;
      column = clamp(parseInt(column, 10) || 1, 1, lineLen + 1);
      var offset = state.lineStarts[line - 1] + column - 1;
      if (doc.activeElement !== input) input.focus();
      input.setSelectionRange(offset, offset);
      revealOffset(offset);
      updateSelectionStatus();
      return api;
    }

    function focus() {
      input.focus();
      return api;
    }

    function insertText(text) {
      if (state.readOnly || state.destroyed) return false;
      if (doc.activeElement !== input) input.focus();
      var ok = replaceSelection(String(text == null ? '' : text));
      updateSelectionStatus();
      return ok;
    }

    function getSelection() {
      if (state.destroyed) {
        return { start: 0, end: 0, startLine: 1, startColumn: 1, endLine: 1, endColumn: 1, text: '', direction: 'none' };
      }
      return selectionInfo();
    }

    function getStats() {
      return {
        version: VERSION,
        lines: state.lineCount,
        chars: input ? input.value.length : 0,
        lastPlainMs: Math.round(state.lastPlainMs * 100) / 100,
        lastRenderMs: Math.round(state.lastRenderMs * 100) / 100,
        lastInputMs: Math.round(state.lastInputMs * 100) / 100,
        matches: state.matchTotal,
        findOpen: state.findOpen,
        errors: state.errors.length
      };
    }

    function destroy() {
      if (state.destroyed) return;
      state.destroyed = true;
      if (state.highlightTimer) global.clearTimeout(state.highlightTimer);
      if (state.findTimer) global.clearTimeout(state.findTimer);
      if (state.clipRaf && global.cancelAnimationFrame) global.cancelAnimationFrame(state.clipRaf);
      state.highlightTimer = null;
      state.findTimer = null;
      state.clipRaf = null;
      unbindEvents();
      if (resizeObserver) {
        try { resizeObserver.disconnect(); } catch (e) { /* noop */ }
        resizeObserver = null;
      }
      if (root && root.parentNode) root.parentNode.removeChild(root);
      if (host.__taWorkbenchEditor === api) host.__taWorkbenchEditor = null;
    }

    /* ---------------- 4.9 初始化 ---------------- */
    api = {
      el: null,
      textarea: null,
      getValue: function () { return input.value; },
      setValue: setValue,
      getSelection: getSelection,
      insertText: insertText,
      setErrors: setErrors,
      clearErrors: clearErrors,
      setReadOnly: setReadOnly,
      setDirty: setDirty,
      isDirty: function () { return state.dirty; },
      gotoLine: gotoLine,
      focus: focus,
      openFind: openFind,
      closeFind: closeFind,
      getStats: getStats,
      destroy: destroy
    };

    buildDom();
    root.style.setProperty('--wbe-tab-size', String(tabSize));
    host.appendChild(root);
    api.el = root;
    api.textarea = input;

    readMetrics();
    observeResize();
    // CSS 里的 tab-size 固定为 4；允许 options.tabSize 覆盖编辑行为
    bindEvents();
    input.value = normEol(opts.value);
    input.setSelectionRange(0, 0);
    state.activeLine = 1;
    updateSource();
    renderHighlight();
    syncScroll();
    updateSelectionStatus();
    setReadOnly(opts.readOnly);
    setDirty(opts.dirty);
    if (opts.errors) setErrors(opts.errors);
    host.__taWorkbenchEditor = api;
    return api;
  };

  WorkbenchEditor.__version = VERSION;
  TA.workbenchEditor = WorkbenchEditor;
})(typeof window !== 'undefined' ? window : this);
