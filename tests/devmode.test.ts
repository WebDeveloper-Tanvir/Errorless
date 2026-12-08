import { test } from "node:test"
import assert from "node:assert/strict"
import { checkAiLimits, dailyLimit, dayKey, DEFAULT_DAILY } from "../lib/devmode/limits.ts"
import { geminiText, parseJsonObject, stripCodeFence, DevmodeAiError } from "../lib/devmode/gemini.ts"
import { MemoryStore } from "../lib/growth/store.ts"
import { createLimiter } from "../lib/growth/rate-limit.ts"
import { PLANS } from "../components/pricing/plans.ts"

const open = { allow: () => true }

test("limits: defaults per plan, env overrides, bad values ignored", () => {
  assert.equal(dailyLimit("basic", {}), DEFAULT_DAILY.basic)
  assert.equal(dailyLimit("premium", { AI_DAILY_LIMIT_PREMIUM: "300" }), 300)
  assert.equal(dailyLimit("basic", { AI_DAILY_LIMIT_BASIC: "abc" }), DEFAULT_DAILY.basic)
  assert.equal(dailyLimit("none", { AI_DAILY_LIMIT_FREE: "0" }), DEFAULT_DAILY.none)
})

test("limits: daily cap is enforced per user and per day by the store", async () => {
  const store = new MemoryStore()
  const env = { AI_DAILY_LIMIT_BASIC: "2" }
  const now = Date.parse("2026-12-08T10:00:00Z")
  assert.equal((await checkAiLimits("u1", "basic", store, { now, env, minute: open })).ok, true)
  assert.equal((await checkAiLimits("u1", "basic", store, { now, env, minute: open })).ok, true)
  const third = await checkAiLimits("u1", "basic", store, { now, env, minute: open })
  assert.equal(third.ok, false)
  assert.equal((await checkAiLimits("u2", "basic", store, { now, env, minute: open })).ok, true)
  assert.equal((await checkAiLimits("u1", "basic", store, { now: now + 86_400_000, env, minute: open })).ok, true)
  assert.equal(dayKey(now), "2026-12-08")
})

test("limits: per-minute brake applies before the daily count", async () => {
  const store = new MemoryStore()
  const minute = createLimiter(1, 60_000)
  assert.equal((await checkAiLimits("m", "premium", store, { minute })).ok, true)
  const r = await checkAiLimits("m", "premium", store, { minute })
  assert.equal(r.ok, false)
  assert.equal(store.usage.get(`m|${dayKey(Date.now())}`), 1) // the refused request did not use quota
})

test("limits: a failing store falls back to the in-memory brake instead of blocking", async () => {
  const broken = new MemoryStore()
  broken.useAiQuota = async () => { throw new Error("db down") }
  assert.equal((await checkAiLimits("f", "basic", broken, { minute: open })).ok, true)
})

test("gemini: key goes in a header, never the URL; text is joined", async () => {
  let seen: { url: string; key: string | null } | null = null
  const fetchImpl = (async (url: string, init: RequestInit) => {
    seen = { url, key: new Headers(init.headers).get("x-goog-api-key") }
    return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: "a" }, { text: "b" }] } }] }), { status: 200 })
  }) as unknown as typeof fetch
  assert.equal(await geminiText({ apiKey: "SECRET", prompt: "p", fetchImpl }), "ab")
  const s = seen as unknown as { url: string; key: string }
  assert.equal(s.key, "SECRET")
  assert.ok(!s.url.includes("SECRET"))
})

test("gemini: errors become customer-safe messages", async () => {
  const mk = (status: number) => (async () => new Response("{}", { status })) as unknown as typeof fetch
  await assert.rejects(geminiText({ apiKey: "k", prompt: "p", fetchImpl: mk(429) }), (e: unknown) => e instanceof DevmodeAiError && e.status === 429)
  await assert.rejects(geminiText({ apiKey: "k", prompt: "p", fetchImpl: mk(500) }), (e: unknown) => e instanceof DevmodeAiError && !/GEMINI|env/i.test(e.message))
  const empty = (async () => new Response(JSON.stringify({ candidates: [] }), { status: 200 })) as unknown as typeof fetch
  await assert.rejects(geminiText({ apiKey: "k", prompt: "p", fetchImpl: empty }), DevmodeAiError)
})

test("gemini: JSON and code-fence helpers", () => {
  assert.deepEqual(parseJsonObject('```json\n{"a":"1"}\n```'), { a: "1" })
  assert.deepEqual(parseJsonObject('Sure! {"b":2} done'), { b: 2 })
  assert.equal(parseJsonObject("no json"), null)
  assert.equal(stripCodeFence("```python\nprint(1)\n```"), "print(1)")
  assert.equal(stripCodeFence("print(1)"), "print(1)")
})

test("pricing: plan lists claim only features that exist", () => {
  const text = PLANS.flatMap((p) => [p.description, ...p.features.filter((f) => f.included).map((f) => f.text)]).join(" ").toLowerCase()
  assert.ok(!text.includes("permanent memory"))
  assert.ok(!text.includes("priority"))
  assert.ok(PLANS.filter((p) => p.id !== "free").every((p) => p.price.startsWith("₹")))
})

import { LEGAL_LINKS, PRIVACY_POLICY, REFUND_POLICY, TERMS } from "../lib/legal/content.ts"
import { BILLING_PLANS, formatINR } from "../lib/billing/plans.ts"
import { readFileSync } from "node:fs"

test("legal: pages state the real prices and limits, and are public", () => {
  const refund = JSON.stringify(REFUND_POLICY)
  assert.ok(refund.includes(formatINR(BILLING_PLANS.basic.amountPaise)) && refund.includes(formatINR(BILLING_PLANS.premium.amountPaise)))
  assert.ok(refund.includes(`${DEFAULT_DAILY.basic} a day on Basic`))
  assert.ok(JSON.stringify(TERMS).includes("18 or over") && JSON.stringify(PRIVACY_POLICY).includes("18 or over"))
  const mw = readFileSync(new URL("../middleware.ts", import.meta.url), "utf8")
  for (const l of LEGAL_LINKS) assert.ok(mw.includes(`"${l.href}"`), `${l.href} must be a public route`)
})
