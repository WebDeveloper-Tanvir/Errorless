/**
 * Trusted, server-side pricing. The browser only ever names a plan id; the amount, currency and period
 * come from here. Amounts are the prices Errorless already sells (Basic INR 209, Premium INR 419), in paise.
 * Each purchase buys one 30-day period (Razorpay Orders; no automatic recurring debit).
 */
export type PaidPlanId = "basic" | "premium"
export interface BillingPlan { id: PaidPlanId; name: string; amountPaise: number; currency: "INR"; periodDays: number; rank: number }

export const BILLING_PLANS: Record<PaidPlanId, BillingPlan> = {
  basic: { id: "basic", name: "Basic", amountPaise: 20900, currency: "INR", periodDays: 30, rank: 1 },
  premium: { id: "premium", name: "Premium", amountPaise: 41900, currency: "INR", periodDays: 30, rank: 2 },
}
export const isPaidPlan = (v: unknown): v is PaidPlanId => v === "basic" || v === "premium"
export const DAY_MS = 86_400_000
export const formatINR = (paise: number) => `₹${(paise / 100).toLocaleString("en-IN", { minimumFractionDigits: paise % 100 ? 2 : 0 })}`
