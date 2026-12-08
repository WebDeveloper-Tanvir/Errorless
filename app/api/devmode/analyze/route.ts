import { NextRequest, NextResponse } from "next/server"
import { geminiText, parseJsonObject } from "@/lib/devmode/gemini"
import { aiErrorResponse, aiModel, guardDevmode } from "@/lib/devmode/guard"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"
export const maxDuration = 60

const KEYS = ["summary", "complexity", "issues", "security", "performance", "suggestions"] as const
const MAX_CODE = 8000

/** POST /api/devmode/analyze — AI code review (Basic and Premium). Body: { code, language }. */
export async function POST(req: NextRequest) {
  const body = (await req.json().catch(() => null)) as { code?: unknown; language?: unknown } | null
  const code = typeof body?.code === "string" ? body.code : ""
  const language = typeof body?.language === "string" ? body.language.slice(0, 40) : ""
  if (!code.trim() || !language) return NextResponse.json({ error: "code and language are required" }, { status: 400 })

  const g = await guardDevmode("basic")
  if (!g.ok) return g.res

  try {
    const text = await geminiText({
      apiKey: g.apiKey,
      ...aiModel(),
      json: true,
      maxOutputTokens: 3000,
      prompt: `Analyze this ${language} code thoroughly as a senior developer.
${code.length > MAX_CODE ? `Only the first ${MAX_CODE} characters are included.\n` : ""}
CODE:
\`\`\`${language}
${code.slice(0, MAX_CODE)}
\`\`\`

Return ONLY a JSON object with these exact keys (no markdown, no extra text):
{
  "summary": "2-3 sentences: what this code does and its overall quality",
  "complexity": "Time complexity, space complexity, cyclomatic complexity. Be specific with Big-O where possible.",
  "issues": "List any bugs, logic errors, or code smells found. Use newlines to separate items. Say 'No issues found' if clean.",
  "security": "Security vulnerabilities, injection risks, unsafe operations. Say 'No security issues found' if clean.",
  "performance": "Performance bottlenecks, inefficient algorithms, memory issues. Specific line references if possible.",
  "suggestions": "Top 3-5 actionable improvements the developer should make, numbered."
}`,
    })
    const parsed = parseJsonObject(text)
    if (!parsed) return NextResponse.json({ error: "The AI returned an answer we could not read. Please try again." }, { status: 502 })
    const out: Record<string, string> = {}
    for (const k of KEYS) out[k] = typeof parsed[k] === "string" ? (parsed[k] as string) : ""
    return NextResponse.json(out)
  } catch (e) {
    return aiErrorResponse(e, "Analysis")
  }
}
