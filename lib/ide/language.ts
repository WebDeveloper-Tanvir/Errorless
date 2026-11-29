/**
 * The single source of truth for "what is this file and how can it run".
 * Detection is by file extension only. Nothing falls back to Python: an unknown or
 * non-runnable file reports that it cannot run instead of pretending it did.
 *
 * Two kinds of runtime:
 *  - browser: html, css, javascript, typescript, python (sandboxed, no server involved)
 *  - judge0:  everything compiled or server-side, executed by the Errorless-managed Judge0 service.
 *    Judge0 language IDs are NEVER hardcoded here: `judge0.match` is matched against the provider's
 *    live /languages list (see lib/ide/exec/resolve.ts), so a language is only offered when the
 *    deployment really has it.
 */
export type RuntimeKind =
  | "html"        // rendered in the sandboxed preview
  | "css"         // applied to the project's HTML in the preview
  | "browser-js"  // executed in the sandboxed browser frame
  | "browser-ts"  // transpiled in the browser, then executed like JavaScript
  | "python"      // Pyodide (WebAssembly) in a sandboxed worker
  | "remote"      // executed by the managed execution service (/api/ide/execute)
  | "none"        // known file type with nothing to execute (data, docs, config)
  | "unsupported" // code we have no runtime for

/** How extra project files reach the compiler/interpreter on the execution service. */
export type MultiFileMode =
  | "compiler-args" // other sources are passed to the compiler as arguments (C, C++, Java, Go)
  | "cwd"           // other files sit next to the entry and are found by import/include/require
  | "none"          // single-file only: other files are not sent (and the user is told)

export interface Judge0Spec {
  /** Matched against Judge0's language names, e.g. "C++ (GCC 9.2.0)". */
  match: RegExp
  /** Preferred among several matches (e.g. GCC over Clang). */
  prefer?: RegExp
  /** File name Judge0 saves the entry as; used to show the user's own file name in compiler messages. */
  sourceName: string
  compiled: boolean
  multiFile: MultiFileMode
  /** Extensions of sources that must be passed to the compiler when multiFile is "compiler-args". */
  sourceExts?: string[]
}

export interface LanguageDef {
  /** Stable key, also the value sent to /api/ide/execute. */
  key: string
  label: string
  /** Monaco language id for syntax highlighting. */
  monaco: string
  extensions: string[]
  runtime: RuntimeKind
  provider: "browser" | "judge0" | "none"
  defaultFilename: string
  /** Whether the program can read stdin. */
  stdin: boolean
  judge0?: Judge0Spec
}

const J = (match: RegExp, sourceName: string, compiled: boolean, multiFile: MultiFileMode, extra: Partial<Judge0Spec> = {}): Judge0Spec => ({ match, sourceName, compiled, multiFile, ...extra })
const remote = (key: string, label: string, extensions: string[], defaultFilename: string, judge0: Judge0Spec, monaco = key): LanguageDef =>
  ({ key, label, monaco, extensions, runtime: "remote", provider: "judge0", defaultFilename, stdin: true, judge0 })
const browser = (key: string, label: string, extensions: string[], runtime: RuntimeKind, defaultFilename: string, stdin = false): LanguageDef =>
  ({ key, label, monaco: key, extensions, runtime, provider: "browser", defaultFilename, stdin })
const inert = (key: string, label: string, extensions: string[], monaco = key): LanguageDef =>
  ({ key, label, monaco, extensions, runtime: "none", provider: "none", defaultFilename: `file.${extensions[0]}`, stdin: false })

