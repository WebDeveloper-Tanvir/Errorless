# Errorless IDE: in-browser runtimes and AI assistant

Every language runs **in the user's browser**. There is no execution server, no paid or hosted compiler API (no Judge0, Piston or RapidAPI), no API keys for execution and nothing for users to install. The app stays on Vercel; the runtimes are static files.

## What runs where

| Language | Status | Runtime (open source) | Download (once, then cached) |
|---|---|---|---|
| HTML, CSS, JavaScript | Fully supported | Sandboxed iframe + the browser's own engine | none |
| TypeScript | Partially supported | TypeScript compiler (transpile only) | 8.7 MB |
| JSX / TSX (React) | Partially supported | TypeScript compiler + React 18 UMD in a sandboxed page | 8.7 MB + 0.15 MB |
| Python | Fully supported | Pyodide (CPython 3.14 / WebAssembly) | ~13 MB |
| SQL | Fully supported | SQLite / WebAssembly (sql.js, MIT) | ~0.7 MB |
| Lua | Fully supported | Lua 5.4 / WebAssembly (wasmoon, MIT) | ~0.4 MB |
| C | Fully supported | Clang + LLD for WebAssembly (`@yowasp/clang`, ISC) + WASI shim (`@bjorn3/browser_wasi_shim`, MIT/Apache-2.0) | 104 MB raw, ~27 MB gzip |
| C++ | Partially supported | same as C | same as C |
| Java, C#, Go, Rust, PHP, Ruby, Kotlin, Swift, Dart, R, Perl, Bash, Assembly, Scala, Haskell, Objective-C, Fortran, Pascal, COBOL, Clojure, Elixir, Erlang, F#, Visual Basic | **Unavailable** | none verified | n/a |

