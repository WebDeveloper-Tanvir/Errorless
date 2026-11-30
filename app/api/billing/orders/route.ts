import { NextRequest, NextResponse } from "next/server"
import { auth } from "@clerk/nextjs/server"
import { createLimiter } from "@/lib/growth/rate-limit"
import { billingErrorResponse, getBilling } from "@/lib/billing/server"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"
const limit = createLimiter(10, 60_000)

/** Creates a Razorpay order. Only the plan id comes from the browser; user, amount and currency are server-side. */
export async function POST(req: NextRequest) {
  const { userId } = await auth()
  if (!userId) return NextResponse.json({ error: { code: "unauthorized", message: "Sign in to upgrade." } }, { status: 401 })
  if (!limit.allow(userId)) return NextResponse.json({ error: { code: "rate_limited", message: "Too many attempts. Wait a minute and try again." } }, { status: 429 })
  try {
    const body = (await req.json().catch(() => null)) as { plan?: unknown } | null
    return NextResponse.json(await getBilling().createOrder(userId, body?.plan), { headers: { "cache-control": "no-store" } })
  } catch (e) {
    const r = billingErrorResponse(e)
    return NextResponse.json(r.body, { status: r.status })
  }
}
