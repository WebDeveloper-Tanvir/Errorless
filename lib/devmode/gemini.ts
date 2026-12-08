/**
 * One-shot Gemini call for the Dev Mode tools (generate, analyze, optimize).
 * The key goes in the x-goog-api-key header, never in the URL, so it can't leak into logs.
 * Failures throw DevmodeAiError with a message that is safe to show to customers.
 */
import { DEFAULT_MODEL, DEFAULT_BASE } from "../debug/gemini.ts"

export class DevmodeAiError extends Error {
  status: number
  code: string
  constructor(code: string, message: string, status: number) {
    super(message)
    this.code = code
    this.status = status
  }
}

export interface GeminiTextOptions {
  apiKey: string
  prompt: string
  model?: string
  baseUrl?: string
  json?: boolean
  temperature?: number
  maxOutputTokens?: number
  signal?: AbortSignal
  fetchImpl?: typeof fetch
}

export async function geminiText(o: GeminiTextOptions): Promise<string> {
  const model = o.model || DEFAULT_MODEL
  const base = (o.baseUrl || DEFAULT_BASE).replace(/\/$/, "")
  const f = o.fetchImpl ?? fetch
  let res: Response
  try {
    res = await f(`${base}/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
      method: "POST",
      signal: o.signal ?? AbortSignal.timeout(55_000),
      headers: { "Content-Type": "application/json", "x-goog-api-key": o.apiKey },
      body: JSON.stringify({
        contents: [{ role: "user", parts: [{ text: o.prompt }] }],
        generationConfig: {
          temperature: o.temperature ?? 0.1,
          maxOutputTokens: o.maxOutputTokens ?? 4000,
          ...(o.json ? { responseMimeType: "application/json" } : {}),
        },
      }),
    })
  } catch (e) {
    if ((e as Error)?.name === "TimeoutError" || (e as Error)?.name === "AbortError") {
      throw new DevmodeAiError("timeout", "The AI took too long to answer. Please try again with less code.", 504)
    }
    throw new DevmodeAiError("network", "Could not reach the AI service. Please try again.", 502)
  }
  if (res.status === 429) throw new DevmodeAiError("rate_limited", "The AI service is busy right now. Wait a moment and try again.", 429)
  if (!res.ok) throw new DevmodeAiError("ai_unavailable", "The AI service is temporarily unavailable. Please try again.", 502)
  const data = (await res.json().catch(() => null)) as { candidates?: { content?: { parts?: { text?: string }[] } }[] } | null
  const text = data?.candidates?.[0]?.content?.parts?.map((p) => p.text ?? "").join("") ?? ""
  if (!text.trim()) throw new DevmodeAiError("empty", "The AI returned an empty answer. Please try again.", 502)
  return text
}

/** Parses a JSON object out of a model answer, tolerating markdown fences. Returns null if none. */
export function parseJsonObject(text: string): Record<string, unknown> | null {
  const clean = text.replace(/```(?:json)?\s*/g, "").replace(/```/g, "").trim()
  for (const candidate of [clean, clean.match(/\{[\s\S]*\}/)?.[0] ?? ""]) {
    if (!candidate) continue
    try {
      const v = JSON.parse(candidate)
      if (v && typeof v === "object" && !Array.isArray(v)) return v as Record<string, unknown>
    } catch { /* try the next candidate */ }
  }
  return null
}

/** Removes a single wrapping markdown code fence, if the model added one. */
export function stripCodeFence(text: string): string {
  const t = text.trim()
  const m = t.match(/^```[\w+-]*\n([\s\S]*?)\n?```$/)
  return (m ? m[1] : t).trim()
}
