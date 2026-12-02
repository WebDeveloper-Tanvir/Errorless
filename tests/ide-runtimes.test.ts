import { test } from "node:test"
import assert from "node:assert/strict"
import { LANGUAGES, RUNNABLE_LANGUAGES, AVAILABILITY_LABEL, detectLanguage, languageByKey, cannotRunReason } from "../lib/ide/language.ts"
import { definesMain, parseCompilerOptions, planRun, LIMITS } from "../lib/ide/router.ts"
import { buildReactPage, reactSources, resolveModule, transpileReachable } from "../lib/ide/react.ts"
import { parseFrameMessage, SANDBOX_SOURCE } from "../lib/ide/sandbox/protocol.ts"
import { frameHtml } from "../lib/ide/sandbox/frame.ts"
import { CLANG_WORKER_SOURCE } from "../lib/ide/sandbox/workers/clang.ts"
import { LUA_WORKER_SOURCE } from "../lib/ide/sandbox/workers/lua.ts"
import { SQL_WORKER_SOURCE } from "../lib/ide/sandbox/workers/sql.ts"
import { PYTHON_WORKER_SOURCE } from "../lib/ide/sandbox/workers/python.ts"
import type { ProjectFile } from "../lib/ide/project.ts"

const pf = (path: string, content = "x"): ProjectFile => ({ id: path, name: path.split("/").pop()!, path, content })

// ── registry ────────────────────────────────────────────────────────────────
test("registry: every language has a status, and unavailable ones say why", () => {
  for (const l of LANGUAGES) {
    assert.ok(l.availability in AVAILABILITY_LABEL, l.key)
    if (l.availability === "unavailable") assert.ok(l.limitations.length >= 1 && l.limitations[0].length > 10, `${l.key} needs a reason`)
    if (l.availability !== "unavailable") assert.ok(l.provider, `${l.key} names its runtime`)
  }
})

test("registry: extensions are unique and nothing is claimed that has no runtime", () => {
  const seen = new Map<string, string>()
  for (const l of LANGUAGES) for (const e of l.extensions) {
    assert.ok(!seen.has(e), `extension .${e} is claimed by ${seen.get(e)} and ${l.key}`)
    seen.set(e, l.key)
  }
  for (const l of RUNNABLE_LANGUAGES) assert.ok(!["unsupported", "none"].includes(l.runtime), `${l.key} is marked available but has no runtime`)
  for (const l of LANGUAGES.filter((x) => x.runtime === "unsupported")) assert.equal(l.availability, "unavailable", l.key)
})

test("registry: the verified set is exactly what ships", () => {
  const ok = RUNNABLE_LANGUAGES.map((l) => l.key).sort()
  assert.deepEqual(ok, ["c", "cpp", "css", "html", "javascript", "jsx", "lua", "python", "sql", "tsx", "typescript"])
  assert.equal(languageByKey("typescript")!.availability, "partial", "types are not checked")
  assert.equal(languageByKey("cpp")!.availability, "partial", "exceptions are disabled")
  for (const k of ["java", "go", "rust", "csharp", "php", "ruby", "swift", "kotlin"]) assert.equal(languageByKey(k)!.availability, "unavailable", k)
})

test("registry: no execution-server provider remains", () => {
  for (const l of LANGUAGES) assert.ok(!/judge0|piston|rapidapi/i.test(`${l.provider} ${l.limitations.join(" ")}`), l.key)
})

// ── router ──────────────────────────────────────────────────────────────────
test("router: unavailable and non-code files are refused with a reason", () => {
  const r = planRun([pf("Main.java")], pf("Main.java"))
  assert.ok(!r.ok && /cannot run here/.test(r.reason))
  const m = planRun([pf("a.md")], pf("a.md"))
  assert.ok(!m.ok && /nothing to execute/.test(m.reason))
  assert.ok(!planRun([pf("a.zzz")], pf("a.zzz")).ok)
})

test("router: C++ multi-file picks main, links the other units, ignores headers as units", () => {
  const files = [pf("main.cpp", "#include \"u.h\"\nint main(){return 0;}"), pf("utils.cpp", "int add(int a,int b){return a+b;}"), pf("utils.h", "int add(int,int);"), pf("legacy.c", "int x;")]
  const p = planRun(files, files[0])
  assert.ok(p.ok)
  if (p.ok) {
    assert.deepEqual(p.sources, ["main.cpp", "utils.cpp"])
    assert.ok(p.files.some((f) => f.path === "utils.h"), "headers are available to #include")
    assert.ok(p.notes.some((n) => /legacy\.c/.test(n)), "the C file is reported as not compiled")
  }
})

