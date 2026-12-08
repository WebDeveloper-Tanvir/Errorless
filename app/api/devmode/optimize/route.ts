import { NextRequest, NextResponse } from "next/server"
import { geminiText, stripCodeFence } from "@/lib/devmode/gemini"
import { aiErrorResponse, aiModel, guardDevmode } from "@/lib/devmode/guard"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"
export const maxDuration = 60

const MAX_CODE = 8000
const s = (v: unknown, max = 2000) => (typeof v === "string" ? v.slice(0, max) : "")

/** POST /api/devmode/optimize — AI refactor (Premium). Body: { code, language, analysis? }. Returns { optimized }. */
export async function POST(req: NextRequest) {
  const body = (await req.json().catch(() => null)) as { code?: unknown; language?: unknown; analysis?: Record<string, unknown> } | null
  const code = s(body?.code, 1_000_000)
  const language = s(body?.language, 40)
  if (!code.trim() || !language) return NextResponse.json({ error: "code and language are required" }, { status: 400 })
  if (code.length > MAX_CODE) return NextResponse.json({ error: `Optimize works on files up to ${MAX_CODE} characters. Trim the file to the part you want improved.` }, { status: 413 })

  const g = await guardDevmode("premium")
  if (!g.ok) return g.res

  const a = body?.analysis
  const analysisContext = a
    ? `\nPREVIOUS ANALYSIS FINDINGS:\n- Issues: ${s(a.issues) || "none"}\n- Performance: ${s(a.performance) || "none"}\n- Suggestions: ${s(a.suggestions) || "none"}`
    : ""

  try {
    const text = await geminiText({
      apiKey: g.apiKey,
      ...aiModel(),
      temperature: 0.15,
      maxOutputTokens: 6000,
      prompt: `You are a world-class ${language} engineer. Optimize and refactor this code to be production-ready.
${analysisContext}

ORIGINAL CODE:
\`\`\`${language}
${code}
\`\`\`

Produce an optimized version that:
1. Fixes all bugs and issues identified
2. Improves time and space complexity where possible
3. Follows ${language} best practices and idioms
4. Adds proper error handling
5. Improves readability with clear naming and comments
6. Adds type hints/annotations where applicable
7. Removes dead code and redundancy
8. Keeps the same behaviour unless it is a bug

Return ONLY the optimized code — no markdown fences, no before/after comparison, no explanation.
Start directly with the code.`,
    })
    return NextResponse.json({ optimized: stripCodeFence(text) })
  } catch (e) {
    return aiErrorResponse(e, "Optimization")
  }
}
