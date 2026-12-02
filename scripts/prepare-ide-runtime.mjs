// Copies the browser runtimes the IDE needs into public/ide-runtime/ (git-ignored) so they are
// self-hosted: no third-party CDN, and the CORS headers the sandboxed frames need can be set.
//   pyodide/    Python (WebAssembly)                      ~14 MB   pyodide
//   typescript.js  TypeScript transpiler (also used for JSX/TSX)     typescript
//   clang/      Clang/LLD for WebAssembly (C and C++)      ~104 MB  @yowasp/clang (ISC)
//   wasi-shim/  WASI runtime for compiled programs         ~100 KB  @bjorn3/browser_wasi_shim (MIT/Apache-2.0)
//   sqljs/      SQLite for WebAssembly                     ~1 MB    sql.js (MIT)
//   wasmoon/    Lua 5.4 for WebAssembly                    ~0.5 MB  wasmoon (MIT)
//   react/      React 18 UMD builds for the JSX/TSX preview ~140 KB react18, react-dom18 (MIT)
// Safe to run repeatedly; a missing package only disables its runtime (exit code stays 0), so it can
// never break `npm install`. Set IDE_SKIP_CLANG=1 to skip the 104 MB compiler (e.g. in CI).
import { copyFileSync, existsSync, mkdirSync, readdirSync } from "node:fs"
import { createRequire } from "node:module"
import { dirname, join } from "node:path"

const require = createRequire(import.meta.url)
const out = join(process.cwd(), "public", "ide-runtime")
const copy = (from, to) => {
  mkdirSync(dirname(to), { recursive: true })
  copyFileSync(from, to)
}
const pkgDir = (name) => {
  const direct = join(process.cwd(), "node_modules", name)
  if (existsSync(join(direct, "package.json"))) return direct
  return dirname(require.resolve(`${name}/package.json`)) // some packages do not export package.json, hence the direct path first
}

/** Copy `files` (relative to the package, or all of `dir` when files is a RegExp) into out/<dest>/. */
function install(label, pkg, dest, spec, note) {
  try {
    const root = join(pkgDir(pkg), spec.dir ?? "")
    const files = Array.isArray(spec.files) ? spec.files : readdirSync(root).filter((f) => spec.files.test(f))
    let n = 0
    for (const f of files) {
      const from = join(root, f)
      if (!existsSync(from)) continue
      copy(from, join(out, dest, spec.rename?.[f] ?? f))
      n++
    }
    if (!n) throw new Error("no files found")
    console.log(`[ide-runtime] ${label} copied`)
  } catch (e) {
    console.warn(`[ide-runtime] ${pkg} not available (${e.message}); ${note}`)
  }
}

install("pyodide", "pyodide", "pyodide", { files: ["pyodide.js", "pyodide.mjs", "pyodide.asm.mjs", "pyodide.asm.wasm", "python_stdlib.zip", "pyodide-lock.json"] }, "Python will be unavailable")
install("typescript", "typescript", ".", { dir: "lib", files: ["typescript.js"] }, "TypeScript, JSX and TSX will be unavailable")
if (process.env.IDE_SKIP_CLANG === "1") console.log("[ide-runtime] IDE_SKIP_CLANG=1: skipping the C/C++ compiler")
else install("clang", "@yowasp/clang", "clang", { dir: "gen", files: /\.(js|wasm|tar)$/ }, "C and C++ will be unavailable")
install("wasi-shim", "@bjorn3/browser_wasi_shim", "wasi-shim", { dir: "dist", files: /\.js$/ }, "C and C++ will be unavailable")
install("sql.js", "sql.js", "sqljs", { dir: "dist", files: ["sql-wasm.js", "sql-wasm.wasm"] }, "SQL will be unavailable")
install("wasmoon", "wasmoon", "wasmoon", { dir: "dist", files: ["index.js", "glue.wasm"] }, "Lua will be unavailable")
install("react18", "react18", "react", { dir: "umd", files: ["react.production.min.js"] }, "JSX/TSX will be unavailable")
install("react-dom18", "react-dom18", "react", { dir: "umd", files: ["react-dom.production.min.js"] }, "JSX/TSX will be unavailable")
