import { SseParser } from "../../debug/sse.ts"
import type { EventKind } from "../events.ts"
import { LIMITS } from "./limits.ts"
import type { ExecError, ExecEvent, ExecRequest, ExecResult } from "./types.ts"

export interface ClientFile { path: string; content: string }
export interface Collected { files: ClientFile[]; entry: string; skipped: string[] }

/**
 * Picks the files that travel with a run: everything in the entry file's folder (paths relative to it),
 * within the service's size limits. The entry is always included.
 */
export function collectProjectFiles(all: ClientFile[], entryPath: string): Collected {
  const slash = entryPath.lastIndexOf("/")
  const dir = slash >= 0 ? entryPath.slice(0, slash + 1) : ""
  const rel = (p: string) => p.slice(dir.length)
  const entry = all.find((f) => f.path === entryPath)!
  const out: ClientFile[] = [{ path: rel(entry.path), content: entry.content }]
  const skipped: string[] = []
  let total = entry.content.length
  for (const f of all) {
    if (f.path === entryPath || !f.path.startsWith(dir)) continue
    const r = rel(f.path)
    const tooBig = f.content.length > LIMITS.maxFileChars
    if (out.length >= LIMITS.maxFiles || total + f.content.length > LIMITS.maxTotalChars || tooBig || !/^[A-Za-z0-9_.-]+(\/[A-Za-z0-9_.-]+){0,4}$/.test(r)) { skipped.push(f.path); continue }
    out.push({ path: r, content: f.content }); total += f.content.length
  }
  return { files: out, entry: rel(entry.path), skipped }
}

export type StreamOutcome =
  | { ok: true; result: ExecResult }
  | { ok: false; error: ExecError }

/** POSTs a run and consumes the SSE stream. Never throws for service/network problems; returns a typed error. */
export async function streamExecute(
  body: ExecRequest,
  opts: { signal?: AbortSignal; onStatus?: (s: "queued" | "running") => void; fetch?: typeof fetch } = {},
): Promise<StreamOutcome> {
  const f = opts.fetch ?? ((...a: Parameters<typeof fetch>) => fetch(...a))
  let res: Response
  try {
    res = await f("/api/ide/execute", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: opts.signal })
  } catch {
    if (opts.signal?.aborted) return { ok: false, error: { code: "cancelled", message: "Execution was cancelled.", retryable: false } }
    return { ok: false, error: { code: "unavailable", message: "Network error: the request could not be sent.", retryable: true } }
  }
  const ct = res.headers.get("content-type") ?? ""
  if (!ct.includes("text/event-stream")) {
    const j = await res.json().catch(() => null) as { error?: ExecError } | null
    if (j?.error?.code) return { ok: false, error: j.error }
    // Clerk answers signed-out API calls with a bare 404.
    if (res.status === 401 || (res.status === 404 && !j)) return { ok: false, error: { code: "sign_in", message: "Sign in to run compiled languages.", retryable: false } }
    return { ok: false, error: { code: "unavailable", message: `The execution endpoint returned ${res.status}.`, retryable: res.status >= 500 } }
  }
  const parser = new SseParser()
  const dec = new TextDecoder()
  const reader = res.body!.getReader()
  let final: StreamOutcome | null = null
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      for (const m of parser.push(dec.decode(value, { stream: true }))) {
        let data: unknown
        try { data = JSON.parse(m.data) } catch { continue }
        if (m.event === "status") opts.onStatus?.((data as { state: "queued" | "running" }).state)
        else if (m.event === "result") final = { ok: true, result: data as ExecResult }
        else if (m.event === "error") final = { ok: false, error: data as ExecError }
      }
    }
  } catch {
    if (opts.signal?.aborted) return { ok: false, error: { code: "cancelled", message: "Execution was cancelled.", retryable: false } }
  }
  return final ?? { ok: false, error: { code: "unavailable", message: "The connection closed before a result arrived.", retryable: true } }
}

export interface Line { kind: EventKind; text: string }
const lines = (kind: EventKind, s: string): Line[] => (s ? s.replace(/\n$/, "").split("\n").map((text) => ({ kind, text })) : [])
const secs = (n: number | null) => (n === null ? null : `${n.toFixed(n < 0.01 && n > 0 ? 3 : 2)} seconds`)

/** Terminal transcript for a finished run. A success line appears only when the program really ran to completion. */
export function formatResult(r: ExecResult, file: string): Line[] {
  const L: Line[] = []
  const label = r.language.label
  r.notes.forEach((t) => L.push({ kind: "warn", text: t }))
  if (r.compile.ran) {
    L.push({ kind: "system", text: `> Compiling ${label}...` })
    if (r.outcome === "compile_error") {
      L.push({ kind: "error", text: "✗ Compilation failed." })
      L.push(...lines("stderr", r.compile.output || r.message || "The compiler reported an error but produced no output."))
      return L
    }
    L.push({ kind: "success", text: "✓ Compilation successful." })
    L.push(...lines("warn", r.compile.output))
  }
  L.push({ kind: "system", text: r.compile.ran ? "> Executing program..." : `> Executing ${file}...` })
  L.push(...lines("stdout", r.run.stdout))
  L.push(...lines("stderr", r.run.stderr))
  switch (r.outcome) {
    case "success": L.push({ kind: "success", text: "✓ Execution completed." }); break
    case "timeout": L.push({ kind: "error", text: `✗ ${r.message ?? "Time limit exceeded."}` }); break
    case "memory_limit": L.push({ kind: "error", text: `✗ ${r.message ?? "Memory limit exceeded."}` }); break
    case "output_limit": L.push({ kind: "error", text: `✗ ${r.message ?? "Output limit exceeded."}` }); break
    default: L.push({ kind: "error", text: `✗ Runtime error: ${r.run.signal ? `terminated by ${r.run.signal}` : `exited with code ${r.run.exitCode ?? "unknown"}`}.` })
  }
  const t = secs(r.timeSeconds)
  if (t) L.push({ kind: "system", text: `Time: ${t}` })
  if (r.memoryKB !== null) L.push({ kind: "system", text: `Memory: ${r.memoryKB >= 1024 ? (r.memoryKB / 1024).toFixed(1) + " MB" : r.memoryKB + " KB"}` })
  return L
}

export const errorTitle = (e: ExecError): string => ({
  unconfigured: "Code execution is not enabled on this deployment.",
  unavailable: "The execution service is unavailable.",
  unauthorized: "The execution service rejected Errorless's credentials.",
  queue_timeout: "The execution queue is too busy right now.",
  timeout: "The run did not finish in time.",
}[e.code as string] ?? "Execution could not be started.")

export type { ExecEvent }
