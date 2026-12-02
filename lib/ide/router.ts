import { detectLanguage, languageByKey, type LanguageDef } from "./language.ts"
import type { ProjectFile } from "./project.ts"

/**
 * Execution router: decides WHICH browser runtime runs a file and WHAT it gets (entry point,
 * linked sources, project files). Pure and DOM-free so it is unit-tested in Node. It never runs
 * anything itself and never invents support: a language without a runtime returns a reason.
 */

export const LIMITS = {
  /** Largest single file sent to a runtime. */
  maxFileBytes: 1_000_000,
  /** Largest total of project files sent to a runtime. */
  maxTotalBytes: 3_000_000,
  maxFiles: 200,
} as const

export interface RunPlan {
  ok: true
  lang: LanguageDef
  entry: ProjectFile
  /** Files handed to the runtime (compiler / interpreter file system). */
  files: { path: string; content: string }[]
  /** C/C++: translation units to compile, entry first. */
  sources: string[]
  notes: string[]
}
export type PlanResult = RunPlan | { ok: false; reason: string }

const C_EXT = ["c"]
const CPP_EXT = ["cpp", "cc", "cxx"]
const C_AUX = ["h", "hpp", "hh", "hxx", "inc", "ipp", "tpp"]
const dirOf = (p: string) => (p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "")
/** `path` relative to the entry's folder, or null when it lives outside it. */
function relativeTo(entryDir: string, path: string): string | null {
  if (!entryDir) return path
  return path.startsWith(entryDir + "/") ? path.slice(entryDir.length + 1) : null
}
const ext = (name: string) => (name.includes(".") ? name.slice(name.lastIndexOf(".") + 1).toLowerCase() : "")

/** Does this C/C++ source define main()? Comments and string literals are ignored. */
export function definesMain(code: string): boolean {
  const stripped = code.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/\/\/[^\n]*/g, " ").replace(/"(?:\\.|[^"\\\n])*"/g, '""')
  return /\b(?:int|void)\s+main\s*\(/.test(stripped) || /\bmain\s*\([^)]*\)\s*\{/.test(stripped)
}

/** Compiler flags the user may add from the Input tab. Anything else is rejected, not passed through. */
export function parseCompilerOptions(raw: string): { flags: string[]; rejected: string[] } {
  const flags: string[] = []
  const rejected: string[] = []
  for (const t of raw.split(/\s+/).filter(Boolean)) {
    if (/^-(O[0-3sz]|g|w|W[a-z][a-z0-9+-]*|std=[a-z0-9+:]+|D[A-Za-z_]\w*(=[\w.-]*)?|fno-[a-z-]+|ffast-math|fsanitize=[a-z,]+)$/.test(t)) flags.push(t)
    else rejected.push(t)
  }
  return { flags, rejected }
}

