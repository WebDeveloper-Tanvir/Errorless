import { NextResponse } from "next/server"
import { auth } from "@clerk/nextjs/server"
import { getBilling, billingErrorResponse } from "@/lib/billing/server"
import { getDevmodePlan } from "@/lib/devmode-plan"
import { getStore } from "@/lib/growth/store"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

/** The signed-in user's plan, subscription dates, payment history and upgrade options. Never another user's data. */
export async function GET() {
  const { userId } = await auth()
  if (!userId) return NextResponse.json({ error: { code: "unauthorized", message: "Sign in required." } }, { status: 401 })
  const plan = await getDevmodePlan(userId)
  const credits = plan === "none" ? ((await getStore()?.getCredits(userId).catch(() => 0)) ?? 0) : 0
  let billing: Awaited<ReturnType<ReturnType<typeof getBilling>["getSummary"]>> | null = null
  let unavailable: string | null = null
  try { billing = await getBilling().getSummary(userId) } catch (e) { unavailable = billingErrorResponse(e).body.error.message }
  return NextResponse.json({ plan, credits, payments: billing ? { enabled: true, ...billing } : { enabled: false, message: unavailable } }, { headers: { "cache-control": "no-store" } })
}
