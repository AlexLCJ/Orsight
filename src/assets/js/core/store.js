/* Existing page contracts backed by SQLite; UI preferences remain local. Original examples are imported on the server. */
(function (global) {
  "use strict";
  var TA = global.TA,
    NS = "ta:",
    mem = {},
    docs = {},
    listeners = {},
    pending = {},
    historyNeedsStorage = false,
    failed = null;
  var queue = Promise.resolve();
  var business = [
    "watchlists",
    "savedScreens",
    "myFactors",
    "alerts",
    "notifications",
    "strategies",
    "backtests",
    "account",
  ];
  // UI choices/recovery pointers are not price or performance authorities.
  var uiKeys = [
    "settings",
    "recent",
    "agentComposerDrafts",
    "agentMarketContext",
    "agentMarketSelection",
    "agentDemoModel",
    "agentDemoEffort",
    "agentHistoryCollapsed",
    "agentResearchRuns",
  ];
  var defaults = {
    watchlists: [{ id: "wl_personal", name: "我的自选", items: [] }],
    savedScreens: [],
    myFactors: [],
    alerts: [],
    notifications: [],
    strategies: [],
    backtests: [],
    account: null,
    recent: [],
    settings: {
      theme: "light",
      market: "A",
      notify: {
        site: true,
        mail: false,
        wechat: false,
        alert: false,
        agent: true,
        report: false,
      },
    },
  };
  function copy(value) {
    return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
  }
  function localGet(key) {
    if (Object.prototype.hasOwnProperty.call(mem, key)) return copy(mem[key]);
    try {
      return JSON.parse(localStorage.getItem(NS + key));
    } catch (_) {
      return null;
    }
  }
  function localSet(key, value) {
    try {
      localStorage.setItem(NS + key, JSON.stringify(value));
      delete mem[key];
      return true;
    } catch (_) {
      mem[key] = copy(value);
      return false;
    }
  }
  function request(path, options) {
    return fetch("/api/workspace" + path, options).then(function (res) {
      return res.json().then(function (data) {
        if (!res.ok) {
          var e = new Error(data.message || "保存失败");
          e.code = data.code;
          throw e;
        }
        return data;
      });
    });
  }
  function notify(key, value) {
    (listeners[key] || []).forEach(function (fn) {
      fn(copy(value));
    });
  }
  function warning(error) {
    failed = error;
    if (TA.ui)
      TA.ui.toast({
        title: "工作区尚未保存",
        desc:
          TA.esc(error.message) + "。当前修改已保留，请稍后重试。",
        type: "error",
        duration: 7000,
      });
  }
  function persistPending() {
    // If quota prevented archiving, retain the original on-disk recovery until its
    // history copy is durable. Later edits must not erase that sole saved copy.
    if (historyNeedsStorage) {
      if (!localSet("workspace_recovery_history", localGet("workspace_recovery_history"))) return;
      historyNeedsStorage = false;
    }
    localSet("workspace_recovery", { schemaVersion: 1, documents: pending });
  }
  function enqueueSave(key) {
    queue = queue.catch(function () {}).then(function () {
      var record = pending[key];
      if (!record) return;
      var latest = copy(record.value);
      return request("/documents/" + key, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ value: latest, revision: record.baseRevision }),
      }).then(function (data) {
        docs[key].revision = data.document.revision;
        docs[key].updatedAt = data.document.updatedAt;
        if (pending[key] === record) delete pending[key];
        else if (pending[key]) pending[key].baseRevision = data.document.revision;
        persistPending();
        if (!Object.keys(pending).length) failed = null;
      }).catch(function (error) {
        warning(error);
        throw error;
      });
    });
    queue.catch(function () {});
  }
  function showRecovery() {
    var history = localGet("workspace_recovery_history") || [];
    if (!Array.isArray(history) || !history.length || !TA.ui || !TA.ui.modal) return;
    TA.ui.modal({
      title: "未保存内容的恢复副本",
      sub: "数据版本已变化，副本已保留。可导出后手动核对，当前服务端数据未覆盖。",
      body: '<textarea class="input" readonly data-workspace-recovery style="width:100%;min-height:260px">' +
        TA.esc(JSON.stringify(history, null, 2)) + '</textarea>',
      foot: '<button class="btn btn-default" data-close>关闭</button>' +
        '<button class="btn btn-primary" data-export>导出恢复副本</button>',
      onMount: function (node) {
        node.querySelector("[data-export]").addEventListener("click", function () {
          var url = global.URL.createObjectURL(new global.Blob(
            [JSON.stringify(history, null, 2)], { type: "application/json" }));
          var anchor = global.document.createElement("a");
          anchor.href = url;
          anchor.download = "workspace-recovery.json";
          anchor.click();
          global.URL.revokeObjectURL(url);
        });
      },
    });
  }
  function restorePending(data) {
    var recovery = localGet("workspace_recovery"),
      versioned = recovery && recovery.schemaVersion === 1,
      saved = versioned ? recovery.documents : recovery,
      history = localGet("workspace_recovery_history") || [];
    if (!Array.isArray(history)) history = [];
    pending = {};
    if (saved && typeof saved === "object" && !Array.isArray(saved)) {
      Object.keys(saved).forEach(function (key) {
        if (business.indexOf(key) < 0 || !docs[key]) return;
        var record = saved[key],
          base = versioned && record ? record.baseRevision : null,
          value = versioned && record ? record.value : record;
        if (versioned && value === undefined) return;
        // The server may have committed before the previous tab received its reply.
        if (JSON.stringify(docs[key].value) === JSON.stringify(value)) return;
        if (Number.isInteger(base) && base >= 0 && docs[key].revision === base) {
          pending[key] = { value: copy(value), baseRevision: base };
          docs[key].value = copy(value);
        } else {
          history.push({
            key: key, value: copy(value), baseRevision: base,
            serverRevision: docs[key].revision,
            reason: base === null ? "旧恢复记录未保存数据版本" : "服务端数据版本已变化",
            preservedAt: new Date().toISOString(),
          });
        }
      });
      // Store history first so a subsequent edit cannot replace a conflicting copy.
      if (history.length) historyNeedsStorage = !localSet("workspace_recovery_history", history);
      persistPending();
    }
    Object.keys(pending).forEach(enqueueSave);
    showRecovery();
    // Restored edits remain usable while offline; flush still reports unsaved work.
    return queue.catch(function () {}).then(function () { return data; });
  }
  var Store = (TA.store = {
    init: function () {
      return request("").then(function (data) {
        docs = data.documents || {};
        failed = null;
        var legacy = {}, recovery = localGet("workspace_recovery");
        var recovering = recovery && recovery.schemaVersion === 1 ? recovery.documents : recovery;
        business.forEach(function (key) {
          var value = localGet(key);
          // An unsaved edit takes priority over an older legacy browser snapshot.
          if (value !== null && docs[key] && !(recovering &&
              Object.prototype.hasOwnProperty.call(recovering, key)))
            legacy[key] = { value: value, revision: docs[key].revision };
        });
        if (!Object.keys(legacy).length) return data;
        // The server only imports untouched defaults once. Keep old local values as recovery.
        return request("/import-legacy", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ documents: legacy }),
        }).then(function (result) {
          docs = result.documents || docs;
          var rejected = result.rejected || {};
          if (Object.keys(rejected).length && TA.ui)
            TA.ui.toast({ title: "部分旧数据未导入", type: "error", duration: 7000,
              desc: TA.esc(Object.keys(rejected).map(function (key) {
                return rejected[key];
              }).join("；")) });
          return result;
        });
      }).then(restorePending);
    },
    get: function (key, def) {
      if (business.indexOf(key) >= 0)
        return copy(docs[key] ? docs[key].value : defaults[key]);
      if (uiKeys.indexOf(key) >= 0) {
        var value = localGet(key);
        return copy(
          value === null ? (def !== undefined ? def : defaults[key]) : value,
        );
      }
      return copy(
        mem[key] !== undefined
          ? mem[key]
          : def !== undefined
            ? typeof def === "function"
              ? def()
              : def
            : defaults[key],
      );
    },
    set: function (key, value) {
      if (business.indexOf(key) >= 0) {
        if (!docs[key]) {
          var unavailable = new Error("服务端工作区未加载，请刷新后重试");
          warning(unavailable);
          queue = Promise.reject(unavailable);
          queue.catch(function () {});
          return value;
        }
        docs[key].value = copy(value);
        pending[key] = { value: copy(value),
          baseRevision: pending[key] ? pending[key].baseRevision : docs[key].revision };
        persistPending();
        enqueueSave(key);
      } else if (uiKeys.indexOf(key) >= 0) localSet(key, value);
      else mem[key] = copy(value);
      notify(key, value);
      return value;
    },
    flush: function () {
      return queue.then(function () {
        if (Object.keys(pending).length)
          throw failed || new Error("仍有工作区修改未保存");
        if (failed) throw failed;
      });
    },
    error: function () {
      return failed;
    },
    update: function (key, fn, def) {
      var current = Store.get(key, def),
        next = fn(current);
      return Store.set(key, next === undefined ? current : next);
    },
    remove: function (key) {
      if (business.indexOf(key) >= 0)
        throw new Error("业务数据请通过明确的编辑操作修改");
      try {
        localStorage.removeItem(NS + key);
      } catch (_) {}
      delete mem[key];
    },
    on: function (key, fn) {
      (listeners[key] = listeners[key] || []).push(fn);
    },
    clear: function () {
      queue = queue.catch(function () {}).then(function () {
        return request("/reset", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ confirmed: true }),
        }).then(function (data) {
          docs = data.documents;
          pending = {};
          failed = null;
          persistPending();
        }).catch(function (error) { warning(error); throw error; });
      });
      queue.catch(function () {});
      return queue;
    },
    watchlists: function () {
      return Store.get("watchlists");
    },
    saveWatchlists: function (v) {
      return Store.set("watchlists", v);
    },
    strategies: function () {
      return Store.get("strategies");
    },
    saveStrategies: function (v) {
      return Store.set("strategies", v);
    },
    myFactors: function () {
      return Store.get("myFactors");
    },
    saveMyFactors: function (v) {
      return Store.set("myFactors", v);
    },
    backtests: function () {
      return Store.get("backtests");
    },
    saveBacktests: function (v) {
      return Store.set("backtests", v);
    },
    alerts: function () {
      return Store.get("alerts");
    },
    saveAlerts: function (v) {
      return Store.set("alerts", v);
    },
    notifications: function () {
      return Store.get("notifications");
    },
    saveNotifications: function (v) {
      return Store.set("notifications", v);
    },
    account: function () {
      return Store.get("account");
    },
    saveAccount: function (value) {
      return Store.set("account", value);
    },
    recent: function () {
      return Store.get("recent", []);
    },
    pushRecent: function (item) {
      return Store.update(
        "recent",
        function (list) {
          return [item]
            .concat(
              list.filter(function (x) {
                return x.id !== item.id;
              }),
            )
            .slice(0, 12);
        },
        [],
      );
    },
    savedScreens: function () {
      return Store.get("savedScreens");
    },
    saveSavedScreens: function (v) {
      return Store.set("savedScreens", v);
    },
    settings: function () {
      return Store.get("settings");
    },
    saveSettings: function (v) {
      return Store.set("settings", v);
    },
    legacyExport: function () {
      var data = {};
      try {
        for (var i = 0; i < localStorage.length; i++) {
          var k = localStorage.key(i);
          if (k.indexOf(NS) === 0) data[k] = localGet(k.slice(NS.length));
        }
      } catch (_) {}
      Object.keys(mem).forEach(function (key) { data[NS + key] = copy(mem[key]); });
      return data;
    },
  });
})(window);
