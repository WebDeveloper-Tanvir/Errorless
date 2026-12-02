"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import { AVAILABILITY_LABEL, LANGUAGES, languageByKey } from "@/lib/ide/language"
import { buildPreview, flattenProject, type ProjectFile, type TreeNode } from "@/lib/ide/project"
import { parseBridgeMessage } from "@/lib/ide/preview-protocol"
import { transpileTs } from "@/lib/ide/typescript"
import { buildReactPage, transpileReachable } from "@/lib/ide/react"
import { SandboxRunner, type RunOutcome } from "@/lib/ide/sandbox/runner"
import { cleanTraceback } from "@/lib/ide/sandbox/protocol"
import { PYTHON_WORKER_SOURCE } from "@/lib/ide/sandbox/workers/python"
import { CLANG_WORKER_SOURCE } from "@/lib/ide/sandbox/workers/clang"
import { SQL_WORKER_SOURCE } from "@/lib/ide/sandbox/workers/sql"
import { LUA_WORKER_SOURCE } from "@/lib/ide/sandbox/workers/lua"
import { parseCompilerOptions, planRun, type RunPlan } from "@/lib/ide/router"
import type { EventKind, RunProblem, RuntimeEvent } from "@/lib/ide/events"

const MAX_EVENTS = 2000
const PAGE_TIMEOUT_MS = 15_000
/** Where the self-hosted runtimes live. Override to serve the (large) compiler from another host with CORS enabled. */
const RUNTIME_BASE = process.env.NEXT_PUBLIC_IDE_RUNTIME_BASE_URL || "/ide-runtime/"
const nonce = () => Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, "0")).join("")
const mb = (n: number) => (n / 1_000_000).toFixed(1)

export interface PreviewState { html: string; key: number; label: string }
export interface RunInput { stdin: string; args: string; compilerOptions: string; /** Manual language choice; empty = detect from the file extension. */ language: string }
interface Waiter { nonce: string; errors: number; settle: (r: { errors: number; stopped?: boolean; timedOut?: boolean }) => void; timer: ReturnType<typeof setTimeout> }
type SandboxKind = "python" | "clang" | "sqlite" | "lua"

const RUNNER_CONFIG: Record<SandboxKind, ConstructorParameters<typeof SandboxRunner>[0]> = {
  python: { label: "Python", workerSource: PYTHON_WORKER_SOURCE, baseUrl: RUNTIME_BASE, runTimeoutMs: 20_000, formatError: (m) => cleanTraceback(m) },
  clang: { label: "C/C++", workerSource: CLANG_WORKER_SOURCE, baseUrl: RUNTIME_BASE, compileTimeoutMs: 90_000, runTimeoutMs: 20_000, initTimeoutMs: 300_000 },
  sqlite: { label: "SQL", workerSource: SQL_WORKER_SOURCE, baseUrl: RUNTIME_BASE, runTimeoutMs: 20_000 },
  lua: { label: "Lua", workerSource: LUA_WORKER_SOURCE, baseUrl: RUNTIME_BASE, runTimeoutMs: 20_000 },
}

let reactLibs: Promise<{ react: string; dom: string }> | null = null
const loadReactLibs = () =>
  (reactLibs ??= Promise.all([fetch(`${RUNTIME_BASE}react/react.production.min.js`), fetch(`${RUNTIME_BASE}react/react-dom.production.min.js`)]).then(async ([a, b]) => {
    if (!a.ok || !b.ok) throw new Error("The React runtime files are not deployed (run the build step that copies them: npm run prepare:ide).")
    return { react: await a.text(), dom: await b.text() }
  }).catch((e) => { reactLibs = null; throw e }))

/**
 * Owns everything about running code: the shared log (Terminal, Output and Debug tabs read it),
 * Problems, the preview document, and the in-browser runtimes. Content is always read from the file
 * tree at run time, so unsaved editor changes are what runs. Every language runs in the browser.
 */
