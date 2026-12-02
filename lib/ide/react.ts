import { escScript, previewHead, type ProjectFile } from "./project.ts"

/**
 * React (JSX/TSX) runner. Project files are transpiled one by one (TypeScript compiler, CommonJS,
 * automatic JSX runtime) and wrapped into a tiny module system inside ONE sandboxed preview page.
 * `react` and `react-dom` resolve to the React 18 UMD builds, inlined into the page; any other bare
 * import is reported as unavailable (there is no npm install in the browser). This is a real
 * execution of the user's components, not a simulation.
 */

export const REACT_SOURCE_EXT = /\.(jsx|tsx|js|mjs|ts|mts)$/i
export const isReactEntry = (name: string) => /\.(jsx|tsx)$/i.test(name)

export interface ReactBuildInput {
  files: readonly ProjectFile[]
  entry: ProjectFile
  /** Transpiled CommonJS for every script file, keyed by project path. */
  compiled: Readonly<Record<string, string>>
  reactJs: string
  reactDomJs: string
  nonce: string
  parentOrigin: string
}

/** Runtime that lives in the page: module registry, require(), React shims and auto-mount. */
const RUNTIME = String.raw`
(function () {
  var M = window.__mods, CSS = window.__css, JSONS = window.__json, ENTRY = window.__entry;
  var cache = {}, mounted = false, EXT = ["", ".tsx", ".ts", ".jsx", ".js", ".mjs", ".mts", "/index.tsx", "/index.ts", "/index.jsx", "/index.js"];
  var origCreateRoot = ReactDOM.createRoot;
  ReactDOM.createRoot = function () { mounted = true; return origCreateRoot.apply(this, arguments); };
  var origRender = ReactDOM.render;
  if (origRender) ReactDOM.render = function () { mounted = true; return origRender.apply(this, arguments); };
  function norm(p) { var out = []; p.split("/").forEach(function (s) { if (!s || s === ".") return; if (s === "..") out.pop(); else out.push(s); }); return out.join("/"); }
  function find(from, spec) {
    var dir = from.indexOf("/") > -1 ? from.slice(0, from.lastIndexOf("/")) : "";
    var base = norm(spec.charAt(0) === "/" ? spec : dir + "/" + spec);
    for (var i = 0; i < EXT.length; i++) { var c = base + EXT[i]; if (M[c] || CSS[c] !== undefined || JSONS[c] !== undefined) return c; }
    return null;
  }
  function jsx(type, props, key) {
    var p = {}, k; for (k in props) if (k !== "children") p[k] = props[k];
    if (key !== undefined) p.key = key;
    var c = props.children;
    return c === undefined ? React.createElement(type, p) : React.createElement(type, p, c);
  }
  function jsxs(type, props, key) {
    var p = {}, k; for (k in props) if (k !== "children") p[k] = props[k];
    if (key !== undefined) p.key = key;
    return React.createElement.apply(null, [type, p].concat(props.children));
  }
  var JSXRT = { jsx: jsx, jsxs: jsxs, jsxDEV: jsx, Fragment: React.Fragment };
  function makeRequire(from) {
    return function (spec) {
      if (spec === "react") return React;
      if (spec === "react-dom" || spec === "react-dom/client") return ReactDOM;
      if (spec === "react/jsx-runtime" || spec === "react/jsx-dev-runtime") return JSXRT;
      if (spec.charAt(0) === "." || spec.charAt(0) === "/") {
        var p = find(from, spec);
        if (!p) throw new Error("Cannot find module '" + spec + "' imported from " + from + ". Check the file name and extension.");
        return load(p);
      }
      throw new Error("Cannot import '" + spec + "'. Only react, react-dom and your own project files can be imported in the browser runner (no npm install here).");
    };
  }
  function load(p) {
    if (cache[p]) return cache[p].exports;
    if (CSS[p] !== undefined) { var st = document.createElement("style"); st.setAttribute("data-src", p); st.textContent = CSS[p]; document.head.appendChild(st); cache[p] = { exports: {} }; return cache[p].exports; }
    if (JSONS[p] !== undefined) { cache[p] = { exports: JSONS[p] }; return JSONS[p]; }
    var mod = { exports: {} }; cache[p] = mod;
    M[p](mod, mod.exports, makeRequire(p));
    return mod.exports;
  }
  var exp = load(ENTRY);
  var root = document.getElementById("root");
  var Comp = exp && exp.default;
  if (!mounted && Comp && root) {
    ReactDOM.createRoot(root).render(React.createElement(Comp));
  } else if (!mounted) {
    console.warn("Nothing was rendered: export a default component, or call createRoot(document.getElementById('root')).render(...).");
  }
})();
`

