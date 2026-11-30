import { test } from "node:test"
import assert from "node:assert/strict"
import { readRazorpayConfig } from "../lib/billing/config.ts"
import { BillingError } from "../lib/billing/errors.ts"
import { BILLING_PLANS, DAY_MS } from "../lib/billing/plans.ts"
import type { RzpPayment, RzpOrder } from "../lib/billing/razorpay.ts"
import { BillingService, type Entitlements } from "../lib/billing/service.ts"
import { signForTest, verifyCheckoutSignature, verifyWebhookSignature } from "../lib/billing/signature.ts"
import { MemoryBillingStore, SupabaseBillingStore } from "../lib/billing/store.ts"
import { computeGrant, effectiveStatus } from "../lib/billing/subscription.ts"

const P = (m: string) => `rzp_${m}_ABCDEF123456` // assembled at runtime so no key-shaped literal sits in the repo
const KEY_ID = P("test")
const SECRET = "test_key_secret_for_unit_tests" // synthetic
const WH = "test_webhook_secret_for_unit_tests" // synthetic

/** Fake Razorpay: orders and payments live here; tests flip payment states like the real gateway would. */
function fakeRazorpay() {
  const orders = new Map<string, RzpOrder>()
  const payments = new Map<string, RzpPayment>()
  let n = 0
  return {
    orders, payments, created: 0,
    async createOrder(o: { amount: number; currency: string; receipt: string; notes: Record<string, string> }) {
      this.created++
      const r: RzpOrder = { id: `order_T${++n}`, amount: o.amount, currency: o.currency, status: "created", receipt: o.receipt, notes: o.notes }
      orders.set(r.id, r); return r
    },
    async getOrder(id: string) { const o = orders.get(id); if (!o) throw new BillingError("not_found", "no", 404); return o },
    async getOrderPayments(id: string) { return [...payments.values()].filter((p) => p.order_id === id) },
    async getPayment(id: string) { const p = payments.get(id); if (!p) throw new BillingError("not_found", "no", 404); return { ...p } },
    pay(orderId: string, over: Partial<RzpPayment> = {}) {
      const o = orders.get(orderId)!
      const p: RzpPayment = { id: `pay_T${++n}`, order_id: orderId, amount: o.amount, currency: o.currency, status: "captured", method: "upi", amount_refunded: 0, created_at: 1_700_000_000, ...over }
      payments.set(p.id, p); return p
    },
  }
}
function fakeEntitlements() {
  const log: string[] = []
  const state = new Map<string, { planId: string; until: number } | null>()
  const e: Entitlements & { log: string[]; state: typeof state } = {
    log, state,
    async apply(u, g) { log.push(`apply:${u}:${g.planId}`); state.set(u, { planId: g.planId, until: g.until }) },
    async revoke(u) { log.push(`revoke:${u}`); state.set(u, null) },
  }
  return e
}
function setup(t0 = 1_800_000_000_000) {
  let now = t0
  const rzp = fakeRazorpay()
  const store = new MemoryBillingStore()
  const ent = fakeEntitlements()
  const svc = new BillingService({ store, rzp, keyId: KEY_ID, keySecret: SECRET, webhookSecret: WH, mode: "test", entitlements: ent, now: () => now, newId: (() => { let i = 0; return () => `x${++i}` })() })
  return { svc, rzp, store, ent, advance: (ms: number) => { now += ms }, now: () => now }
}
const sig = (orderId: string, paymentId: string) => signForTest(SECRET, `${orderId}|${paymentId}`)
const verify = (s: ReturnType<typeof setup>, user: string, orderId: string, paymentId: string, signature = sig(orderId, paymentId)) => s.svc.verifyCheckout(user, { orderId, paymentId, signature })
const rejectsCode = (p: Promise<unknown>, code: string) => assert.rejects(p, (e: BillingError) => e.code === code)
const webhook = (s: ReturnType<typeof setup>, ev: object, id: string, secret = WH) => { const raw = JSON.stringify(ev); return s.svc.handleWebhook(raw, signForTest(secret, raw), id) }
const capturedEvent = (p: RzpPayment) => ({ event: "payment.captured", payload: { payment: { entity: { id: p.id, order_id: p.order_id } } } })

