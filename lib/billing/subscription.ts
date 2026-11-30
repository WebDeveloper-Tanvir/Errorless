import { BILLING_PLANS, DAY_MS, type PaidPlanId } from "./plans.ts"

export interface SubscriptionRow {
  id: string
  userId: string
  planId: PaidPlanId
  /** "active" until revoked; the effective state also depends on expiry (see effectiveStatus). */
  status: "active" | "refunded" | "cancelled"
  startDate: number
  expiryDate: number
  razorpaySubscriptionId: string | null
  lastPaymentId: string
  createdAt: number
  updatedAt: number
}
export type EffectiveStatus = "active" | "expired" | "refunded" | "cancelled" | "none"

export function effectiveStatus(s: SubscriptionRow | null, now: number): EffectiveStatus {
  if (!s) return "none"
  if (s.status !== "active") return s.status
  return s.expiryDate > now ? "active" : "expired"
}

/**
 * What a verified payment grants. Same plan (or first purchase): one more period, stacked after any time
 * left. A higher plan starts a new period now (remaining time on the lower plan is not carried over).
 * Deterministic from (current, plan, now): applying it twice from the same state gives the same result.
 */
export function computeGrant(current: SubscriptionRow | null, planId: PaidPlanId, now: number): { startDate: number; expiryDate: number } {
  const days = BILLING_PLANS[planId].periodDays * DAY_MS
  const live = current && effectiveStatus(current, now) === "active" ? current : null
  if (live && live.planId === planId) return { startDate: live.startDate, expiryDate: live.expiryDate + days }
  return { startDate: now, expiryDate: now + days }
}
