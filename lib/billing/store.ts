import type { PaidPlanId } from "./plans.ts"
import type { SubscriptionRow } from "./subscription.ts"

export type OrderStatus = "created" | "paid" | "failed" | "mismatch"
export interface OrderRow {
  id: string // Razorpay order id
  userId: string
  planId: PaidPlanId
  amount: number
  currency: string
  status: OrderStatus
  paymentId: string | null
  receipt: string
  failureReason: string | null
  createdAt: number
  updatedAt: number
  paidAt: number | null
}
export type PaymentStatus = "created" | "authorized" | "captured" | "failed" | "refunded" | "partially_refunded"
export interface PaymentRow {
  id: string // Razorpay payment id
  orderId: string
  userId: string
  amount: number
  currency: string
  method: string | null
  status: PaymentStatus
  amountRefunded: number
  errorCode: string | null
  errorDescription: string | null
  grantedAt: number | null
  revokedAt: number | null
  createdAt: number
  updatedAt: number
  capturedAt: number | null
}
export interface RefundRow { id: string; paymentId: string; amount: number; status: "created" | "processed" | "failed"; createdAt: number; updatedAt: number }
export type EventStatus = "received" | "processed" | "failed" | "ignored"
export interface EventRow { eventId: string; eventType: string; processingStatus: EventStatus; receivedAt: number; processedAt: number | null; error: string | null }

export interface BillingStore {
  createOrder(o: OrderRow): Promise<void>
  getOrder(id: string): Promise<OrderRow | null>
  findReusableOrder(userId: string, planId: PaidPlanId, since: number): Promise<OrderRow | null>
  updateOrder(id: string, patch: Partial<Pick<OrderRow, "status" | "paymentId" | "failureReason" | "paidAt">>, now: number): Promise<void>
  /** Atomic: moves the order to "paid" unless it already is. True only for the caller that made the change. */
  tryMarkOrderPaid(id: string, paymentId: string, now: number): Promise<boolean>

  upsertPayment(p: PaymentRow): Promise<void>
  getPayment(id: string): Promise<PaymentRow | null>
  listPayments(userId: string, limit: number): Promise<PaymentRow[]>
  /** Atomic first-writer-wins flag. */
  markPayment(id: string, flag: "granted" | "revoked", now: number): Promise<boolean>

  getSubscription(userId: string): Promise<SubscriptionRow | null>
  saveSubscription(s: SubscriptionRow): Promise<void>

  upsertRefund(r: RefundRow): Promise<void>
  /** "new": first time; "retry": seen before but not processed; "duplicate": already processed. */
  beginEvent(eventId: string, type: string, now: number): Promise<"new" | "retry" | "duplicate">
  finishEvent(eventId: string, status: EventStatus, now: number, error?: string): Promise<void>
}