"Partially supported" means it really runs but with a stated gap: TypeScript and TSX do not check types; JSX/TSX can import only `react`, `react-dom` and project files; C++ has exceptions disabled in this build (`try/catch/throw` fail to compile with Clang's own message). The registry (`lib/ide/language.ts`) is the single source of truth: id, name, extensions, runtime, provider, default file, stdin, multi-file, compiler config, **status** and **limitations**. The Input tab's language list shows the status of every language and never offers an unavailable one as runnable. A run prints `✓ Execution completed.` only when code really executed and finished without error.

### Language investigation (what was and was not verified)

Only what was actually executed in Chrome is marked available. For the rest, the runtime exists on npm but was **not** verified here, or none was found. Nothing was forced into a different runtime.

| Language | Candidate found | Verdict |
|---|---|---|
| C, C++ | `@yowasp/clang` (ISC) | Verified in headless Chrome: compile errors, multi-file, stdin, traps, exit codes. Real Hello World, multi-file C++, syntax-error and trap tests ran. |
| SQL | `sql.js` (MIT) | Verified in Chrome. |
| Lua | `wasmoon` (MIT) | Verified in Chrome (stdin, `require` of project files). |
| Python | Pyodide | Verified in Chrome (multi-file, stdin). |
| PHP | `php-wasm` (Apache-2.0 OR GPL-2.0, ~94 MB; `@php-wasm/*` is GPL) | Not verified, not offered. |
| Ruby | `@ruby/wasm-wasi` (MIT, ~106 MB) | Not verified, not offered. |
| R | `webr` (~49 MB, licence not confirmed) | Not verified, not offered. |
| Bash | `just-bash` (JS re-implementation, not real Bash) | Not verified, not offered. |
| F# | `fable-standalone` (F# to JS) | Not verified, not offered. |
| Clojure | scittle / cherry (Clojure-like dialects) | Not verified, not offered. |
| Kotlin | Kotlin playground needs a compile server | Not offered. |
| Java, C#, Go, Rust, Swift, Dart, Perl, Assembly, Scala, Haskell, Objective-C, Fortran, Pascal, COBOL, Elixir, Erlang, Visual Basic | No usable maintained open-source browser runtime found in an npm survey | Not offered. |

## Architecture

```
IDE (use-ide-runtime.ts)            run(file)
   |                                   |
   |   lib/ide/router.ts   planRun(): pick runtime, entry point, linked sources, project files, limits
   |                                   |
   |   lib/ide/language.ts  registry: status + limitations (refuses unavailable languages)
   |                                   |
   +- html/css/js/ts ---> preview iframe (lib/ide/project.ts, bridge.ts)
   +- jsx/tsx ----------> lib/ide/react.ts: transpile reachable files (TypeScript), bundle into one sandboxed page with React 18
   +- python/c/c++/sql/lua -> lib/ide/sandbox/runner.ts (SandboxRunner)
                               hidden <iframe sandbox="allow-scripts"> (opaque origin, CSP)
                                 -> Web Worker from a Blob (lib/ide/sandbox/workers/{python,clang,sql,lua}.ts)
                                      loads its runtime from /ide-runtime/<name>/ (self-hosted)
```

- One generic host (`SandboxRunner`) is used by every WebAssembly runtime; a runtime is just a worker source plus a payload. Messages: `ready`, `progress`, `phase` (compile/run), `stdout`, `stderr`, `done`, `error`, all validated with a per-run nonce (`sandbox/protocol.ts`).
- **Lazy loading and caching**: no runtime loads at IDE start. The first run of a language loads its runtime (progress and download size are printed); the browser HTTP cache keeps it afterwards, and the worker stays warm between runs. Files are served with `Cache-Control` and CORS/CORP headers (`next.config.mjs`).
- **C/C++**: Clang compiles to `wasm32-wasi` inside the worker; the result is instantiated and run with a WASI shim (stdin from the Input tab, stdout/stderr streamed). Compile time and run time are measured separately. A failed compile never reaches the run step. Multi-file: all sources of the same language in the project are compiled and linked (no concatenation), headers are found with `#include`; if the file you run has no `main()`, the only file that has one is used (and the terminal says so); several `main()`s is an error, not a guess. Allowed compiler flags (Input tab): `-O0..-O3/-Os/-Oz`, `-std=`, `-W…`, `-D…`, `-g`, `-w`, `-fno-…`, `-ffast-math`, `-fsanitize=…`; everything else is rejected with a note.
- **Python / Lua**: other `.py` / `.lua` files in the entry's folder are written to the interpreter's file system next to it (`import helper` / `require("helper")`), and removed afterwards so no stale module survives.
- **Java-style entry detection** is not applicable (Java is unavailable).

## Security model (read this honestly)

Browser execution is **not** server-side sandboxing and a Web Worker is not a complete security boundary. What is done:

- Untrusted code never runs in the Next.js process or on the app origin.
- Preview and runtime frames use `sandbox="allow-scripts"` (preview also `allow-modals`) **without** `allow-same-origin`: an opaque origin, so no cookies, storage, tokens or DOM access to the app.
- Runtime frames carry a CSP: `default-src 'none'`, scripts and `connect-src` only from the runtime origin, so user code cannot make requests to other hosts. The preview CSP allows https resources for pages that load libraries.
- Messages from frames are validated (source, nonce, type, size caps) and treated as text; nothing is evaluated in the parent.
- Limits: 20 s run time, 90 s compile time (C/C++), 200k characters of output shown, 1 MB per file, 3 MB and 200 files per run, 256 MiB memory for compiled programs. WebAssembly cannot be interrupted in place, so **Stop and timeouts destroy the frame and its worker**; the next run restarts from the browser cache.
- Not enforced: a program can still burn CPU inside its time limit, and a browser that shares a thread between frames may stutter. Code runs with the user's own privileges in their own browser.

## AI assistant

Two providers behind one interface (`lib/ide/ai/types.ts`):

- **Local (free)**: WebLLM + WebGPU. Nothing downloads until the user presses *Download & load*; weights are cached by the browser; your code never leaves the device. Models are a curated list (`lib/ide/ai/models.ts`), verified against the installed WebLLM by a test. Needs a WebGPU browser (recent Chrome/Edge) and roughly 1–5 GB of free GPU memory depending on the model. Without WebGPU the panel explains why.
- **Cloud**: `/api/ide/chat` (sign-in + Dev Mode plan). The provider key stays on the server; the server owns the system prompt, validates input (size/shape), redacts secrets before sending, and applies per-minute (8) and daily limits. **Limits are per server instance** (in-memory), so on multi-instance serverless they are best-effort brakes; use a shared store if you need hard quotas.

There is no fake or canned fallback. With no model available the panel says what to do.

Ten actions (Explain Code, Find Bugs, Fix This Error, Optimize, Generate Code, Explain Selected, Refactor, Write Documentation, Generate Unit Tests, Explain Terminal Output) send the relevant context: the file, language, selection, last error/stack, or terminal tail. Replies are asked to separate CONFIRMED causes from HYPOTHESES and to never claim code was run.

**Apply** never writes automatically: it opens a diff, verifies the selection has not changed, and writes only after you confirm (undo with Ctrl+Z).

Conversation history is **off by default**. If enabled it is saved in this browser only, keyed by account, and deleted when switched off.

## Deployment (Vercel)

1. `npm install` runs `scripts/prepare-ide-runtime.mjs` (postinstall), which copies the runtimes from npm packages into `public/ide-runtime/` (git-ignored, ~123 MB with the compiler). `vercel build` runs it too.
2. No environment variables are needed for execution. Optional: `NEXT_PUBLIC_IDE_RUNTIME_BASE_URL` to serve the runtime files from another host (must send `Access-Control-Allow-Origin: *` and `Cross-Origin-Resource-Policy: cross-origin`); `IDE_SKIP_CLANG=1` at build time to leave out the 104 MB compiler (C and C++ then fail to start with a clear init error).
3. **Size warning**: the largest single file is `clang/llvm.core.wasm` (74 MB); the compiler directory is 100 MB. Vercel's documented static file limits (100 MB on Hobby, 1 GB on Pro per deployment, as found in its docs) were **not** exercised here: no deployment was made from this environment. If a deployment is rejected, set `IDE_SKIP_CLANG=1` or host the files elsewhere with `NEXT_PUBLIC_IDE_RUNTIME_BASE_URL` (any static host with CORS, e.g. an object store behind a CDN). Whether Vercel compresses `.wasm` was not verified; measured gzip sizes are ~27 MB for the compiler.
4. After deploying, run one Hello World per language in the IDE.

## Known limitations

- TypeScript and TSX are not type-checked.
- stdin is passed up front from the Input tab; programs are not interactive (a prompt without a newline appears when the run ends or the next newline is printed).
- Python: only the standard library and packages bundled with Pyodide; the sandbox CSP blocks the package index.
- C/C++: no threads, sockets or real file system; 256 MiB memory; C++ exceptions unsupported; first use downloads ~27 MB (compressed).
- Lua: in-memory file system only.
- React: only `react` / `react-dom` 18 and project files can be imported; React 19 features are not available in the preview.
- Browser support: tested only in Chrome (headless). The runtimes need WebAssembly, Web Workers and dynamic `import()` in workers (current Chrome, Edge, Firefox 114+, Safari 15+ per the standards); Firefox and Safari were **not** tested.
- Infinite loops are killed by the time limit or Stop in Python, Lua, C and C++ (tested). A JavaScript loop in the preview is isolated from the app in Chrome (tested for isolation); other browsers may share a thread.
- The in-memory file system does not persist across reloads (pre-existing).
- Local AI quality depends on the small model chosen; always review suggestions.
- WebLLM generation could not be exercised in the build sandbox (no GPU/network); it is covered by interface tests with fakes.

## Tests

`npm test` (171 unit tests: registry, router, React bundler, protocol, worker sources, preview, AI) and a headless-Chrome run of the production build that executed 32 checks: HTML, CSS, JS, TS (+ syntax error), JS runtime error, React TSX multi-file with a click, an unavailable npm import, Python multi-file with input and an exception, SQL (+ error), Lua with input, C++ multi-file with stdin/stderr and separate compile/run times, a C syntax error (Problems entry), a C trap, a non-zero exit code, scanf, a C++ exception error, Stop on an infinite C loop, time-limit kills for C, Python and Lua loops, large output, an unsupported language, a non-code file, and the status list. That browser script is not committed. Not tested: Firefox/Safari, a real Vercel deployment, mobile browsers.
