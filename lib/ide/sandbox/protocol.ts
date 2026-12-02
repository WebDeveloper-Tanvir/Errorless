/**
 * Message protocol shared by every in-browser runtime (Python, C/C++, SQL, Lua, ...).
 * Each runtime is a Web Worker living inside a hidden sandboxed iframe; the frame forwards the
 * worker's messages to the IDE tagged with a per-run nonce. Pure helpers only (no DOM) so they are
 * unit-tested in Node.
 */

export const SANDBOX_SOURCE = "errorless-sandbox"
export const MAX_OUTPUT_CHARS = 200_000

export type FrameMessage =
  | { type: "ready" }
  | { type: "init-error" | "worker-error"; message: string }
  | { type: "status"; text: string }
  | { type: "progress"; label: string; loaded: number; total: number }
  | { type: "stdout" | "stderr"; id: number; text: string }
  | { type: "phase"; id: number; name: "compile" | "run" }
  | { type: "done"; id: number; exitCode: number; compileMs?: number; runMs?: number; data?: unknown }
  | { type: "error"; id: number; stage: "compile" | "run"; message: string; compileMs?: number }

const isStr = (v: unknown): v is string => typeof v === "string"
const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v)

/** Accept only well-formed messages carrying this run's nonce; everything else is ignored. */
export function parseFrameMessage(data: unknown, nonce: string): FrameMessage | null {
  if (!data || typeof data !== "object") return null
  const d = data as Record<string, unknown>
  if (d.source !== SANDBOX_SOURCE || d.nonce !== nonce) return null
  const id = isNum(d.id) ? d.id : -1
  const msg = (max: number, fallback: string) => (isStr(d.message) ? d.message.slice(0, max) : fallback)
  switch (d.type) {
    case "ready": return { type: "ready" }
    case "init-error": return { type: "init-error", message: msg(2000, "The runtime failed to start.") }
    case "worker-error": return { type: "worker-error", message: msg(2000, "The runtime worker crashed.") }
    case "status": return isStr(d.text) ? { type: "status", text: d.text.slice(0, 300) } : null
    case "progress":
      return isStr(d.label) && isNum(d.loaded) && isNum(d.total) ? { type: "progress", label: d.label.slice(0, 80), loaded: d.loaded, total: d.total } : null
    case "stdout":
    case "stderr": return isStr(d.text) ? { type: d.type, id, text: d.text.slice(0, 20_000) } : null
    case "phase": return d.name === "compile" || d.name === "run" ? { type: "phase", id, name: d.name } : null
    case "done":
      return {
        type: "done", id, exitCode: isNum(d.exitCode) ? d.exitCode : 0,
        compileMs: isNum(d.compileMs) ? d.compileMs : undefined, runMs: isNum(d.runMs) ? d.runMs : undefined, data: d.data,
      }
    case "error":
      return { type: "error", id, stage: d.stage === "compile" ? "compile" : "run", message: msg(60_000, "Error"), compileMs: isNum(d.compileMs) ? d.compileMs : undefined }
    default: return null
  }
}

/** Internal Pyodide/stdlib frames are noise to a student; keep the user's frames and the error line. */
export function cleanTraceback(raw: string): { text: string; line?: number } {
  const lines = raw.replace(/\r\n/g, "\n").trimEnd().split("\n")
  const out: string[] = []
  let keep = true
  for (const l of lines) {
    const frame = /^\s{2}File "([^"]+)", line (\d+)/.exec(l)
    if (frame) keep = frame[1] === "<exec>" || !/^\/lib\/python|_pyodide|^\/lib\/pyodide|site-packages\/pyodide/.test(frame[1])
    else if (!/^\s/.test(l)) keep = true
    if (keep) out.push(l)
  }
  const text = out.join("\n").trim()
  const all = [...text.matchAll(/File "<exec>", line (\d+)/g)]
  const line = all.length ? Number(all[all.length - 1][1]) : undefined
  return { text, line }
}
