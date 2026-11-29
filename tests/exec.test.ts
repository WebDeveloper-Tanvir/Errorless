import { test } from "node:test"
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { LANGUAGES, REMOTE_LANGUAGES, remoteLanguage } from "../lib/ide/language.ts"
import { Judge0Client } from "../lib/ide/exec/judge0-client.ts"
import { resolveLanguage } from "../lib/ide/exec/resolve.ts"
import { createZip, fromBase64, toBase64 } from "../lib/ide/exec/zip.ts"
import { validateExecRequest, LIMITS } from "../lib/ide/exec/limits.ts"
import { planSubmission } from "../lib/ide/exec/plan.ts"
import { ExecService } from "../lib/ide/exec/service.ts"
import { ExecFailure } from "../lib/ide/exec/types.ts"
import { readExecConfig } from "../lib/ide/exec/config.ts"
import { createGuard } from "../lib/ide/exec/guard.ts"
import { collectProjectFiles, formatResult } from "../lib/ide/exec/client.ts"

/** A protocol-faithful fake Judge0: tokens, queue -> processing -> final, base64 fields, auth, status ids. */
const LANGS = [
  { id: 50, name: "C (GCC 9.2.0)", source_file: "main.c", compile_cmd: "/usr/local/gcc-9.2.0/bin/gcc %s main.c" },
  { id: 54, name: "C++ (GCC 9.2.0)", source_file: "main.cpp", compile_cmd: "/usr/local/gcc-9.2.0/bin/g++ %s main.cpp" },
  { id: 62, name: "Java (OpenJDK 13.0.1)", source_file: "Main.java", compile_cmd: "/usr/local/openjdk13/bin/javac %s Main.java" },
  { id: 71, name: "Python (3.8.1)", source_file: "script.py" },
  { id: 60, name: "Go (1.13.5)", source_file: "main.go", compile_cmd: "/usr/local/go-1.13.5/bin/go build %s main.go" },
  { id: 73, name: "Rust (1.40.0)", source_file: "main.rs", compile_cmd: "/usr/local/rust-1.40.0/bin/rustc %s main.rs" },
  { id: 72, name: "Ruby (2.7.0)", source_file: "script.rb" },
]
type Sub = { payload: any; polls: number; final: any }
function fakeJudge0(opts: { token?: string; behave?: (p: any) => any; queueForever?: boolean; version?: string; langs?: typeof LANGS } = {}) {
  const subs = new Map<string, Sub>()
  const calls: string[] = []
  const deleted: string[] = []
  let n = 0
  const b64 = (s: string) => Buffer.from(s).toString("base64")
  const fetchImpl = (async (url: string, init: RequestInit = {}) => {
    const u = new URL(url)
    const h = new Headers(init.headers)
    calls.push(`${init.method ?? "GET"} ${u.pathname}`)
    if (opts.token && h.get("x-auth-token") !== opts.token) return new Response("{}", { status: 401 })
    const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status })
    const langs = opts.langs ?? LANGS
    if (u.pathname === "/about") return json({ version: opts.version ?? "1.13.1" })
    if (u.pathname === "/config_info") return json({ enable_network: false, enable_submission_delete: true })
    if (u.pathname === "/workers") return json([{ queue: "default", size: 0, available: 2, idle: 2, working: 0 }])
    if (u.pathname === "/languages") return json(langs.map(({ id, name }) => ({ id, name })))
    const lm = /^\/languages\/(\d+)$/.exec(u.pathname)
    if (lm) { const l = langs.find((x) => x.id === +lm[1]); return l ? json(l) : json({}, 404) }
    if (u.pathname === "/submissions" && init.method === "POST") {
      assert.equal(u.searchParams.get("base64_encoded"), "true")
      assert.equal(u.searchParams.get("wait"), "false")
      const payload = JSON.parse(String(init.body))
      const token = `tok-${++n}`
      subs.set(token, { payload, polls: 0, final: opts.behave ? opts.behave(payload) : { status: { id: 3, description: "Accepted" }, stdout: b64("Hello\n"), time: "0.02", wall_time: "0.03", memory: 1200, exit_code: 0 } })
      return json({ token }, 201)
    }
    const sm = /^\/submissions\/([^/]+)$/.exec(u.pathname)
    if (sm) {
      const s = subs.get(sm[1])
      if (!s) return json({}, 404)
      if (init.method === "DELETE") { deleted.push(sm[1]); return json({}) }
      s.polls++
      if (opts.queueForever) return json({ token: sm[1], status: { id: 1, description: "In Queue" } })
      if (s.polls === 1) return json({ token: sm[1], status: { id: 1, description: "In Queue" } })
      if (s.polls === 2) return json({ token: sm[1], status: { id: 2, description: "Processing" } })
      return json({ token: sm[1], ...s.final })
    }
    return json({}, 404)
  }) as unknown as typeof fetch
  return { fetchImpl, calls, deleted, subs }
}
const b64 = (s: string) => Buffer.from(s).toString("base64")
const mk = (f: ReturnType<typeof fakeJudge0>, o: Partial<ConstructorParameters<typeof ExecService>[0]> = {}, token?: string) =>
  new ExecService({ client: new Judge0Client({ baseUrl: "https://j0.test", authToken: token, fetch: f.fetchImpl }), sleep: async () => {}, ...o })
