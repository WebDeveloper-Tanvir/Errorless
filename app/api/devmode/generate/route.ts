import { NextRequest, NextResponse } from "next/server"
import { geminiText, stripCodeFence } from "@/lib/devmode/gemini"
import { aiErrorResponse, aiModel, guardDevmode } from "@/lib/devmode/guard"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"
export const maxDuration = 60

const MAX_PROMPT = 4000

/**
 * POST /api/devmode/generate — code generation (Basic and Premium) with Gemini, the same AI the other
 * Dev Mode tools use. It replaces the old proxy to a separate Python server (ERRORLESS_AI_URL), which
 * was not part of this repository. Body: { prompt, language }. Returns { code }.
 */
export async function POST(req: NextRequest) {
  const body = (await req.json().catch(() => null)) as { prompt?: unknown; language?: unknown } | null
  const prompt = typeof body?.prompt === "string" ? body.prompt.trim() : ""
  const language = typeof body?.language === "string" && body.language.trim() ? body.language.trim().slice(0, 40) : "python"
  if (!prompt) return NextResponse.json({ error: "Describe what the code should do." }, { status: 400 })
  if (prompt.length > MAX_PROMPT) return NextResponse.json({ error: `Keep the request under ${MAX_PROMPT} characters.` }, { status: 413 })

  const g = await guardDevmode("basic")
  if (!g.ok) return g.res

  try {
    const text = await geminiText({
      apiKey: g.apiKey,
      ...aiModel(),
      temperature: 0.2,
      maxOutputTokens: 6000,
      prompt: `You are a senior ${language} engineer. Write complete, working ${language} code for the request below.
Follow ${language} conventions, handle errors, and add short comments where they help.
Return ONLY the code: no markdown fences, no explanation before or after it.

REQUEST:
${prompt}`,
    })
    return NextResponse.json({ code: stripCodeFence(text) })
  } catch (e) {
    return aiErrorResponse(e, "Generation")
  }
}
