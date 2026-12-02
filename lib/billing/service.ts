import { BILLING_PLANS, DAY_MS, isPaidPlan, type PaidPlanId } from "./plans.ts"
import { BillingError } from "./errors.ts"
import type { RazorpayMode } from "./config.ts"
import type { RazorpayClient, RzpPayment } from "./razorpay.ts"
import { verifyCheckoutSignature, verifyWebhookSignature } from "./signature.ts"
import type { BillingStore, OrderRow, PaymentRow, PaymentStatus } from "./store.ts"
import { computeGrant, effectiveStatus, type EffectiveStatus, type SubscriptionRow } from "./subscription.ts"

/** Writes the entitlement that the rest of the app reads (Clerk metadata). Idempotent. */
export interface Entitlements {
  apply(userId: string, grant: { planId: PaidPlanId; startDate: number; until: number }): Promise<void>
  revoke(userId: string): Promise<void>
}
export interface BillingDeps {
  store: BillingStore
  rzp: Pick<RazorpayClient, "createOrder" | "getOrder" | "getOrderPayments" | "getPayment">
  keyId: string
  keySecret: string
  webhookSecret: string | null
  mode: RazorpayMode
  entitlements: Entitlements
  now?: () => number
  log?: (event: string, fields?: Record<string, string | number | boolean | null>) => void
  newId?: () => string
}

export type SettleState = "paid" | "pending" | "failed" | "mismatch" | "refunded"
export interface SettleResult { state: SettleState; orderStatus: OrderRow["status"] }

const REUSE_MS = 30 * 60_000
const PAYMENT_STATUS: Record<RzpPayment["status"], PaymentStatus> = { created: "created", authorized: "authorized", captured: "captured", failed: "failed", refunded: "refunded" }

export class BillingService {
  private d: BillingDeps
  private now: () => number
  private log: NonNullable<BillingDeps["log"]>
  constructor(d: BillingDeps) {
    this.d = d
    this.now = d.now ?? Date.now
    this.log = d.log ?? (() => {})
  }
  get mode() { return this.d.mode }

  // ── 1. order creation (server-trusted plan, amount and user) ──────────────
  async createOrder(userId: string, planInput: unknown) {
    if (!isPaidPlan(planInput)) throw new BillingError("invalid_request", 'Choose "basic" or "premium".', 400)
    const plan = BILLING_PLANS[planInput]
    const now = this.now()
    const sub = await this.d.store.getSubscription(userId)
    if (sub && effectiveStatus(sub, now) === "active" && BILLING_PLANS[sub.planId].rank > plan.rank) {
      throw new BillingError("plan_conflict", `You already have ${BILLING_PLANS[sub.planId].name} until ${new Date(sub.expiryDate).toDateString()}. Downgrades are not sold while a higher plan is active.`, 409)
    }
    // A repeated click reuses the still-unpaid order instead of creating a new one each time.
    const reuse = await this.d.store.findReusableOrder(userId, plan.id, now - REUSE_MS)
    let order = reuse
    if (!order) {
      const receipt = `err_${(this.d.newId ?? (() => Math.random().toString(36).slice(2, 10)))()}_${now.toString(36)}`.slice(0, 40)
      const rz = await this.d.rzp.createOrder({ amount: plan.amountPaise, currency: plan.currency, receipt, notes: { user_id: userId, plan_id: plan.id, platform: "errorless" } })
      if (rz.amount !== plan.amountPaise || rz.currency !== plan.currency) throw new BillingError("mismatch", "Razorpay returned an unexpected order amount.", 502)
      order = { id: rz.id, userId, planId: plan.id, amount: plan.amountPaise, currency: plan.currency, status: "created", paymentId: null, receipt, failureReason: null, createdAt: now, updatedAt: now, paidAt: null }
      try { await this.d.store.createOrder(order) } catch { throw new BillingError("store_unavailable", "Could not record the order. No payment was taken.", 503) }
      this.log("order_created", { orderId: order.id, plan: plan.id, mode: this.d.mode })
    }
    return { orderId: order.id, amount: order.amount, currency: order.currency, keyId: this.d.keyId, planId: plan.id, planName: plan.name, mode: this.d.mode }
  }

