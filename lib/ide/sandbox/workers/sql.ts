/**
 * Source of the Web Worker that runs SQL with SQLite compiled to WebAssembly (sql.js, MIT).
 * Every run gets a fresh, empty in-memory database, like opening a new `sqlite3 :memory:` session.
 * Results come from SQLite itself; nothing is simulated.
 */
export const SQL_WORKER_SOURCE = String.raw`
var SQL = null, current = 0;
function post(m) { self.postMessage(m); }

function cell(v) {
  if (v === null || v === undefined) return "NULL";
  if (v instanceof Uint8Array) return "<blob " + v.length + " bytes>";
  return String(v);
}
function table(res) {
  var MAXW = 60, MAXROWS = 1000;
  var cols = res.columns, rows = res.values.slice(0, MAXROWS).map(function (r) { return r.map(cell); });
  var w = cols.map(function (c, i) { var m = c.length; rows.forEach(function (r) { m = Math.max(m, (r[i] || "").length); }); return Math.min(m, MAXW); });
  var fit = function (s, n) { s = s.length > n ? s.slice(0, n - 1) + "…" : s; return s + " ".repeat(n - s.length); };
  var line = function (r) { return r.map(function (s, i) { return fit(s, w[i]); }).join(" | ").replace(/\s+$/, ""); };
  var out = [line(cols), w.map(function (n) { return "-".repeat(n); }).join("-+-")];
  rows.forEach(function (r) { out.push(line(r)); });
  out.push("(" + res.values.length + " row" + (res.values.length === 1 ? "" : "s") + (res.values.length > MAXROWS ? ", first " + MAXROWS + " shown" : "") + ")");
  return out.join("\n") + "\n";
}

self.onmessage = async function (e) {
  var m = e.data;
  if (m.type === "init") {
    try {
      importScripts(m.base + "sqljs/sql-wasm.js");
      SQL = await self.initSqlJs({ locateFile: function (f) { return m.base + "sqljs/" + f; } });
      post({ type: "ready" });
    } catch (err) { post({ type: "init-error", message: String(err && err.message || err) }); }
    return;
  }
  if (m.type !== "run") return;
  current = m.id;
  var db = null, t0 = performance.now();
  post({ type: "phase", id: m.id, name: "run" });
  try {
    db = new SQL.Database();
    var results = db.exec(String((m.payload || {}).sql || ""));
    if (!results.length) post({ type: "stdout", id: m.id, text: "OK. The script ran; no statement returned rows.\n" });
    results.forEach(function (r, i) { post({ type: "stdout", id: m.id, text: (i ? "\n" : "") + table(r) }); });
    post({ type: "done", id: m.id, exitCode: 0, runMs: Math.round(performance.now() - t0) });
  } catch (err) {
    post({ type: "error", id: m.id, stage: "run", message: "SQL error: " + String(err && err.message || err) });
  } finally { try { if (db) db.close(); } catch (_) {} }
};
`
