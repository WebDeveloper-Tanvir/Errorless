import type { LanguageDef } from "../language.ts"
import type { RawSubmission } from "./judge0-client.ts"
import { LIMITS } from "./limits.ts"
import { ExecFailure, type ExecOutcome, type ExecResult } from "./types.ts"
import { fromBase64 } from "./zip.ts"

const clip = (s: string) => (s.length > LIMITS.maxOutputChars ? `${s.slice(0, LIMITS.maxOutputChars)}\n… output truncated (${(s.length - LIMITS.maxOutputChars).toLocaleString("en-US")} more characters)` : s)
const num = (v: unknown) => { const n = typeof v === "string" ? parseFloat(v) : typeof v === "number" ? v : NaN; return Number.isFinite(n) ? n : null }
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
const SIGNALS: Record<number, string> = { 4: "SIGILL", 6: "SIGABRT", 7: "SIGBUS", 8: "SIGFPE", 9: "SIGKILL", 11: "SIGSEGV", 15: "SIGTERM", 25: "SIGXFSZ" }
const OOM = /bad_alloc|out of memory|cannot allocate|memory limit|OutOfMemoryError|MemoryError|std::length_error/i

export interface NormalizeCtx { def: LanguageDef; providerName: string; sourceName: string; entry: string; notes: string[] }

/** Maps Judge0's raw submission to our typed result. Never reports success unless Judge0 says the program finished. */
export function normalizeResult(raw: RawSubmission, ctx: NormalizeCtx): ExecResult {
  const status = raw.status ?? { id: 0, description: "Unknown" }
  if (status.id === 13) throw new ExecFailure("provider_error", `The execution service had an internal error${raw.message ? `: ${fromBase64(raw.message)}` : ""}. Try again.`, true)
  if (status.id < 3) throw new ExecFailure("provider_error", "The submission has not finished yet.", true)

  // Compiler/runtime messages mention the provider's file name (e.g. main.cpp); show the user's own.
  const entryName = ctx.entry.split("/").pop()!
  const rename = (s: string) => (ctx.sourceName === entryName ? s : s.replace(new RegExp(`(?<![\\w.-])${esc(ctx.sourceName)}(?![\\w])`, "g"), entryName))
  const compileOut = clip(rename(fromBase64(raw.compile_output)))
  const stdout = clip(fromBase64(raw.stdout))
  const stderr = clip(rename(fromBase64(raw.stderr)))
  const message = raw.message ? rename(fromBase64(raw.message)).trim() : ""
  const memoryKB = num(raw.memory)
  const signalName = /\((SIG\w+)\)/.exec(status.description)?.[1] ?? (raw.exit_signal ? SIGNALS[raw.exit_signal] ?? `signal ${raw.exit_signal}` : null)
  const compiled = !!ctx.def.judge0?.compiled

  let outcome: ExecOutcome
  let note = message
  switch (status.id) {
    case 3: case 4: outcome = "success"; break
    case 5: outcome = "timeout"; note = `Time limit exceeded (CPU ${LIMITS.cpuSeconds}s, wall ${LIMITS.wallSeconds}s). Check for an infinite loop or waiting for input.`; break
    case 6: outcome = "compile_error"; break
    case 8: outcome = "output_limit"; note = "The program wrote too much data (file size limit)."; break
    default: {
      const oom = (memoryKB !== null && memoryKB >= LIMITS.memoryKB * 0.9) || OOM.test(`${stderr}\n${message}`)
      outcome = oom ? "memory_limit" : "runtime_error"
      if (oom) note = `Memory limit exceeded (limit ${(LIMITS.memoryKB / 1000).toFixed(0)} MB).`
      else if (status.id === 14) note = "Exec format error: the compiled program could not be started."
    }
  }
  return {
    outcome,
    language: { key: ctx.def.key, label: ctx.def.label, provider: ctx.providerName },
    compile: { ran: compiled, ok: !compiled ? null : outcome !== "compile_error", output: compileOut },
    run: { stdout, stderr, exitCode: raw.exit_code ?? null, signal: signalName },
    message: note || undefined,
    timeSeconds: num(raw.time),
    wallSeconds: num(raw.wall_time),
    memoryKB,
    status: { id: status.id, description: status.description },
    notes: ctx.notes,
  }
}