const req = (language: string, entry: string, content: string, extra: object = {}) => ({ language, entry, files: [{ path: entry, content }], ...extra })

// ── registry & resolver ─────────────────────────────────────────────────────
test("registry: browser languages never go to Judge0; every remote language has a matcher, not an id", () => {
  for (const k of ["html", "css", "javascript", "typescript", "python"]) assert.equal(LANGUAGES.find((l) => l.key === k)!.provider, "browser")
  assert.equal(remoteLanguage("html"), undefined)
  assert.equal(remoteLanguage("python"), undefined)
  assert.equal(REMOTE_LANGUAGES.length, 28)
  for (const l of REMOTE_LANGUAGES) assert.ok(l.judge0!.match instanceof RegExp, l.key)
})

test("resolver: availability comes from the provider's list; newest version wins; missing = unavailable", () => {
  const cpp = remoteLanguage("cpp")!
  assert.equal(resolveLanguage(cpp, [{ id: 1, name: "C++ (GCC 7.4.0)" }, { id: 2, name: "C++ (GCC 9.2.0)" }, { id: 3, name: "C (GCC 9.2.0)" }])!.id, 2)
  assert.equal(resolveLanguage(cpp, [{ id: 3, name: "C (GCC 9.2.0)" }]), null)
  assert.equal(resolveLanguage(remoteLanguage("c")!, [{ id: 3, name: "C (GCC 9.2.0)" }, { id: 9, name: "C++ (GCC 9.2.0)" }])!.id, 3)
})

// ── zip ─────────────────────────────────────────────────────────────────────
test("zip: produces an archive that unzip accepts with the exact contents", () => {
  const dir = mkdtempSync(join(tmpdir(), "zip-"))
  const enc = new TextEncoder()
  const zip = createZip([{ path: "utils.h", data: enc.encode("int add(int,int);\n") }, { path: "sub/é.txt", data: enc.encode("héllo") }])
  writeFileSync(join(dir, "a.zip"), zip)
  assert.equal(execFileSync("unzip", ["-p", join(dir, "a.zip"), "utils.h"]).toString(), "int add(int,int);\n")
  assert.equal(execFileSync("unzip", ["-p", join(dir, "a.zip"), "sub/é.txt"]).toString(), "héllo")
  execFileSync("unzip", ["-t", join(dir, "a.zip")])
  assert.equal(fromBase64(toBase64("héllo")), "héllo")
})

// ── validation ──────────────────────────────────────────────────────────────
test("validate: rejects bad requests with invalid_request", () => {
  const bad = (b: unknown) => { try { validateExecRequest(b); return "ok" } catch (e) { return (e as ExecFailure).error.code } }
  assert.equal(bad(null), "invalid_request")
  assert.equal(bad(req("c", "../x.c", "x")), "invalid_request")
  assert.equal(bad(req("c", "/etc/passwd", "x")), "invalid_request")
  assert.equal(bad(req("c", "main.c", "  ")), "invalid_request")
  assert.equal(bad(req("c", "main.c", "x".repeat(LIMITS.maxFileChars + 1))), "invalid_request")
  assert.equal(bad(req("c", "main.c", "x", { compilerOptions: "-O2; rm -rf /" })), "invalid_request")
  assert.equal(bad(req("c", "main.c", "x", { args: "$(id)" })), "invalid_request")
  assert.equal(bad(req("c", "main.c", "x", { stdin: "y".repeat(LIMITS.maxStdinChars + 1) })), "invalid_request")
  assert.equal(bad({ language: "c", entry: "a.c", files: [{ path: "b.c", content: "x" }] }), "invalid_request")
  assert.equal(bad({ language: "c", entry: "a.c", files: [{ path: "a.c", content: "x" }, { path: "a.c", content: "y" }] }), "invalid_request")
  assert.equal(bad(req("c", "main.c", "int main(){}", { compilerOptions: "-O2 -std=c11", args: "a b" })), "ok")
})

