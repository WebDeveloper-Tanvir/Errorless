"use client"

import { useEffect, useState } from "react"
import Link from "next/link"
import { Loader2 } from "lucide-react"
import { Header } from "@/components/header"
import { Button } from "@/components/ui/button"
import { CheckoutButton } from "@/components/billing/checkout"
import { cn } from "@/lib/utils"

interface Summary {
  plan: "none" | "basic" | "premium"
  payments: {
    enabled: boolean
    message?: string | null
    mode?: "test" | "live"
    subscription?: { planName: string; status: "active" | "expired" | "refunded" | "cancelled"; startDate: number; expiryDate: number; autoRenews: boolean; daysLeft: number } | null
    options?: { planId: "basic" | "premium"; name: string; amount: number; kind: "buy" | "renew" | "upgrade" }[]
    payments?: { paymentId: string; orderId: string; amount: number; currency: string; status: string; method: string | null; amountRefunded: number; createdAt: number }[]
  }
}
const inr = (p: number) => `₹${(p / 100).toLocaleString("en-IN")}`
const day = (t: number) => new Date(t).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" })
const STATUS_STYLE: Record<string, string> = { active: "bg-green-500/15 text-green-400", expired: "bg-yellow-500/15 text-yellow-400", refunded: "bg-muted text-muted-foreground", cancelled: "bg-muted text-muted-foreground" }

export default function BillingPage() {
  const [s, setS] = useState<Summary | null>(null)
  const [err, setErr] = useState("")
  const [open, setOpen] = useState<string | null>(null)
  useEffect(() => {
    fetch("/api/billing/summary", { cache: "no-store" }).then(async (r) => (r.ok ? setS(await r.json()) : setErr("Could not load your billing details."))).catch(() => setErr("Network error."))
  }, [])

  const p = s?.payments
  const sub = p?.subscription
  return (
    <div className="min-h-screen bg-background">
      <Header />
      <main id="main" className="bg-mesh">
        <div className="mx-auto max-w-3xl px-4 py-16 sm:px-6">
          <h1 className="text-3xl font-semibold tracking-tight">Billing</h1>
          {p?.mode === "test" && <p className="mt-2 inline-block rounded-full bg-yellow-500/15 px-3 py-1 text-xs font-medium text-yellow-400">Razorpay Test Mode: no real money moves</p>}
          {!s && !err && <div role="status" className="mt-16 flex justify-center"><Loader2 className="size-6 animate-spin text-brand" aria-hidden /><span className="sr-only">Loading</span></div>}
          {err && <p role="alert" className="mt-8 text-destructive">{err}</p>}

          {s && (<>
            <section aria-labelledby="plan-h" className="mt-8 rounded-2xl border border-border bg-card p-6 shadow-card">
              <h2 id="plan-h" className="text-sm font-medium text-muted-foreground">Current plan</h2>
              <div className="mt-2 flex flex-wrap items-center gap-3">
                <p className="text-2xl font-semibold capitalize">{s.plan === "none" ? "Free" : s.plan}</p>
                {sub && <span className={cn("rounded-full px-2.5 py-0.5 text-xs font-medium capitalize", STATUS_STYLE[sub.status])}>{sub.status}</span>}
              </div>
              {sub ? (
                <dl className="mt-4 grid gap-3 text-sm sm:grid-cols-3">
                  <div><dt className="text-muted-foreground">Started</dt><dd>{day(sub.startDate)}</dd></div>
                  <div><dt className="text-muted-foreground">{sub.status === "active" ? "Access ends" : "Ended"}</dt><dd>{day(sub.expiryDate)}{sub.status === "active" && ` (${sub.daysLeft} day${sub.daysLeft === 1 ? "" : "s"} left)`}</dd></div>
                  <div><dt className="text-muted-foreground">Renewal</dt><dd>{sub.autoRenews ? "Automatic" : "Manual: no automatic charge"}</dd></div>
                </dl>
              ) : s.plan !== "none" ? (
                <p className="mt-3 text-sm text-muted-foreground">Your plan was activated before online payments and has no expiry date.</p>
              ) : <p className="mt-3 text-sm text-muted-foreground">You are on the free plan. Pick a plan below to unlock Dev Mode.</p>}
              {sub?.status === "expired" && <p className="mt-3 text-sm text-yellow-400">Your plan has ended. Renew to restore access.</p>}
            </section>

            <section aria-labelledby="opt-h" className="mt-6">
              <h2 id="opt-h" className="text-lg font-semibold">{sub?.status === "active" ? "Renew or upgrade" : "Choose a plan"}</h2>
              {!p?.enabled ? (
                <p className="mt-3 text-sm text-muted-foreground">Online payments are not available right now. {p?.message}</p>
              ) : (
                <div className="mt-4 grid gap-4 sm:grid-cols-2">
                  {p.options?.map((o) => (
                    <div key={o.planId} className="rounded-2xl border border-border bg-card p-5">
                      <p className="font-semibold">{o.name}</p>
                      <p className="mt-1 text-2xl font-semibold">{inr(o.amount)}<span className="text-sm font-normal text-muted-foreground"> / 30 days</span></p>
                      <CheckoutButton plan={o.planId} className="mt-4 w-full" variant={o.planId === "premium" ? "default" : "outline"}
                        label={o.kind === "renew" ? `Renew ${o.name}` : o.kind === "upgrade" ? `Upgrade to ${o.name}` : "Continue to Payment"} />
                      {o.kind === "upgrade" && <p className="mt-2 text-xs text-muted-foreground">Starts a new 30-day {o.name} period now; remaining days on your current plan are not carried over.</p>}
                    </div>
                  ))}
                </div>
              )}
            </section>

            <section aria-labelledby="hist-h" className="mt-10">
              <h2 id="hist-h" className="text-lg font-semibold">Payment history</h2>
              {p?.payments?.length ? (
                <ul className="mt-4 divide-y divide-border overflow-hidden rounded-2xl border border-border bg-card">
                  {p.payments.map((x) => (
                    <li key={x.paymentId} className="p-4 text-sm">
                      <button type="button" className="flex w-full items-center justify-between gap-3 text-left" aria-expanded={open === x.paymentId} onClick={() => setOpen(open === x.paymentId ? null : x.paymentId)}>
                        <span>{day(x.createdAt)}</span>
                        <span className="font-medium">{inr(x.amount)}</span>
                        <span className="capitalize text-muted-foreground">{x.status.replace("_", " ")}</span>
                      </button>
                      {open === x.paymentId && (
                        <dl className="mt-3 grid gap-2 rounded-lg bg-muted/30 p-3 font-mono text-xs">
                          <div><dt className="text-muted-foreground">Transaction ID</dt><dd className="break-all">{x.paymentId}</dd></div>
                          <div><dt className="text-muted-foreground">Order ID</dt><dd className="break-all">{x.orderId}</dd></div>
                          {x.method && <div><dt className="text-muted-foreground">Method</dt><dd>{x.method}</dd></div>}
                          {x.amountRefunded > 0 && <div><dt className="text-muted-foreground">Refunded</dt><dd>{inr(x.amountRefunded)}</dd></div>}
                        </dl>
                      )}
                    </li>
                  ))}
                </ul>
              ) : <p className="mt-3 text-sm text-muted-foreground">No payments yet.</p>}
            </section>
            <p className="mt-10 text-sm"><Link href="/devmode" className="text-brand underline-offset-4 hover:underline">Back to Dev Mode</Link></p>
          </>)}
        </div>
      </main>
    </div>
  )
}
