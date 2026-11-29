import { NextResponse } from "next/server"
import { getHealth } from "@/lib/ide/exec/config"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

/** Public health of the execution service (cached ~15s). Exposes no URL, key, or code; 200 only when execution is really available. */
export async function GET() {
  const h = await getHealth()
  const { warnings, ...pub } = h
  return NextResponse.json({ ...pub, warnings: warnings.length }, { status: h.enabled ? 200 : 503, headers: { "cache-control": "no-store" } })
}