// ── memory (tests and local dev only; getBillingStore never returns it in production) ──
export class MemoryBillingStore implements BillingStore {
  orders = new Map<string, OrderRow>()
  payments = new Map<string, PaymentRow>()
  subs = new Map<string, SubscriptionRow>()
  refunds = new Map<string, RefundRow>()
  events = new Map<string, EventRow>()
  async createOrder(o: OrderRow) { this.orders.set(o.id, { ...o }) }
  async getOrder(id: string) { const o = this.orders.get(id); return o ? { ...o } : null }
  async findReusableOrder(userId: string, planId: PaidPlanId, since: number) {
    const o = [...this.orders.values()].filter((x) => x.userId === userId && x.planId === planId && x.status === "created" && !x.paymentId && x.createdAt >= since).sort((a, b) => b.createdAt - a.createdAt)[0]
    return o ? { ...o } : null
  }
  async updateOrder(id: string, patch: Partial<OrderRow>, now: number) { const o = this.orders.get(id); if (o) Object.assign(o, patch, { updatedAt: now }) }
  async tryMarkOrderPaid(id: string, paymentId: string, now: number) {
    const o = this.orders.get(id)
    if (!o || o.status === "paid") return false
    Object.assign(o, { status: "paid", paymentId, paidAt: now, updatedAt: now, failureReason: null })
    return true
  }
  async upsertPayment(p: PaymentRow) {
    const prev = this.payments.get(p.id)
    this.payments.set(p.id, { ...p, grantedAt: prev?.grantedAt ?? p.grantedAt, revokedAt: prev?.revokedAt ?? p.revokedAt, createdAt: prev?.createdAt ?? p.createdAt })
  }
  async getPayment(id: string) { const p = this.payments.get(id); return p ? { ...p } : null }
  async listPayments(userId: string, limit: number) { return [...this.payments.values()].filter((p) => p.userId === userId).sort((a, b) => b.createdAt - a.createdAt).slice(0, limit).map((p) => ({ ...p })) }
  async markPayment(id: string, flag: "granted" | "revoked", now: number) {
    const p = this.payments.get(id)
    if (!p) return false
    const k = flag === "granted" ? "grantedAt" : "revokedAt"
    if (p[k]) return false
    p[k] = now
    return true
  }
  async getSubscription(userId: string) { const s = this.subs.get(userId); return s ? { ...s } : null }
  async saveSubscription(s: SubscriptionRow) { this.subs.set(s.userId, { ...s }) }
  async upsertRefund(r: RefundRow) { const prev = this.refunds.get(r.id); this.refunds.set(r.id, { ...r, createdAt: prev?.createdAt ?? r.createdAt }) }
  async beginEvent(eventId: string, type: string, now: number) {
    const e = this.events.get(eventId)
    if (!e) { this.events.set(eventId, { eventId, eventType: type, processingStatus: "received", receivedAt: now, processedAt: null, error: null }); return "new" }
    return e.processingStatus === "processed" || e.processingStatus === "ignored" ? "duplicate" : "retry"
  }
  async finishEvent(eventId: string, status: EventStatus, now: number, error?: string) { const e = this.events.get(eventId); if (e) Object.assign(e, { processingStatus: status, processedAt: now, error: error ?? null }) }
}

// ── Supabase (production). Server-only REST with the service-role key; RLS on, no policies. ──
type Fetch = typeof fetch
const iso = (t: number | null) => (t === null ? null : new Date(t).toISOString())
const ms = (v: unknown) => (v ? Date.parse(String(v)) : null)
const q = (v: string) => encodeURIComponent(v)

export class SupabaseBillingStore implements BillingStore {
  private url: string
  private key: string
  private f: Fetch
  constructor(url: string, key: string, f: Fetch = fetch) { this.url = url.replace(/\/$/, ""); this.key = key; this.f = f }
  private req(path: string, init: RequestInit & { prefer?: string } = {}) {
    const { prefer, ...rest } = init
    return this.f(`${this.url}/rest/v1/${path}`, { ...rest, cache: "no-store", headers: { apikey: this.key, Authorization: `Bearer ${this.key}`, "Content-Type": "application/json", ...(prefer ? { Prefer: prefer } : {}) } })
  }
  private async ok(res: Response, what: string) { if (!res.ok) throw new Error(`Supabase ${what} failed (${res.status})`); return res }
  private async rows<T = Record<string, unknown>>(path: string, what: string, init?: RequestInit & { prefer?: string }): Promise<T[]> {
    const res = await this.ok(await this.req(path, init), what)
    const t = await res.text()
    return t ? (JSON.parse(t) as T[]) : []
  }
  private order = (r: Record<string, unknown>): OrderRow => ({ id: String(r.id), userId: String(r.user_id), planId: r.plan_id as PaidPlanId, amount: Number(r.amount), currency: String(r.currency), status: r.status as OrderStatus, paymentId: (r.razorpay_payment_id as string) ?? null, receipt: String(r.receipt ?? ""), failureReason: (r.failure_reason as string) ?? null, createdAt: ms(r.created_at)!, updatedAt: ms(r.updated_at)!, paidAt: ms(r.paid_at) })
  private payment = (r: Record<string, unknown>): PaymentRow => ({ id: String(r.id), orderId: String(r.razorpay_order_id), userId: String(r.user_id), amount: Number(r.amount), currency: String(r.currency), method: (r.method as string) ?? null, status: r.status as PaymentStatus, amountRefunded: Number(r.amount_refunded ?? 0), errorCode: (r.error_code as string) ?? null, errorDescription: (r.error_description as string) ?? null, grantedAt: ms(r.granted_at), revokedAt: ms(r.revoked_at), createdAt: ms(r.created_at)!, updatedAt: ms(r.updated_at)!, capturedAt: ms(r.captured_at) })