export function useIdeRuntime(getTree: () => TreeNode[]) {
  const [events, setEvents] = useState<RuntimeEvent[]>([])
  const [problems, setProblems] = useState<RunProblem[]>([])
  const [running, setRunning] = useState(false)
  const [preview, setPreview] = useState<PreviewState | null>(null)
  const [previewOpen, setPreviewOpen] = useState(false)
  const iframeRef = useRef<HTMLIFrameElement | null>(null)
  const seq = useRef(0)
  const waiter = useRef<Waiter | null>(null)
  const currentNonce = useRef("")
  const runners = useRef<Partial<Record<SandboxKind, SandboxRunner>>>({})
  const lastRun = useRef<string | null>(null)
  const runToken = useRef(0)
  const pendingFile = useRef<{ file: string; lineOffset: number }>({ file: "", lineOffset: 0 })
  const [input, setInput] = useState<RunInput>({ stdin: "", args: "", compilerOptions: "", language: "" })
  const inputRef = useRef(input)
  inputRef.current = input

  const getRunner = (kind: SandboxKind) => (runners.current[kind] ??= new SandboxRunner({ ...RUNNER_CONFIG[kind] }))

  const add = useCallback((kind: EventKind, text: string) => {
    setEvents((p) => [...p.slice(-(MAX_EVENTS - 1)), { id: ++seq.current, kind, text, at: Date.now() }])
  }, [])
  const addProblem = useCallback((file: string, message: string, line = 0, column = 0, source = "runtime", severity: "error" | "warning" = "error") => {
    setProblems((p) => [...p, { id: ++seq.current, severity, message, file, line, column, source }])
  }, [])

  // Messages from the sandboxed preview frame (untrusted text; validated, never evaluated).
  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      const frame = iframeRef.current
      if (!frame || e.source !== frame.contentWindow) return
      const m = parseBridgeMessage(e.data, currentNonce.current)
      const w = waiter.current
      if (!m || !w || w.nonce !== currentNonce.current) return
      if (m.type === "console") add(m.level === "error" ? "stderr" : m.level === "warn" ? "warn" : "stdout", m.text)
      else if (m.type === "error") {
        w.errors++
        const { file, lineOffset } = pendingFile.current
        const line = m.line > 0 && lineOffset >= 0 ? Math.max(1, m.line - lineOffset) : 0
        add("error", `${m.message}${line ? ` (${file}:${line}${m.col ? ":" + m.col : ""})` : ""}`)
        addProblem(file, m.message, line, m.col, "runtime")
      } else if (m.type === "done") {
        clearTimeout(w.timer)
        waiter.current = null
        w.settle({ errors: w.errors })
      }
    }
    window.addEventListener("message", onMessage)
    return () => window.removeEventListener("message", onMessage)
  }, [add, addProblem])

  useEffect(() => () => { Object.values(runners.current).forEach((r) => r?.dispose()) }, [])

  const settleWaiter = (r: { stopped?: boolean }) => {
    const w = waiter.current
    if (!w) return
    clearTimeout(w.timer)
    waiter.current = null
    w.settle({ errors: w.errors, ...r })
  }

  const finish = useCallback((ok: boolean, okText: string, failText: string, ms?: number) => {
    add(ok ? "success" : "error", ok ? okText : failText)
    if (ms !== undefined) add("system", `Finished in ${ms} ms`)
  }, [add])

  /** Show an already-built page in the sandboxed preview and wait for it to finish loading. */
  const showPage = useCallback(async (built: { html: string; page: string; lineOffset?: number }, n: string, entryPath: string) => {
    currentNonce.current = n
    pendingFile.current = { file: entryPath, lineOffset: built.lineOffset ?? -1 }
    const result = new Promise<{ errors: number; stopped?: boolean; timedOut?: boolean }>((settle) => {
      const timer = setTimeout(() => { waiter.current = null; settle({ errors: 0, timedOut: true }) }, PAGE_TIMEOUT_MS)
      waiter.current = { nonce: n, errors: 0, settle, timer }
    })
    setPreview((p) => ({ html: built.html, key: (p?.key ?? 0) + 1, label: built.page }))
    return result
  }, [])

  /** Render `entry` (HTML, CSS, JS or TS) in the sandboxed preview. */
  const renderPreview = useCallback(async (files: ProjectFile[], entry: ProjectFile, compiled: Record<string, string>) => {
    const n = nonce()
    const built = buildPreview({ files, entry, nonce: n, parentOrigin: window.location.origin, compiled })
    built.notes.forEach((t) => add("warn", t))
    built.missing.forEach((m) => { add("warn", `Referenced file not found: ${m}`); addProblem(built.page, `Referenced file not found: ${m}`, 0, 0, "preview", "warning") })
    if (!built.html) return { built, result: null as null }
    return { built, result: await showPage(built, n, entry.path) }
  }, [add, addProblem, showPage])

  const stop = useCallback(() => {
    runToken.current++
    Object.values(runners.current).forEach((r) => r?.stop())
    settleWaiter({ stopped: true })
    setPreview((p) => (p ? { html: "", key: p.key + 1, label: "" } : p))
    setRunning(false)
    add("system", "Execution stopped.")
  }, [add])

  /** Run a file with one of the WebAssembly runtimes (Python, C/C++, SQL, Lua) and report the outcome. */
  const runSandbox = useCallback(async (plan: RunPlan, alive: () => boolean) => {
    const kind = plan.lang.runtime as SandboxKind
    const { entry, lang } = plan
    const inp = inputRef.current
    let payload: unknown
    if (kind === "clang") {
      const opts = parseCompilerOptions(inp.compilerOptions)
      if (opts.rejected.length) add("warn", `Ignored compiler option(s) that are not allowed: ${opts.rejected.join(" ")}`)
      payload = {
        lang: lang.compiler?.family ?? "c", std: lang.compiler?.std, files: plan.files, sources: plan.sources,
        stdin: inp.stdin, flags: opts.flags, args: inp.args.trim() ? inp.args.trim().split(/\s+/) : [], name: entry.name.replace(/\.[^.]+$/, ""),
      }
    } else if (kind === "python") payload = { code: entry.content, stdin: inp.stdin, files: plan.files }
    else if (kind === "lua") payload = { code: entry.content, name: entry.name, stdin: inp.stdin, files: plan.files }
    else payload = { sql: entry.content }

    plan.notes.forEach((t) => add("warn", t))
    const runner = getRunner(kind)
    if (!runner.warm && lang.download) add("system", `First use downloads the ${lang.label} runtime (${lang.download}). It is cached by your browser afterwards.`)
    let pct = -10
    // Runtimes stream raw chunks; the terminal shows whole lines (a partial last line is shown when the run ends).
    const sink = (kind: "stdout" | "stderr") => {
      let buf = ""
      return {
        push: (t: string) => { buf += t; const lines = buf.split("\n"); buf = lines.pop() ?? ""; lines.forEach((l) => add(kind, l)) },
        flush: () => { if (buf) add(kind, buf); buf = "" },
      }
    }
    const so = sink("stdout"), se = sink("stderr")
    const out: RunOutcome = await runner.run(payload, {
      onStatus: (t) => add("system", t.replace(/…$/, "...")),
      onProgress: (label, loaded, total) => {
        if (!total) return
        const p = Math.min(100, Math.floor((loaded / total) * 10) * 10)
        if (p > pct) { pct = p; add("system", `Downloading ${label}: ${mb(loaded)} / ${mb(total)} MB (${p}%)`) }
      },
      onPhase: (name) => add("system", name === "compile" ? `Compiling ${plan.sources.join(" ")}...` : `Running ${entry.name}...`),
      onStdout: so.push,
      onStderr: se.push,
    })
    so.flush(); se.flush()
    if (!alive()) return
    const times = (compileMs?: number, runMs?: number) => {
      if (compileMs !== undefined) add("system", `Compile time: ${compileMs} ms`)
      if (runMs !== undefined) add("system", compileMs !== undefined ? `Run time: ${runMs} ms` : `Finished in ${runMs} ms`)
    }
    if (out.ok) {
      if (out.exitCode === 0) add("success", "Execution completed.")
      else { add("error", `Program exited with code ${out.exitCode}.`); addProblem(entry.path, `Exited with code ${out.exitCode}`, 0, 0, "runtime") }
      times(out.compileMs, out.runMs)
      return
    }
    switch (out.kind) {
      case "stopped": return // stop() already logged it
      case "compile": {
        out.message.split("\n").forEach((l) => add("stderr", l))
        for (const m of out.message.matchAll(/^(.+?):(\d+):(\d+): (fatal error|error|warning): (.*)$/gm)) {
          addProblem(m[1], m[5], Number(m[2]), Number(m[3]), "clang", m[4] === "warning" ? "warning" : "error")
        }
        if (/exceptions disabled|cannot use '(try|throw|catch)'/.test(out.message)) add("warn", "C++ exceptions are not supported in this browser build. Use return codes instead of try/catch/throw.")
        add("error", "Compilation failed. The program was not run.")
        if (out.compileMs !== undefined) add("system", `Compile time: ${out.compileMs} ms`)
        return
      }
      case "exception": {
        out.message.split("\n").forEach((l) => add("stderr", l))
        addProblem(entry.path, out.message.trim().split("\n").pop() || "Runtime error", out.line ?? 0, 0, kind)
        add("error", "Execution failed.")
        times(out.compileMs, out.runMs)
        return
      }
      default:
        add("error", out.message)
        if (out.compileMs !== undefined) add("system", `Compile time: ${out.compileMs} ms`)
    }
  }, [add, addProblem])

  const run = useCallback(async (target: string | { id: string }): Promise<void> => {
    const files = flattenProject(getTree())
    const entry = typeof target === "string"
      ? files.find((f) => f.path === target) ?? (files.filter((f) => f.name === target).length === 1 ? files.find((f) => f.name === target) : undefined)
      : files.find((f) => f.id === target.id)
    if (!entry) {
      const ambiguous = typeof target === "string" && files.filter((f) => f.name === target).length > 1
      add("error", ambiguous ? `More than one file is named ${target}. Use its full path.` : `File not found: ${typeof target === "string" ? target : target.id}`)
      return
    }
    if (running) stop()
    const token = ++runToken.current
    const alive = () => runToken.current === token
    lastRun.current = entry.id
    setProblems([])
    const override = inputRef.current.language
    add("command", `run ${entry.path}${override ? ` (as ${languageByKey(override)?.label ?? override})` : ""}`)

    const plan = planRun(files, entry, override)
    if (!plan.ok) { add("error", plan.reason); return }
    if (!entry.content.trim()) { add("error", `${entry.path} is empty. Nothing was executed.`); return }

    setRunning(true)
    try {
      switch (plan.lang.runtime) {
        case "html": {
          add("system", "Starting HTML preview...")
          setPreviewOpen(true)
          const { built, result } = await renderPreview(files, entry, {})
          if (!alive()) return
          if (!result) { add("error", built.notes[0] ?? "Nothing to render."); break }
          if (result.timedOut) { add("error", `The page did not finish loading within ${PAGE_TIMEOUT_MS / 1000}s. Use Stop if it is stuck.`); break }
          if (result.errors) { add("error", `The page rendered with ${result.errors} script error(s). See Problems.`); break }
          add("system", "HTML rendered successfully.")
          add("system", "Preview updated.")
          break
        }
        case "css": {
          add("system", "Applying CSS to the preview...")
          const { built, result } = await renderPreview(files, entry, {})
          if (!alive()) return
          if (!result) { add("error", built.notes[0] ?? "Nothing to render."); break }
          setPreviewOpen(true)
          add("system", `CSS applied to ${built.page}.`)
          add("system", "Preview updated.")
          break
        }
        case "browser-js":
        case "browser-ts": {
          const compiled: Record<string, string> = {}
          const ts = plan.lang.runtime === "browser-ts"
          if (ts) {
            add("system", "Transpiling TypeScript...")
            for (const f of files.filter((x) => /\.(ts|mts)$/i.test(x.name))) {
              const r = await transpileTs(f.content, f.name)
              if (r.diagnostics.length) {
                r.diagnostics.forEach((d) => { add("error", `${f.path}:${d.line}:${d.col} ${d.message}`); addProblem(f.path, d.message, d.line, d.col, "typescript") })
                add("error", "TypeScript could not be transpiled. Nothing was executed.")
                return
              }
              compiled[f.path] = r.js
            }
            if (!alive()) return
          }
          add("system", ts ? "Executing TypeScript..." : "Executing JavaScript...")
          const t0 = performance.now()
          const { built, result } = await renderPreview(files, entry, compiled)
          if (!alive()) return
          if (!result) { add("error", built.notes[0] ?? "Nothing to execute."); break }
          if (result.timedOut) { add("error", `Execution did not finish within ${PAGE_TIMEOUT_MS / 1000}s. Use Stop if it is stuck.`); break }
          finish(result.errors === 0, "Execution completed.", `Execution finished with ${result.errors} error(s). See Problems.`, Math.round(performance.now() - t0))
          break
        }
        case "browser-react": {
          add("system", "Transpiling JSX/TSX...")
          const { compiled, failures } = await transpileReachable(files, entry, (f) => transpileTs(f.content, f.name, { module: "commonjs", jsx: true }))
          if (failures.length) {
            failures.forEach((d) => { add("error", `${d.file}:${d.line}:${d.col} ${d.message}`); addProblem(d.file, d.message, d.line, d.col, "typescript") })
            add("error", "JSX/TSX could not be transpiled. Nothing was executed.")
            return
          }
          if (!alive()) return
          let libs: { react: string; dom: string }
          try { libs = await loadReactLibs() } catch (e) { add("error", e instanceof Error ? e.message : "The React runtime could not be loaded."); return }
          if (!alive()) return
          add("system", "Rendering with React 18...")
          setPreviewOpen(true)
          const n = nonce()
          const built = buildReactPage({ files, entry, compiled, reactJs: libs.react, reactDomJs: libs.dom, nonce: n, parentOrigin: window.location.origin })
          const t0 = performance.now()
          const result = await showPage(built, n, entry.path)
          if (!alive()) return
          if (result.timedOut) { add("error", `The page did not finish loading within ${PAGE_TIMEOUT_MS / 1000}s. Use Stop if it is stuck.`); break }
          finish(result.errors === 0, "Rendered.", `Rendered with ${result.errors} error(s). See Problems.`, Math.round(performance.now() - t0))
          break
        }
        case "python":
        case "clang":
        case "sqlite":
        case "lua":
          await runSandbox(plan, alive)
          break
        default:
          add("error", `${plan.lang.label} has no runtime.`)
      }
    } catch (err) {
      add("error", err instanceof Error ? err.message : "Unexpected error while running.")
    } finally {
      if (alive()) setRunning(false)
    }
  }, [getTree, running, stop, add, addProblem, renderPreview, showPage, finish, runSandbox])

  const refresh = useCallback(() => { if (lastRun.current) void run({ id: lastRun.current }) }, [run])

  /** Terminal commands. Only what is real: help, clear, run, languages. */
  const command = useCallback((raw: string, clearTerminal: () => void) => {
    const cmd = raw.trim()
    if (!cmd) return
    const [name, ...rest] = cmd.split(/\s+/)
    if (name === "clear" || name === "cls") { clearTerminal(); return }
    if (name === "run") {
      if (rest.length) void run(rest.join(" "))
      else if (lastRun.current) void run({ id: lastRun.current })
      else { add("command", cmd); add("error", "No file selected. Open a file, then use run, or run <filename>.") }
      return
    }
    add("command", cmd)
    if (name === "languages") {
      for (const status of ["full", "partial", "experimental"] as const) {
        const list = LANGUAGES.filter((l) => l.availability === status && l.runtime !== "none")
        if (list.length) add("stdout", `${AVAILABILITY_LABEL[status]}: ${list.map((l) => l.label).join(", ")}`)
      }
      const un = LANGUAGES.filter((l) => l.availability === "unavailable" && l.runtime === "unsupported")
      add("warn", `Unavailable in the browser (no verified runtime): ${un.map((l) => l.label).join(", ")}`)
      add("stdout", "Everything runs in your browser; nothing is sent to a server. See the language list in the Input tab for each language's limits.")
      return
    }
    if (name === "help") {
      ;["Commands:", "  run <file>   run a file (HTML, CSS, JavaScript, TypeScript, JSX/TSX, Python, SQL, Lua, C, C++)", "  run          run the active file", "  languages    list languages and how well each is supported", "  clear        clear the terminal", "  help         show this message", "Program input and compiler options are set in the Input tab.", "This is not a shell: npm, git, pip and other system commands are not available here."].forEach((l) => add("stdout", l))
      return
    }
    add("error", `'${name}' is not supported. This terminal is not a shell and cannot run system commands. Type help.`)
  }, [add, run])

  const setActive = useCallback((id: string | null) => { if (id) lastRun.current = id }, [])

  return { events, problems, running, preview, previewOpen, setPreviewOpen, iframeRef, run, stop, refresh, command, setActive, log: add, clearProblems: () => setProblems([]), input, setInput }
}