// ── planner ─────────────────────────────────────────────────────────────────
test("plan: multi-file C++ sends additional_files + extra sources, never concatenates", () => {
  const r = validateExecRequest({ language: "cpp", entry: "main.cpp", files: [
    { path: "main.cpp", content: '#include "utils.h"\nint main(){return add(1,2);}' },
    { path: "utils.cpp", content: "int add(int a,int b){return a+b;}" },
    { path: "utils.h", content: "int add(int,int);" },
  ], compilerOptions: "-O2" })
  const p = planSubmission(r, remoteLanguage("cpp")!, LANGS[1])
  assert.equal(p.payload.language_id, 54)
  assert.equal(p.payload.enable_network, false)
  assert.equal(p.payload.compiler_options, "-O2 utils.cpp")
  assert.equal(fromBase64(p.payload.source_code as string), '#include "utils.h"\nint main(){return add(1,2);}')
  const dir = mkdtempSync(join(tmpdir(), "p-"))
  writeFileSync(join(dir, "a.zip"), Buffer.from(p.payload.additional_files as string, "base64"))
  assert.equal(execFileSync("unzip", ["-p", join(dir, "a.zip"), "utils.cpp"]).toString(), "int add(int a,int b){return a+b;}")
  assert.equal(execFileSync("unzip", ["-p", join(dir, "a.zip"), "utils.h"]).toString(), "int add(int,int);")
  assert.ok(!(p.payload.source_code as string).includes("int add(int a"))
})

test("plan: running a helper file runs the unambiguous main file and says so", () => {
  const r = validateExecRequest({ language: "cpp", entry: "utils.cpp", files: [{ path: "utils.cpp", content: "int add(int a,int b){return a+b;}" }, { path: "main.cpp", content: "int main(){}" }] })
  const p = planSubmission(r, remoteLanguage("cpp")!, LANGS[1])
  assert.equal(p.entry, "main.cpp")
  assert.ok(p.notes.some((n) => /running main\.cpp/.test(n)))
})

test("plan: Java requires class Main with main(); errors are clear", () => {
  const j = remoteLanguage("java")!
  const t = (src: string) => { try { planSubmission(validateExecRequest(req("java", "Main.java", src)), j, LANGS[2]); return "ok" } catch (e) { return (e as ExecFailure).message } }
  assert.equal(t("public class Main { public static void main(String[] a){} }"), "ok")
  assert.match(t("public class Foo { public static void main(String[] a){} }"), /class "Main"/)
  assert.match(t("class Main {}"), /no main method/)
})

test("plan: stdin, args and limits are sent; interpreted languages ignore compiler options", () => {
  const p = planSubmission(validateExecRequest(req("ruby", "a.rb", "x", { stdin: "5\n", args: "a b", compilerOptions: "-O2" })), remoteLanguage("ruby")!, LANGS[6])
  assert.equal(fromBase64(p.payload.stdin as string), "5\n")
  assert.equal(p.payload.command_line_arguments, "a b")
  assert.equal(p.payload.compiler_options, undefined)
  assert.equal(p.payload.cpu_time_limit, LIMITS.cpuSeconds)
  assert.equal(p.payload.memory_limit, LIMITS.memoryKB)
})

