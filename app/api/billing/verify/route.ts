import { NextRequest, NextResponse } from "next/server"
import { auth } from "@clerk/nextjs/server"
import { createLimiter } from "@/lib/growth/rate-limit"
import { billingErrorResponse, getBilling } from "@/lib/billing/server"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"
const limit = createLimiter(30, 60_000)

/**
 * Checkout callback. Verifies the HMAC signature against OUR stored order, then re-reads the payment from
 * Razorpay. Access is granted by the server only when the live payment is captured for the stored amount.
 */
export async function POST(req: NextRequest) {
  const { userId } = await auth()
  if (!userId) return NextResponse.json({ error: { code: "unauthorized", message: "Sign in required." } }, { status: 401 })
  if (!limit.allow(userId)) return NextResponse.json({ error: { code: "rate_limited", message: "Too many requests." } }, { status: 429 })
  try {
    const b = (await req.json().catch(() => null)) as Record<string, unknown> | null
    const r = await getBilling().verifyCheckout(userId, { orderId: b?.razorpay_order_id, paymentId: b?.razorpay_payment_id, signature: b?.razorpay_signature })
    return NextResponse.json(r, { headers: { "cache-control": "no-store" } })
  } catch (e) {
    const r = billingErrorResponse(e)
    return NextResponse.json(r.body, { status: r.status })
  }
}
