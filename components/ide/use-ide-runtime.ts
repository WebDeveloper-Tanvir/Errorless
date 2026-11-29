"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import { cannotRunReason, detectLanguage, LANGUAGES, remoteLanguage } from "@/lib/ide/language"
import { collectProjectFiles, errorTitle, formatResult, streamExecute } from "@/lib/ide/exec/client"
import type { HealthReport, LanguageStatus } from "@/lib/ide/exec/types"
import { buildPreview, flattenProject, type ProjectFile, type TreeNode } from "@/lib/ide/project"
import { parseBridgeMessage } from "@/lib/ide/preview-protocol"
import { transpileTs } from "@/lib/ide/typescript"
import { PythonRunner } from "@/lib/ide/python-runner"
import { cleanTraceback } from "@/lib/ide/python-protocol"
import type { EventKind, RunProblem, RuntimeEvent } from "@/lib/ide/events"

const MAX_EVENTS = 2000
const PAGE_TIMEOUT_MS = 15_000
const nonce = () => Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, "0")).join("")

export interface PreviewState { html: string; key: number; label: string }
export interface RunInput { stdin: string; args: string; compilerOptions: string; /** Manual language choice; empty = detect from the file extension. */ language: string }
export type ExecAvailability = { state: "unknown" } | { state: "ready"; health: Omit<HealthReport, "warnings"> & { warnings: number }; languages: LanguageStatus[] } | { state: "off"; message: string }
interface Waiter { nonce: string; errors: number; settle: (r: { errors: number; stopped?: boolean; timedOut?: boolean }) => void; timer: ReturnType<typeof setTimeout> }