// ── config & signatures ─────────────────────────────────────────────────────
test("config: validates keys, detects Test/Live mode, rejects mismatched public key, never needs webhook secret to create orders", () => {
  assert.equal(readRazorpayConfig({}).ok, false)
  assert.equal(readRazorpayConfig({ RAZORPAY_KEY_ID: KEY_ID }).ok, false)
  assert.equal(readRazorpayConfig({ RAZORPAY_KEY_ID: "bad", RAZORPAY_KEY_SECRET: "s" }).ok, false)
  const t = readRazorpayConfig({ RAZORPAY_KEY_ID: KEY_ID, RAZORPAY_KEY_SECRET: "s" })
  assert.ok(t.ok && t.mode === "test" && t.webhookSecret === null)
  const l = readRazorpayConfig({ RAZORPAY_KEY_ID: P("live"), RAZORPAY_KEY_SECRET: "s", NEXT_PUBLIC_RAZORPAY_KEY_ID: P("live"), RAZORPAY_WEBHOOK_SECRET: "w" })
  assert.ok(l.ok && l.mode === "live" && l.webhookSecret === "w")
  const mixed = readRazorpayConfig({ RAZORPAY_KEY_ID: P("live"), RAZORPAY_KEY_SECRET: "s", NEXT_PUBLIC_RAZORPAY_KEY_ID: KEY_ID })
  assert.ok(!mixed.ok && /does not match/.test(mixed.reason))
})

test("signature: checkout and webhook HMACs verify only exact, hex, untampered input", () => {
  const s = signForTest(SECRET, "order_1|pay_1")
  assert.equal(verifyCheckoutSignature("order_1", "pay_1", s, SECRET), true)
  assert.equal(verifyCheckoutSignature("order_2", "pay_1", s, SECRET), false)
  assert.equal(verifyCheckoutSignature("order_1", "pay_2", s, SECRET), false)
  assert.equal(verifyCheckoutSignature("order_1", "pay_1", s, "other"), false)
  assert.equal(verifyCheckoutSignature("order_1", "pay_1", "zz", SECRET), false)
  assert.equal(verifyCheckoutSignature("order_1", "pay_1", "", SECRET), false)
  const raw = '{"event":"payment.captured"}'
  assert.equal(verifyWebhookSignature(raw, signForTest(WH, raw), WH), true)
  assert.equal(verifyWebhookSignature(raw + " ", signForTest(WH, raw), WH), false, "raw body only")
  assert.equal(verifyWebhookSignature(raw, signForTest(WH, raw), SECRET), false, "separate secrets")
})

// ── 1. success ──────────────────────────────────────────────────────────────
test("1 successful payment: server prices the order, verifies, and grants 30 days of the right plan", async () => {
  const s = setup()
  const o = await s.svc.createOrder("u1", "premium")
  assert.equal(o.amount, BILLING_PLANS.premium.amountPaise)
  assert.equal(o.keyId, KEY_ID)
  assert.equal((o as Record<string, unknown>).keySecret, undefined)
  const p = s.rzp.pay(o.orderId)
  const r = await verify(s, "u1", o.orderId, p.id)
  assert.equal(r.state, "paid")
  const sub = await s.store.getSubscription("u1")
  assert.equal(sub!.planId, "premium")
  assert.equal(sub!.expiryDate - sub!.startDate, 30 * DAY_MS)
  assert.deepEqual(s.ent.state.get("u1"), { planId: "premium", until: sub!.expiryDate })
  assert.equal((await s.store.getOrder(o.orderId))!.status, "paid")
})

test("the browser cannot pick the amount, the user or an unknown plan", async () => {
  const s = setup()
  await rejectsCode(s.svc.createOrder("u1", "free"), "invalid_request")
  await rejectsCode(s.svc.createOrder("u1", { amount: 1 }), "invalid_request")
  const o = await s.svc.createOrder("u1", "basic")
  assert.equal(s.rzp.orders.get(o.orderId)!.amount, 20900)
  assert.equal(s.rzp.orders.get(o.orderId)!.notes!.user_id, "u1")
})

