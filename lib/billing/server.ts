import { clerkEntitlements } from "./clerk-entitlements.ts"
import { readRazorpayConfig } from "./config.ts"
import { BillingError } from "./errors.ts"
import { RazorpayClient } from "./razorpay.ts"
import { BillingService } from "./service.ts"
import { getBillingStore } from "./store.ts"

const log = (event: string, fields: Record<string, string | number | boolean | null> = {}) => {
  // Ids and amounts only: never keys, signatures, card or customer details.
  const line = JSON.stringify({ t: new Date().toISOString(), svc: "billing", event, ...fields })
  if (/mismatch|invalid|failed|bad_signature/.test(event)) console.warn(line)
  else console.log(line)
}

/** Builds the service from the environment, or throws a BillingError explaining what is missing. */
export function getBilling(env: Record<string, string | undefined> = process.env): BillingService {
  const cfg = readRazorpayConfig(env)
  if (!cfg.ok) throw new BillingError("not_configured", cfg.reason, 503)
  const store = getBillingStore(env)
  if (!store) throw new BillingError("not_configured", "Payments need the database: set NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY and run supabase/migrations/0002_payments.sql.", 503)
  return new BillingService({ store, rzp: new RazorpayClient({ keyId: cfg.keyId, keySecret: cfg.keySecret }), keyId: cfg.keyId, keySecret: cfg.keySecret, webhookSecret: cfg.webhookSecret, mode: cfg.mode, entitlements: clerkEntitlements, log, newId: () => crypto.randomUUID().replace(/-/g, "").slice(0, 12) })
}

export const billingErrorResponse = (e: unknown): { body: { error: { code: string; message: string } }; status: number } => {
  if (e instanceof BillingError) return { body: { error: { code: e.code, message: e.message } }, status: e.status }
  console.error(JSON.stringify({ svc: "billing", event: "unexpected_error", message: e instanceof Error ? e.message.slice(0, 200) : "unknown" }))
  return { body: { error: { code: "provider_error", message: "Something went wrong. You were not charged unless a payment confirmation appears in your history." } }, status: 500 }
}
