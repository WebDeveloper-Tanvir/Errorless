/**
 * The single source of truth for "what is this file and how can it run".
 * Detection is by file extension only. Nothing falls back to Python: an unknown or non-runnable file
 * says so instead of pretending it ran.
 *
 * EVERYTHING here runs in the user's browser. There is no execution server, no paid API and no API
 * key. A language is only marked as available when a real runtime for it was loaded and executed in
 * a browser (see docs/IDE.md for the investigation and the tests that back each claim); languages
 * without such a runtime are listed as "unavailable" with the reason, never faked.
 */
export type RuntimeKind =
  | "html"          // rendered in the sandboxed preview
  | "css"           // applied to the project's HTML in the preview
  | "browser-js"    // executed in the sandboxed preview frame
  | "browser-ts"    // transpiled with the TypeScript compiler, then executed like JavaScript
  | "browser-react" // JSX/TSX: transpiled and bundled into one sandboxed page with React 18
  | "python"        // Pyodide (CPython on WebAssembly) in a sandboxed worker
  | "clang"         // Clang/LLD on WebAssembly compiles C/C++; the result runs under WASI
  | "sqlite"        // SQLite on WebAssembly (sql.js)
  | "lua"           // Lua 5.4 on WebAssembly (wasmoon)
  | "none"          // known file type with nothing to execute (data, docs, config)
  | "unsupported"   // code for which no browser runtime is available

/** How much of the language really runs. */
export type Availability = "full" | "partial" | "experimental" | "unavailable"

export const AVAILABILITY_LABEL: Record<Availability, string> = {
  full: "Fully supported",
  partial: "Partially supported",
  experimental: "Experimental",
  unavailable: "Unavailable",
}

export interface LanguageDef {
  /** Stable key. */
  key: string
  label: string
  /** Monaco language id for syntax highlighting. */
  monaco: string
  extensions: string[]
  runtime: RuntimeKind
  /** The open-source runtime that executes it (empty when none). */
  provider: string
  defaultFilename: string
  /** Whether the program can read standard input (the Input tab). */
  stdin: boolean
  /** Whether other project files take part in a run (imports, includes, linked sources). */
  multiFile: boolean
  availability: Availability
  /** Honest limits, shown in the language list. */
  limitations: string[]
  /** One-off download for the runtime, shown before first use. */
  download?: string
  /** Compiler configuration (compiled languages). */
  compiler?: { std: string; family: "c" | "cpp" }
}

const lang = (key: string, label: string, extensions: string[], runtime: RuntimeKind, defaultFilename: string, d: Partial<LanguageDef> & { provider: string; availability: Availability }): LanguageDef =>
  ({ key, label, monaco: key, extensions, runtime, defaultFilename, stdin: false, multiFile: false, limitations: [], ...d })
const unavailable = (key: string, label: string, extensions: string[], defaultFilename: string, reason: string, monaco = key): LanguageDef =>
  ({ key, label, monaco, extensions, runtime: "unsupported", provider: "", defaultFilename, stdin: false, multiFile: false, availability: "unavailable", limitations: [reason] })
const inert = (key: string, label: string, extensions: string[], monaco = key): LanguageDef =>
  ({ key, label, monaco, extensions, runtime: "none", provider: "", defaultFilename: `file.${extensions[0]}`, stdin: false, multiFile: false, availability: "unavailable", limitations: ["Not executable: a data/markup file."] })

const NO_RUNTIME = "No open-source browser runtime for it was verified (see docs/IDE.md), so it is not offered."

