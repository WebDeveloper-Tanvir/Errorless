export type RazorpayMode = "test" | "live"
export type RazorpayConfig =
  | { ok: true; keyId: string; keySecret: string; webhookSecret: string | null; mode: RazorpayMode }
  | { ok: false; reason: string }

/** Validates Razorpay configuration. Secrets stay server-side; only keyId is ever sent to the browser. */
export function readRazorpayConfig(env: Record<string, string | undefined>): RazorpayConfig {
  const keyId = (env.RAZORPAY_KEY_ID ?? "").trim()
  const keySecret = (env.RAZORPAY_KEY_SECRET ?? "").trim()
  if (!keyId || !keySecret) return { ok: false, reason: "Payments are not configured: RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET are required." }
  const m = /^rzp_(test|live)_[A-Za-z0-9]+$/.exec(keyId)
  if (!m) return { ok: false, reason: "RAZORPAY_KEY_ID is not a valid Razorpay key id (expected rzp_test_… or rzp_live_…)." }
  const pub = (env.NEXT_PUBLIC_RAZORPAY_KEY_ID ?? "").trim()
  if (pub && pub !== keyId) return { ok: false, reason: "NEXT_PUBLIC_RAZORPAY_KEY_ID does not match RAZORPAY_KEY_ID (mixed Test and Live keys?)." }
  return { ok: true, keyId, keySecret, webhookSecret: (env.RAZORPAY_WEBHOOK_SECRET ?? "").trim() || null, mode: m[1] as RazorpayMode }
}
