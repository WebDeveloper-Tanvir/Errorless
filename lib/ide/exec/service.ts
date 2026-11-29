import { LANGUAGES, REMOTE_LANGUAGES, remoteLanguage, type LanguageDef } from "../language.ts"
import type { ConfigInfo, Judge0Client, ProviderLanguage, ProviderLanguageDetail } from "./judge0-client.ts"
import { LIMITS, validateExecRequest } from "./limits.ts"
import { logExec } from "./log.ts"
import { normalizeResult } from "./normalize.ts"
import { planSubmission } from "./plan.ts"
import { resolveLanguage } from "./resolve.ts"
import { ExecFailure, type ExecEvent, type ExecResult, type HealthReport, type LanguageStatus } from "./types.ts"

const sleepDefault = (ms: number, signal?: AbortSignal) => new Promise<void>((res, rej) => {
  const t = setTimeout(res, ms)
  signal?.addEventListener("abort", () => { clearTimeout(t); rej(new ExecFailure("cancelled", "Execution was cancelled.", false, 499)) }, { once: true })
})

export interface ServiceOptions {
  client: Judge0Client
  now?: () => number
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>
  langTtlMs?: number
  maxWaitMs?: number
  maxQueueMs?: number
}

/** Execution service: language discovery (cached), submission, polling, normalisation, cancellation. */
export class ExecService {
  private client: Judge0Client
  private now: () => number
  private sleep: (ms: number, s?: AbortSignal) => Promise<void>
  private ttl: number
  private maxWait: number
  private maxQueue: number
  private cache: { at: number; list: ProviderLanguage[] } | null = null
  private details = new Map<number, ProviderLanguageDetail>()
  private noNetworkField = false

  constructor(o: ServiceOptions) {
    this.client = o.client
    this.now = o.now ?? Date.now
    this.sleep = o.sleep ?? sleepDefault
    this.ttl = o.langTtlMs ?? 5 * 60_000
    this.maxWait = o.maxWaitMs ?? LIMITS.maxWaitMs
    this.maxQueue = o.maxQueueMs ?? LIMITS.maxQueueMs
  }

  /** Provider language list, cached; a stale copy is served if the provider is briefly unreachable. */
  async providerLanguages(signal?: AbortSignal): Promise<ProviderLanguage[]> {
    if (this.cache && this.now() - this.cache.at < this.ttl) return this.cache.list
    try {
      const list = await this.client.listLanguages(signal)
      if (!Array.isArray(list)) throw new ExecFailure("provider_error", "The execution service returned an invalid language list.", true)
      this.cache = { at: this.now(), list }
      return list
    } catch (e) {
      if (this.cache && !(e instanceof ExecFailure && e.error.code === "cancelled")) return this.cache.list
      throw e
    }
  }

  private async detail(id: number, signal?: AbortSignal): Promise<ProviderLanguageDetail> {
    const hit = this.details.get(id)
    if (hit) return hit
    const d = await this.client.getLanguage(id, signal)
    this.details.set(id, d)
    return d
  }

  /** Per-language availability, computed from the provider's live list. */
  async languageStatuses(signal?: AbortSignal): Promise<LanguageStatus[]> {
    let list: ProviderLanguage[] = []
    try { list = await this.providerLanguages(signal) } catch { /* all remote languages unavailable */ }
    return LANGUAGES.map((d) => {
      const p = d.provider === "judge0" ? resolveLanguage(d, list) : null
      return {
        key: d.key, label: d.label, extensions: d.extensions, runtime: d.runtime,
        provider: (d.provider === "judge0" ? "judge0" : "browser") as "judge0" | "browser",
        defaultFilename: d.defaultFilename, stdin: d.stdin,
        multiFile: d.judge0 ? d.judge0.multiFile !== "none" : false,
        compiled: !!d.judge0?.compiled,
        available: d.provider === "browser" ? true : !!p,
        providerName: p?.name,
      }
    }).filter((_, i) => LANGUAGES[i].provider !== "none")
  }