  // ── 2. checkout callback: signature first, then ground truth from Razorpay ──
  async verifyCheckout(userId: string, input: { orderId?: unknown; paymentId?: unknown; signature?: unknown }): Promise<SettleResult & { orderId: string }> {
    const { orderId, paymentId, signature } = input
    if (typeof orderId !== "string" || typeof paymentId !== "string" || typeof signature !== "string" || !orderId || !paymentId || !signature) throw new BillingError("invalid_request", "Missing payment fields.", 400)
    const order = await this.d.store.getOrder(orderId)
    // Same answer for "no such order" and "someone else's order": never confirm another user's order exists.
    if (!order || order.userId !== userId) throw new BillingError("not_found", "Order not found.", 404)
    if (!verifyCheckoutSignature(order.id, paymentId, signature, this.d.keySecret)) {
      this.log("signature_invalid", { orderId: order.id })
      throw new BillingError("invalid_signature", "The payment signature is invalid. No access was granted.", 400)
    }
    return { ...(await this.settlePayment(order, paymentId)), orderId: order.id }
  }

  /**
   * Single place where a payment can turn into access. Always re-reads the payment from Razorpay, so
   * a forged callback, an out-of-order webhook or a replay cannot grant anything the live status does not support.
   */
  async settlePayment(order: OrderRow, paymentId: string): Promise<SettleResult> {
    const live = await this.d.rzp.getPayment(paymentId)
    const now = this.now()
    if (live.order_id !== order.id) throw new BillingError("mismatch", "That payment belongs to a different order.", 400)
    const row: PaymentRow = {
      id: live.id, orderId: order.id, userId: order.userId, amount: live.amount, currency: live.currency, method: live.method ?? null,
      status: live.status === "captured" && (live.amount_refunded ?? 0) > 0 ? ((live.amount_refunded ?? 0) >= live.amount ? "refunded" : "partially_refunded") : PAYMENT_STATUS[live.status] ?? "created",
      amountRefunded: live.amount_refunded ?? 0, errorCode: live.error_code ?? null, errorDescription: live.error_description ?? null,
      grantedAt: null, revokedAt: null, createdAt: live.created_at ? live.created_at * 1000 : now, updatedAt: now, capturedAt: live.status === "captured" ? now : null,
    }
    await this.d.store.upsertPayment(row)

    if (live.status === "refunded" || (live.amount_refunded ?? 0) >= live.amount) {
      await this.applyRefund(paymentId)
      return { state: "refunded", orderStatus: (await this.d.store.getOrder(order.id))?.status ?? order.status }
    }
    if (live.status === "failed") {
      const cur = await this.d.store.getOrder(order.id)
      if (cur && cur.status !== "paid") await this.d.store.updateOrder(order.id, { status: "failed", failureReason: live.error_description ?? live.error_code ?? "Payment failed" }, now)
      return { state: "failed", orderStatus: cur?.status === "paid" ? "paid" : "failed" }
    }
    if (live.status !== "captured") return { state: "pending", orderStatus: order.status } // created / authorized: never grants

    if (live.amount !== order.amount || live.currency !== order.currency) {
      await this.d.store.updateOrder(order.id, { status: "mismatch", failureReason: `Paid ${live.amount} ${live.currency}, expected ${order.amount} ${order.currency}` }, now)
      this.log("amount_mismatch", { orderId: order.id, paymentId, paid: live.amount, expected: order.amount })
      return { state: "mismatch", orderStatus: "mismatch" }
    }
    const fresh = (await this.d.store.getOrder(order.id)) ?? order
    if (fresh.status === "paid" && fresh.paymentId && fresh.paymentId !== paymentId) {
      this.log("duplicate_payment", { orderId: order.id, paymentId, first: fresh.paymentId })
      return { state: "paid", orderStatus: "paid" } // second capture on one order: recorded, not granted again
    }
    await this.d.store.tryMarkOrderPaid(order.id, paymentId, now)
    await this.grantOnce(order, paymentId)
    return { state: "paid", orderStatus: "paid" }
  }

