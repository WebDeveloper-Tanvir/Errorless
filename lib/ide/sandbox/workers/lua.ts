/**
 * Source of the Web Worker that runs Lua 5.4 with wasmoon (Lua compiled to WebAssembly, MIT).
 * print/io.write/io.read are wired to the IDE's terminal and Input tab; other project .lua files
 * can be loaded with require(). os/io file access works only on the worker's in-memory file system.
 */
export const LUA_WORKER_SOURCE = String.raw`
var lib = null, wasmUrl = "", current = 0;
function post(m) { self.postMessage(m); }

self.onmessage = async function (e) {
  var m = e.data;
  if (m.type === "init") {
    try {
      importScripts(m.base + "wasmoon/index.js");
      lib = self.wasmoon;
      wasmUrl = m.base + "wasmoon/glue.wasm";
      var warm = await new lib.LuaFactory(wasmUrl).createEngine();
      warm.global.close();
      post({ type: "ready" });
    } catch (err) { post({ type: "init-error", message: String(err && err.message || err) }); }
    return;
  }
  if (m.type !== "run") return;
  current = m.id;
  var p = m.payload || {}, lua = null, t0 = performance.now(), outChars = 0;
  post({ type: "phase", id: m.id, name: "run" });
  try {
    // A fresh factory per run gives a fresh in-memory file system, so deleted files cannot linger.
    var factory = new lib.LuaFactory(wasmUrl), files = p.files || [];
    for (var i = 0; i < files.length; i++) await factory.mountFile(files[i].path, files[i].content);
    lua = await factory.createEngine();
    var send = function (kind) { return function (s) { s = String(s); outChars += s.length; if (outChars < 400000) post({ type: kind, id: m.id, text: s }); }; };
    lua.global.set("__out", send("stdout"));
    lua.global.set("__err", send("stderr"));
    var stdin = String(p.stdin || ""), pos = 0;
    lua.global.set("__read", function (fmt) {
      fmt = String(fmt === undefined || fmt === null ? "l" : fmt).replace(/^\*/, "");
      if (pos >= stdin.length && fmt !== "a") return undefined;
      if (fmt === "a") { var all = stdin.slice(pos); pos = stdin.length; return all; }
      if (fmt === "n") {
        var mt = /^\s*[-+]?(0[xX][0-9a-fA-F]+|\d+\.?\d*([eE][-+]?\d+)?|\.\d+)/.exec(stdin.slice(pos));
        if (!mt) return undefined;
        pos += mt[0].length; return Number(mt[0]);
      }
      if (/^\d+$/.test(fmt)) { var n = Number(fmt), s = stdin.slice(pos, pos + n); pos += s.length; return s; }
      var nl = stdin.indexOf("\n", pos), line;
      if (nl < 0) { line = stdin.slice(pos); pos = stdin.length; } else { line = stdin.slice(pos, nl); pos = nl + 1; }
      return fmt === "L" ? line + (nl < 0 ? "" : "\n") : line;
    });
    await lua.doString([
      "local function join(...) local t = {} for i = 1, select('#', ...) do t[i] = tostring((select(i, ...))) end return table.concat(t) end",
      "print = function(...) local t = {} for i = 1, select('#', ...) do t[i] = tostring((select(i, ...))) end __out(table.concat(t, '\\t') .. '\\n') end",
      "io.write = function(...) __out(join(...)) return io.stdout end",
      "io.read = function(f) return __read(f) end",
      "io.lines = function() return function() return __read('l') end end",
      "io.stdout = { write = function(self, ...) __out(join(...)) return self end, flush = function() end, setvbuf = function() end }",
      "io.stderr = { write = function(self, ...) __err(join(...)) return self end, flush = function() end }",
      "io.stdin = { read = function(self, f) return __read(f) end, lines = function() return function() return __read('l') end end }",
    ].join("\n"));
    await lua.doString(String(p.code || ""));
    post({ type: "done", id: m.id, exitCode: 0, runMs: Math.round(performance.now() - t0) });
  } catch (err) {
    var msg = String(err && err.message || err);
    var name = String(p.name || "main.lua");
    msg = msg.replace(/\[string "[^"]*"\]/g, name);
    post({ type: "error", id: m.id, stage: "run", message: msg });
  } finally { try { if (lua) lua.global.close(); } catch (_) {} }
};
`