test("router: running a helper file runs the project's main instead", () => {
  const files = [pf("main.cpp", "int main(){}"), pf("utils.cpp", "int f(){return 1;}")]
  const p = planRun(files, files[1])
  assert.ok(p.ok && p.entry.path === "main.cpp" && p.notes.some((n) => /no main/.test(n)))
})

test("router: no main, or several mains, is an error and not a guess", () => {
  const none = [pf("a.c", "int f(){return 1;}")]
  assert.ok(!planRun(none, none[0]).ok)
  const two = [pf("a.c", "int main(){}"), pf("b.c", "int main(){}")]
  const own = planRun(two, two[0])
  assert.ok(own.ok && own.sources.length === 1, "running a.c does not link b.c's main")
  const helper = [pf("h.c", "int g(){}"), pf("a.c", "int main(){}"), pf("b.c", "int main(){}")]
  assert.ok(!planRun(helper, helper[0]).ok, "ambiguous entry")
})

test("router: main() detection ignores comments and strings", () => {
  assert.equal(definesMain("// int main() {\nint f(){}"), false)
  assert.equal(definesMain('const char*s="int main(){";'), false)
  assert.equal(definesMain("/* int main() */ int x;"), false)
  assert.equal(definesMain("int main(void) { return 0; }"), true)
  assert.equal(definesMain("int main(int argc, char** argv)\n{"), true)
})

test("router: python and lua send only their own sibling files", () => {
  const py = [pf("main.py", "import helper"), pf("helper.py", "x=1"), pf("a.lua", "y"), pf("pkg/m.py", "z=1")]
  const p = planRun(py, py[0])
  assert.ok(p.ok && p.files.map((f) => f.path).sort().join() === "helper.py,pkg/m.py")
  const lua = [pf("main.lua", "require('h')"), pf("h.lua", "return 1"), pf("x.py", "")]
  const l = planRun(lua, lua[0])
  assert.ok(l.ok && l.files.length === 1 && l.files[0].path === "h.lua")
})

test("router: size limits stop oversized projects", () => {
  const big = pf("big.py", "x".repeat(LIMITS.maxFileBytes + 1))
  assert.ok(!planRun([big], big).ok)
  const many = Array.from({ length: LIMITS.maxFiles + 2 }, (_, i) => pf(`m${i}.py`, "x=1"))
  assert.ok(!planRun(many, pf("main.py", "import m1")).ok)
})

test("router: compiler options are allow-listed", () => {
  const r = parseCompilerOptions("-O2 -std=c++20 -Wall -DDEBUG=1 -o /etc/x -I/etc --target=x86_64 -fsanitize=address")
  assert.deepEqual(r.flags, ["-O2", "-std=c++20", "-Wall", "-DDEBUG=1", "-fsanitize=address"])
  assert.deepEqual(r.rejected, ["-o", "/etc/x", "-I/etc", "--target=x86_64"])
})

// ── React runner ────────────────────────────────────────────────────────────
test("react: page inlines modules, the entry and a sandbox-safe runtime", () => {
  const files = [pf("App.jsx", "x"), pf("Counter.jsx", "y"), pf("style.css", "body{color:red}"), pf("data.json", '{"a":1}')]
  const out = buildReactPage({ files, entry: files[0], compiled: { "App.jsx": "exports.default=1", "Counter.jsx": "</script><b>" }, reactJs: "/*react*/", reactDomJs: "/*dom*/", nonce: "N", parentOrigin: "https://app.test" })
  assert.ok(out.html.includes("Content-Security-Policy") && out.html.includes("/*react*/") && out.html.includes('window.__entry="App.jsx"'))
  assert.ok(!out.html.includes("</script><b>"), "module code cannot break out of its script tag")
  assert.ok(out.html.includes("body{color:red}") && out.html.includes('"data.json":{"a":1}'))
  assert.deepEqual(reactSources(files).map((f) => f.path), ["App.jsx", "Counter.jsx"])
})

