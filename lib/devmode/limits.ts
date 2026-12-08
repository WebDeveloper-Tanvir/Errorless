/**
 * Usage limits for every paid AI call (debug, analyze, optimize, generate). Without them one paid
 * account could make unlimited Gemini calls for one 30-day price.
 *  - per minute: in-memory, per server instance (a burst brake)
 *  - per day: shared and durable, counted in Supabase (supabase/migrations/0003_ai_usage.sql)
 * Daily caps are starting points: tune them from real Gemini costs with the env vars below.
 */
import type { DevPlan } from "../devmode-plan.ts"
import type { GrowthStore } from "../growth/store.ts"
import { createLimiter } from "../growth/rate-limit.ts"

export const DEFAULT_DAILY: Record<DevPlan, number> = { none: 10, basic: 40, premium: 120 }
export const PER_MINUTE = 10

export function dailyLimit(plan: DevPlan, env: Record<string, string | undefined> = process.env): number {
  const key = { none: "AI_DAILY_LIMIT_FREE", basic: "AI_DAILY_LIMIT_BASIC", premium: "AI_DAILY_LIMIT_PREMIUM" }[plan]
  const n = Number(env[key])
  return Number.isFinite(n) && n >= 1 ? Math.floor(n) : DEFAULT_DAILY[plan]
}

/** UTC day key; daily limits reset at 05:30 IST. */
export const dayKey = (now: number) => new Date(now).toISOString().slice(0, 10)

const minuteLimiter = createLimiter(PER_MINUTE, 60_000)
const fallbackDaily = new Map<string, ReturnType<typeof createLimiter>>()

export type LimitVerdict = { ok: true; used?: number; limit: number } | { ok: false; status: 429; message: string; limit: number }

export async function checkAiLimits(
  userId: string,
  plan: DevPlan,
  store: GrowthStore | null,
  opts: { now?: number; env?: Record<string, string | undefined>; minute?: { allow(k: string): boolean } } = {},
): Promise<LimitVerdict> {
  const now = opts.now ?? Date.now()
  const limit = dailyLimit(plan, opts.env)
  if (!(opts.minute ?? minuteLimiter).allow(userId)) {
    return { ok: false, status: 429, limit, message: "Too many requests. Wait a minute and try again." }
  }
  const tooMany = { ok: false as const, status: 429 as const, limit, message: `Daily AI limit reached (${limit} requests on your plan). It resets at 05:30 IST.` }
  if (store) {
    try {
      const r = await store.useAiQuota(userId, dayKey(now), limit)
      return r.ok ? { ok: true, used: r.used, limit } : tooMany
    } catch {
      // Database hiccup: fall through to the per-instance brake rather than blocking paying users.
    }
  }
  let l = fallbackDaily.get(plan)
  if (!l) fallbackDaily.set(plan, (l = createLimiter(limit, 24 * 60 * 60 * 1000)))
  return l.allow(userId) ? { ok: true, limit } : tooMany
}
