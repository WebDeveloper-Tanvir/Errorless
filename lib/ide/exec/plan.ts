import type { LanguageDef } from "../language.ts"
import { extensionOf } from "../language.ts"
import type { ProviderLanguageDetail } from "./judge0-client.ts"
import { LIMITS } from "./limits.ts"
import { ExecFailure, type ExecRequest } from "./types.ts"
import { createZip, toBase64 } from "./zip.ts"

export interface Plan {
  payload: Record<string, unknown>
  notes: string[]
  /** Entry actually sent as source_code (may differ from the file the user ran). */
  entry: string
  /** File name the provider saves the entry as; used to map compiler messages back to the user's file. */
  sourceName: string
}

const MAIN_MARKER: Record<string, RegExp> = {
  c: /\bmain\s*\(/,
  cpp: /\bmain\s*\(/,
  go: /\bfunc\s+main\s*\(/,
  rust: /\bfn\s+main\s*\(/,
  java: /\bstatic\s+void\s+main\s*\(/,
}

const bad = (m: string) => new ExecFailure("invalid_request", m, false, 400)

/**
 * Turns an ExecRequest into a Judge0 submission. Files are never concatenated: the entry is sent as
 * `source_code`, every other project file goes into `additional_files` (a base64 ZIP the sandbox extracts
 * next to the program), and for compiled languages the other sources are named on the compiler command
 * line. Judge0 language ids come from the live provider list, not from here.
 */
export function planSubmission(req: ExecRequest, def: LanguageDef, provider: ProviderLanguageDetail): Plan {
  const spec = def.judge0
  if (!spec) throw new ExecFailure("unsupported_language", `${def.label} does not run on the execution service.`, false, 400)
  const notes: string[] = []
  const byPath = new Map(req.files.map((f) => [f.path, f]))
  let entry = byPath.get(req.entry)!

  // Entry-point detection: running a helper file runs the project's main file instead, when it is unambiguous.
  const marker = MAIN_MARKER[def.key]
  if (marker && !marker.test(entry.content)) {
    const sameLang = req.files.filter((f) => f.path !== entry.path && def.extensions.includes(extensionOf(f.path)) && marker.test(f.content))
    if (sameLang.length === 1) {
      notes.push(`${entry.path} has no entry point; running ${sameLang[0].path} instead.`)
      entry = sameLang[0]
    }
  }

  if (def.key === "java") {
    if (!/\bstatic\s+void\s+main\s*\(/.test(entry.content)) throw bad(`${entry.path} has no main method. Add public static void main(String[] args), or run the file that has it.`)
    if (!/\bclass\s+Main\b/.test(entry.content)) throw bad(`The execution service runs Java programs as class "Main". Rename the class that contains main() to Main (in Main.java).`)
  }

  const sourceName = provider.source_file || spec.sourceName
  const others = req.files.filter((f) => f.path !== entry.path)
  if (others.some((f) => f.path === sourceName) && entry.path !== sourceName) {
    throw bad(`"${sourceName}" is reserved for the entry file on the execution service. Rename that file or run it directly.`)
  }

  // Compiler options: the user's flags plus the other sources of a multi-file program.
  const userOpts = (req.compilerOptions ?? "").trim()
  if (userOpts && !spec.compiled) notes.push(`Compiler options are ignored for ${def.label} (interpreted).`)
  let extra: string[] = []
  if (spec.multiFile === "compiler-args") {
    extra = others.filter((f) => spec.sourceExts?.includes(extensionOf(f.path))).map((f) => f.path)
    if (extra.length && provider.compile_cmd && !provider.compile_cmd.includes("%s")) {
      notes.push(`This ${def.label} toolchain cannot take extra sources; only ${entry.path} is compiled.`)
      extra = []
    }
  } else if (spec.multiFile === "none") {
    const sib = others.filter((f) => def.extensions.includes(extensionOf(f.path)))
    if (sib.length) notes.push(`${def.label} projects are compiled from one file here: ${sib.map((f) => f.path).join(", ")} ${sib.length === 1 ? "was" : "were"} not compiled.`)
  }
  const options = spec.compiled ? [userOpts, ...extra].filter(Boolean).join(" ") : ""
  if (options.length > 512) throw bad("Too many source files and options for one compile command (512 character limit). Remove some options or files.")

  const payload: Record<string, unknown> = {
    language_id: provider.id,
    source_code: toBase64(entry.content),
    cpu_time_limit: LIMITS.cpuSeconds,
    wall_time_limit: LIMITS.wallSeconds,
    memory_limit: LIMITS.memoryKB,
    stack_limit: LIMITS.stackKB,
    max_file_size: LIMITS.maxFileSizeKB,
    number_of_runs: 1,
    enable_network: false, // Judge0's own default may be true; never rely on it
  }
  if (req.stdin) payload.stdin = toBase64(req.stdin)
  if (options) payload.compiler_options = options
  if (req.args?.trim()) payload.command_line_arguments = req.args.trim()
  if (others.length) {
    const enc = new TextEncoder()
    payload.additional_files = toBase64(createZip(others.map((f) => ({ path: f.path, data: enc.encode(f.content) }))))
    notes.push(`Sent ${others.length} additional file${others.length === 1 ? "" : "s"} alongside ${entry.path}.`)
  }
  return { payload, notes, entry: entry.path, sourceName }
}