// ── sandbox protocol and worker sources ─────────────────────────────────────
test("sandbox protocol: phases, progress and done carry only validated numbers", () => {
  const base = { source: SANDBOX_SOURCE, nonce: "n" }
  assert.deepEqual(parseFrameMessage({ ...base, type: "phase", id: 1, name: "compile" }, "n"), { type: "phase", id: 1, name: "compile" })
  assert.equal(parseFrameMessage({ ...base, type: "phase", id: 1, name: "rm -rf" }, "n"), null)
  assert.deepEqual(parseFrameMessage({ ...base, type: "done", id: 2, exitCode: 3, compileMs: 40, runMs: "evil" }, "n"), { type: "done", id: 2, exitCode: 3, compileMs: 40, runMs: undefined, data: undefined })
  assert.equal(parseFrameMessage({ ...base, type: "progress", label: "x", loaded: "a", total: 1 }, "n"), null)
  assert.equal(parseFrameMessage({ ...base, type: "error", id: 1, stage: "compile", message: "m", compileMs: 5 }, "wrong"), null)
})

test("worker sources are syntactically valid JavaScript", () => {
  for (const [name, src] of Object.entries({ clang: CLANG_WORKER_SOURCE, lua: LUA_WORKER_SOURCE, sql: SQL_WORKER_SOURCE, python: PYTHON_WORKER_SOURCE })) {
    assert.doesNotThrow(() => new Function(src), name)
  }
})

test("workers never fake success", () => {
  assert.ok(/stage: "compile"/.test(CLANG_WORKER_SOURCE) && CLANG_WORKER_SOURCE.indexOf('name: "run"') > CLANG_WORKER_SOURCE.indexOf('stage: "compile"'), "the run phase starts only after a successful compile")
  for (const src of [CLANG_WORKER_SOURCE, LUA_WORKER_SOURCE, SQL_WORKER_SOURCE, PYTHON_WORKER_SOURCE]) assert.ok(!/setTimeout/.test(src), "no timer-based pretend execution")
})

test("sandbox frame: runtime frame allows only the runtime origin and compiles C in a classic worker", () => {
  const html = frameHtml({ nonce: "N", parentOrigin: "https://app.test", baseUrl: "https://app.test/ide-runtime/", workerSource: CLANG_WORKER_SOURCE })
  assert.ok(html.includes("connect-src https://app.test") && html.includes("'wasm-unsafe-eval'"))
  assert.ok(!html.includes('{type:"module"}'))
})

test("detectLanguage + cannotRunReason agree with the registry", () => {
  assert.equal(cannotRunReason("main.c"), "")
  assert.equal(detectLanguage("x.sql").def?.provider.includes("SQLite"), true)
})

test("react: only files reachable from the entry are transpiled; broken unrelated files do not block", async () => {
  const files = [pf("App.jsx", 'require("./Counter"); require("./style.css"); require("react")'), pf("Counter.tsx", "require('x')"), pf("lib/index.ts", ""), pf("bad.ts", "SYNTAX ERROR"), pf("style.css", "")]
  const seen: string[] = []
  const r = await transpileReachable(files, files[0], async (f) => {
    seen.push(f.path)
    return f.path === "bad.ts" ? { js: "", diagnostics: [{ line: 1, col: 1, message: "bad" }] } : { js: f.content, diagnostics: [] }
  })
  assert.deepEqual(seen, ["App.jsx", "Counter.tsx"], "bad.ts is never touched; css is an asset, not a module to transpile")
  assert.equal(r.failures.length, 0)
  assert.deepEqual(Object.keys(r.compiled), ["App.jsx", "Counter.tsx"])
  const broken = await transpileReachable([pf("App.jsx", 'require("./bad")'), pf("bad.ts", "x")], pf("App.jsx", 'require("./bad")'), async (f) => (f.name === "bad.ts" ? { js: "", diagnostics: [{ line: 2, col: 3, message: "oops" }] } : { js: f.content, diagnostics: [] }))
  assert.deepEqual(broken.failures, [{ file: "bad.ts", line: 2, col: 3, message: "oops" }])
  assert.equal(resolveModule(files, "App.jsx", "./lib")?.path, "lib/index.ts", "index files resolve like the runtime")
})

test("router: python/lua files are placed relative to the entry's folder", () => {
  const files = [pf("projects/main.py", "import helper"), pf("projects/helper.py", "x=1"), pf("projects/pkg/m.py", "y=1"), pf("other/z.py", "z=1")]
  const p = planRun(files, files[0])
  assert.ok(p.ok)
  if (p.ok) assert.deepEqual(p.files.map((f) => f.path).sort(), ["helper.py", "pkg/m.py"], "siblings keep their relative path; files outside the folder are not sent")
  const l = planRun([pf("a/s.lua", "x"), pf("a/lib/u.lua", "x")], pf("a/s.lua", "x"))
  assert.ok(l.ok && l.files[0].path === "lib/u.lua")
})
