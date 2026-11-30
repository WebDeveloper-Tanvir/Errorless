import { BillingError } from "./errors.ts"

export interface RzpOrder { id: string; amount: number; currency: string; status: string; receipt?: string | null; notes?: Record<string, string> }
export interface RzpPayment {
  id: string
  order_id: string | null
  amount: number
  currency: string
  status: "created" | "authorized" | "captured" | "refunded" | "failed"
  method?: string | null
  captured?: boolean
  amount_refunded?: number
  refund_status?: string | null
  error_code?: string | null
  error_description?: string | null
  created_at?: number
}
export interface RzpRefund { id: string; payment_id: string; amount: number; status: string; created_at?: number }

/** Minimal Razorpay REST client (Orders and Payments). Server-only: it holds the key secret. */
export class RazorpayClient {
  private auth: string
  private f: typeof fetch
  private base: string
  constructor(cfg: { keyId: string; keySecret: string; fetch?: typeof fetch; baseUrl?: string }) {
    this.auth = "Basic " + Buffer.from(`${cfg.keyId}:${cfg.keySecret}`).toString("base64")
    this.f = cfg.fetch ?? ((...a) => fetch(...a))
    this.base = cfg.baseUrl ?? "https://api.razorpay.com/v1"
  }
  private async call<T>(method: string, path: string, body?: unknown): Promise<T> {
    const ctl = new AbortController()
    const t = setTimeout(() => ctl.abort(), 12_000)
    let res: Response
    try {
      res = await this.f(`${this.base}${path}`, { method, signal: ctl.signal, headers: { Authorization: this.auth, "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) })
    } catch {
      throw new BillingError("provider_error", "Razorpay could not be reached. Try again shortly.", 502)
    } finally { clearTimeout(t) }
    const json = (await res.json().catch(() => null)) as { error?: { description?: string } } | null
    if (res.status === 401) throw new BillingError("provider_error", "Razorpay rejected the server credentials. Check RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET.", 502)
    if (res.status === 404) throw new BillingError("not_found", "Razorpay has no such record.", 404)
    if (!res.ok) throw new BillingError("provider_error", `Razorpay error: ${json?.error?.description ?? res.status}`, 502)
    return json as T
  }
  createOrder(o: { amount: number; currency: string; receipt: string; notes: Record<string, string> }) { return this.call<RzpOrder>("POST", "/orders", o) }
  getOrder(id: string) { return this.call<RzpOrder>("GET", `/orders/${encodeURIComponent(id)}`) }
  async getOrderPayments(id: string) { return (await this.call<{ items: RzpPayment[] }>("GET", `/orders/${encodeURIComponent(id)}/payments`)).items ?? [] }
  getPayment(id: string) { return this.call<RzpPayment>("GET", `/payments/${encodeURIComponent(id)}`) }
}
