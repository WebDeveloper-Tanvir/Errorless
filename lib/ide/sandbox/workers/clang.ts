/**
 * Source of the MODULE Web Worker that compiles C/C++ with Clang/LLVM built for WebAssembly
 * (YoWASP, ISC licence) and then runs the result with a small WASI runtime (@bjorn3/browser_wasi_shim).
 * Nothing is faked: the diagnostics are Clang's own, and a failed compile never reaches the run step.
 * Created from a Blob inside the sandboxed frame, so it has an opaque origin.
 */
export const CLANG_WORKER_SOURCE = String.raw`
var runClang = null, Exit = null, shim = null, current = 0;
var MAX_OUT = 400000, outChars = 0, dec = new TextDecoder("utf-8", { fatal: false });
function post(m) { self.postMessage(m); }

var sources = [];
function trackProgress(ev) {
  var i = sources.indexOf(ev.source);
  if (i < 0) { sources.push(ev.source); i = sources.length - 1; sources.totals = sources.totals || []; sources.dones = sources.dones || []; }
  sources.totals[i] = ev.totalLength; sources.dones[i] = ev.doneLength;
  var t = 0, d = 0;
  for (var k = 0; k < sources.length; k++) { t += sources.totals[k] || 0; d += sources.dones[k] || 0; }
  post({ type: "progress", label: "Clang compiler", loaded: d, total: t });
}

async function init(base) {
  var mod = await import(base + "clang/bundle.js");
  runClang = mod.runClang; Exit = mod.Exit;
  shim = await import(base + "wasi-shim/index.js");
  post({ type: "status", text: "Downloading the C/C++ compiler (first use only; it is cached by the browser)…" });
  // Warm-up: this fetches and instantiates the compiler so the first real compile is not slowed by it.
  await runClang(["clang", "--version"], {}, { stdout: function () {}, stderr: function () {}, fetchProgress: trackProgress });
}

function toTree(files) {
  var tree = {};
  files.forEach(function (f) {
    var parts = String(f.path).split("/").filter(Boolean), node = tree;
    for (var i = 0; i < parts.length - 1; i++) { if (typeof node[parts[i]] !== "object") node[parts[i]] = {}; node = node[parts[i]]; }
    node[parts[parts.length - 1]] = String(f.content);
  });
  return tree;
}

function writer(kind) {
  var d = new TextDecoder("utf-8", { fatal: false });
  return new shim.ConsoleStdout(function (bytes) {
    var text = d.decode(bytes, { stream: true });
    if (!text || outChars > MAX_OUT) return;
    outChars += text.length;
    post({ type: kind, id: current, text: text });
  });
}

self.onmessage = async function (e) {
  var m = e.data;
  if (m.type === "init") {
    try { await init(m.base); post({ type: "ready" }); }
    catch (err) { post({ type: "init-error", message: String(err && err.message || err) }); }
    return;
  }
  if (m.type !== "run") return;
  current = m.id; outChars = 0;
  var p = m.payload || {};
  var cpp = p.lang === "cpp";
  var dirs = {};
  (p.files || []).forEach(function (f) { var i = String(f.path).lastIndexOf("/"); if (i > 0) dirs[String(f.path).slice(0, i)] = 1; });
  var args = [cpp ? "clang++" : "clang"].concat(p.sources || [], [
    "-o", "a.wasm", "-O1", "-fdiagnostics-color=never", "-I.", cpp ? "-std=" + (p.std || "c++17") : "-std=" + (p.std || "c17"),
    // Cap linear memory at 256 MiB so a runaway allocation fails inside the program instead of freezing the tab.
    "-Wl,--max-memory=268435456", "-Wl,-z,stack-size=1048576"
  ]);
  Object.keys(dirs).forEach(function (d) { args.push("-I" + d); });
  if (!cpp) args.push("-lm"); else args.push("-fno-exceptions");
  (p.flags || []).forEach(function (f) { args.push(String(f)); });

  post({ type: "phase", id: m.id, name: "compile" });
  var errText = "", t0 = performance.now(), out = null;
  try {
    out = await runClang(args, toTree(p.files || []), { stderr: function (b) { if (b) errText += dec.decode(b, { stream: true }); }, stdout: function () {} });
  } catch (err) {
    var compileMs = Math.round(performance.now() - t0);
    var detail = errText.trim();
    if (!detail) detail = String(err && err.message || err);
    var code = err && typeof err.code === "number" ? err.code : null;
    post({ type: "error", id: m.id, stage: "compile", message: detail + (code !== null ? "\n\ncompilation terminated (exit code " + code + ")" : ""), compileMs: compileMs });
    return;
  }
  var compileMs2 = Math.round(performance.now() - t0);
  var wasm = out && out["a.wasm"];
  if (!wasm) { post({ type: "error", id: m.id, stage: "compile", message: "The compiler finished without producing a program.", compileMs: compileMs2 }); return; }
  // Warnings (if any) are shown like a real compiler shows them, before the program's output.
  if (errText.trim()) post({ type: "stderr", id: m.id, text: errText.replace(/\s+$/, "") + "\n" });

  post({ type: "phase", id: m.id, name: "run" });
  var r0 = performance.now(), exitCode = 0;
  try {
    var stdinBytes = new TextEncoder().encode(p.stdin ? String(p.stdin) : "");
    var fds = [new shim.OpenFile(new shim.File(stdinBytes)), writer("stdout"), writer("stderr")];
    var wasi = new shim.WASI([p.name || "main"].concat((p.args || []).map(String)), [], fds);
    var inst = (await WebAssembly.instantiate(wasm, { wasi_snapshot_preview1: wasi.wasiImport })).instance;
    exitCode = wasi.start(inst);
    post({ type: "done", id: m.id, exitCode: exitCode, compileMs: compileMs2, runMs: Math.round(performance.now() - r0) });
  } catch (err) {
    var msg = String(err && err.message || err);
    var hint = err instanceof RangeError ? "Stack overflow (too much recursion)." :
      /unreachable/.test(msg) ? "The program trapped (for example abort(), a failed assert, or undefined behaviour)." :
      /out of bounds|memory/.test(msg) ? "Invalid or exhausted memory (for example an out-of-bounds access, or more than 256 MiB allocated)." : "";
    post({ type: "error", id: m.id, stage: "run", message: (hint ? hint + "\n" : "") + (err && err.name ? err.name + ": " : "") + msg, compileMs: compileMs2 });
  }
};
`