  async run(raw: unknown, opts: { signal?: AbortSignal; onEvent?: (e: ExecEvent) => void } = {}): Promise<ExecResult> {
    const { signal, onEvent } = opts
    const req = validateExecRequest(raw)
    const def = remoteLanguage(req.language) as LanguageDef | undefined
    if (!def) throw new ExecFailure("unsupported_language", `"${req.language}" is not a language the execution service runs. HTML, CSS, JavaScript, TypeScript and Python run in your browser.`, false, 400)

    const list = await this.providerLanguages(signal)
    const prov = resolveLanguage(def, list)
    if (!prov) throw new ExecFailure("language_unavailable", `${def.label} is not installed on this execution service.`, false, 400)
    const detail = await this.detail(prov.id, signal).catch(() => prov as ProviderLanguageDetail)
    const plan = planSubmission(req, def, detail)

    const started = this.now()
    const submit = async () => {
      try { return await this.client.create(plan.payload, signal) }
      catch (e) {
        // Some servers reject the enable_network field outright. Only drop it if the server confirms networking is off.
        if (e instanceof ExecFailure && e.error.code === "provider_error" && /enable_network/i.test(e.error.message) && !this.noNetworkField) {
          const cfg: ConfigInfo | undefined = await this.client.configInfo().catch(() => undefined)
          if (cfg && cfg.enable_network === false) {
            this.noNetworkField = true
            delete plan.payload.enable_network
            return this.client.create(plan.payload, signal)
          }
          throw new ExecFailure("provider_error", "The execution service does not accept enable_network and cannot confirm networking is disabled. Set ENABLE_NETWORK=false in judge0.conf.", false, 502)
        }
        throw e
      }
    }
    if (this.noNetworkField) delete plan.payload.enable_network
    const token = await submit()
    onEvent?.({ type: "status", state: "queued" })

    let delay = 300
    let running = false
    try {
      for (;;) {
        if (signal?.aborted) throw new ExecFailure("cancelled", "Execution was cancelled.", false, 499)
        const elapsed = this.now() - started
        if (elapsed > this.maxWait) throw new ExecFailure("timeout", `The run did not finish within ${Math.round(this.maxWait / 1000)}s and was abandoned.`, true, 504)
        const sub = await this.client.get(token, signal)
        const id = sub.status?.id ?? 0
        if (id === 1 && elapsed > this.maxQueue) throw new ExecFailure("queue_timeout", `Your run waited more than ${Math.round(this.maxQueue / 1000)}s in the queue. The service is busy; try again.`, true, 503)
        if (id === 2 && !running) { running = true; onEvent?.({ type: "status", state: "running" }) }
        if (id >= 3) {
          const result = normalizeResult(sub, { def, providerName: prov.name, sourceName: plan.sourceName, entry: plan.entry, notes: plan.notes })
          logExec("run", { language: def.key, outcome: result.outcome, status: id, ms: this.now() - started, memKB: result.memoryKB })
          return result
        }
        await this.sleep(delay, signal)
        delay = Math.min(1000, Math.round(delay * 1.4))
      }
    } catch (e) {
      // Stop polling and free the provider-side record. The sandbox job itself ends at its wall limit.
      void this.client.remove(token)
      throw e
    }
  }

  async health(): Promise<HealthReport> {
    const t0 = this.now()
    const warnings: string[] = []
    try {
      const [about, list, cfg, workers] = await Promise.all([
        this.client.about(),
        this.client.listLanguages(),
        this.client.configInfo().catch(() => undefined),
        this.client.workers().catch(() => null),
      ])
      if (!Array.isArray(list) || list.length === 0) throw new ExecFailure("provider_error", "The service lists no languages.", true)
      this.cache = { at: this.now(), list }
      const version = about?.version
      const m = version ? /^(\d+)\.(\d+)\.(\d+)/.exec(version) : null
      if (m && (+m[1] < 1 || (+m[1] === 1 && (+m[2] < 13 || (+m[2] === 13 && +m[3] < 1))))) warnings.push(`Judge0 ${version} has known sandbox-escape vulnerabilities. Upgrade to 1.13.1 or newer.`)
      if (cfg && cfg.enable_network === true) warnings.push("Judge0 has ENABLE_NETWORK=true; submissions send enable_network=false, but set ENABLE_NETWORK=false in judge0.conf as well.")
      if (cfg && cfg.enable_submission_delete === false) warnings.push("ENABLE_SUBMISSION_DELETE is off: cancelled runs cannot be cleaned up.")
      const missing = REMOTE_LANGUAGES.filter((d) => !resolveLanguage(d, list)).map((d) => d.label)
      if (missing.length) warnings.push(`Not installed on this service: ${missing.join(", ")}.`)
      const waiting = workers?.reduce((n, w) => n + (w.size ?? 0), 0)
      const wcount = workers?.reduce((n, w) => n + (w.available ?? 0) + (w.working ?? 0) + (w.idle ?? 0), 0)
      const latencyMs = this.now() - t0
      return { status: missing.length === REMOTE_LANGUAGES.length ? "degraded" : "ok", enabled: true, configured: true, version, languages: list.length, latencyMs, queue: workers ? { waiting, workers: wcount } : undefined, warnings, checkedAt: new Date().toISOString() }
    } catch (e) {
      const f = e instanceof ExecFailure ? e : null
      return { status: "down", enabled: false, configured: true, warnings, message: f?.error.message ?? "The execution service health check failed.", checkedAt: new Date().toISOString() }
    }
  }
}