  private async grantOnce(order: OrderRow, paymentId: string) {
    const now = this.now()
    const pay = await this.d.store.getPayment(paymentId)
    if (pay?.grantedAt) {
      // Already recorded: just make sure the entitlement exists (self-heals a failed first write).
      const s = await this.d.store.getSubscription(order.userId)
      if (s && s.lastPaymentId === paymentId && s.status === "active") await this.d.entitlements.apply(order.userId, { planId: s.planId, startDate: s.startDate, until: s.expiryDate })
      return
    }
    const cur = await this.d.store.getSubscription(order.userId)
    let sub = cur
    if (!cur || cur.lastPaymentId !== paymentId) {
      const g = computeGrant(cur, order.planId, now)
      sub = { id: cur?.id ?? (this.d.newId ?? (() => `sub_${now.toString(36)}`))(), userId: order.userId, planId: order.planId, status: "active", startDate: g.startDate, expiryDate: g.expiryDate, razorpaySubscriptionId: cur?.razorpaySubscriptionId ?? null, lastPaymentId: paymentId, createdAt: cur?.createdAt ?? now, updatedAt: now }
      await this.d.store.saveSubscription(sub)
    }
    await this.d.entitlements.apply(order.userId, { planId: sub!.planId, startDate: sub!.startDate, until: sub!.expiryDate })
    await this.d.store.markPayment(paymentId, "granted", now)
    this.log("access_granted", { orderId: order.id, paymentId, plan: order.planId })
  }

  /** Refund bookkeeping from the live payment. A full refund ends the access that payment bought. */
  private async applyRefund(paymentId: string) {
    const pay = await this.d.store.getPayment(paymentId)
    if (!pay || !pay.grantedAt || pay.revokedAt) return
    const now = this.now()
    const sub = await this.d.store.getSubscription(pay.userId)
    if (!sub) return
    if (sub.lastPaymentId === paymentId) {
      await this.d.store.saveSubscription({ ...sub, status: "refunded", expiryDate: Math.min(sub.expiryDate, now), updatedAt: now })
      await this.d.entitlements.revoke(pay.userId)
      await this.d.store.markPayment(paymentId, "revoked", now)
    } else if (await this.d.store.markPayment(paymentId, "revoked", now)) {
      // A later purchase stacked on top: take back just the period this payment bought.
      const order = await this.d.store.getOrder(pay.orderId)
      const back = BILLING_PLANS[order?.planId ?? sub.planId].periodDays * DAY_MS
      const expiryDate = Math.max(now, sub.expiryDate - back)
      await this.d.store.saveSubscription({ ...sub, expiryDate, updatedAt: now })
      await this.d.entitlements.apply(pay.userId, { planId: sub.planId, startDate: sub.startDate, until: expiryDate })
    }
    this.log("access_revoked", { paymentId })
  }

  // ── 3. status for the UI; reconciles with Razorpay when the webhook is late ──
  async getOrderStatus(userId: string, orderId: string, reconcile = true) {
    let order = await this.d.store.getOrder(orderId)
    if (!order || order.userId !== userId) throw new BillingError("not_found", "Order not found.", 404)
    let state: SettleState | null = null
    if (reconcile && order.status !== "paid") {
      const list = await this.d.rzp.getOrderPayments(order.id).catch(() => [] as RzpPayment[])
      const best = list.find((p) => p.status === "captured") ?? list[list.length - 1]
      if (best) state = (await this.settlePayment(order, best.id)).state
      order = (await this.d.store.getOrder(orderId)) ?? order
    }
    const status = order.status === "paid" ? "paid" : state === "pending" ? "pending" : order.status === "failed" ? "failed" : order.status === "mismatch" ? "mismatch" : "created"
    return { orderId: order.id, status, planId: order.planId, amount: order.amount, currency: order.currency, paymentId: order.paymentId, reason: order.failureReason }
  }

