import { NextRequest, NextResponse } from "next/server"
import { auth } from "@clerk/nextjs/server"
import { createLimiter } from "@/lib/growth/rate-limit"
import { encodeSse } from "@/lib/debug/sse"
import { getExec } from "@/lib/ide/exec/config"
import { LIMITS } from "@/lib/ide/exec/limits"
import { logExec } from "@/lib/ide/exec/log"
import { ExecFailure, type ExecError } from "@/lib/ide/exec/types"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"
export const maxDuration = 60

const limit = createLimiter(20, 60_000)

const fail = (e: ExecError, status: number) => NextResponse.json({ error: e }, { status })

/**
 * Compiles and runs code on the managed execution service (Judge0). Code never runs in this process and the
 * provider URL and credentials come from the server environment only. Streams status and result as SSE.
 */
export async function POST(req: NextRequest) {
  const { userId } = await auth()
  if (!userId) return fail({ code: "sign_in", message: "Sign in to run compiled languages.", retryable: false }, 401)
  if (!limit.allow(userId)) return fail({ code: "rate_limited", message: "Too many runs. Wait a minute and try again.", retryable: true }, 429)

  const ex = getExec()
  if (!ex.service) {
    logExec("unconfigured")
    return fail({ code: "unconfigured", message: `Code execution is not enabled on this deployment: ${ex.reason}`, retryable: false }, 503)
  }

  const len = Number(req.headers.get("content-length") ?? 0)
  if (len > LIMITS.maxBodyBytes) return fail({ code: "invalid_request", message: "Request is too large.", retryable: false }, 413)
  const text = await req.text()
  if (text.length > LIMITS.maxBodyBytes) return fail({ code: "invalid_request", message: "Request is too large.", retryable: false }, 413)
  let body: unknown
  try { body = JSON.parse(text) } catch { return fail({ code: "invalid_request", message: "Request body must be JSON.", retryable: false }, 400) }

  let release: () => void
  try { release = ex.guard.acquire(userId) } catch (e) {
    const f = e as ExecFailure
    return fail(f.error, f.httpStatus)
  }

  const service = ex.service
  const enc = new TextEncoder()
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (event: string, data: unknown) => { try { controller.enqueue(enc.encode(encodeSse(event, data))) } catch { /* client gone */ } }
      try {
        const result = await service.run(body, { signal: req.signal, onEvent: (e) => send(e.type, e.type === "status" ? e : e.type === "result" ? e.result : e.error) })
        send("result", result)
      } catch (e) {
        const f = e instanceof ExecFailure ? e : new ExecFailure("provider_error", "Unexpected error while running your code.", true)
        if (!(e instanceof ExecFailure)) logExec("failure", { message: e instanceof Error ? e.message.slice(0, 200) : "unknown" })
        else if (f.error.code !== "invalid_request" && f.error.code !== "cancelled") logExec("failure", { code: f.error.code })
        send("error", f.error)
      } finally {
        release()
        try { controller.close() } catch { /* already closed */ }
      }
    },
  })
  return new Response(stream, { headers: { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-store, no-transform", "x-accel-buffering": "no" } })
}