// ── 2/3. failed and cancelled ───────────────────────────────────────────────
test("2 failed payment: no access, order marked failed, a later successful retry on the same order still works", async () => {
  const s = setup()
  const o = await s.svc.createOrder("u1", "basic")
  const bad = s.rzp.pay(o.orderId, { status: "failed", error_description: "Card declined" })
  const r = await verify(s, "u1", o.orderId, bad.id)
  assert.equal(r.state, "failed")
  assert.equal(await s.store.getSubscription("u1"), null)
  assert.equal(s.ent.log.length, 0)
  assert.equal((await s.svc.getOrderStatus("u1", o.orderId, false)).status, "failed")
  const good = s.rzp.pay(o.orderId)
  assert.equal((await verify(s, "u1", o.orderId, good.id)).state, "paid")
  assert.ok(await s.store.getSubscription("u1"))
})

test("3 cancelled checkout: an order with no payment grants nothing and stays pending", async () => {
  const s = setup()
  const o = await s.svc.createOrder("u1", "basic")
  const st = await s.svc.getOrderStatus("u1", o.orderId)
  assert.equal(st.status, "created")
  assert.equal(await s.store.getSubscription("u1"), null)
  assert.equal(s.ent.log.length, 0)
})

test("authorized-but-not-captured payments never grant access", async () => {
  const s = setup()
  const o = await s.svc.createOrder("u1", "basic")
  const p = s.rzp.pay(o.orderId, { status: "authorized" })
  assert.equal((await verify(s, "u1", o.orderId, p.id)).state, "pending")
  assert.equal(await s.store.getSubscription("u1"), null)
  p.status = "captured"; s.rzp.payments.set(p.id, p)
  assert.equal((await s.svc.getOrderStatus("u1", o.orderId)).status, "paid", "reconciliation picks up the capture")
})

// ── 4. signatures ───────────────────────────────────────────────────────────
test("4 invalid signature: rejected, nothing recorded, nothing granted; a signature for another order is rejected too", async () => {
  const s = setup()
  const a = await s.svc.createOrder("u1", "basic")
  const b = await s.svc.createOrder("u2", "premium")
  const pa = s.rzp.pay(a.orderId)
  await rejectsCode(verify(s, "u1", a.orderId, pa.id, "deadbeef"), "invalid_signature")
  await rejectsCode(verify(s, "u1", a.orderId, pa.id, sig(b.orderId, pa.id)), "invalid_signature")
  await rejectsCode(s.svc.verifyCheckout("u1", { orderId: a.orderId, paymentId: pa.id }), "invalid_request")
  assert.equal(await s.store.getSubscription("u1"), null)
  assert.equal(s.ent.log.length, 0)
})

test("a valid payment id from a different order cannot be attached to my order", async () => {
  const s = setup()
  const mine = await s.svc.createOrder("u1", "basic")
  const other = await s.svc.createOrder("u2", "premium")
  const theirs = s.rzp.pay(other.orderId)
  await rejectsCode(verify(s, "u1", mine.orderId, theirs.id), "mismatch") // signature is valid for (mine, theirs) only if forged; order_id check stops it anyway
})

// ── 5/6. webhooks ───────────────────────────────────────────────────────────
test("5 duplicate webhook: same event id is acknowledged but processed once", async () => {
  const s = setup()
  const o = await s.svc.createOrder("u1", "basic")
  const p = s.rzp.pay(o.orderId)
  const first = await webhook(s, capturedEvent(p), "evt_1")
  assert.equal(first.status, 200)
  const exp = (await s.store.getSubscription("u1"))!.expiryDate
  const second = await webhook(s, capturedEvent(p), "evt_1")
  assert.deepEqual(second.body, { ok: true, duplicate: true })
  assert.equal((await s.store.getSubscription("u1"))!.expiryDate, exp)
  assert.equal(s.ent.log.filter((l) => l.startsWith("apply")).length, 1)
})

test("same payment delivered under a NEW event id still grants only once (idempotent processing)", async () => {
  const s = setup()
  const o = await s.svc.createOrder("u1", "basic")
  const p = s.rzp.pay(o.orderId)
  await webhook(s, capturedEvent(p), "evt_a")
  await webhook(s, { event: "order.paid", payload: { order: { entity: { id: o.orderId } }, payment: { entity: { id: p.id, order_id: o.orderId } } } }, "evt_b")
  const sub = (await s.store.getSubscription("u1"))!
  assert.equal(sub.expiryDate - sub.startDate, 30 * DAY_MS)
})