export const LANGUAGES: readonly LanguageDef[] = [
  // ── browser runtimes (preserved) ──
  browser("html", "HTML", ["html", "htm"], "html", "index.html"),
  browser("css", "CSS", ["css"], "css", "style.css"),
  browser("javascript", "JavaScript", ["js", "mjs", "cjs"], "browser-js", "script.js"),
  browser("typescript", "TypeScript", ["ts", "mts"], "browser-ts", "main.ts"),
  browser("python", "Python", ["py"], "python", "main.py"),
  // ── managed execution service (Judge0) ──
  remote("c", "C", ["c"], "main.c", J(/^C \(GCC/i, "main.c", true, "compiler-args", { sourceExts: ["c"], prefer: /GCC/i })),
  remote("cpp", "C++", ["cpp", "cc", "cxx"], "main.cpp", J(/^C\+\+ \(GCC/i, "main.cpp", true, "compiler-args", { sourceExts: ["cpp", "cc", "cxx"] })),
  remote("java", "Java", ["java"], "Main.java", J(/^Java \(/i, "Main.java", true, "compiler-args", { sourceExts: ["java"] })),
  remote("csharp", "C#", ["cs"], "Program.cs", J(/^C# \(/i, "Main.cs", true, "none")),
  remote("php", "PHP", ["php"], "index.php", J(/^PHP/i, "script.php", false, "cwd")),
  remote("go", "Go", ["go"], "main.go", J(/^Go \(/i, "main.go", true, "compiler-args", { sourceExts: ["go"] })),
  remote("rust", "Rust", ["rs"], "main.rs", J(/^Rust/i, "main.rs", true, "cwd")),
  remote("ruby", "Ruby", ["rb"], "main.rb", J(/^Ruby/i, "script.rb", false, "cwd")),
  remote("kotlin", "Kotlin", ["kt"], "Main.kt", J(/^Kotlin/i, "Main.kt", true, "none")),
  remote("swift", "Swift", ["swift"], "main.swift", J(/^Swift/i, "main.swift", true, "none")),
  remote("dart", "Dart", ["dart"], "main.dart", J(/^Dart/i, "main.dart", false, "none")),
  remote("r", "R", ["r"], "script.r", J(/^R \(/i, "script.r", false, "cwd")),
  remote("perl", "Perl", ["pl", "pm"], "script.pl", J(/^Perl/i, "script.pl", false, "cwd")),
  remote("bash", "Bash", ["sh", "bash"], "script.sh", J(/^Bash/i, "script.sh", false, "cwd"), "shell"),
  remote("assembly", "Assembly (NASM)", ["asm"], "main.asm", J(/^Assembly/i, "main.asm", true, "none"), "asm"),
  remote("sql", "SQL (SQLite)", ["sql"], "query.sql", J(/^SQL/i, "script.sql", false, "none")),
  remote("lua", "Lua", ["lua"], "script.lua", J(/^Lua/i, "script.lua", false, "cwd")),
  remote("scala", "Scala", ["scala"], "Main.scala", J(/^Scala/i, "Main.scala", true, "none")),
  remote("haskell", "Haskell", ["hs"], "main.hs", J(/^Haskell/i, "main.hs", true, "cwd")),
  remote("objective-c", "Objective-C", ["m"], "main.m", J(/^Objective-C/i, "main.m", true, "none"), "objective-c"),
  remote("fortran", "Fortran", ["f90", "f95", "f03", "f", "for"], "main.f90", J(/^Fortran/i, "main.f90", true, "none")),
  remote("pascal", "Pascal", ["pas", "pp"], "main.pas", J(/^Pascal/i, "main.pas", true, "none")),
  remote("cobol", "COBOL", ["cob", "cbl"], "main.cbl", J(/^COBOL/i, "main.cbl", true, "none")),
  remote("clojure", "Clojure", ["clj"], "main.clj", J(/^Clojure/i, "main.clj", false, "none")),
  remote("elixir", "Elixir", ["ex", "exs"], "main.exs", J(/^Elixir/i, "main.exs", false, "none")),
  remote("erlang", "Erlang", ["erl"], "main.erl", J(/^Erlang/i, "main.erl", true, "none")),
  remote("fsharp", "F#", ["fs"], "Main.fs", J(/^F# /i, "Main.fs", true, "none"), "fsharp"),
  remote("vb", "Visual Basic", ["vb"], "Main.vb", J(/^Visual Basic/i, "Main.vb", true, "none"), "vb"),
  // ── known but not runnable ──
  // JSX/TSX need React and a bundler, which neither the browser runner nor Judge0 provides.
  { key: "jsx", label: "JSX", monaco: "javascript", extensions: ["jsx"], runtime: "unsupported", provider: "none", defaultFilename: "App.jsx", stdin: false },
  { key: "tsx", label: "TSX", monaco: "typescript", extensions: ["tsx"], runtime: "unsupported", provider: "none", defaultFilename: "App.tsx", stdin: false },
  inert("json", "JSON", ["json"]),
  inert("markdown", "Markdown", ["md"]),
  inert("plaintext", "Text", ["txt"]),
  inert("xml", "XML", ["xml"]),
  inert("yaml", "YAML", ["yml", "yaml"]),
  { key: "c-header", label: "C header", monaco: "c", extensions: ["h"], runtime: "none", provider: "none", defaultFilename: "util.h", stdin: false },
  { key: "cpp-header", label: "C++ header", monaco: "cpp", extensions: ["hpp", "hh"], runtime: "none", provider: "none", defaultFilename: "util.hpp", stdin: false },
]

export const REMOTE_LANGUAGES: readonly LanguageDef[] = LANGUAGES.filter((l) => l.provider === "judge0")
export const remoteLanguage = (key: string): LanguageDef | undefined => REMOTE_LANGUAGES.find((l) => l.key === key)

export interface LanguageInfo {
  id: string
  label: string
  /** Monaco language id for syntax highlighting. */
  monaco: string
  runtime: RuntimeKind
  /** Registry key for remote runtimes (sent to /api/ide/execute). */
  remote?: string
  def?: LanguageDef
}

const BY_EXT = new Map<string, LanguageDef>()
for (const l of LANGUAGES) for (const e of l.extensions) if (!BY_EXT.has(e)) BY_EXT.set(e, l)

const UNKNOWN: LanguageInfo = { id: "plaintext", label: "Plain text", monaco: "plaintext", runtime: "unsupported" }

export function extensionOf(filename: string): string {
  const base = filename.split("/").pop() ?? filename
  const i = base.lastIndexOf(".")
  return i > 0 ? base.slice(i + 1).toLowerCase() : ""
}

export function detectLanguage(filename: string): LanguageInfo {
  const d = BY_EXT.get(extensionOf(filename))
  if (!d) return UNKNOWN
  return { id: d.key, label: d.label, monaco: d.monaco, runtime: d.runtime, remote: d.provider === "judge0" ? d.key : undefined, def: d }
}

/** Why a file can't be run, in words fit for the terminal. Empty string when it can run. */
export function cannotRunReason(filename: string): string {
  const info = detectLanguage(filename)
  switch (info.runtime) {
    case "none":
      return `${filename} is a ${info.label} file. There is nothing to execute.`
    case "unsupported":
      return extensionOf(filename) === "jsx" || extensionOf(filename) === "tsx"
        ? `${filename}: JSX/TSX needs React and a bundler, which the in-browser runner does not include.`
        : `${filename}: no runtime is available for this file type. Run \`help\` to see what is supported.`
    default:
      return ""
  }
}

/** Starter text in the file's own comment syntax (a `//` line in a .py file is a syntax error). */
export function starterContent(filename: string): string {
  const info = detectLanguage(filename)
  switch (info.id) {
    case "html":
      return `<!DOCTYPE html>\n<html lang="en">\n<head>\n  <meta charset="UTF-8" />\n  <meta name="viewport" content="width=device-width, initial-scale=1" />\n  <title>${filename}</title>\n</head>\n<body>\n  <h1>Hello Errorless!</h1>\n</body>\n</html>\n`
    case "css":
      return `/* ${filename} */\n`
    case "python": case "ruby": case "perl": case "bash": case "r": case "yaml": case "elixir":
      return `# ${filename}\n`
    case "sql": case "lua": case "haskell":
      return `-- ${filename}\n`
    case "assembly":
      return `; ${filename}\n`
    case "pascal": case "fsharp": case "cobol":
      return ``
    case "json":
      return `{}\n`
    case "markdown":
      return `# ${filename}\n`
    case "clojure":
      return `; ${filename}\n`
    case "erlang":
      return `% ${filename}\n`
    case "vb":
      return `' ${filename}\n`
    case "fortran":
      return `! ${filename}\n`
    case "plaintext": case "xml":
      return ``
    default:
      return `// ${filename}\n`
  }
}
