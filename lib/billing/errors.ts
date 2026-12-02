export type BillingErrorCode =
  | "not_configured" | "unauthorized" | "not_found" | "invalid_request" | "invalid_signature" | "plan_conflict"
  | "rate_limited" | "provider_error" | "store_unavailable" | "mismatch"
export class BillingError extends Error {
  code: BillingErrorCode
  status: number
  constructor(code: BillingErrorCode, message: string, status = 400) {
    super(message)
    this.name = "BillingError"
    this.code = code
    this.status = status
  }
}