test("6 delayed webhook: verify already granted, the late webhook changes nothing; webhook-first then verify also grants once", async () => {
  const s = setup()
  const o = await s.svc.createOrder("u1", "basic")
  const p = s.rzp.pay(o.orderId)
  await verify(s, "u1", o.orderId, p.id)
  const before = await s.store.getSubscription("u1")
  s.advance(3 * 3600_000)
  await webhook(s, capturedEvent(p), "evt_late")
  assert.deepEqual(await s.store.getSubscription("u1"), before)

  const o2 = await s.svc.createOrder("u2", "basic")
  const p2 = s.rzp.pay(o2.orderId)
  await webhook(s, capturedEvent(p2), "evt_first")
  const b2 = await s.store.getSubscription("u2")
  await verify(s, "u2", o2.orderId, p2.id)
  assert.deepEqual(await s.store.getSubscription("u2"), b2)
})

test("webhook security: bad signature, wrong secret, parsed-and-reserialised body and missing secret are all refused", async () => {
  const s = setup()
  const o = await s.svc.createOrder("u1", "basic")
  const p = s.rzp.pay(o.orderId)
  const ev = capturedEvent(p)
  assert.equal((await s.svc.handleWebhook(JSON.stringify(ev), "00", "e1")).status, 400)
  assert.equal((await webhook(s, ev, "e2", "wrong")).status, 400)
  const pretty = JSON.stringify(ev, null, 2)
  assert.equal((await s.svc.handleWebhook(pretty, signForTest(WH, JSON.stringify(ev)), "e3")).status, 400)
  assert.equal((await s.svc.handleWebhook(JSON.stringify(ev), null, "e4")).status, 400)
  assert.equal(await s.store.getSubscription("u1"), null)
  const noSecret = new BillingService({ store: s.store, rzp: s.rzp, keyId: KEY_ID, keySecret: SECRET, webhookSecret: null, mode: "test", entitlements: s.ent })
  assert.equal((await noSecret.handleWebhook("{}", "x", "e5")).status, 503)
})

test("webhook: unknown orders and unrelated events are ignored; a processing failure returns 500 and the retry succeeds", async () => {
  const s = setup()
  assert.equal((await webhook(s, { event: "payment.captured", payload: { payment: { entity: { id: "pay_x", order_id: "order_not_ours" } } } }, "u1")).body.outcome, "ignored")
  assert.equal((await webhook(s, { event: "invoice.paid", payload: {} }, "u2")).body.outcome, "ignored")
  const o = await s.svc.createOrder("u1", "basic")
  const p = s.rzp.pay(o.orderId)
  const real = s.rzp.getPayment.bind(s.rzp)
  s.rzp.getPayment = async () => { throw new BillingError("provider_error", "boom", 502) }
  assert.equal((await webhook(s, capturedEvent(p), "evt_retry")).status, 500)
  assert.equal(s.store.events.get("evt_retry")!.processingStatus, "failed")
  s.rzp.getPayment = real
  assert.equal((await webhook(s, capturedEvent(p), "evt_retry")).status, 200)
  assert.equal(s.store.events.get("evt_retry")!.processingStatus, "processed")
  assert.ok(await s.store.getSubscription("u1"))
})

// ── 7. amount ───────────────────────────────────────────────────────────────
test("7 incorrect amount: money received for the wrong amount is flagged, not converted into access", async () => {
  const s = setup()
  const o = await s.svc.createOrder("u1", "premium")
  const p = s.rzp.pay(o.orderId, { amount: 100 })
  const r = await verify(s, "u1", o.orderId, p.id)
  assert.equal(r.state, "mismatch")
  assert.equal(await s.store.getSubscription("u1"), null)
  assert.equal((await s.store.getOrder(o.orderId))!.status, "mismatch")
  const o2 = await s.svc.createOrder("u1", "basic")
  const p2 = s.rzp.pay(o2.orderId, { currency: "USD" })
  assert.equal((await verify(s, "u1", o2.orderId, p2.id)).state, "mismatch")
})