// ── client ──────────────────────────────────────────────────────────────────
test("client: credentials are sent server-side; 401, 429, 503-queue and unreachable map to typed errors", async () => {
  const f = fakeJudge0({ token: "secret" })
  const ok = new Judge0Client({ baseUrl: "https://j0.test", authToken: "secret", fetch: f.fetchImpl })
  assert.equal((await ok.listLanguages()).length, LANGS.length)
  const bad = new Judge0Client({ baseUrl: "https://j0.test", authToken: "wrong", fetch: f.fetchImpl })
  await assert.rejects(bad.listLanguages(), (e: ExecFailure) => e.error.code === "unauthorized" && !/wrong/.test(e.message))
  const code = (status: number, body = "{}") => new Judge0Client({ baseUrl: "https://j0.test", fetch: (async () => new Response(body, { status })) as unknown as typeof fetch }).create({})
  await assert.rejects(code(429), (e: ExecFailure) => e.error.code === "rate_limited")
  await assert.rejects(code(503, '{"error":"queue is full"}'), (e: ExecFailure) => e.error.code === "busy")
  await assert.rejects(code(422, '{"x":"bad"}'), (e: ExecFailure) => e.error.code === "provider_error")
  await assert.rejects(code(500), (e: ExecFailure) => e.error.code === "unavailable" && e.error.retryable)
  const down = new Judge0Client({ baseUrl: "https://j0.test", fetch: (async () => { throw new Error("ECONNREFUSED") }) as unknown as typeof fetch })
  await assert.rejects(down.about(), (e: ExecFailure) => e.error.code === "unavailable")
  const rapid = new Judge0Client({ baseUrl: "https://judge0-ce.p.rapidapi.com", flavor: "rapidapi", authToken: "k", fetch: (async (_u: string, i: RequestInit) => { const h = new Headers(i.headers); assert.equal(h.get("x-rapidapi-key"), "k"); assert.equal(h.get("x-rapidapi-host"), "judge0-ce.p.rapidapi.com"); return new Response("[]") }) as unknown as typeof fetch })
  await rapid.listLanguages()
})

// ── service: the Phase 9 matrix ─────────────────────────────────────────────
const hello = (key: string, entry: string, src: string) => test(`service: ${key} hello world compiles/runs and reports time & memory`, async () => {
  const f = fakeJudge0()
  const events: string[] = []
  const r = await mk(f).run(req(key, entry, src), { onEvent: (e) => e.type === "status" && events.push(e.state) })
  assert.equal(r.outcome, "success")
  assert.equal(r.run.stdout, "Hello\n")
  assert.equal(r.timeSeconds, 0.02)
  assert.equal(r.memoryKB, 1200)
  assert.deepEqual(events, ["queued", "running"])
  assert.equal(f.subs.get("tok-1")!.payload.enable_network, false)
})
hello("c", "main.c", "int main(){return 0;}")
hello("cpp", "main.cpp", "int main(){return 0;}")
hello("java", "Main.java", "public class Main { public static void main(String[] a){} }")
hello("go", "main.go", "package main\nfunc main(){}")
hello("rust", "main.rs", "fn main(){}")
hello("ruby", "a.rb", "puts 'Hello'")

test("service: syntax error -> compile_error with the user's file name, and no success line", async () => {
  const f = fakeJudge0({ behave: () => ({ status: { id: 6, description: "Compilation Error" }, compile_output: b64("main.cpp:1:14: error: expected ';'\n"), time: null, memory: null }) })
  const r = await mk(f).run(req("cpp", "app.cpp", "int main(){ return 0 }"))
  assert.equal(r.outcome, "compile_error")
  assert.equal(r.compile.ok, false)
  assert.match(r.compile.output, /app\.cpp:1:14: error/)
  const text = formatResult(r, "app.cpp").map((l) => l.text).join("\n")
  assert.match(text, /✗ Compilation failed\./)
  assert.doesNotMatch(text, /✓|Executing/)
})

test("service: runtime exception, segfault, timeout and memory exhaustion are distinct, honest outcomes", async () => {
  const run = (final: object, lang = "cpp") => mk(fakeJudge0({ behave: () => final })).run(req(lang, lang === "cpp" ? "main.cpp" : "a.py", "int main(){}"))
  const nz = await run({ status: { id: 11, description: "Runtime Error (NZEC)" }, stderr: b64("Exception: boom\n"), exit_code: 1, memory: 900 })
  assert.equal(nz.outcome, "runtime_error"); assert.equal(nz.run.exitCode, 1); assert.match(nz.run.stderr, /boom/)
  const sv = await run({ status: { id: 7, description: "Runtime Error (SIGSEGV)" }, exit_signal: 11, memory: 900 })
  assert.equal(sv.outcome, "runtime_error"); assert.equal(sv.run.signal, "SIGSEGV")
  const tle = await run({ status: { id: 5, description: "Time Limit Exceeded" }, time: "5.0", memory: 900 })
  assert.equal(tle.outcome, "timeout")
  assert.match(formatResult(tle, "main.cpp").map((l) => l.text).join("\n"), /✗ Time limit exceeded/)
  const mem = await run({ status: { id: 11, description: "Runtime Error (NZEC)" }, stderr: b64("terminate called after throwing an instance of 'std::bad_alloc'\n"), memory: 255000 })
  assert.equal(mem.outcome, "memory_limit")
  const ok = formatResult(await run({ status: { id: 3, description: "Accepted" }, stdout: b64("x\n"), time: "0.02", memory: 1000, exit_code: 0 }), "main.cpp").map((l) => l.text)
  assert.deepEqual(ok.slice(0, 3), ["> Compiling C++...", "✓ Compilation successful.", "> Executing program..."])
  assert.ok(ok.includes("✓ Execution completed.") && ok.includes("Time: 0.02 seconds"))
})

