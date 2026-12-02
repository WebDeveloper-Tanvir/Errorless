"use client"

import { MAX_OUTPUT_CHARS, parseFrameMessage } from "./protocol.ts"
import { frameHtml } from "./frame.ts"

export interface RunnerCallbacks {
  onStatus?: (text: string) => void
  /** Download progress of the runtime itself (first use only; later loads come from the browser cache). */
  onProgress?: (label: string, loaded: number, total: number) => void
  /** Fired when the program is about to compile / execute. */
  onPhase?: (name: "compile" | "run") => void
  onStdout?: (text: string) => void
  onStderr?: (text: string) => void
}
export type RunOutcome =
  | { ok: true; exitCode: number; truncated: boolean; compileMs?: number; runMs: number; data?: unknown }
  | {
      ok: false
      kind: "exception" | "compile" | "timeout" | "stopped" | "init" | "busy"
      message: string
      line?: number
      /** Time spent compiling, when the failure came after (or during) compilation. */
      compileMs?: number
      runMs: number
    }

export interface RunnerConfig {
  /** Shown to the user, e.g. "Python". */
  label: string
  workerSource: string
  moduleWorker?: boolean
  /** Directory the runtime files are served from, e.g. "/ide-runtime/". */
  baseUrl: string
  /** Limit for the compile phase (if any) and for the run phase, each. */
  compileTimeoutMs?: number
  runTimeoutMs?: number
  initTimeoutMs?: number
  /** Map a raw runtime error to the text and line shown to the user. */
  formatError?: (message: string, stage: "compile" | "run") => { text: string; line?: number }
}

const nonce = () => Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, "0")).join("")

/**
 * Generic host for an in-browser runtime. The runtime is loaded lazily on first use and reused after.
 * Stop and timeouts destroy the iframe (and the worker in it): WebAssembly cannot be interrupted in
 * place, so that is the only dependable way to cancel; the next run re-initialises from the browser cache.
 */
export class SandboxRunner {
  private frame: HTMLIFrameElement | null = null
  private nonce = ""
  private ready: Promise<void> | null = null
  private seq = 0
  private active: { id: number; settle: (o: RunOutcome) => void; setTimer: (ms: number, msg: string) => void } | null = null
  private listener: ((e: MessageEvent) => void) | null = null
  private handlers: RunnerCallbacks = {}
  private outChars = 0
  private truncated = false
  private cfg: Required<Pick<RunnerConfig, "compileTimeoutMs" | "runTimeoutMs" | "initTimeoutMs">> & RunnerConfig

  constructor(cfg: RunnerConfig) {
    this.cfg = { compileTimeoutMs: 120_000, runTimeoutMs: 20_000, initTimeoutMs: 180_000, ...cfg, baseUrl: cfg.baseUrl.replace(/\/?$/, "/") }
  }

  get running() { return this.active !== null }
  /** True once the runtime has been loaded in this page (later runs start immediately). */
  get warm() { return this.ready !== null }

  private emit(kind: "onStdout" | "onStderr", text: string) {
    if (this.outChars >= MAX_OUTPUT_CHARS) return
    this.outChars += text.length
    if (this.outChars >= MAX_OUTPUT_CHARS && !this.truncated) {
      this.truncated = true
      this.handlers.onStderr?.("… output truncated (limit reached)")
      return
    }
    this.handlers[kind]?.(text)
  }

  private kill() {
    if (this.listener) window.removeEventListener("message", this.listener)
    this.listener = null
    this.frame?.remove()
    this.frame = null
    this.ready = null
  }

