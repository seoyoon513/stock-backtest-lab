(function (global) {
  "use strict";

  var LOCAL_KEY = "app2.report.v1";

  function emptyDb() {
    return { tests: [], live: [], quizzes: [], coaches: [] };
  }

  function readLocal() {
    try {
      var raw = global.localStorage.getItem(LOCAL_KEY);
      var db = raw ? JSON.parse(raw) : null;
      if (!db || typeof db !== "object") return emptyDb();
      return {
        tests: db.tests || [],
        live: db.live || [],
        quizzes: db.quizzes || [],
        coaches: db.coaches || []
      };
    } catch (e) {
      return emptyDb();
    }
  }

  function writeLocal(db) {
    try {
      global.localStorage.setItem(LOCAL_KEY, JSON.stringify(db));
      return true;
    } catch (e) {
      return false;
    }
  }

  function dedupe(list) {
    var map = {};
    (list || []).forEach(function (record) {
      if (record && record.id) map[record.id] = record;
    });
    return Object.keys(map).map(function (key) { return map[key]; })
      .sort(function (a, b) { return String(b.createdAt || "").localeCompare(String(a.createdAt || "")); });
  }

  function group(records) {
    var db = emptyDb();
    (records || []).forEach(function (r) {
      if (!r) return;
      if (r.type === "test") db.tests.push(r);
      else if (r.type === "live") db.live.push(r);
      else if (r.type === "quiz") db.quizzes.push(r);
      else if (r.type === "coach") db.coaches.push(r);
    });
    db.tests = dedupe(db.tests);
    db.live = dedupe(db.live);
    db.quizzes = dedupe(db.quizzes);
    db.coaches = dedupe(db.coaches);
    return db;
  }

  function merge(db, record) {
    var key = record.type;
    if (!db[key]) db[key] = [];
    db[key] = db[key].filter(function (r) { return r.id !== record.id; });
    db[key].push(record);
    db[key].sort(function (a, b) { return String(b.createdAt || "").localeCompare(String(a.createdAt || "")); });
    return db;
  }

  var db = emptyDb();
  var useServer = false;
  var ready = false;
  var pending = [];

  function flushPending() {
    if (!pending.length) return;
    pending.forEach(function (record) { db = merge(db, record); });
    pending = [];
    persist();
  }

  function pushUnique(target, record) {
    var key = record.type;
    if (!target[key]) target[key] = [];
    if (!target[key].some(function (item) { return item.id === record.id; })) target[key].push(record);
  }

  async function init() {
    var local = readLocal();
    try {
      var r = await fetch("api/report", { cache: "no-store" });
      if (r.ok) {
        var j = await r.json();
        if (j && Array.isArray(j.records)) {
          db = group(j.records);
          [local.tests, local.live, local.quizzes, local.coaches].forEach(function (list) {
            (list || []).forEach(function (record) { pushUnique(db, record); });
          });
          useServer = true;
          ready = true;
          flushPending();
          return;
        }
      }
    } catch (e) { /* local fallback */ }
    db = local;
    ready = true;
    flushPending();
  }

  function persist() {
    if (useServer) {
      fetch("api/report", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(db)
      }).catch(function () {
        useServer = false;
        writeLocal(db);
      });
      return;
    }
    writeLocal(db);
  }

  function add(type, record) {
    if (!record) return record;
    record.id = record.id || ("r_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 8));
    record.type = type;
    record.createdAt = record.createdAt || new Date().toISOString();
    if (!ready) { pending.push(record); return record; }
    db = merge(db, record);
    persist();
    return record;
  }

  function all() {
    return { tests: db.tests.slice(), live: db.live.slice(), quizzes: db.quizzes.slice(), coaches: db.coaches.slice() };
  }

  async function clear() {
    if (useServer) {
      try {
        await fetch("api/report", { method: "DELETE" });
        useServer = false;
      } catch (e) { /* fall back to local clear */ }
    }
    db = emptyDb();
    writeLocal(db);
    return db;
  }

  function isServer() { return useServer; }

  global.App2Report = { init: init, add: add, all: all, clear: clear, isServer: isServer };
})(window);