// ── 8. stale orders ─────────────────────────────────────────────────────────
test("8 stale order: a new click after 30 minutes makes a new order; a genuinely captured late payment is still honoured", async () => {
  const s = setup()
  const o = await s.svc.createOrder("u1", "basic")
  s.advance(2 * 24 * 3600_000)
  const o2 = await s.svc.createOrder("u1", "basic")
  assert.notEqual(o2.orderId, o.orderId)
  const late = s.rzp.pay(o.orderId)
  assert.equal((await verify(s, "u1", o.orderId, late.id)).state, "paid", "paid money is never discarded")
})

// ── 9. authorization ────────────────────────────────────────────────────────
test("9 unauthorized: users cannot verify, view or learn about other users' orders or payments", async () => {
  const s = setup()
  const o = await s.svc.createOrder("alice", "basic")
  const p = s.rzp.pay(o.orderId)
  await rejectsCode(verify(s, "mallory", o.orderId, p.id), "not_found")
  await rejectsCode(s.svc.getOrderStatus("mallory", o.orderId), "not_found")
  await rejectsCode(s.svc.getOrderStatus("mallory", "order_does_not_exist"), "not_found")
  await verify(s, "alice", o.orderId, p.id)
  const m = await s.svc.getSummary("mallory")
  assert.deepEqual(m.payments, [])
  assert.equal(m.subscription, null)
  const a = await s.svc.getSummary("alice")
  assert.equal(a.payments.length, 1)
  assert.equal(await s.store.getSubscription("mallory"), null)
})

// ── 10. refunds ─────────────────────────────────────────────────────────────
test("10 refund: a full refund revokes the access it bought; a partial refund does not; refund.failed does not", async () => {
  const s = setup()
  const o = await s.svc.createOrder("u1", "premium")
  const p = s.rzp.pay(o.orderId)
  await verify(s, "u1", o.orderId, p.id)
  const refundEv = (status: string, amount: number) => ({ event: `refund.${status}`, payload: { refund: { entity: { id: "rfnd_1", payment_id: p.id, amount, status } } } })

  s.rzp.payments.set(p.id, { ...p, amount_refunded: 1000, status: "captured" })
  await webhook(s, refundEv("processed", 1000), "r_part")
  assert.equal(effectiveStatus(await s.store.getSubscription("u1"), s.now()), "active")
  assert.equal((await s.store.getPayment(p.id))!.status, "partially_refunded")

  await webhook(s, { event: "refund.failed", payload: { refund: { entity: { id: "rfnd_2", payment_id: p.id, amount: 41900, status: "failed" } } } }, "r_fail")
  assert.equal(effectiveStatus(await s.store.getSubscription("u1"), s.now()), "active")
  assert.equal(s.store.refunds.get("rfnd_2")!.status, "failed")

  s.rzp.payments.set(p.id, { ...p, amount_refunded: p.amount, status: "refunded" })
  await webhook(s, refundEv("processed", p.amount), "r_full")
  assert.equal(effectiveStatus(await s.store.getSubscription("u1"), s.now()), "refunded")
  assert.deepEqual(s.ent.state.get("u1"), null)
  assert.equal(s.ent.log.filter((l) => l === "revoke:u1").length, 1)
  await webhook(s, refundEv("processed", p.amount), "r_full_again")
  assert.equal(s.ent.log.filter((l) => l === "revoke:u1").length, 1, "revoked once")
  assert.equal(s.store.refunds.get("rfnd_1")!.status, "processed")
})

test("a payment that is already refunded when first seen never grants access", async () => {
  const s = setup()
  const o = await s.svc.createOrder("u1", "basic")
  const p = s.rzp.pay(o.orderId, { status: "refunded", amount_refunded: 20900 })
  assert.equal((await verify(s, "u1", o.orderId, p.id)).state, "refunded")
  assert.equal(await s.store.getSubscription("u1"), null)
  assert.equal(s.ent.log.length, 0)
})