export function buildReactPage(input: ReactBuildInput): { html: string; page: string; notes: string[] } {
  const { files, entry, compiled, reactJs, reactDomJs, nonce, parentOrigin } = input
  const mods = Object.entries(compiled)
    .map(([path, js]) => `__mods[${JSON.stringify(path)}]=function(module,exports,require){${js}\n};`)
    .join("\n")
  const css: Record<string, string> = {}
  const json: Record<string, unknown> = {}
  for (const f of files) {
    if (/\.css$/i.test(f.name)) css[f.path] = f.content
    else if (/\.json$/i.test(f.name)) { try { json[f.path] = JSON.parse(f.content) } catch { /* invalid JSON is reported by require() as missing */ } }
  }
  const glue = `window.__mods={};window.__css=${JSON.stringify(css)};window.__json=${JSON.stringify(json)};window.__entry=${JSON.stringify(entry.path)};\n${mods}`
  const html =
    `<!DOCTYPE html><html><head><meta charset="utf-8">${previewHead(nonce, parentOrigin)}` +
    `<style>body{margin:0;font-family:system-ui,sans-serif}</style></head><body><div id="root"></div>` +
    `<script>${escScript(reactJs)}</script><script>${escScript(reactDomJs)}</script>` +
    `<script>${escScript(glue)}</script><script>${escScript(RUNTIME)}</script></body></html>`
  return { html, page: entry.path, notes: ["React 18 is used for the preview (runs entirely in your browser)."] }
}

/** Project files that could take part in a React run. */
export const reactSources = (files: readonly ProjectFile[]) => files.filter((f) => REACT_SOURCE_EXT.test(f.name))

const EXT = ["", ".tsx", ".ts", ".jsx", ".js", ".mjs", ".mts", "/index.tsx", "/index.ts", "/index.jsx", "/index.js"]
function normalize(p: string): string {
  const out: string[] = []
  for (const s of p.split("/")) {
    if (!s || s === ".") continue
    if (s === "..") out.pop()
    else out.push(s)
  }
  return out.join("/")
}

/** Resolve a relative import the same way the in-page runtime does (extensions and index files). */
export function resolveModule(files: readonly ProjectFile[], from: string, spec: string): ProjectFile | null {
  const dir = from.includes("/") ? from.slice(0, from.lastIndexOf("/")) : ""
  const base = normalize(spec.startsWith("/") ? spec : `${dir}/${spec}`)
  for (const e of EXT) {
    const hit = files.find((f) => f.path === base + e)
    if (hit) return hit
  }
  return null
}

export interface ReactTranspile { js: string; diagnostics: { line: number; col: number; message: string }[] }
/**
 * Transpile the entry and only the files it (transitively) imports, so an unrelated file with a syntax
 * error elsewhere in the project cannot stop the run.
 */
export async function transpileReachable(
  files: readonly ProjectFile[],
  entry: ProjectFile,
  transpile: (f: ProjectFile) => Promise<ReactTranspile>,
): Promise<{ compiled: Record<string, string>; failures: { file: string; line: number; col: number; message: string }[] }> {
  const compiled: Record<string, string> = {}
  const failures: { file: string; line: number; col: number; message: string }[] = []
  const queue = [entry]
  const seen = new Set<string>()
  while (queue.length) {
    const f = queue.shift()!
    if (seen.has(f.path) || !REACT_SOURCE_EXT.test(f.name)) continue
    seen.add(f.path)
    const r = await transpile(f)
    if (r.diagnostics.length) { r.diagnostics.forEach((d) => failures.push({ file: f.path, ...d })); continue }
    compiled[f.path] = r.js
    for (const m of r.js.matchAll(/require\("([^"]+)"\)/g)) {
      if (!m[1].startsWith(".") && !m[1].startsWith("/")) continue
      const dep = resolveModule(files, f.path, m[1])
      if (dep) queue.push(dep)
    }
  }
  return { compiled, failures }
}
