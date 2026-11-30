"use client"

import { useCallback, useRef, useState } from "react"
import { useRouter } from "next/navigation"
import { AlertTriangle, Loader2, XCircle } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"

declare global {
  interface Window {
    Razorpay?: new (o: Record<string, unknown>) => { open(): void; on(ev: string, cb: (r: { error?: { description?: string } }) => void): void }
  }
}

type Stage = "idle" | "creating" | "open" | "verifying" | "cancelled" | "failed" | "error"
interface Order { orderId: string; amount: number; currency: string; keyId: string; planName: string; mode: "test" | "live" }

let scriptPromise: Promise<boolean> | null = null
const loadCheckout = () => (scriptPromise ??= new Promise<boolean>((res) => {
  if (window.Razorpay) return res(true)
  const s = document.createElement("script")
  s.src = "https://checkout.razorpay.com/v1/checkout.js"
  s.onload = () => res(true)
  s.onerror = () => { scriptPromise = null; res(false) }
  document.body.appendChild(s)
}))

/**
 * Razorpay Standard Checkout. The browser sends only the plan id; the order (amount, user) is created on the
 * server. Success is never decided here: after payment the server verifies the signature and the live payment
 * status, and the result page shows what the server recorded.
 */
export function CheckoutButton({ plan, label, className, variant }: { plan: "basic" | "premium"; label: string; className?: string; variant?: React.ComponentProps<typeof Button>["variant"] }) {
  const router = useRouter()
  const [stage, setStage] = useState<Stage>("idle")
  const [message, setMessage] = useState("")
  const busy = useRef(false)

  const fail = (s: Stage, m: string) => { setStage(s); setMessage(m); busy.current = false }

  const start = useCallback(async () => {
    if (busy.current) return
    busy.current = true
    setMessage("")
    setStage("creating")
    let order: Order
    try {
      const res = await fetch("/api/billing/orders", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ plan }) })
      const j = await res.json().catch(() => null)
      if (res.status === 401 || (res.status === 404 && !j)) { window.location.href = `/sign-in?redirect_url=${encodeURIComponent(window.location.pathname)}`; return }
      if (!res.ok) return fail("error", j?.error?.message ?? "Could not start the payment. You were not charged.")
      order = j
    } catch { return fail("error", "Network error. You were not charged.") }

    if (!(await loadCheckout()) || !window.Razorpay) return fail("error", "Razorpay Checkout could not be loaded. Check your connection and try again. You were not charged.")
    const rzp = new window.Razorpay({
      key: order.keyId,
      order_id: order.orderId,
      amount: order.amount,
      currency: order.currency,
      name: "Errorless",
      description: `${order.planName} · 30 days`,
      theme: { color: "#00CFFF", backdrop_color: "#080D18" },
      modal: { ondismiss: () => { if (busy.current) fail("cancelled", "Checkout was closed. No payment was made.") } },
      handler: async (r: { razorpay_order_id: string; razorpay_payment_id: string; razorpay_signature: string }) => {
        setStage("verifying")
        try {
          const res = await fetch("/api/billing/verify", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(r) })
          const j = await res.json().catch(() => null)
          if (!res.ok) return fail("failed", j?.error?.message ?? "We could not verify this payment. If money was deducted it is refunded or confirmed automatically; check Billing.")
          busy.current = false
          router.push(`/billing/result?order=${encodeURIComponent(j.orderId)}`)
        } catch { fail("failed", "Network error while confirming your payment. Check Billing in a moment before paying again.") }
      },
    })
    rzp.on("payment.failed", (r) => fail("failed", r.error?.description ?? "The payment failed. You can try again."))
    setStage("open")
    rzp.open()
  }, [plan, router])

  const showDialog = stage === "verifying" || stage === "cancelled" || stage === "failed" || stage === "error"
  return (
    <>
      <Button className={className} variant={variant} onClick={start} disabled={stage === "creating" || stage === "open" || stage === "verifying"}>
        {stage === "creating" ? <><Loader2 className="size-4 animate-spin" aria-hidden /> Preparing…</> : label}
      </Button>
      <Dialog open={showDialog} onOpenChange={(o) => { if (!o && stage !== "verifying") { setStage("idle"); busy.current = false } }}>
        <DialogContent className="border-border bg-card sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              {stage === "verifying" ? <><Loader2 className="size-5 animate-spin text-brand" aria-hidden /> Confirming your payment</> : stage === "cancelled" ? <><AlertTriangle className="size-5 text-yellow-400" aria-hidden /> Checkout closed</> : <><XCircle className="size-5 text-destructive" aria-hidden /> {stage === "failed" ? "Payment not completed" : "Something went wrong"}</>}
            </DialogTitle>
            <DialogDescription role={stage === "verifying" ? "status" : "alert"}>
              {stage === "verifying" ? "Please wait. Do not close this page; we are verifying with Razorpay." : message}
            </DialogDescription>
          </DialogHeader>
          {stage !== "verifying" && (
            <div className="mt-2 flex flex-wrap justify-end gap-2">
              <Button variant="outline" onClick={() => { setStage("idle"); busy.current = false }}>Close</Button>
              <Button onClick={() => { setStage("idle"); busy.current = false; void start() }}>Retry payment</Button>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </>
  )
}
