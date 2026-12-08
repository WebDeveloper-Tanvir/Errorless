/**
 * Plans shown on the pricing page. Display only: the amount actually charged is decided on the server
 * (lib/billing/plans.ts). Each purchase buys 30 days through Razorpay Checkout; nothing renews automatically.
 * Keep prices here in sync with lib/billing/plans.ts and app/devmode/page.tsx.
 */
export interface Plan {
  id: "free" | "basic" | "premium"
  name: string
  price: string
  priceNote: string
  description: string
  features: { text: string; included: boolean }[]
  cta: { label: string; href: string }
  highlighted?: boolean
}

export const PLANS: Plan[] = [
  {
    id: "free",
    name: "Free",
    price: "$0",
    priceNote: "no card needed",
    description: "Instant static analysis in the editor and IDE.",
    features: [
      { text: "Static analysis in your browser", included: true },
      { text: "IDE with Monaco editor and assistant", included: true },
      { text: "AI code analysis (Dev Mode)", included: false },
      { text: "Code generation and optimization", included: false },
    ],
    cta: { label: "Create free account", href: "/sign-up" },
  },
  {
    id: "basic",
    name: "Basic",
    price: "₹209",
    priceNote: "for 30 days, no auto-renewal",
    description: "AI debugging, code generation and analysis. Last session kept in your browser for 24 hours.",
    features: [
      { text: "Code generation", included: true },
      { text: "AI code analysis", included: true },
      { text: "AI debugging workspace", included: true },
      { text: "Last session saved in this browser for 24 hours", included: true },
      { text: "Code optimization", included: false },
    ],
    cta: { label: "Continue to Payment", href: "/devmode" },
  },
  {
    id: "premium",
    name: "Premium",
    price: "₹419",
    priceNote: "for 30 days, no auto-renewal",
    description: "Everything in Basic, plus optimization and higher daily limits.",
    features: [
      { text: "Code generation", included: true },
      { text: "AI code analysis", included: true },
      { text: "Code optimization", included: true },
      { text: "AI debugging workspace", included: true },
      { text: "Last session saved in this browser with no time limit", included: true },
      { text: "Higher daily AI limit", included: true },
    ],
    cta: { label: "Continue to Payment", href: "/devmode" },
    highlighted: true,
  },
]
