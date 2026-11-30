import { NextRequest, NextResponse } from "next/server"
import { getBilling } from "@/lib/billing/server"
import { BillingError } from "@/lib/billing/errors"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

/**
 * Razorpay webhook. Public by design; trust comes from the HMAC of the RAW body with the webhook secret.
 * Duplicate deliveries are acknowledged without reprocessing; processing errors return 500 so Razorpay retries.
 */
export async function POST(req: NextRequest) {
  const raw = await req.text()
  if (raw.length > 1_000_000) return NextResponse.json({ error: "Payload too large." }, { status: 413 })
  try {
    const r = await getBilling().handleWebhook(raw, req.headers.get("x-razorpay-signature"), req.headers.get("x-razorpay-event-id"))
    return NextResponse.json(r.body, { status: r.status })
  } catch (e) {
    if (e instanceof BillingError) return NextResponse.json({ error: e.message }, { status: e.status })
    return NextResponse.json({ error: "Webhook failed." }, { status: 500 })
  }
}