  async createOrder(o: OrderRow) {
    await this.ok(await this.req("payment_orders", { method: "POST", prefer: "return=minimal", body: JSON.stringify({ id: o.id, user_id: o.userId, plan_id: o.planId, amount: o.amount, currency: o.currency, status: o.status, receipt: o.receipt, created_at: iso(o.createdAt), updated_at: iso(o.updatedAt) }) }), "createOrder")
  }
  async getOrder(id: string) { const [r] = await this.rows(`payment_orders?id=eq.${q(id)}&select=*&limit=1`, "getOrder"); return r ? this.order(r) : null }
  async findReusableOrder(userId: string, planId: PaidPlanId, since: number) {
    const [r] = await this.rows(`payment_orders?user_id=eq.${q(userId)}&plan_id=eq.${planId}&status=eq.created&razorpay_payment_id=is.null&created_at=gte.${q(iso(since)!)}&order=created_at.desc&select=*&limit=1`, "findReusableOrder")
    return r ? this.order(r) : null
  }
  async updateOrder(id: string, patch: Partial<Pick<OrderRow, "status" | "paymentId" | "failureReason" | "paidAt">>, now: number) {
    const body: Record<string, unknown> = { updated_at: iso(now) }
    if (patch.status !== undefined) body.status = patch.status
    if (patch.paymentId !== undefined) body.razorpay_payment_id = patch.paymentId
    if (patch.failureReason !== undefined) body.failure_reason = patch.failureReason
    if (patch.paidAt !== undefined) body.paid_at = iso(patch.paidAt)
    await this.ok(await this.req(`payment_orders?id=eq.${q(id)}`, { method: "PATCH", prefer: "return=minimal", body: JSON.stringify(body) }), "updateOrder")
  }
  async tryMarkOrderPaid(id: string, paymentId: string, now: number) {
    const r = await this.rows(`payment_orders?id=eq.${q(id)}&status=neq.paid&select=id`, "tryMarkOrderPaid", { method: "PATCH", prefer: "return=representation", body: JSON.stringify({ status: "paid", razorpay_payment_id: paymentId, paid_at: iso(now), updated_at: iso(now), failure_reason: null }) })
    return r.length > 0
  }
  async upsertPayment(p: PaymentRow) {
    // granted_at / revoked_at / created_at are deliberately omitted so a re-sync never clears them.
    await this.ok(await this.req("payments?on_conflict=id", { method: "POST", prefer: "resolution=merge-duplicates,return=minimal", body: JSON.stringify({ id: p.id, razorpay_order_id: p.orderId, user_id: p.userId, amount: p.amount, currency: p.currency, method: p.method, status: p.status, amount_refunded: p.amountRefunded, error_code: p.errorCode, error_description: p.errorDescription, captured_at: iso(p.capturedAt), created_at: iso(p.createdAt), updated_at: iso(p.updatedAt) }) }), "upsertPayment")
  }
  async getPayment(id: string) { const [r] = await this.rows(`payments?id=eq.${q(id)}&select=*&limit=1`, "getPayment"); return r ? this.payment(r) : null }
  async listPayments(userId: string, limit: number) { return (await this.rows(`payments?user_id=eq.${q(userId)}&order=created_at.desc&limit=${limit}&select=*`, "listPayments")).map(this.payment) }
  async markPayment(id: string, flag: "granted" | "revoked", now: number) {
    const col = flag === "granted" ? "granted_at" : "revoked_at"
    const r = await this.rows(`payments?id=eq.${q(id)}&${col}=is.null&select=id`, "markPayment", { method: "PATCH", prefer: "return=representation", body: JSON.stringify({ [col]: iso(now) }) })
    return r.length > 0
  }
  async getSubscription(userId: string) {
    const [r] = await this.rows(`subscriptions?user_id=eq.${q(userId)}&select=*&limit=1`, "getSubscription")
    return r ? ({ id: String(r.id), userId: String(r.user_id), planId: r.plan_id as PaidPlanId, status: r.status as SubscriptionRow["status"], startDate: ms(r.start_date)!, expiryDate: ms(r.expiry_date)!, razorpaySubscriptionId: (r.razorpay_subscription_id as string) ?? null, lastPaymentId: String(r.last_payment_id), createdAt: ms(r.created_at)!, updatedAt: ms(r.updated_at)! }) : null
  }
  async saveSubscription(s: SubscriptionRow) {
    await this.ok(await this.req("subscriptions?on_conflict=user_id", { method: "POST", prefer: "resolution=merge-duplicates,return=minimal", body: JSON.stringify({ id: s.id, user_id: s.userId, plan_id: s.planId, status: s.status, start_date: iso(s.startDate), expiry_date: iso(s.expiryDate), razorpay_subscription_id: s.razorpaySubscriptionId, last_payment_id: s.lastPaymentId, updated_at: iso(s.updatedAt) }) }), "saveSubscription")
  }
  async upsertRefund(r: RefundRow) {
    await this.ok(await this.req("refunds?on_conflict=id", { method: "POST", prefer: "resolution=merge-duplicates,return=minimal", body: JSON.stringify({ id: r.id, razorpay_payment_id: r.paymentId, amount: r.amount, status: r.status, created_at: iso(r.createdAt), updated_at: iso(r.updatedAt) }) }), "upsertRefund")
  }
  async beginEvent(eventId: string, type: string, now: number) {
    const ins = await this.rows(`payment_events?on_conflict=event_id&select=event_id`, "beginEvent", { method: "POST", prefer: "resolution=ignore-duplicates,return=representation", body: JSON.stringify({ event_id: eventId, event_type: type, processing_status: "received", received_at: iso(now) }) })
    if (ins.length) return "new"
    const [e] = await this.rows(`payment_events?event_id=eq.${q(eventId)}&select=processing_status&limit=1`, "beginEvent")
    return e && (e.processing_status === "processed" || e.processing_status === "ignored") ? "duplicate" : "retry"
  }
  async finishEvent(eventId: string, status: EventStatus, now: number, error?: string) {
    await this.ok(await this.req(`payment_events?event_id=eq.${q(eventId)}`, { method: "PATCH", prefer: "return=minimal", body: JSON.stringify({ processing_status: status, processed_at: iso(now), error: error ? error.slice(0, 500) : null }) }), "finishEvent")
  }
}

const g = globalThis as unknown as { __errorlessMemoryBilling?: MemoryBillingStore }
/** null means "not configured": routes answer 503, never pretend to record a payment. */
export function getBillingStore(env: Record<string, string | undefined> = process.env): BillingStore | null {
  const url = env.NEXT_PUBLIC_SUPABASE_URL
  const key = env.SUPABASE_SERVICE_ROLE_KEY
  if (url && key) return new SupabaseBillingStore(url, key)
  if (env.NODE_ENV !== "production") return (g.__errorlessMemoryBilling ??= new MemoryBillingStore())
  return null
}