  // ── 4. webhook ────────────────────────────────────────────────────────────
  async handleWebhook(rawBody: string, signature: string | null, eventId: string | null): Promise<{ status: number; body: Record<string, unknown> }> {
    if (!this.d.webhookSecret) return { status: 503, body: { error: "Webhook secret is not configured." } }
    if (!signature || !verifyWebhookSignature(rawBody, signature, this.d.webhookSecret)) {
      this.log("webhook_bad_signature")
      return { status: 400, body: { error: "Invalid signature." } }
    }
    let ev: { event?: string; created_at?: number; payload?: Record<string, { entity?: Record<string, unknown> }> }
    try { ev = JSON.parse(rawBody) } catch { return { status: 400, body: { error: "Invalid JSON." } } }
    const type = typeof ev.event === "string" ? ev.event : "unknown"
    // Razorpay sends X-Razorpay-Event-Id; fall back to a stable key from the content if a proxy dropped it.
    const id = eventId || `${type}:${String(ev.payload?.payment?.entity?.id ?? ev.payload?.refund?.entity?.id ?? ev.payload?.order?.entity?.id ?? "")}:${ev.created_at ?? ""}`
    const now = this.now()
    const begun = await this.d.store.beginEvent(id, type, now)
    if (begun === "duplicate") return { status: 200, body: { ok: true, duplicate: true } }
    try {
      const outcome = await this.processEvent(type, ev.payload ?? {})
      await this.d.store.finishEvent(id, outcome === "ignored" ? "ignored" : "processed", this.now())
      return { status: 200, body: { ok: true, outcome } }
    } catch (e) {
      const msg = e instanceof Error ? e.message : "error"
      await this.d.store.finishEvent(id, "failed", this.now(), msg).catch(() => {})
      this.log("webhook_failed", { type })
      return { status: 500, body: { error: "Processing failed; please retry." } } // Razorpay retries non-2xx
    }
  }

  private async processEvent(type: string, p: Record<string, { entity?: Record<string, unknown> }>): Promise<"processed" | "ignored"> {
    if (type === "payment.captured" || type === "payment.authorized" || type === "payment.failed" || type === "order.paid") {
      const pay = p.payment?.entity
      const paymentId = typeof pay?.id === "string" ? pay.id : null
      const orderId = typeof pay?.order_id === "string" ? pay.order_id : typeof p.order?.entity?.id === "string" ? (p.order.entity.id as string) : null
      if (!paymentId || !orderId) return "ignored"
      const order = await this.d.store.getOrder(orderId)
      if (!order) return "ignored" // not one of our orders (another product on the same account)
      await this.settlePayment(order, paymentId)
      return "processed"
    }
    if (type === "refund.processed" || type === "refund.failed" || type === "refund.created") {
      const r = p.refund?.entity
      const paymentId = typeof r?.payment_id === "string" ? r.payment_id : null
      const refundId = typeof r?.id === "string" ? r.id : null
      if (!paymentId || !refundId) return "ignored"
      const pay = await this.d.store.getPayment(paymentId)
      if (!pay) return "ignored"
      const now = this.now()
      const st = r?.status === "processed" || r?.status === "failed" ? r.status : "created"
      await this.d.store.upsertRefund({ id: refundId, paymentId, amount: Number(r?.amount ?? 0), status: st, createdAt: now, updatedAt: now })
      if (st !== "failed") { const order = await this.d.store.getOrder(pay.orderId); if (order) await this.settlePayment(order, paymentId) }
      return "processed"
    }
    return "ignored"
  }

  // ── 5. dashboard ──────────────────────────────────────────────────────────
  async getSummary(userId: string) {
    const now = this.now()
    const [sub, payments] = await Promise.all([this.d.store.getSubscription(userId), this.d.store.listPayments(userId, 25)])
    const status: EffectiveStatus = effectiveStatus(sub, now)
    if (sub && status === "active") await this.d.entitlements.apply(userId, { planId: sub.planId, startDate: sub.startDate, until: sub.expiryDate }).catch(() => {})
    const current = sub?.planId ?? null
    const rank = status === "active" && current ? BILLING_PLANS[current].rank : 0
    return {
      mode: this.d.mode,
      subscription: sub ? { planId: sub.planId, planName: BILLING_PLANS[sub.planId].name, status, startDate: sub.startDate, expiryDate: sub.expiryDate, autoRenews: false, daysLeft: status === "active" ? Math.max(0, Math.ceil((sub.expiryDate - now) / DAY_MS)) : 0 } : null,
      options: (Object.values(BILLING_PLANS)).filter((p) => p.rank >= rank).map((p) => ({ planId: p.id, name: p.name, amount: p.amountPaise, currency: p.currency, periodDays: p.periodDays, kind: rank === 0 ? "buy" : p.rank === rank ? "renew" : "upgrade" })),
      payments: payments.map((x) => ({ paymentId: x.id, orderId: x.orderId, amount: x.amount, currency: x.currency, status: x.status, method: x.method, amountRefunded: x.amountRefunded, createdAt: x.createdAt })),
    }
  }
}
