/** Typed contract between the IDE, /api/ide/execute and the Judge0 provider. */

export interface ProjectFileIn {
  /** Path relative to the entry file's folder, e.g. "utils.cpp" or "lib/math.h". */
  path: string
  content: string
}

export interface ExecRequest {
  /** Registry key from lib/ide/language.ts (e.g. "cpp"). Never a provider language id. */
  language: string
  /** Path of the file the user ran (must be in `files`). */
  entry: string
  /** Every file to send, including the entry. They are NOT concatenated. */
  files: ProjectFileIn[]
  stdin?: string
  /** Command-line arguments for the program. */
  args?: string
  /** Extra compiler flags, e.g. "-O2 -std=c++17". Ignored for interpreted languages. */
  compilerOptions?: string
}

export type ExecErrorCode =
  | "unconfigured"          // no execution service set up on this deployment
  | "unavailable"           // configured, but unreachable or unhealthy
  | "unauthorized"          // the service rejected our server-side credentials
  | "unsupported_language"
  | "language_unavailable"  // the service does not have this language installed
  | "invalid_request"
  | "rate_limited"
  | "busy"                  // too many concurrent runs
  | "queue_timeout"         // waited too long in the provider's queue
  | "timeout"               // our own overall wait elapsed
  | "provider_error"
  | "cancelled"
  | "sign_in"

export interface ExecError { code: ExecErrorCode; message: string; retryable: boolean }

export type ExecOutcome = "success" | "compile_error" | "runtime_error" | "timeout" | "memory_limit" | "output_limit"

export interface ExecResult {
  outcome: ExecOutcome
  language: { key: string; label: string; /** Provider's name, e.g. "C++ (GCC 9.2.0)". */ provider: string }
  compile: { ran: boolean; ok: boolean | null; output: string }
  run: { stdout: string; stderr: string; exitCode: number | null; signal: string | null }
  /** Provider message (e.g. "Exited with error status 1"). */
  message?: string
  timeSeconds: number | null
  wallSeconds: number | null
  memoryKB: number | null
  status: { id: number; description: string }
  /** Things the user should know (entry-point choice, files not compiled, ...). */
  notes: string[]
}

export type ExecEvent =
  | { type: "status"; state: "queued" | "running"; detail?: string }
  | { type: "result"; result: ExecResult }
  | { type: "error"; error: ExecError }

/** Thrown inside the service; routes turn it into a typed error response. */
export class ExecFailure extends Error {
  error: ExecError
  httpStatus: number
  constructor(code: ExecErrorCode, message: string, retryable = false, httpStatus = 502) {
    super(message)
    this.name = "ExecFailure"
    this.error = { code, message, retryable }
    this.httpStatus = httpStatus
  }
}

export interface LanguageStatus {
  key: string
  label: string
  extensions: string[]
  runtime: string
  provider: "browser" | "judge0"
  defaultFilename: string
  stdin: boolean
  multiFile: boolean
  compiled: boolean
  available: boolean
  /** Provider's language name when available through the service. */
  providerName?: string
}

export type HealthState = "ok" | "degraded" | "down" | "unconfigured"
export interface HealthReport {
  status: HealthState
  /** True only when a real health check succeeded: the IDE enables remote languages from this. */
  enabled: boolean
  configured: boolean
  version?: string
  languages?: number
  latencyMs?: number
  queue?: { waiting?: number; workers?: number }
  warnings: string[]
  message?: string
  checkedAt: string
}