export function planRun(files: readonly ProjectFile[], entry: ProjectFile, overrideKey = ""): PlanResult {
  let lang: LanguageDef | undefined
  if (overrideKey) {
    lang = languageByKey(overrideKey)
    if (!lang) return { ok: false, reason: `Unknown language "${overrideKey}".` }
  } else {
    lang = detectLanguage(entry.name).def
  }
  if (!lang) return { ok: false, reason: `${entry.name}: no runtime is available for this file type. Type languages to see what is supported.` }
  if (lang.runtime === "none") return { ok: false, reason: `${entry.name} is a ${lang.label} file. There is nothing to execute.` }
  if (lang.runtime === "unsupported" || lang.availability === "unavailable") {
    return { ok: false, reason: `${lang.label} cannot run here: ${lang.limitations[0] ?? "no browser runtime is available."}` }
  }
  if (entry.content.length > LIMITS.maxFileBytes) return { ok: false, reason: `${entry.path} is larger than ${LIMITS.maxFileBytes / 1000} KB and was not executed.` }

  const notes: string[] = []
  const take = (pred: (f: ProjectFile) => boolean) => {
    const picked = files.filter(pred).filter((f) => f.content.length <= LIMITS.maxFileBytes)
    return picked
  }
  const check = (picked: ProjectFile[]): string | null => {
    if (picked.length > LIMITS.maxFiles) return `The project has more than ${LIMITS.maxFiles} relevant files; run a smaller project.`
    if (picked.reduce((n, f) => n + f.content.length, 0) > LIMITS.maxTotalBytes) return `The project's files are larger than ${LIMITS.maxTotalBytes / 1_000_000} MB in total; run a smaller project.`
    return null
  }

  switch (lang.runtime) {
    case "clang": {
      const family = lang.compiler?.family ?? "c"
      const own = family === "c" ? C_EXT : CPP_EXT
      const other = family === "c" ? CPP_EXT : C_EXT
      const units = files.filter((f) => own.includes(ext(f.name)))
      let main: ProjectFile | undefined = own.includes(ext(entry.name)) ? entry : undefined
      if (!main || !definesMain(main.content)) {
        const mains = units.filter((f) => definesMain(f.content))
        if (mains.length === 1) {
          if (main) notes.push(`${entry.path} has no main(); using ${mains[0].path} as the entry point.`)
          main = mains[0]
        } else if (mains.length === 0) {
          return { ok: false, reason: `No main() function found in the ${lang.label} files. Add one to the file you want to run.` }
        } else if (!main || !definesMain(main.content)) {
          return { ok: false, reason: `${mains.map((m) => m.path).join(", ")} each define main(). Run the one you want, or remove the others.` }
        }
      }
      const rest = units.filter((f) => f.path !== main!.path && !definesMain(f.content))
      const skippedMains = units.filter((f) => f.path !== main!.path && definesMain(f.content))
      if (skippedMains.length) notes.push(`Not compiled (they define their own main()): ${skippedMains.map((f) => f.path).join(", ")}`)
      const ignored = files.filter((f) => other.includes(ext(f.name)))
      if (ignored.length) notes.push(`Not compiled (${family === "c" ? "C++" : "C"} files; they build only when you run a ${family === "c" ? "C++" : "C"} file): ${ignored.map((f) => f.path).join(", ")}`)
      const payloadFiles = take((f) => own.includes(ext(f.name)) || C_AUX.includes(ext(f.name)))
      const err = check(payloadFiles)
      if (err) return { ok: false, reason: err }
      return { ok: true, lang, entry: main!, files: payloadFiles.map((f) => ({ path: f.path, content: f.content })), sources: [main!.path, ...rest.map((f) => f.path)], notes }
    }
    case "python": {
      // Files sit in the interpreter's working directory relative to the entry's folder, so
      // `import helper` / `require("helper")` finds a sibling file the same way it would on disk.
      const dir = dirOf(entry.path)
      const payloadFiles = take((f) => ext(f.name) === "py" && f.path !== entry.path && relativeTo(dir, f.path) !== null)
      const err = check(payloadFiles)
      if (err) return { ok: false, reason: err }
      return { ok: true, lang, entry, files: payloadFiles.map((f) => ({ path: relativeTo(dir, f.path)!, content: f.content })), sources: [], notes }
    }
    case "lua": {
      // Files sit in the interpreter's working directory relative to the entry's folder, so
      // `import helper` / `require("helper")` finds a sibling file the same way it would on disk.
      const dir = dirOf(entry.path)
      const payloadFiles = take((f) => ext(f.name) === "lua" && f.path !== entry.path && relativeTo(dir, f.path) !== null)
      const err = check(payloadFiles)
      if (err) return { ok: false, reason: err }
      return { ok: true, lang, entry, files: payloadFiles.map((f) => ({ path: relativeTo(dir, f.path)!, content: f.content })), sources: [], notes }
    }
    default:
      return { ok: true, lang, entry, files: [], sources: [], notes }
  }
}
