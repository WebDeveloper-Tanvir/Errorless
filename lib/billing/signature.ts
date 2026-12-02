import { createHmac, timingSafeEqual } from "node:crypto"

function safeEqualHex(a: string, b: string): boolean {
  if (!/^[0-9a-f]+$/i.test(a) || a.length !== b.length) return false
  return timingSafeEqual(Buffer.from(a, "hex"), Buffer.from(b, "hex"))
}
const hmac = (secret: string, data: string) => createHmac("sha256", secret).update(data).digest("hex")

/** Standard Checkout: HMAC-SHA256(order_id + "|" + payment_id, key_secret). The order id must be OUR stored one. */
export function verifyCheckoutSignature(orderId: string, paymentId: string, signature: string, keySecret: string): boolean {
  if (!orderId || !paymentId || !signature || !keySecret) return false
  return safeEqualHex(hmac(keySecret, `${orderId}|${paymentId}`), signature)
}
/** Webhooks: HMAC-SHA256(raw request body, webhook secret) from the X-Razorpay-Signature header. Never re-serialise the JSON. */
export function verifyWebhookSignature(rawBody: string, signature: string, webhookSecret: string): boolean {
  if (!rawBody || !signature || !webhookSecret) return false
  return safeEqualHex(hmac(webhookSecret, rawBody), signature)
}
export const signForTest = hmac