test("service: provider internal error is not reported as success", async () => {
  const f = fakeJudge0({ behave: () => ({ status: { id: 13, description: "Internal Error" }, message: b64("boom") }) })
  await assert.rejects(mk(f).run(req("c", "main.c", "int main(){}")), (e: ExecFailure) => e.error.code === "provider_error" && e.error.retryable)
})

test("service: stdin and args reach the provider base64-encoded", async () => {
  const f = fakeJudge0()
  await mk(f).run(req("c", "main.c", "int main(){}", { stdin: "7\n8\n", args: "--x 1" }))
  const p = f.subs.get("tok-1")!.payload
  assert.equal(fromBase64(p.stdin), "7\n8\n")
  assert.equal(p.command_line_arguments, "--x 1")
})

test("service: multiple files go through additional_files", async () => {
  const f = fakeJudge0()
  await mk(f).run({ language: "java", entry: "Main.java", files: [{ path: "Main.java", content: "public class Main { public static void main(String[] a){ new Calculator(); } }" }, { path: "Calculator.java", content: "class Calculator {}" }] })
  const p = f.subs.get("tok-1")!.payload
  assert.equal(p.compiler_options, "Calculator.java")
  assert.ok(p.additional_files)
})

test("service: unsupported and unavailable languages", async () => {
  const f = fakeJudge0()
  await assert.rejects(mk(f).run(req("html", "index.html", "<p>")), (e: ExecFailure) => e.error.code === "unsupported_language")
  await assert.rejects(mk(f).run(req("cobol", "main.cob", "IDENTIFICATION DIVISION.")), (e: ExecFailure) => e.error.code === "language_unavailable")
  assert.equal(f.calls.filter((c) => c.startsWith("POST")).length, 0, "nothing was submitted")
  const st = await mk(f).languageStatuses()
  assert.equal(st.find((s) => s.key === "cpp")!.available, true)
  assert.equal(st.find((s) => s.key === "cobol")!.available, false)
  assert.equal(st.find((s) => s.key === "html")!.available, true)
})

test("service: queue timeout and overall timeout abandon the run and clean up", async () => {
  let t = 0
  const f = fakeJudge0({ queueForever: true })
  const svc = mk(f, { now: () => t, sleep: async () => { t += 5000 }, maxQueueMs: 20_000, maxWaitMs: 40_000 })
  await assert.rejects(svc.run(req("c", "main.c", "int main(){}")), (e: ExecFailure) => e.error.code === "queue_timeout")
  assert.equal(f.deleted.length, 1)
})

test("service: cancelling stops polling and deletes the submission", async () => {
  const f = fakeJudge0({ queueForever: true })
  const ctl = new AbortController()
  const svc = mk(f, { sleep: async () => { ctl.abort() } })
  await assert.rejects(svc.run(req("c", "main.c", "int main(){}"), { signal: ctl.signal }), (e: ExecFailure) => e.error.code === "cancelled")
  assert.equal(f.deleted.length, 1)
})

test("service: unreachable provider -> unavailable; wrong key -> unauthorized; language list falls back to cache", async () => {
  const down = new ExecService({ client: new Judge0Client({ baseUrl: "https://j0.test", fetch: (async () => { throw new Error("x") }) as unknown as typeof fetch }), sleep: async () => {} })
  await assert.rejects(down.run(req("c", "main.c", "int main(){}")), (e: ExecFailure) => e.error.code === "unavailable")
  await assert.rejects(mk(fakeJudge0({ token: "s" }), {}, "nope").run(req("c", "main.c", "int main(){}")), (e: ExecFailure) => e.error.code === "unauthorized")
  let fail = false
  const f = fakeJudge0()
  const flaky = (async (u: string, i: RequestInit) => { if (fail) throw new Error("down"); return f.fetchImpl(u, i) }) as unknown as typeof fetch
  let t = 0
  const svc = new ExecService({ client: new Judge0Client({ baseUrl: "https://j0.test", fetch: flaky }), now: () => t, langTtlMs: 1000, sleep: async () => {} })
  assert.ok((await svc.providerLanguages()).length)
  t = 5000; fail = true
  assert.ok((await svc.providerLanguages()).length, "stale cache served")
})