export const LANGUAGES: readonly LanguageDef[] = [
  lang("html", "HTML", ["html", "htm"], "html", "index.html", { provider: "Sandboxed iframe", availability: "full", multiFile: true, limitations: ["Linked local CSS/JS files are inlined; network access is limited to https resources."] }),
  lang("css", "CSS", ["css"], "css", "style.css", { provider: "Sandboxed iframe", availability: "full", multiFile: true }),
  lang("javascript", "JavaScript", ["js", "mjs", "cjs"], "browser-js", "script.js", { provider: "Browser JS engine (sandboxed iframe)", availability: "full", multiFile: true }),
  lang("typescript", "TypeScript", ["ts", "mts"], "browser-ts", "main.ts", { provider: "TypeScript compiler (transpile) + browser JS engine", availability: "partial", multiFile: true, download: "8.7 MB (cached)", limitations: ["Syntax is checked and types are erased; type errors are NOT reported."] }),
  lang("jsx", "JSX (React)", ["jsx"], "browser-react", "App.jsx", { monaco: "javascript", provider: "TypeScript compiler + React 18 (sandboxed iframe)", availability: "partial", multiFile: true, download: "8.7 MB + 0.15 MB (cached)", limitations: ["Only react and react-dom (React 18) can be imported; other npm packages are not available.", "Relative imports of your own .jsx/.tsx/.js/.css/.json files work."] }),
  lang("tsx", "TSX (React)", ["tsx"], "browser-react", "App.tsx", { monaco: "typescript", provider: "TypeScript compiler + React 18 (sandboxed iframe)", availability: "partial", multiFile: true, download: "8.7 MB + 0.15 MB (cached)", limitations: ["Types are erased, not checked.", "Only react and react-dom (React 18) can be imported; other npm packages are not available."] }),
  lang("python", "Python", ["py"], "python", "main.py", { provider: "Pyodide (CPython 3.14 on WebAssembly)", availability: "full", stdin: true, multiFile: true, download: "~13 MB (cached)", limitations: ["Input comes from the Input tab (not interactive).", "Only pure-Python and Pyodide-bundled packages can be imported; no sockets or threads."] }),
  lang("sql", "SQL (SQLite)", ["sql"], "sqlite", "query.sql", { provider: "SQLite on WebAssembly (sql.js)", availability: "full", download: "~0.7 MB", limitations: ["SQLite dialect only; each run starts with an empty in-memory database.", "Only the active .sql file is executed."] }),
  lang("lua", "Lua", ["lua"], "lua", "script.lua", { provider: "Lua 5.4 on WebAssembly (wasmoon)", availability: "full", stdin: true, multiFile: true, download: "~0.4 MB", limitations: ["No real disk or network access (in-memory file system only).", "Input comes from the Input tab (not interactive)."] }),
  lang("c", "C", ["c"], "clang", "main.c", { monaco: "c", provider: "Clang/LLD on WebAssembly (YoWASP) + WASI", availability: "full", stdin: true, multiFile: true, download: "104 MB raw (~27 MB compressed), once, then cached", compiler: { std: "c17", family: "c" }, limitations: ["Targets wasm32-wasi: no threads, sockets or real file system; memory capped at 256 MiB.", "Input comes from the Input tab (not interactive)."] }),
  lang("cpp", "C++", ["cpp", "cc", "cxx"], "clang", "main.cpp", { monaco: "cpp", provider: "Clang/LLD on WebAssembly (YoWASP) + WASI", availability: "partial", stdin: true, multiFile: true, download: "104 MB raw (~27 MB compressed), once, then cached", compiler: { std: "c++17", family: "cpp" }, limitations: ["C++ exceptions (try/catch/throw) are not supported in this build; code using them fails to compile with Clang's own error.", "No threads, sockets or real file system; memory capped at 256 MiB.", "Input comes from the Input tab (not interactive)."] }),
  // ── investigated, no verified browser runtime: shown honestly, never faked ──
  unavailable("java", "Java", ["java"], "Main.java", `${NO_RUNTIME} (it would need javac and a JVM in the browser.)`),
  unavailable("csharp", "C#", ["cs"], "Program.cs", `${NO_RUNTIME} (it would need the C# compiler and the .NET runtime in the browser.)`, "csharp"),
  unavailable("go", "Go", ["go"], "main.go", `${NO_RUNTIME} (it would need the Go compiler in the browser.)`),
  unavailable("rust", "Rust", ["rs"], "main.rs", `${NO_RUNTIME} (it would need rustc in the browser.)`),
  unavailable("php", "PHP", ["php"], "index.php", "A PHP WebAssembly build exists (php-wasm, ~94 MB) but was not verified here, so PHP is not offered."),
  unavailable("ruby", "Ruby", ["rb"], "main.rb", "A Ruby WebAssembly build exists (@ruby/wasm-wasi, ~106 MB) but was not verified here, so Ruby is not offered."),
  unavailable("kotlin", "Kotlin", ["kt"], "Main.kt", "Kotlin's browser playground needs a compile server; no standalone browser compiler was found."),
  unavailable("swift", "Swift", ["swift"], "main.swift", NO_RUNTIME),
  unavailable("dart", "Dart", ["dart"], "main.dart", NO_RUNTIME),
  unavailable("r", "R", ["r"], "script.r", "WebR exists (~49 MB) but was not verified here and its licence was not confirmed, so R is not offered."),
  unavailable("perl", "Perl", ["pl", "pm"], "script.pl", NO_RUNTIME),
  unavailable("bash", "Bash", ["sh", "bash"], "script.sh", "Only a JavaScript re-implementation of shell (not real Bash) was found and it was not verified here, so Bash is not offered.", "shell"),
  unavailable("assembly", "Assembly", ["asm"], "main.asm", `${NO_RUNTIME} (the bundled WebAssembly Clang targets WebAssembly, not x86 assembly.)`, "asm"),
  unavailable("scala", "Scala", ["scala"], "Main.scala", NO_RUNTIME),
  unavailable("haskell", "Haskell", ["hs"], "main.hs", NO_RUNTIME),
  unavailable("objective-c", "Objective-C", ["m"], "main.m", NO_RUNTIME),
  unavailable("fortran", "Fortran", ["f90", "f95", "f03", "f", "for"], "main.f90", NO_RUNTIME),
  unavailable("pascal", "Pascal", ["pas", "pp"], "main.pas", NO_RUNTIME),
  unavailable("cobol", "COBOL", ["cob", "cbl"], "main.cbl", NO_RUNTIME),
  unavailable("clojure", "Clojure", ["clj"], "main.clj", "Browser Clojure dialects exist (scittle, cherry) but they are not Clojure and were not verified here, so it is not offered."),
  unavailable("elixir", "Elixir", ["ex", "exs"], "main.exs", NO_RUNTIME),
  unavailable("erlang", "Erlang", ["erl"], "main.erl", NO_RUNTIME),
  unavailable("fsharp", "F#", ["fs"], "Main.fs", "fable-standalone (F# to JavaScript) exists but was not verified here, so F# is not offered.", "fsharp"),
  unavailable("vb", "Visual Basic", ["vb"], "Main.vb", NO_RUNTIME, "vb"),
  // ── non-executable file types ──
  inert("json", "JSON", ["json"]),
  inert("markdown", "Markdown", ["md"]),
  inert("plaintext", "Text", ["txt"]),
  inert("xml", "XML", ["xml"]),
  inert("yaml", "YAML", ["yml", "yaml"]),
  { ...inert("c-header", "C header", ["h"], "c"), defaultFilename: "util.h", limitations: ["Header file: it is compiled together with the .c / .cpp files that include it."] },
  { ...inert("cpp-header", "C++ header", ["hpp", "hh"], "cpp"), defaultFilename: "util.hpp", limitations: ["Header file: it is compiled together with the .cpp files that include it."] },
]

export const languageByKey = (key: string): LanguageDef | undefined => LANGUAGES.find((l) => l.key === key)
/** Languages that can actually be run (what the language selector offers as runnable). */
export const RUNNABLE_LANGUAGES = LANGUAGES.filter((l) => l.availability !== "unavailable")

export interface LanguageInfo {
  id: string
  label: string
  /** Monaco language id for syntax highlighting. */
  monaco: string
  runtime: RuntimeKind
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
  return { id: d.key, label: d.label, monaco: d.monaco, runtime: d.runtime, def: d }
}

/** Why a file can't be run, in words fit for the terminal. Empty string when it can run. */
export function cannotRunReason(filename: string): string {
  const info = detectLanguage(filename)
  switch (info.runtime) {
    case "none":
      return `${filename} is a ${info.label} file. There is nothing to execute.`
    case "unsupported":
      return info.def
        ? `${info.label} cannot run here: ${info.def.limitations[0] ?? "no browser runtime is available."}`
        : `${filename}: no runtime is available for this file type. Type languages to see what is supported.`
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
