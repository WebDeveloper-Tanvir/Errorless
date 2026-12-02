"use client"

import { Suspense, useEffect, useState } from "react"
import Link from "next/link"
import { useSearchParams } from "next/navigation"
import { CheckCircle2, Clock, Loader2, XCircle } from "lucide-react"
import { Header } from "@/components/header"
import { Button } from "@/components/ui/button"

type Status = "loading" | "created" | "pending" | "paid" | "failed" | "mismatch" | "error"
interface OrderInfo { status: Status; planId?: string; amount?: number; currency?: string; paymentId?: string | null; reason?: string | null }
const POLL_MS = 2500
const MAX_POLLS = 24 // about a minute

function Result() {
  const order = useSearchParams().get("order") ?? ""
  const [info, setInfo] = useState<OrderInfo>({ status: "loading" })
  const [timedOut, setTimedOut] = useState(false)

  // The page shows what the SERVER recorded for the order, never anything from the URL, so refreshing is safe.
  useEffect(() => {
    if (!order) { setInfo({ status: "error" }); return }
    let stop = false
    let n = 0
    const tick = async () => {
      try {
        const r = await fetch(`/api/billing/orders/${encodeURIComponent(order)}`, { cache: "no-store" })
        const j = await r.json().catch(() => null)
        if (stop) return
        if (!r.ok) { setInfo({ status: "error", reason: j?.error?.message }); return }
        setInfo(j)
        if (j.status === "paid" || j.status === "failed" || j.status === "mismatch") return
        if (++n >= MAX_POLLS) { setTimedOut(true); return }
        setTimeout(tick, POLL_MS)
      } catch { if (!stop) setTimeout(tick, POLL_MS * 2) }
    }
    void tick()
    return () => { stop = true }
  }, [order])

  const amount = info.amount && info.currency === "INR" ? `₹${(info.amount / 100).toLocaleString("en-IN")}` : null
  const waiting = (info.status === "loading" || info.status === "created" || info.status === "pending") && !timedOut

  return (
    <div className="min-h-screen bg-background">
      <Header />
      <main id="main" className="bg-mesh">
        <div className="mx-auto max-w-lg px-4 py-24 sm:px-6">
          <div className="rounded-2xl border border-border bg-card p-8 text-center shadow-card" role="status" aria-live="polite">
            {waiting && (<>
              <Loader2 className="mx-auto size-10 animate-spin text-brand" aria-hidden />
              <h1 className="mt-5 text-2xl font-semibold">Confirming your payment</h1>
              <p className="mt-2 text-sm text-muted-foreground">We are checking with Razorpay. This usually takes a few seconds.</p>
            </>)}
            {info.status === "paid" && (<>
              <CheckCircle2 className="mx-auto size-12 text-green-400" aria-hidden />
              <h1 className="mt-5 text-2xl font-semibold">Payment successful</h1>
              <p className="mt-2 text-sm text-muted-foreground">Your <span className="capitalize text-foreground">{info.planId}</span> plan is active for 30 days{amount ? ` (${amount} paid)` : ""}.</p>
              {info.paymentId && <p className="mt-3 break-all font-mono text-xs text-muted-foreground">Transaction ID: {info.paymentId}</p>}
              <div className="mt-8 flex flex-wrap justify-center gap-3">
                <Button asChild><Link href="/devmode">Return to dashboard</Link></Button>
                <Button asChild variant="outline"><Link href="/account/billing">View billing</Link></Button>
              </div>
            </>)}
            {info.status === "failed" && (<>
              <XCircle className="mx-auto size-12 text-destructive" aria-hidden />
              <h1 className="mt-5 text-2xl font-semibold">Payment failed</h1>
              <p className="mt-2 text-sm text-muted-foreground">{info.reason ?? "The payment was not completed."} You have not been given access and have not been charged for a failed payment.</p>
              <div className="mt-8 flex flex-wrap justify-center gap-3">
                <Button asChild><Link href="/pricing">Retry payment</Link></Button>
                <Button asChild variant="outline"><Link href="/devmode">Return to dashboard</Link></Button>
              </div>
            </>)}
            {info.status === "mismatch" && (<>
              <XCircle className="mx-auto size-12 text-destructive" aria-hidden />
              <h1 className="mt-5 text-2xl font-semibold">We need to review this payment</h1>
              <p className="mt-2 text-sm text-muted-foreground">The amount received did not match the plan price, so access was not granted automatically. Contact support with your transaction ID.</p>
              {info.paymentId && <p className="mt-3 break-all font-mono text-xs text-muted-foreground">Transaction ID: {info.paymentId}</p>}
              <Button asChild className="mt-8" variant="outline"><Link href="/account/billing">View billing</Link></Button>
            </>)}
            {timedOut && info.status !== "paid" && (<>
              <Clock className="mx-auto size-12 text-yellow-400" aria-hidden />
              <h1 className="mt-5 text-2xl font-semibold">Still waiting for confirmation</h1>
              <p className="mt-2 text-sm text-muted-foreground">Razorpay has not confirmed this payment yet. If money was deducted, your plan activates automatically once it is confirmed. Do not pay again; check Billing in a few minutes.</p>
              <Button asChild className="mt-8"><Link href="/account/billing">Open billing</Link></Button>
            </>)}
            {info.status === "error" && (<>
              <XCircle className="mx-auto size-12 text-destructive" aria-hidden />
              <h1 className="mt-5 text-2xl font-semibold">We couldn&apos;t load this payment</h1>
              <p className="mt-2 text-sm text-muted-foreground">{info.reason ?? "Order not found."}</p>
              <Button asChild className="mt-8" variant="outline"><Link href="/pricing">Back to pricing</Link></Button>
            </>)}
          </div>
        </div>
      </main>
    </div>
  )
}

export default function BillingResultPage() {
  return <Suspense fallback={null}><Result /></Suspense>
}