test("service: a server that rejects enable_network is only accepted when it confirms networking is off", async () => {
  const mkFetch = (netOff: boolean) => {
    const f = fakeJudge0()
    return (async (u: string, i: RequestInit = {}) => {
      const url = new URL(u)
      if (url.pathname === "/config_info") return new Response(JSON.stringify({ enable_network: !netOff }))
      if (url.pathname === "/submissions" && i.method === "POST" && "enable_network" in JSON.parse(String(i.body))) return new Response('{"enable_network":["is not allowed"]}', { status: 422 })
      return f.fetchImpl(u, i)
    }) as unknown as typeof fetch
  }
  const svc = (netOff: boolean) => new ExecService({ client: new Judge0Client({ baseUrl: "https://j0.test", fetch: mkFetch(netOff) }), sleep: async () => {} })
  assert.equal((await svc(true).run(req("c", "main.c", "int main(){}"))).outcome, "success")
  await assert.rejects(svc(false).run(req("c", "main.c", "int main(){}")), (e: ExecFailure) => /ENABLE_NETWORK=false/.test(e.message))
})

// ── health & config ─────────────────────────────────────────────────────────
test("health: enabled only when the provider answers; old Judge0 versions warn", async () => {
  const ok = await mk(fakeJudge0()).health()
  assert.equal(ok.enabled, true); assert.equal(ok.status, "ok"); assert.ok(ok.languages! >= 7)
  const old = await mk(fakeJudge0({ version: "1.13.0" })).health()
  assert.ok(old.warnings.some((w) => /1\.13\.1/.test(w)))
  const down = await new ExecService({ client: new Judge0Client({ baseUrl: "https://j0.test", fetch: (async () => { throw new Error("x") }) as unknown as typeof fetch }) }).health()
  assert.equal(down.enabled, false); assert.equal(down.status, "down")
  const wrong = await mk(fakeJudge0({ token: "s" }), {}, "bad").health()
  assert.equal(wrong.enabled, false)
})

test("config: EXEC_SERVICE_URL is required, validated, https-only in production", () => {
  assert.equal(readExecConfig({}).ok, false)
  assert.equal(readExecConfig({ EXEC_SERVICE_URL: "not a url" }).ok, false)
  assert.equal(readExecConfig({ EXEC_SERVICE_URL: "ftp://x" }).ok, false)
  assert.equal(readExecConfig({ EXEC_SERVICE_URL: "http://x", NODE_ENV: "production" }).ok, false)
  assert.equal(readExecConfig({ EXEC_SERVICE_URL: "http://x", NODE_ENV: "production", EXEC_ALLOW_INSECURE: "true" }).ok, true)
  const c = readExecConfig({ EXEC_SERVICE_URL: "https://j0.example.com/", EXEC_SERVICE_KEY: "k", EXEC_SERVICE_AUTH_HEADER: "X-Tok" })
  assert.ok(c.ok && c.baseUrl === "https://j0.example.com" && c.authHeader === "X-Tok" && c.authToken === "k")
})

test("guard: per-user and global concurrency limits, released exactly once", () => {
  const g = createGuard(2, 1)
  const r1 = g.acquire("a")
  assert.throws(() => g.acquire("a"), (e: ExecFailure) => e.error.code === "busy")
  const r2 = g.acquire("b")
  assert.throws(() => g.acquire("c"), (e: ExecFailure) => e.error.code === "busy")
  r1(); r1()
  assert.equal(g.stats().active, 1)
  g.acquire("c"); r2()
})

test("client helper: sends only the entry's folder, relative, within limits", () => {
  const c = collectProjectFiles([
    { path: "proj/main.cpp", content: "a" }, { path: "proj/utils.cpp", content: "b" }, { path: "proj/sub/x.h", content: "c" },
    { path: "other/y.cpp", content: "d" }, { path: "proj/big.txt", content: "x".repeat(LIMITS.maxFileChars + 1) }, { path: "proj/bad name.c", content: "e" },
  ], "proj/main.cpp")
  assert.equal(c.entry, "main.cpp")
  assert.deepEqual(c.files.map((f) => f.path).sort(), ["main.cpp", "sub/x.h", "utils.cpp"])
  assert.deepEqual(c.skipped.sort(), ["proj/bad name.c", "proj/big.txt"])
})
