import { NextRequest, NextResponse } from "next/server"
import { auth } from "@clerk/nextjs/server"
import { createLimiter } from "@/lib/growth/rate-limit"
import { billingErrorResponse, getBilling } from "@/lib/billing/server"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"
const limit = createLimiter(60, 60_000)

/** Order status for the result page. Own orders only. Safe to call repeatedly (e.g. refreshing the success page). */
export async function GET(_req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { userId } = await auth()
  if (!userId) return NextResponse.json({ error: { code: "unauthorized", message: "Sign in required." } }, { status: 401 })
  if (!limit.allow(userId)) return NextResponse.json({ error: { code: "rate_limited", message: "Too many requests." } }, { status: 429 })
  try {
    const { id } = await ctx.params
    return NextResponse.json(await getBilling().getOrderStatus(userId, id), { headers: { "cache-control": "no-store" } })
  } catch (e) {
    const r = billingErrorResponse(e)
    return NextResponse.json(r.body, { status: r.status })
  }
}