/**
 * Owns everything about running code: the shared log (Terminal, Output and Debug tabs read it),
 * Problems, the preview document, and the Python runner. Content is always read from the file tree at
 * run time, so unsaved editor changes are what runs.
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
  const python = useRef<PythonRunner | null>(null)
  const lastRun = useRef<string | null>(null)
  const runToken = useRef(0)
  const pendingFile = useRef<{ file: string; lineOffset: number }>({ file: "", lineOffset: 0 })
  const abort = useRef<AbortController | null>(null)
  const [input, setInput] = useState<RunInput>({ stdin: "", args: "", compilerOptions: "", language: "" })
  const inputRef = useRef(input)
  inputRef.current = input
  const [exec, setExec] = useState<ExecAvailability>({ state: "unknown" })
  const execCheckedAt = useRef(0)

  /** Asks the server whether the execution service is really up (health check) and which languages it lists. */
  const checkExec = useCallback(async (force = false): Promise<ExecAvailability> => {
    if (!force && execCheckedAt.current && Date.now() - execCheckedAt.current < 30_000) return execRef.current
    execCheckedAt.current = Date.now()
    let next: ExecAvailability
    try {
      const r = await fetch("/api/ide/languages", { cache: "no-store" })
      const j = await r.json().catch(() => null)
      if (r.status === 401 || (r.status === 404 && !j)) next = { state: "off", message: "Sign in to run compiled languages." }
      else if (j?.execution?.enabled) next = { state: "ready", health: j.execution, languages: j.languages ?? [] }
      else next = { state: "off", message: j?.execution?.message ?? "The execution service is not available." }
    } catch { next = { state: "off", message: "Could not reach the execution service." } }
    execRef.current = next
    setExec(next)
    return next
  }, [])
  const execRef = useRef<ExecAvailability>({ state: "unknown" })
  useEffect(() => { void checkExec(true) }, [checkExec])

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

  useEffect(() => () => { python.current?.dispose() }, [])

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

  /** Render `entry` in the sandboxed preview and wait for the page to finish loading. */
  const renderPreview = useCallback(async (files: ProjectFile[], entry: ProjectFile, compiled: Record<string, string>) => {
    const n = nonce()
    const built = buildPreview({ files, entry, nonce: n, parentOrigin: window.location.origin, compiled })
    built.notes.forEach((t) => add("warn", t))
    built.missing.forEach((m) => { add("warn", `Referenced file not found: ${m}`); addProblem(built.page, `Referenced file not found: ${m}`, 0, 0, "preview", "warning") })
    if (!built.html) return { built, result: null as null }
    currentNonce.current = n
    pendingFile.current = { file: entry.path, lineOffset: built.lineOffset ?? -1 }
    const result = new Promise<{ errors: number; stopped?: boolean; timedOut?: boolean }>((settle) => {
      const timer = setTimeout(() => { waiter.current = null; settle({ errors: 0, timedOut: true }) }, PAGE_TIMEOUT_MS)
      waiter.current = { nonce: n, errors: 0, settle, timer }
    })
    setPreview((p) => ({ html: built.html, key: (p?.key ?? 0) + 1, label: built.page }))
    return { built, result: await result }
  }, [add, addProblem])

  const stop = useCallback(() => {
    runToken.current++
    python.current?.stop()
    abort.current?.abort()
    settleWaiter({ stopped: true })
    setPreview((p) => (p ? { html: "", key: p.key + 1, label: "" } : p))
    setRunning(false)
    add("system", "Execution stopped.")
  }, [add])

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
    const detected = detectLanguage(entry.name)
    const override = inputRef.current.language ? remoteLanguage(inputRef.current.language) : undefined
    const info = override ? { ...detected, runtime: "remote" as const, remote: override.key, label: override.label } : detected
    add("command", `run ${entry.path}${override ? ` (as ${override.label})` : ""}`)

    const reason = override ? "" : cannotRunReason(entry.name)
    if (reason) { add("error", reason); return }
    if (!entry.content.trim()) { add("error", `${entry.path} is empty. Nothing was executed.`); return }

    setRunning(true)
    try {
      switch (info.runtime) {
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
          const ts = info.runtime === "browser-ts"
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
        case "python": {
          python.current ??= new PythonRunner({ baseUrl: process.env.NEXT_PUBLIC_PYODIDE_BASE_URL })
          const out = await python.current.run(entry.content, {
            onStatus: (t) => add("system", t.replace(/…$/, "...")),
            onStart: () => add("system", "Executing Python..."),
            onStdout: (t) => add("stdout", t),
            onStderr: (t) => add("stderr", t),
          }, inputRef.current.stdin)
          if (!alive()) return
          if (out.ok) finish(true, "Execution completed.", "", out.ms)
          else if (out.kind === "exception") {
            const c = cleanTraceback(out.message)
            c.text.split("\n").forEach((l) => add("stderr", l))
            addProblem(entry.path, c.text.split("\n").pop() || "Python error", c.line ?? 0, 0, "python")
            finish(false, "", "Execution failed.", out.ms)
          } else if (out.kind === "stopped") { /* stop() already logged it */ }
          else finish(false, "", out.message)
          break
        }
        case "remote": {
          const avail = await checkExec()
          if (!alive()) return
          if (avail.state !== "ready") {
            add("error", `✗ Cannot run ${info.label}: ${avail.state === "off" ? avail.message : "the execution service status is unknown."}`)
            if (avail.state === "off" && !/Sign in/.test(avail.message)) add("system", "Compiled languages need the Errorless execution service. See docs/IDE.md (Deployment) for how to enable it.")
            break
          }
          const listed = avail.languages.find((l) => l.key === info.remote)
          if (!listed?.available) { add("error", `✗ ${info.label} is not installed on this execution service.`); break }
          const { files: sent, entry: sentEntry, skipped } = collectProjectFiles(files.map((f) => ({ path: f.path, content: f.content })), entry.path)
          skipped.forEach((p) => add("warn", `Not sent (too large, too many files, or unsupported name): ${p}`))
          const inp = inputRef.current
          abort.current = new AbortController()
          const t0 = performance.now()
          const outcome = await streamExecute(
            { language: info.remote!, entry: sentEntry, files: sent, stdin: inp.stdin || undefined, args: inp.args.trim() || undefined, compilerOptions: inp.compilerOptions.trim() || undefined },
            { signal: abort.current.signal, onStatus: (st) => { if (alive()) add("system", st === "queued" ? "> Submitted to the execution service..." : "> Running in the sandbox...") } },
          )
          if (!alive()) return
          if (!outcome.ok) {
            if (outcome.error.code === "cancelled") break
            add("error", `✗ ${errorTitle(outcome.error)}`)
            add("stderr", outcome.error.message)
            if (outcome.error.retryable) add("system", "This is usually temporary. Try again.")
            if (outcome.error.code === "unconfigured" || outcome.error.code === "unavailable") void checkExec(true)
            break
          }
          const r = outcome.result
          formatResult(r, entry.name).forEach((l) => add(l.kind, l.text))
          if (r.outcome === "compile_error") addProblem(entry.path, "Compilation failed", 0, 0, "compiler")
          else if (r.outcome !== "success") addProblem(entry.path, r.message ?? `Program ended: ${r.status.description}`, 0, 0, "runtime")
          add("system", `Round trip: ${Math.round(performance.now() - t0)} ms`)
          break
        }
      }
    } catch (err) {
      add("error", err instanceof Error ? err.message : "Unexpected error while running.")
    } finally {
      if (alive()) setRunning(false)
    }
  }, [getTree, running, stop, add, addProblem, renderPreview, finish, checkExec])

  const refresh = useCallback(() => { if (lastRun.current) void run({ id: lastRun.current }) }, [run])

  /** Terminal commands. Only what is real: help, clear, run. */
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
      void checkExec(true).then((a) => {
        const browser = LANGUAGES.filter((l) => l.provider === "browser").map((l) => l.label)
        add("stdout", `In your browser: ${browser.join(", ")}`)
        if (a.state !== "ready") { add("warn", `Execution service: not available (${a.state === "off" ? a.message : "unknown"}).`); return }
        const ok = a.languages.filter((l) => l.provider === "judge0" && l.available)
        const no = a.languages.filter((l) => l.provider === "judge0" && !l.available)
        add("stdout", `On the execution service (${ok.length}): ${ok.map((l) => l.label).join(", ") || "none"}`)
        if (no.length) add("warn", `Not installed on this service: ${no.map((l) => l.label).join(", ")}`)
      })
      return
    }
    if (name === "help") {
      ;["Commands:", "  run <file>   run a file (HTML, CSS, JS, TS, Python in your browser; C, C++, Java, Go, Rust and more on the execution service)", "  run          run the active file", "  languages    list languages available right now", "  clear        clear the terminal", "  help         show this message", "Program input, arguments and compiler options are set in the Input tab.", "This is not a shell: npm, git, pip and other system commands are not available here."].forEach((l) => add("stdout", l))
      return
    }
    add("error", `'${name}' is not supported. This terminal is not a shell and cannot run system commands. Type help.`)
  }, [add, run])

  const setActive = useCallback((id: string | null) => { if (id) lastRun.current = id }, [])

  return { events, problems, running, preview, previewOpen, setPreviewOpen, iframeRef, run, stop, refresh, command, setActive, log: add, clearProblems: () => setProblems([]), input, setInput, exec, refreshExec: () => checkExec(true) }
}
