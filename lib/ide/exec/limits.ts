import { z } from "zod"
import { ExecFailure, type ExecRequest } from "./types.ts"

/** Hard caps. They apply to every request and cannot be raised by the client. */
export const LIMITS = {
  maxFiles: 20,
  maxFileChars: 100_000,
  maxTotalChars: 300_000,
  maxStdinChars: 64_000,
  maxArgsChars: 512,
  maxUserOptionsChars: 256,
  maxPathChars: 120,
  maxBodyBytes: 1_000_000,
  // Sandbox limits sent with every submission (Judge0 units: seconds / kilobytes).
  cpuSeconds: 5,
  wallSeconds: 10,
  memoryKB: 256_000,
  stackKB: 64_000,
  maxFileSizeKB: 1024,
  maxOutputChars: 100_000,
  /** How long we wait in total / in the provider queue before giving up. */
  maxWaitMs: 40_000,
  maxQueueMs: 20_000,
} as const

const PATH_RE = /^[A-Za-z0-9_.-]+(\/[A-Za-z0-9_.-]+){0,4}$/
/** Letters, digits, space and a few safe symbols. No shell metacharacters (; & | < > $ ` ( ) \ newline). */
const FLAGS_RE = /^[A-Za-z0-9_\-=+.,:/@% '"]*$/

export const isSafePath = (p: string) => p.length <= LIMITS.maxPathChars && PATH_RE.test(p) && !p.split("/").some((s) => s === "." || s === ".." || s.startsWith("..") || s === "")
export const isSafeFlags = (s: string) => FLAGS_RE.test(s)

const schema = z.object({
  language: z.string().min(1).max(32).regex(/^[a-z0-9+#-]+$/),
  entry: z.string().min(1).max(LIMITS.maxPathChars),
  files: z.array(z.object({ path: z.string().min(1).max(LIMITS.maxPathChars), content: z.string().max(LIMITS.maxFileChars) }).strict()).min(1).max(LIMITS.maxFiles),
  stdin: z.string().max(LIMITS.maxStdinChars).optional(),
  args: z.string().max(LIMITS.maxArgsChars).optional(),
  compilerOptions: z.string().max(LIMITS.maxUserOptionsChars).optional(),
}).strict()

const bad = (m: string) => new ExecFailure("invalid_request", m, false, 400)

/** Validates an untrusted request body. Throws ExecFailure("invalid_request") with a message the user can act on. */
export function validateExecRequest(body: unknown): ExecRequest {
  const r = schema.safeParse(body)
  if (!r.success) {
    const i = r.error.issues[0]
    throw bad(`Invalid request: ${i.path.join(".") || "body"} ${i.message}.`)
  }
  const v = r.data
  const seen = new Set<string>()
  let total = 0
  for (const f of v.files) {
    if (!isSafePath(f.path)) throw bad(`"${f.path}" cannot be sent: file names may only use letters, digits, "_", "-", "." and "/" (no spaces).`)
    if (seen.has(f.path)) throw bad(`Duplicate file "${f.path}".`)
    seen.add(f.path)
    total += f.content.length
  }
  if (total > LIMITS.maxTotalChars) throw bad(`The project is larger than ${LIMITS.maxTotalChars.toLocaleString("en-US")} characters.`)
  if (!seen.has(v.entry)) throw bad(`The entry file "${v.entry}" is not among the files.`)
  if (!v.files.find((f) => f.path === v.entry)!.content.trim()) throw bad(`"${v.entry}" is empty.`)
  if (v.args && !isSafeFlags(v.args)) throw bad("Command-line arguments may only contain letters, digits, spaces and - _ = + . , : / @ % ' \" (no shell characters).")
  if (v.compilerOptions && !isSafeFlags(v.compilerOptions)) throw bad("Compiler options may only contain letters, digits, spaces and - _ = + . , : / @ % ' \" (no shell characters).")
  return v
}
