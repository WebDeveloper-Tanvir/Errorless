import { Judge0Client } from "./judge0-client.ts"
import { createGuard } from "./guard.ts"
import { ExecService } from "./service.ts"
import type { HealthReport } from "./types.ts"

export interface ExecEnv { [k: string]: string | undefined }
export type ExecConfig =
  | { ok: true; baseUrl: string; flavor: "self-hosted" | "rapidapi"; authHeader: string; authToken: string }
  | { ok: false; reason: string }

/** Reads the deployment's configuration. The URL is never user-supplied. */
export function readExecConfig(env: ExecEnv): ExecConfig {
  const raw = (env.EXEC_SERVICE_URL ?? "").trim()
  if (!raw) return { ok: false, reason: "EXEC_SERVICE_URL is not set on this deployment." }
  let u: URL
  try { u = new URL(raw) } catch { return { ok: false, reason: "EXEC_SERVICE_URL is not a valid URL." } }
  if (u.protocol !== "https:" && u.protocol !== "http:") return { ok: false, reason: "EXEC_SERVICE_URL must be an http(s) URL." }
  if (u.protocol === "http:" && env.NODE_ENV === "production" && env.EXEC_ALLOW_INSECURE !== "true") {
    return { ok: false, reason: "EXEC_SERVICE_URL must use https in production (set EXEC_ALLOW_INSECURE=true only for a private network)." }
  }
  const flavor = env.EXEC_SERVICE_FLAVOR === "rapidapi" ? "rapidapi" : "self-hosted"
  return { ok: true, baseUrl: `${u.origin}${u.pathname.replace(/\/+$/, "")}`, flavor, authHeader: env.EXEC_SERVICE_AUTH_HEADER || "X-Auth-Token", authToken: env.EXEC_SERVICE_KEY ?? "" }
}

const posInt = (v: string | undefined, d: number) => { const n = parseInt(v ?? "", 10); return Number.isFinite(n) && n > 0 ? n : d }

export const UNCONFIGURED = (reason: string): HealthReport => ({ status: "unconfigured", enabled: false, configured: false, warnings: [], message: reason, checkedAt: new Date().toISOString() })

let singleton: { service: ExecService | null; reason: string; guard: ReturnType<typeof createGuard>; key: string } | null = null

/** Per-process singletons built from process.env (re-built if the config changes). */
export function getExec(env: ExecEnv = process.env) {
  const key = [env.EXEC_SERVICE_URL, env.EXEC_SERVICE_KEY, env.EXEC_SERVICE_FLAVOR, env.EXEC_SERVICE_AUTH_HEADER, env.EXEC_MAX_CONCURRENT, env.EXEC_MAX_PER_USER].join("|")
  if (singleton && singleton.key === key) return singleton
  const cfg = readExecConfig(env)
  singleton = {
    key,
    service: cfg.ok ? new ExecService({ client: new Judge0Client({ baseUrl: cfg.baseUrl, flavor: cfg.flavor, authHeader: cfg.authHeader, authToken: cfg.authToken }) }) : null,
    reason: cfg.ok ? "" : cfg.reason,
    guard: createGuard(posInt(env.EXEC_MAX_CONCURRENT, 8), posInt(env.EXEC_MAX_PER_USER, 2)),
  }
  return singleton
}

let healthCache: { at: number; key: string; report: HealthReport } | null = null
/** Health check with a short cache so the public endpoint cannot be used to hammer the provider. */
export async function getHealth(env: ExecEnv = process.env, ttlMs = 15_000): Promise<HealthReport> {
  const ex = getExec(env)
  if (!ex.service) return UNCONFIGURED(ex.reason)
  if (healthCache && healthCache.key === ex.key && Date.now() - healthCache.at < ttlMs) return healthCache.report
  const report = await ex.service.health()
  healthCache = { at: Date.now(), key: ex.key, report }
  return report
}