test("refunding an older renewal takes back only that period", async () => {
  const s = setup()
  const o1 = await s.svc.createOrder("u1", "basic"); const p1 = s.rzp.pay(o1.orderId); await verify(s, "u1", o1.orderId, p1.id)
  s.advance(5 * DAY_MS)
  const o2 = await s.svc.createOrder("u1", "basic"); const p2 = s.rzp.pay(o2.orderId); await verify(s, "u1", o2.orderId, p2.id)
  const before = (await s.store.getSubscription("u1"))!
  assert.equal(before.expiryDate - before.startDate, 60 * DAY_MS)
  s.rzp.payments.set(p1.id, { ...p1, status: "refunded", amount_refunded: p1.amount })
  await webhook(s, { event: "refund.processed", payload: { refund: { entity: { id: "rf", payment_id: p1.id, amount: p1.amount, status: "processed" } } } }, "e")
  const after = (await s.store.getSubscription("u1"))!
  assert.equal(after.expiryDate, before.expiryDate - 30 * DAY_MS)
  assert.equal(effectiveStatus(after, s.now()), "active")
})

// ── 11/12/13. subscription lifecycle ────────────────────────────────────────
test("11/12 activation, renewal stacking, upgrade, expiry and no silent downgrade", async () => {
  const s = setup()
  const buy = async (plan: "basic" | "premium") => { const o = await s.svc.createOrder("u1", plan); const p = s.rzp.pay(o.orderId); await verify(s, "u1", o.orderId, p.id) }
  await buy("basic")
  const first = (await s.store.getSubscription("u1"))!
  s.advance(10 * DAY_MS)
  await buy("basic") // renewal stacks on remaining time
  assert.equal((await s.store.getSubscription("u1"))!.expiryDate, first.expiryDate + 30 * DAY_MS)
  await buy("premium") // upgrade: new period now
  const up = (await s.store.getSubscription("u1"))!
  assert.equal(up.planId, "premium"); assert.equal(up.startDate, s.now()); assert.equal(up.expiryDate, s.now() + 30 * DAY_MS)
  await rejectsCode(s.svc.createOrder("u1", "basic"), "plan_conflict")
  const summary = await s.svc.getSummary("u1")
  assert.deepEqual(summary.options.map((o) => `${o.planId}:${o.kind}`), ["premium:renew"])
  s.advance(31 * DAY_MS)
  assert.equal(effectiveStatus(await s.store.getSubscription("u1"), s.now()), "expired")
  const after = await s.svc.getSummary("u1")
  assert.equal(after.subscription!.status, "expired")
  assert.deepEqual(after.options.map((o) => o.planId).sort(), ["basic", "premium"])
  await s.svc.createOrder("u1", "basic") // allowed again once premium has ended
})

test("computeGrant is pure and deterministic", () => {
  const now = 1_000_000
  assert.deepEqual(computeGrant(null, "basic", now), { startDate: now, expiryDate: now + 30 * DAY_MS })
  const sub = { id: "s", userId: "u", planId: "basic" as const, status: "active" as const, startDate: now - DAY_MS, expiryDate: now + 5 * DAY_MS, razorpaySubscriptionId: null, lastPaymentId: "p", createdAt: 0, updatedAt: 0 }
  assert.deepEqual(computeGrant(sub, "basic", now), computeGrant(sub, "basic", now))
  assert.equal(computeGrant({ ...sub, expiryDate: now - 1 }, "basic", now).startDate, now, "expired subscriptions start fresh")
})

test("13 failed renewal: a declined renewal leaves the current period untouched", async () => {
  const s = setup()
  const o = await s.svc.createOrder("u1", "basic"); await verify(s, "u1", o.orderId, s.rzp.pay(o.orderId).id)
  const before = await s.store.getSubscription("u1")
  const o2 = await s.svc.createOrder("u1", "basic")
  assert.notEqual(o2.orderId, o.orderId, "a paid order is never reused")
  const bad = s.rzp.pay(o2.orderId, { status: "failed", error_description: "Insufficient funds" })
  assert.equal((await verify(s, "u1", o2.orderId, bad.id)).state, "failed")
  assert.deepEqual(await s.store.getSubscription("u1"), before)
})

// ── 14/15. repeats and refresh ──────────────────────────────────────────────
test("14 repeated payment requests: clicking again reuses the unpaid order instead of creating more", async () => {
  const s = setup()
  const a = await s.svc.createOrder("u1", "basic")
  const b = await s.svc.createOrder("u1", "basic")
  const c = await s.svc.createOrder("u1", "basic")
  assert.equal(a.orderId, b.orderId); assert.equal(b.orderId, c.orderId)
  assert.equal(s.rzp.created, 1)
  const d = await s.svc.createOrder("u1", "premium")
  assert.notEqual(d.orderId, a.orderId)
  const e = await s.svc.createOrder("u2", "basic")
  assert.notEqual(e.orderId, a.orderId, "orders are per user")
})

