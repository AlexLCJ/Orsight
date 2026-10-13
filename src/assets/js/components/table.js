/* ==========================================================
   table.js — 通用数据表格（排序 / 分页 / 选择 / 行操作 / 导出）
   用法：TA.table.render('#box', { columns, rows, pageSize, onRowClick, ... })
   ========================================================== */
(function (global) {
  'use strict';
  var TA = global.TA;

  var Table = TA.table = {};

  /**
   * @param {string|Element} el
   * @param {Object} o
   *   columns: [{ key, title, align, width, sortable, format(row), html(row), tdClass(row) }]
   *   rows: Array
   *   pageSize: 0 表示不分页
   *   rowKey: 行唯一键
   *   selectable / onSelect(keys)
   *   rowActions(row) -> HTML
   *   onRowClick(row, idx)
   *   toolbar: { left: HTML, right: HTML }
   *   empty: { title, desc, action }
   */
  Table.render = function (el, o) {
    var c = typeof el === 'string' ? document.querySelector(el) : el;
    if (!c) return;
    var st = c.__t || (c.__t = {
      sortKey: o.sortKey || null, sortDir: o.sortDir || 'asc',
      page: 1, selected: {}, kw: ''
    });
    c.__opts = o;
    draw();

    function headers() {
      return o.columns.map(function (col) {
        var sorted = st.sortKey === col.key;
        return '<th class="' + (col.sortable === false ? '' : 'sortable ') + (sorted ? 'sorted ' : '') +
          (col.align === 'right' ? 'num' : '') + '"' +
          (col.width ? ' style="width:' + col.width + '"' : '') +
          ' data-key="' + TA.esc(col.key) + '"' + (o.sortArrows && col.sortable !== false ? ' tabindex="0" aria-label="' + TA.esc(col.title) + '，点击切换升降序" aria-sort="' + (sorted ? (st.sortDir === 'asc' ? 'ascending' : 'descending') : 'none') + '"' : '') + '>' + (o.sortArrows && col.sortable !== false ? '<span class="live-sort-title">' + TA.esc(col.title) + '</span>' : TA.esc(col.title)) +
          (col.sortable === false ? '' : o.sortArrows ? '<span class="live-sort-arrows" aria-hidden="true"><i class="' + (sorted && st.sortDir === 'asc' ? 'active' : '') + '">▴</i><i class="' + (sorted && st.sortDir === 'desc' ? 'active' : '') + '">▾</i></span>' : '<span class="sort-ind">' + TA.svg(sorted && st.sortDir === 'desc' ? 'arrowDown' : 'arrowUp') + '</span>') +
          '</th>';
      }).join('');
    }

    function rowHtml(row, i) {
      var cls = [];
      if (st.selected[row[o.rowKey || 'id']]) cls.push('selected');
      if (o.rowClass) cls.push(o.rowClass(row) || '');
      return '<tr data-i="' + i + '" class="' + cls.join(' ') + '">' +
        o.columns.map(function (col) {
          var v = col.html ? col.html(row) : TA.esc(col.format ? col.format(row) : row[col.key]);
          return '<td class="' + (col.align === 'right' ? 'num ' : '') + (col.tdClass ? col.tdClass(row) : '') + '">' + (v === undefined || v === null ? '--' : v) + '</td>';
        }).join('') + '</tr>';
    }

    function pager(total) {
      var ps = o.pageSize || 0;
      if (!ps) return '';
      var pages = Math.max(1, Math.ceil(total / ps));
      if (st.page > pages) st.page = pages;
      var btns = [];
      var from = Math.max(1, st.page - 2), to = Math.min(pages, from + 4);
      from = Math.max(1, to - 4);
      if (from > 1) btns.push('<button class="pg-btn" data-p="1">1</button>'), btns.push('<span class="muted-2">…</span>');
      for (var i = from; i <= to; i++) btns.push('<button class="pg-btn' + (i === st.page ? ' active' : '') + '" data-p="' + i + '">' + i + '</button>');
      if (to < pages) btns.push('<span class="muted-2">…</span>'), btns.push('<button class="pg-btn" data-p="' + pages + '">' + pages + '</button>');
      return '<div class="pager">' +
        '<span class="pg-info">共 ' + total + ' 条 · 第 ' + st.page + '/' + pages + ' 页</span>' +
        '<div class="pg-btns">' +
          '<button class="pg-btn" data-p="prev"' + (st.page === 1 ? ' disabled' : '') + '>' + TA.svg('chevronLeft') + '</button>' +
          btns.join('') +
          '<button class="pg-btn" data-p="next"' + (st.page === pages ? ' disabled' : '') + '>' + TA.svg('chevronRight') + '</button>' +
        '</div></div>';
    }

    function draw() {
      var rows = (o.rows || []).slice();
      if (st.sortKey) {
        rows.sort(function (a, b) {
          var va = a[st.sortKey], vb = b[st.sortKey];
          // 缺失报价不当作 0；升序和降序都放在末尾。
          var missingA = va === null || va === undefined || (typeof va === 'number' && !Number.isFinite(va));
          var missingB = vb === null || vb === undefined || (typeof vb === 'number' && !Number.isFinite(vb));
          if (missingA || missingB) return missingA === missingB ? 0 : missingA ? 1 : -1;
          if (typeof va === 'string' || typeof vb === 'string') {
            return st.sortDir === 'asc' ? String(va).localeCompare(String(vb)) : String(vb).localeCompare(String(va));
          }
          return st.sortDir === 'asc' ? va - vb : vb - va;
        });
      }
      var ps = o.pageSize || 0;
      var total = rows.length;
      var slice = ps ? rows.slice((st.page - 1) * ps, st.page * ps) : rows;

      var html = '';
      if (o.toolbar) {
        html += '<div class="table-bar"><div class="tb-left">' + (o.toolbar.left || '') + '</div>' +
          '<div class="tb-right">' + (o.toolbar.right || '') + '</div></div>';
      }
      if (!slice.length) {
        html += TA.ui.empty(o.empty || { title: '没有符合条件的数据', desc: '试试放宽条件，或换个思路。' });
      } else {
        html += '<div class="table-scroll"><table class="tbl' + (o.compact ? ' compact' : '') + '">' +
          (o.sortArrows ? '<colgroup>' + o.columns.map(function (col) { return '<col' + (col.width ? ' style="width:' + col.width + '"' : '') + '>'; }).join('') + '</colgroup>' : '') +
          '<thead><tr>' + headers() + '</tr></thead><tbody>' +
          slice.map(rowHtml).join('') +
          '</tbody></table></div>' + pager(total);
      }
      c.innerHTML = html;

      // 事件
      c.querySelectorAll('th.sortable').forEach(function (th) {
        if (o.sortArrows) th.addEventListener('keydown', function (event) {
          if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); th.click(); }
        });
        th.addEventListener('click', function () {
          var k = th.getAttribute('data-key');
          if (st.sortKey === k) st.sortDir = st.sortDir === 'asc' ? 'desc' : 'asc';
          else { st.sortKey = k; st.sortDir = 'asc'; }
          st.page = 1;
          draw();
          if (o.onSort) o.onSort(st.sortKey, st.sortDir);
        });
      });
      c.querySelectorAll('.pg-btn').forEach(function (b) {
        b.addEventListener('click', function () {
          var p = b.getAttribute('data-p');
          if (p === 'prev') st.page--; else if (p === 'next') st.page++; else st.page = parseInt(p, 10);
          draw();
        });
      });
      c.querySelectorAll('tbody tr').forEach(function (tr) {
        tr.addEventListener('click', function (e) {
          if (e.target.closest('button') || e.target.closest('a')) return;
          var row = slice[parseInt(tr.getAttribute('data-i'), 10)];
          if (o.onRowClick) o.onRowClick(row);
        });
      });
      if (o.onMount) o.onMount(c);
    }
  };

  /** 导出 CSV（前端演示用） */
  Table.exportCsv = function (rows, columns, filename) {
    var head = columns.map(function (c) { return '"' + c.title + '"'; }).join(',');
    var body = rows.map(function (r) {
      return columns.map(function (c) {
        var v = c.csv ? c.csv(r) : (c.format ? c.format(r) : r[c.key]);
        return '"' + String(v === undefined || v === null ? '' : v).replace(/"/g, '""') + '"';
      }).join(',');
    }).join('\n');
    var blob = new Blob(['\ufeff' + head + '\n' + body], { type: 'text/csv;charset=utf-8' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = (filename || 'export') + '.csv';
    a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 1000);
    TA.ui.toast({ title: '已导出 ' + rows.length + ' 条记录', type: 'success' });
  };

  /** 通用「指标卡」 */
  Table.stat = function (label, value, delta, cls, hint) {
    return '<div class="stat-card">' +
      '<div class="label">' + TA.esc(label) + '</div>' +
      '<div class="value ' + (cls || '') + '">' + value + '</div>' +
      (delta ? '<div class="delta ' + (cls || '') + '">' + delta + '</div>' : '') +
      (hint ? '<div class="foot-hint">' + hint + '</div>' : '') +
      '</div>';
  };

})(window);
