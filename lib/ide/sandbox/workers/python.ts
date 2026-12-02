/**
 * Source of the (classic) Web Worker that hosts Pyodide. It is created from a Blob INSIDE the sandboxed frame,
 * so it has an opaque origin: no cookies, no app storage. Network access is limited by the frame's CSP.
 * Each run gets fresh globals, like a new `python file.py` process.
 */
export const PYTHON_WORKER_SOURCE = String.raw`
var py = null, current = 0, stdinLines = [];
function post(m) { self.postMessage(m); }
async function init(base) {
  base = base + "pyodide/";
  importScripts(base + "pyodide.js");
  py = await self.loadPyodide({ indexURL: base });
  py.setStdout({ batched: function (t) { post({ type: "stdout", id: current, text: t + "\n" }); } });
  py.setStderr({ batched: function (t) { post({ type: "stderr", id: current, text: t + "\n" }); } });
  // Input comes from the Input tab, one line per input() call; once it runs out input() raises EOFError.
  py.setStdin({ stdin: function () { return stdinLines.length ? stdinLines.shift() : undefined; } });
}
self.onmessage = async function (e) {
  var m = e.data;
  if (m.type === "init") {
    try { await init(m.base); post({ type: "ready" }); }
    catch (err) { post({ type: "init-error", message: String(err && err.message || err) }); }
    return;
  }
  if (m.type === "run") {
    current = m.id;
    post({ type: "phase", id: m.id, name: "run" });
    var pl = m.payload || {}; stdinLines = pl.stdin ? String(pl.stdin).replace(/\r\n/g, "\n").split("\n") : [];
    if (stdinLines.length && stdinLines[stdinLines.length - 1] === "") stdinLines.pop();
    var g = null, made = [], before = null;
    try {
      // Project files are written next to the program (cwd) so that "import helper" finds helper.py.
      py.runPython("import os, sys, importlib; os.chdir('/home/pyodide'); sys.path.insert(0, '/home/pyodide') if '/home/pyodide' not in sys.path else None");
      before = py.runPython("list(sys.modules)").toJs();
      (pl.files || []).forEach(function (f) {
        var path = "/home/pyodide/" + f.path, dir = path.slice(0, path.lastIndexOf("/"));
        try { py.FS.mkdirTree(dir); py.FS.writeFile(path, f.content); made.push(path); } catch (_) {}
      });
      py.runPython("importlib.invalidate_caches()");
      g = py.globals.get("dict")();
      g.set("__name__", "__main__");
      try { await py.loadPackagesFromImports(pl.code, { messageCallback: function () {}, errorCallback: function (t) { post({ type: "stderr", id: current, text: t + "\n" }); } }); }
      catch (pkgErr) { post({ type: "stderr", id: current, text: "Note: could not load a package: " + String(pkgErr && pkgErr.message || pkgErr) }); }
      await py.runPythonAsync(pl.code, { globals: g });
      py.runPython("import sys; sys.stdout.flush(); sys.stderr.flush()");
      post({ type: "done", id: m.id });
    } catch (err) {
      try { py.runPython("import sys; sys.stdout.flush()"); } catch (_) {}
      post({ type: "error", id: m.id, message: String(err && err.message || err) });
    } finally {
      try { if (g) g.destroy(); } catch (_) {}
      // Leave no trace: later runs must not see stale helper modules or deleted files.
      try {
        if (before) py.runPython("import sys\nfor _n in [n for n in list(sys.modules) if n not in _keep]:\n    sys.modules.pop(_n, None)", { globals: py.toPy({ _keep: before }) });
        made.forEach(function (f) { try { py.FS.unlink(f); } catch (_) {} });
      } catch (_) {}
    }
  }
};
`