test("repeating the verify callback (double click, retry) never extends access twice", async () => {
  const s = setup()
  const o = await s.svc.createOrder("u1", "basic")
  const p = s.rzp.pay(o.orderId)
  await Promise.all([verify(s, "u1", o.orderId, p.id), verify(s, "u1", o.orderId, p.id), webhook(s, capturedEvent(p), "dup_concurrent")])
  await verify(s, "u1", o.orderId, p.id)
  const sub = (await s.store.getSubscription("u1"))!
  assert.equal(sub.expiryDate - sub.startDate, 30 * DAY_MS)
})

test("15 refreshing the success page: status is read from the server and is stable", async () => {
  const s = setup()
  const o = await s.svc.createOrder("u1", "premium")
  const p = s.rzp.pay(o.orderId)
  await verify(s, "u1", o.orderId, p.id)
  const exp = (await s.store.getSubscription("u1"))!.expiryDate
  for (let i = 0; i < 4; i++) {
    const st = await s.svc.getOrderStatus("u1", o.orderId)
    assert.equal(st.status, "paid"); assert.equal(st.paymentId, p.id)
  }
  assert.equal((await s.store.getSubscription("u1"))!.expiryDate, exp)
  assert.equal(s.ent.log.filter((l) => l.startsWith("apply")).length >= 1, true)
})

test("a failed entitlement write is retried on the next callback without double-granting", async () => {
  const s = setup()
  const o = await s.svc.createOrder("u1", "basic")
  const p = s.rzp.pay(o.orderId)
  let fail = true
  const apply = s.ent.apply.bind(s.ent)
  s.ent.apply = async (u, g) => { if (fail) throw new Error("clerk down"); return apply(u, g) }
  await assert.rejects(verify(s, "u1", o.orderId, p.id))
  const during = (await s.store.getSubscription("u1"))!
  fail = false
  await verify(s, "u1", o.orderId, p.id)
  const after = (await s.store.getSubscription("u1"))!
  assert.equal(after.expiryDate, during.expiryDate, "not extended again")
  assert.deepEqual(s.ent.state.get("u1"), { planId: "basic", until: after.expiryDate })
})

// ── Supabase store contract (atomic ops are what make this safe under concurrency) ──
test("supabase store: conditional updates and ignore-duplicates inserts are used for atomic transitions; service key never in URLs", async () => {
  const calls: { url: string; method: string; prefer: string | null; body: string }[] = []
  const f = (async (url: string, init: RequestInit) => {
    const h = new Headers(init.headers)
    calls.push({ url, method: String(init.method), prefer: h.get("prefer"), body: String(init.body ?? "") })
    assert.equal(h.get("apikey"), "service_key_synthetic")
    return new Response("[]", { status: 200 })
  }) as unknown as typeof fetch
  const st = new SupabaseBillingStore("https://db.test/", "service_key_synthetic", f)
  assert.equal(await st.tryMarkOrderPaid("order_1", "pay_1", 1), false)
  assert.match(calls[0].url, /payment_orders\?id=eq\.order_1&status=neq\.paid/)
  assert.equal(calls[0].method, "PATCH"); assert.equal(calls[0].prefer, "return=representation")
  assert.equal(await st.beginEvent("evt", "payment.captured", 1), "retry")
  assert.equal(calls[1].prefer, "resolution=ignore-duplicates,return=representation")
  assert.equal(await st.markPayment("pay_1", "granted", 1), false)
  assert.match(calls[3].url, /payments\?id=eq\.pay_1&granted_at=is\.null/)
  assert.ok(calls.every((c) => !c.url.includes("service_key_synthetic")))
  const sent = JSON.stringify(calls.map((c) => c.body))
  assert.ok(!sent.includes("granted_at") || calls[3].body.includes("granted_at"))
})

test("a fully inserted event on Supabase reports 'new'", async () => {
  const f = (async () => new Response('[{"event_id":"e"}]', { status: 201 })) as unknown as typeof fetch
  assert.equal(await new SupabaseBillingStore("https://db.test", "k", f).beginEvent("e", "t", 1), "new")
})
