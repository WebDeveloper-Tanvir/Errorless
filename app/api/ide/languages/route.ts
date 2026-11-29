import { NextResponse } from "next/server"
import { auth } from "@clerk/nextjs/server"
import { getExec, getHealth } from "@/lib/ide/exec/config"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

/** Language availability for the IDE: browser languages are always available; remote ones only if the live provider lists them. */
export async function GET() {
  const { userId } = await auth()
  if (!userId) return NextResponse.json({ error: { code: "sign_in", message: "Sign in to see available languages.", retryable: false } }, { status: 401 })
  const health = await getHealth()
  const ex = getExec()
  const languages = ex.service && health.enabled ? await ex.service.languageStatuses() : []
  const { warnings: _w, ...pub } = health
  return NextResponse.json({ execution: pub, languages }, { headers: { "cache-control": "no-store" } })
}
