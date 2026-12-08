import { NextResponse } from "next/server"
import { auth } from "@clerk/nextjs/server"
import { getDevmodePlan, type DevPlan } from "@/lib/devmode-plan"
import { getStore } from "@/lib/growth/store"
import { checkAiLimits } from "./limits"
import { DevmodeAiError } from "./gemini"

type Need = "basic" | "premium"

/**
 * Shared checks for the paid Dev Mode tools, in order: signed in → plan → AI configured → usage limits.
 * Usage is counted only after the cheaper checks pass, so a misconfigured server never uses up quota.
 */
export async function guardDevmode(need: Need): Promise<{ ok: true; userId: string; plan: DevPlan; apiKey: string } | { ok: false; res: NextResponse }> {
  const { userId } = await auth()
  if (!userId) return { ok: false, res: NextResponse.json({ error: "Unauthorized" }, { status: 401 }) }
  const plan = await getDevmodePlan(userId)
  if (plan === "none" || (need === "premium" && plan !== "premium")) {
    const msg = need === "premium" ? "This feature requires a Premium plan." : "A Dev Mode plan is required."
    return { ok: false, res: NextResponse.json({ error: msg, upgrade: true }, { status: need === "premium" && plan === "basic" ? 403 : 402 }) }
  }
  const apiKey = process.env.GEMINI_API_KEY
  if (!apiKey) {
    console.error("[devmode] GEMINI_API_KEY is not set")
    return { ok: false, res: NextResponse.json({ error: "AI is temporarily unavailable. Please try again later.", code: "ai_not_configured" }, { status: 503 }) }
  }
  const limit = await checkAiLimits(userId, plan, getStore())
  if (!limit.ok) return { ok: false, res: NextResponse.json({ error: limit.message, code: "limit" }, { status: limit.status }) }
  return { ok: true, userId, plan, apiKey }
}

/** Customer-safe error response for a failed AI call. Request content is never logged. */
export function aiErrorResponse(err: unknown, what: string): NextResponse {
  if (err instanceof DevmodeAiError) return NextResponse.json({ error: err.message, code: err.code }, { status: err.status })
  console.error(`[devmode] ${what} failed:`, (err as Error)?.name ?? "error")
  return NextResponse.json({ error: `${what} failed. Please try again.` }, { status: 500 })
}

export const aiModel = () => ({ model: process.env.GEMINI_MODEL || undefined, baseUrl: process.env.GEMINI_API_BASE || undefined })
