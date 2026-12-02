# Errorless payments (Razorpay Standard Checkout)

Users buy Dev Mode **Basic (₹209)** or **Premium (₹419)** through Razorpay Checkout (UPI, cards, netbanking, wallets, whatever your merchant account has enabled). The old manual UPI-QR flow, its QR image, transaction-ID form and admin approval page are removed.

## Billing model

Each payment buys **30 days** (Razorpay Orders). Nothing renews automatically: the billing page shows the end date and a Renew button. This was chosen because recurring billing needs Razorpay Subscriptions (Plan IDs created in your dashboard, and only cards / UPI AutoPay / eMandate), and no yearly prices exist. `subscriptions.razorpay_subscription_id` is reserved if you add that later.

- Renewing the same plan adds 30 days after any time left.
- Upgrading (Basic to Premium) starts a new 30-day Premium period now; remaining Basic days are not carried over (the UI says so).
- Buying a lower plan while a higher one is active is refused.
- Accounts activated through the old manual flow have no end date and keep access.

## How a payment is secured

1. The browser sends only a plan id to `POST /api/billing/orders`. The server takes the user from the Clerk session and the amount/currency from `lib/billing/plans.ts`, creates the Razorpay order and stores it.
2. Razorpay Checkout opens with the order id and the public key id.
3. After payment, the browser posts the three Razorpay fields to `POST /api/billing/verify`. The server loads **its own stored order** (own orders only), checks the HMAC-SHA256 signature, then **fetches the payment from Razorpay** and requires `captured`, the same order id, the stored amount and currency.
4. Only then is a subscription written and the Clerk entitlement (`publicMetadata.devmodePlan` + `devmodePlanUntil`) set. A success callback in the browser alone grants nothing. Authorized-only, failed, refunded or wrong-amount payments never grant access.
5. `POST /api/webhooks/razorpay` does the same for `payment.captured`, `payment.authorized`, `payment.failed`, `order.paid`, `refund.created`, `refund.processed`, `refund.failed`. It verifies the HMAC of the **raw body** with the separate webhook secret, dedupes on `X-Razorpay-Event-Id` (`payment_events`), re-reads the payment from Razorpay, and returns 500 on failure so Razorpay retries.
6. The result page and `GET /api/billing/orders/{id}` read what the server recorded and reconcile with Razorpay if the webhook is late, so refreshing the success page is safe.

Idempotency: a payment grants access once (`granted_at` flag plus a last-payment guard); duplicate webhooks, double clicks and verify-plus-webhook races do not extend access twice. A full refund revokes the access that payment bought (or only its 30 days if a later renewal stacked on it); partial refunds are recorded but do not revoke.

A payment that is captured on an order older than 30 minutes is still honoured (money was taken). A captured payment with the wrong amount is flagged `mismatch` for manual review in `payment_orders`.

## Setup

1. **Database**: run `supabase/migrations/0002_payments.sql` (tables: `payment_orders`, `payments`, `subscriptions`, `refunds`, `payment_events`; RLS on with no policies, so only the server's service-role key can read or write them). Plans live in code. Payments refuse to run without `NEXT_PUBLIC_SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY`.
2. **Environment** (server settings of your host; never commit):

| Variable | Notes |
|---|---|
| `RAZORPAY_KEY_ID` | `rzp_test_...` or `rzp_live_...`; the prefix sets Test/Live mode |
| `RAZORPAY_KEY_SECRET` | server-only |
| `RAZORPAY_WEBHOOK_SECRET` | server-only; the secret you type when creating the webhook |
| `NEXT_PUBLIC_RAZORPAY_KEY_ID` | must equal `RAZORPAY_KEY_ID`; a mismatch disables payments |

Missing or inconsistent values make the payment routes answer 503 with the reason, and the billing page says payments are unavailable.

3. **Webhook** (Razorpay Dashboard, Account & Settings, Webhooks): URL `https://<your-domain>/api/webhooks/razorpay`, your webhook secret, events: `payment.captured`, `payment.failed`, `payment.authorized`, `order.paid`, `refund.created`, `refund.processed`, `refund.failed`. Test and Live have separate webhooks and secrets.
4. **Capture mode**: use automatic capture (Dashboard, Payments, Settings). Payments left merely `authorized` do not grant access.

## Test Mode checklist (do this before Live)

Use Test keys and Razorpay's [test cards/UPI](https://razorpay.com/docs/payments/payments/test-card-details/). For local webhooks use a tunnel (e.g. ngrok) to `/api/webhooks/razorpay`.

1. Pay Basic with a test card: success page, plan active 30 days, history shows the transaction ID.
2. Use a failing test card: failed screen with Retry, no access.
3. Close the checkout: "Checkout closed", no access.
4. Replay a webhook from the dashboard: acknowledged as duplicate, access unchanged.
5. Refund the test payment in the dashboard: access ends after `refund.processed`.
6. Refresh the success page several times: unchanged.

## Going Live

1. Complete Razorpay KYC and activate Live Mode; confirm which methods are enabled for the account.
2. Create **Live** keys and a **Live** webhook (new secret). Set the four variables to the live values in production only; keep Test keys in preview/dev.
3. Redeploy, make one small real payment, verify access and the webhook delivery (`payment_events` shows `processed`), then refund it from the dashboard and confirm access ends.
4. Rotate any key that has ever been pasted into chat, email, a ticket, or committed to git (the old keys in this repository's history must be considered compromised).

## Not tested here

The build sandbox has no route to Razorpay, no Razorpay account and no browser payment. Everything above is covered by automated tests against a fake Razorpay and an in-memory store, plus contract tests for the Supabase calls. **Real Test Mode transactions, real signature round-trips and real webhook deliveries have not been run**, so do not treat the integration as production-ready until the Test Mode checklist passes on your deployment.

## Limits

- Per-minute rate limits on the payment routes are per server instance.
- No automatic recurring billing, yearly plan, invoices or GST receipts.
- Payment history shows amount, status, method and Razorpay IDs; Razorpay's dashboard remains the source for receipts.
- Manual review is needed for `mismatch` orders and for a second payment captured on one order (logged as `duplicate_payment`, not granted).
