import { ExecFailure } from "./types.ts"

export interface Judge0Config {
  baseUrl: string
  /** "self-hosted": AUTHN header + token. "rapidapi": X-RapidAPI-Key / X-RapidAPI-Host. */
  flavor?: "self-hosted" | "rapidapi"
  authHeader?: string
  authToken?: string
  requestTimeoutMs?: number
  fetch?: typeof fetch
}

export interface ProviderLanguage { id: number; name: string }
export interface ProviderLanguageDetail extends ProviderLanguage { source_file?: string | null; compile_cmd?: string | null; run_cmd?: string | null }
export interface RawSubmission {
  token?: string
  stdout?: string | null
  stderr?: string | null
  compile_output?: string | null
  message?: string | null
  status?: { id: number; description: string }
  time?: string | number | null
  wall_time?: string | number | null
  memory?: number | null
  exit_code?: number | null
  exit_signal?: number | null
}
export interface ConfigInfo { enable_network?: boolean; allow_enable_network?: boolean; max_queue_size?: number; enable_submission_delete?: boolean; enable_compiler_options?: boolean; enable_additional_files?: boolean }

/** Fields we ask for. `*` would also return the source code, which we never need back. */
const FIELDS = "token,stdout,stderr,compile_output,message,status,time,wall_time,memory,exit_code,exit_signal"

/**
 * Judge0 CE / Extra CE API client (https://ce.judge0.com/docs). Server-only: the credentials are added
 * here and never leave the server. The base URL comes from the deployment's environment, never from a user.
 */
export class Judge0Client {
  private base: string
  private headers: Record<string, string>
  private timeout: number
  private doFetch: typeof fetch

  constructor(cfg: Judge0Config) {
    this.base = cfg.baseUrl.replace(/\/+$/, "")
    this.timeout = cfg.requestTimeoutMs ?? 10_000
    this.doFetch = cfg.fetch ?? ((...a) => fetch(...a))
    this.headers = { accept: "application/json" }
    if (cfg.flavor === "rapidapi") {
      this.headers["X-RapidAPI-Key"] = cfg.authToken ?? ""
      this.headers["X-RapidAPI-Host"] = new URL(this.base).host
    } else if (cfg.authToken) {
      this.headers[cfg.authHeader || "X-Auth-Token"] = cfg.authToken
    }
  }

  private async call<T>(method: string, path: string, body?: unknown, opts: { allow404?: boolean; signal?: AbortSignal } = {}): Promise<T> {
    const ctl = new AbortController()
    const t = setTimeout(() => ctl.abort(), this.timeout)
    const onAbort = () => ctl.abort()
    opts.signal?.addEventListener("abort", onAbort)
    let res: Response
    try {
      res = await this.doFetch(`${this.base}${path}`, {
        method, signal: ctl.signal,
        headers: body === undefined ? this.headers : { ...this.headers, "content-type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      })
    } catch (e) {
      if (opts.signal?.aborted) throw new ExecFailure("cancelled", "Execution was cancelled.", false, 499)
      throw new ExecFailure("unavailable", ctl.signal.aborted ? "The execution service did not respond in time." : "The execution service could not be reached.", true, 503)
    } finally {
      clearTimeout(t)
      opts.signal?.removeEventListener("abort", onAbort)
    }
    if (res.status === 401 || res.status === 403) throw new ExecFailure("unauthorized", "The execution service rejected this server's credentials. Check EXEC_SERVICE_KEY.", false, 502)
    if (res.status === 429) throw new ExecFailure("rate_limited", "The execution service is rate limiting requests. Try again shortly.", true, 429)
    if (res.status === 404 && opts.allow404) return undefined as T
    const text = await res.text()
    let json: unknown = null
    try { json = text ? JSON.parse(text) : null } catch { /* not JSON */ }
    if (!res.ok) {
      const detail = typeof json === "object" && json ? JSON.stringify(json).slice(0, 300) : text.slice(0, 200)
      if (res.status === 503 && /queue/i.test(detail)) throw new ExecFailure("busy", "The execution queue is full. Try again in a moment.", true, 503)
      if (res.status === 400 || res.status === 422) throw new ExecFailure("provider_error", `The execution service rejected the submission: ${detail}`, false, 502)
      throw new ExecFailure(res.status >= 500 ? "unavailable" : "provider_error", `The execution service returned ${res.status}.`, res.status >= 500, 502)
    }
    return json as T
  }

  listLanguages(signal?: AbortSignal) { return this.call<ProviderLanguage[]>("GET", "/languages", undefined, { signal }) }
  getLanguage(id: number, signal?: AbortSignal) { return this.call<ProviderLanguageDetail>("GET", `/languages/${id}`, undefined, { signal }) }
  about() { return this.call<{ version?: string }>("GET", "/about") }
  configInfo() { return this.call<ConfigInfo>("GET", "/config_info") }
  /** Judge0 >= 1.13 lists worker queues here; older or restricted servers 404, which is fine. */
  async workers() { return (await this.call<{ queue?: string; size?: number; available?: number; idle?: number; working?: number }[] | undefined>("GET", "/workers", undefined, { allow404: true })) ?? null }

  /** Asynchronous submission (wait=false). Returns the token to poll. */
  async create(payload: Record<string, unknown>, signal?: AbortSignal): Promise<string> {
    const r = await this.call<{ token?: string }>("POST", "/submissions?base64_encoded=true&wait=false", payload, { signal })
    if (!r?.token) throw new ExecFailure("provider_error", "The execution service did not return a submission token.", true)
    return r.token
  }
  get(token: string, signal?: AbortSignal) {
    return this.call<RawSubmission>("GET", `/submissions/${encodeURIComponent(token)}?base64_encoded=true&fields=${FIELDS}`, undefined, { signal })
  }
  /** Best-effort cleanup. Judge0 only allows it when ENABLE_SUBMISSION_DELETE=true; failures are ignored. */
  async remove(token: string) { try { await this.call("DELETE", `/submissions/${encodeURIComponent(token)}?base64_encoded=true&fields=token`) } catch { /* optional */ } }
}