  private ensureFrame(): Promise<void> {
    if (this.ready) return this.ready
    const { label, initTimeoutMs } = this.cfg
    this.nonce = nonce()
    const frame = document.createElement("iframe")
    frame.setAttribute("sandbox", "allow-scripts") // opaque origin: no cookies or storage
    frame.setAttribute("aria-hidden", "true")
    frame.setAttribute("referrerpolicy", "no-referrer")
    frame.title = `${label} runtime (sandboxed)`
    frame.style.cssText = "position:absolute;width:0;height:0;border:0;visibility:hidden"
    frame.srcdoc = frameHtml({
      nonce: this.nonce, parentOrigin: window.location.origin,
      baseUrl: new URL(this.cfg.baseUrl, window.location.origin).href,
      workerSource: this.cfg.workerSource, moduleWorker: this.cfg.moduleWorker,
    })
    this.frame = frame
    this.ready = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => { this.kill(); reject(new Error(`The ${label} runtime did not start within ${Math.round(initTimeoutMs / 1000)}s.`)) }, initTimeoutMs)
      const myNonce = this.nonce
      this.listener = (e: MessageEvent) => {
        if (e.source !== frame.contentWindow) return
        const m = parseFrameMessage(e.data, myNonce)
        if (!m) return
        const run = this.active
        switch (m.type) {
          case "ready": clearTimeout(timer); resolve(); break
          case "init-error": clearTimeout(timer); this.kill(); reject(new Error(m.message)); break
          case "worker-error":
            clearTimeout(timer)
            this.kill()
            if (run) run.settle({ ok: false, kind: "exception", message: m.message, runMs: 0 })
            else reject(new Error(m.message))
            break
          case "status": this.handlers.onStatus?.(m.text); break
          case "progress": this.handlers.onProgress?.(m.label, m.loaded, m.total); break
          case "phase":
            if (run?.id === m.id) {
              this.handlers.onPhase?.(m.name)
              run.setTimer(m.name === "run" ? this.cfg.runTimeoutMs : this.cfg.compileTimeoutMs, m.name)
            }
            break
          case "stdout": if (run?.id === m.id) this.emit("onStdout", m.text); break
          case "stderr": if (run?.id === m.id) this.emit("onStderr", m.text); break
          case "done":
            if (run?.id === m.id) run.settle({ ok: true, exitCode: m.exitCode, truncated: this.truncated, compileMs: m.compileMs, runMs: m.runMs ?? 0, data: m.data })
            break
          case "error":
            if (run?.id === m.id) {
              const f = this.cfg.formatError?.(m.message, m.stage) ?? { text: m.message }
              run.settle({ ok: false, kind: m.stage === "compile" ? "compile" : "exception", message: f.text || m.message, line: f.line, compileMs: m.compileMs, runMs: 0 })
            }
            break
        }
      }
      window.addEventListener("message", this.listener)
      document.body.appendChild(frame)
    })
    this.ready.catch(() => undefined)
    return this.ready
  }

  /** Run one program. `payload` is runtime-specific (structured-cloneable). */
  async run(payload: unknown, cb: RunnerCallbacks = {}): Promise<RunOutcome> {
    const { label } = this.cfg
    if (this.active) return { ok: false, kind: "busy", message: `${label} is already running. Stop it first.`, runMs: 0 }
    this.handlers = cb
    this.outChars = 0
    this.truncated = false
    const first = !this.ready
    if (first) cb.onStatus?.(`Starting ${label} runtime…`)
    const t0 = performance.now()
    try {
      await this.ensureFrame()
    } catch (err) {
      return { ok: false, kind: "init", message: err instanceof Error ? err.message : String(err), runMs: Math.round(performance.now() - t0) }
    }
    if (first) cb.onStatus?.(`${label} runtime ready (${((performance.now() - t0) / 1000).toFixed(1)}s).`)

    const id = ++this.seq
    const start = performance.now()
    return new Promise<RunOutcome>((resolve) => {
      let timer: ReturnType<typeof setTimeout> | undefined
      const settle = (o: RunOutcome) => {
        clearTimeout(timer)
        this.active = null
        // The worker measures compile and run time itself; fall back to wall-clock for failures.
        resolve(o.ok ? o : { ...o, runMs: o.runMs || Math.round(performance.now() - start) })
      }
      const setTimer = (ms: number, phase: string) => {
        clearTimeout(timer)
        timer = setTimeout(() => {
          this.kill()
          settle({
            ok: false, kind: "timeout", runMs: 0,
            message: phase === "run"
              ? `Execution stopped after ${Math.round(ms / 1000)}s (possible infinite loop). WebAssembly cannot be interrupted in place, so the runtime was restarted.`
              : `Compilation did not finish within ${Math.round(ms / 1000)}s and was stopped.`,
          })
        }, ms)
      }
      this.active = { id, settle, setTimer }
      setTimer(this.cfg.compileTimeoutMs, "compile")
      this.frame?.contentWindow?.postMessage({ type: "run", id, nonce: this.nonce, payload }, "*")
    })
  }

  stop() {
    const a = this.active
    this.kill()
    a?.settle({ ok: false, kind: "stopped", message: "Execution stopped.", runMs: 0 })
  }

  dispose() { this.stop() }
}
