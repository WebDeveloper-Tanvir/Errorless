import { SANDBOX_SOURCE } from "./protocol.ts"

/**
 * HTML for the hidden, sandboxed iframe that hosts one runtime worker.
 * The iframe is `sandbox="allow-scripts"` (opaque origin): everything inside has an opaque origin,
 * so it cannot read the app's cookies, storage or DOM. Its CSP only lets it load runtime files from
 * `baseUrl`'s origin and makes no other network requests possible (`connect-src` is that origin only).
 * Note: this limits what a program can reach; it is NOT a server-grade security boundary.
 */
export function frameHtml(opts: { nonce: string; parentOrigin: string; baseUrl: string; workerSource: string; moduleWorker?: boolean }): string {
  const runtimeOrigin = new URL(opts.baseUrl).origin
  const csp =
    `default-src 'none'; script-src 'unsafe-inline' 'wasm-unsafe-eval' blob: ${runtimeOrigin}; ` +
    `worker-src blob:; connect-src ${runtimeOrigin}; child-src blob:`
  const script = `
var N=${JSON.stringify(opts.nonce)},O=${JSON.stringify(opts.parentOrigin)},BASE=${JSON.stringify(opts.baseUrl)},SRC=${JSON.stringify(SANDBOX_SOURCE)};
var W=null;
function up(m){m.source=SRC;m.nonce=N;try{parent.postMessage(m,O)}catch(e){}}
try{
  W=new Worker(URL.createObjectURL(new Blob([${JSON.stringify(opts.workerSource)}],{type:"text/javascript"})),${opts.moduleWorker ? '{type:"module"}' : "{}"});
  W.onmessage=function(e){var d=e.data||{};up(d)};
  W.onerror=function(e){up({type:"worker-error",message:String(e.message||"The runtime worker crashed.")})};
  W.postMessage({type:"init",base:BASE});
}catch(err){up({type:"init-error",message:String(err&&err.message||err)})}
window.addEventListener("message",function(e){
  if(e.source!==parent)return;var d=e.data;
  if(!d||d.nonce!==N||d.type!=="run"||!W)return;
  W.postMessage({type:"run",id:d.id,payload:d.payload});
});`
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${csp}"></head><body><script>${script.replace(/<\/script/gi, "<\\/script")}</script></body></html>`
}
