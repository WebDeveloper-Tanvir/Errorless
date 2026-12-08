/**
 * Terms, Privacy and Refund text for Errorless. Drafted in Stage 8 (Contracts and Policies) and meant to be
 * reviewed by a lawyer or CA before relying on it. Edit the words here; the pages and footer links follow.
 * Numbers that must match the code: plan prices (lib/billing/plans.ts) and daily limits (lib/devmode/limits.ts).
 */
import { BILLING_PLANS, formatINR } from "../billing/plans.ts"
import { DEFAULT_DAILY } from "../devmode/limits.ts"
import { SHARE } from "../growth/config.ts"

type Block = string | string[]
export interface LegalDoc {
  path: string
  title: string
  description: string
  updated: string
  intro: string
  sections: { title: string; body: Block[] }[]
}

export const OPERATOR = {
  owner: "Tanvirahmad Vhora",
  business: "CodewithTanvir",
  udyam: "UDYAM-GJ-03-0080097",
  region: "Gujarat, India",
  email: "tanvir@codewithtanvir.in",
  phone: "+91 6354686821",
} as const

const UPDATED = "8 December 2026"
const who = `${OPERATOR.owner}, trading as ${OPERATOR.business} (Udyam ${OPERATOR.udyam}), a remote business based in ${OPERATOR.region}`
const contact = `${OPERATOR.email} or ${OPERATOR.phone}`
const basic = formatINR(BILLING_PLANS.basic.amountPaise)
const premium = formatINR(BILLING_PLANS.premium.amountPaise)

export const REFUND_POLICY: LegalDoc = {
  path: "/refund-policy",
  title: "Refund and Cancellation Policy",
  description: "How Errorless plans, cancellations and refunds work: 30 days per payment, no auto-renewal.",
  updated: UPDATED,
  intro: `Errorless is operated by ${who}. Questions: ${contact}.`,
  sections: [
    { title: "Plans", body: [`Basic (${basic}) and Premium (${premium}) each give 30 days of access from the moment the payment is confirmed. Plans do not renew automatically; you are never charged again unless you buy again.`] },
    { title: "Cancelling", body: ["There is nothing to cancel: access simply ends after 30 days. You can stop using Errorless at any time."] },
    { title: "Refunds", body: [[
      "Change of mind: full refund if you ask within 48 hours of payment and have used no more than 5 AI requests.",
      "Service problems: if AI features were unavailable for a total of more than 48 hours during your paid period because of a problem on our side, we refund a share of the price for the days lost, or extend your plan by those days, whichever you choose.",
      "Duplicate or failed payments: refunded in full at any time.",
      "A full refund ends the access that payment bought. A partial refund does not.",
    ]] },
    { title: "How to ask", body: [`Email ${OPERATOR.email} from your account's email address with your payment ID (shown under Account → Billing). We reply within 2 working days. Refunds go back to the original payment method through Razorpay; your bank may take 5–10 working days to show them.`] },
    { title: "Fair use", body: [`Plans include fair-use daily limits on AI requests (currently ${DEFAULT_DAILY.basic} a day on Basic and ${DEFAULT_DAILY.premium} on Premium). Accounts used to resell access or to get around the limits may be suspended without refund after a warning.`] },
    { title: "Delivery", body: ["Errorless is an online service; nothing is shipped."] },
  ],
}

export const PRIVACY_POLICY: LegalDoc = {
  path: "/privacy",
  title: "Privacy Policy",
  description: "What Errorless collects, why, who receives it, how long it is kept, and your rights.",
  updated: UPDATED,
  intro: `This notice explains how ${who} ("we") handles personal data in Errorless. For privacy questions or complaints, contact ${OPERATOR.owner} at ${contact}.`,
  sections: [
    { title: "What we collect and why", body: [[
      "Account details (name, email, sign-in data), to give you access to Errorless and your plan.",
      "Code, error messages and context you send for AI help, to produce the answer. Common secrets such as API keys and passwords are removed before anything is sent to the AI. We do not store or log this content, unless you create a share link.",
      "Share links you create, with the content you choose to include, until they expire or you revoke them.",
      "Invite and credit records, to give referral credits fairly.",
      "Payment records (amount, status, payment ID). Card and UPI details are handled by Razorpay; we never see or store them.",
      "A daily count of your AI requests, to apply plan limits.",
      "Anonymous usage statistics and optional feedback (helpful or not), to improve the product.",
    ]] },
    { title: "Code that runs in your browser", body: ["Code you run in the IDE, and the free local AI model, run inside your own browser. That code is not sent to us."] },
    { title: "Legal basis", body: ["We use your data with your consent (for example when you send code for analysis) or because we need it to provide what you asked for (an account, a plan). You can withdraw consent at any time by emailing us; some features will then stop working."] },
    { title: "Who receives your data", body: ["We use these service providers. Some of them store data outside India.", [
      "Clerk: accounts and sign-in",
      "Google (Gemini): AI analysis of the code and errors you send",
      "Supabase: our database (share links, invites, credits, payments, usage counts)",
      "Razorpay: payments",
      "Vercel: hosting and anonymous usage statistics",
    ], "We never sell your personal data."] },
    { title: "How long we keep it", body: [[
      `Share links: until they expire (at most ${SHARE.maxDays} days) or you revoke them.`,
      "Daily usage counts: up to 60 days.",
      "Payment records: as long as tax law requires.",
      "Accounts and invite records: until you ask us to delete your account.",
    ]] },
    { title: "Your rights", body: [`You can ask for a copy of your data, a correction, or deletion. Email ${OPERATOR.email}; we reply within 7 days. If you are not satisfied with our answer, you may complain to the Data Protection Board of India.`] },
    { title: "Children", body: ["Errorless is for people aged 18 or over. We do not knowingly collect data about children."] },
    { title: "Security and data breaches", body: ["We use encrypted connections, server-side checks on every paid feature, and database rules that block direct public access. If a breach affects your data, we will tell you and the authorities as the law requires."] },
    { title: "Cookies", body: ["We use only the cookies needed for sign-in and security. Usage statistics do not use tracking cookies."] },
    { title: "Changes", body: ["We may update this notice. The latest version, with its date, is always on this page."] },
  ],
}

export const TERMS: LegalDoc = {
  path: "/terms",
  title: "Terms of Service",
  description: "The rules for using Errorless: accounts, paid plans, fair use, AI answers and liability.",
  updated: UPDATED,
  intro: `These terms apply to Errorless, provided by ${who}. Questions: ${contact}.`,
  sections: [
    { title: "1. Using Errorless", body: ["By creating an account or using Errorless you agree to these terms. You must be 18 or over. Do not use Errorless to break the law, attack other systems, or try to get around its security or limits."] },
    { title: "2. Your code", body: ["You keep all rights to the code and text you send. You confirm you are allowed to share it. Do not send personal data about other people, or secrets; we remove common secrets automatically, but cannot catch everything."] },
    { title: "3. AI answers", body: ["Errorless uses AI to suggest causes and fixes. Answers can be wrong or incomplete. Review and test every fix before you use it, especially in production. You are responsible for the code you run."] },
    { title: "4. Plans and payment", body: [`Paid plans cost ${basic} (Basic) or ${premium} (Premium) for 30 days and do not renew automatically. Prices are in Indian rupees. Payments are processed by Razorpay. Refunds follow our Refund Policy.`] },
    { title: "5. Fair use", body: ["Plans include daily limits on AI requests. Do not share accounts, resell access, or automate requests to get around the limits. We may suspend accounts that do, after a warning."] },
    { title: "6. Invites and credits", body: ["Invite credits are a free way to try AI features. They have no cash value and cannot be transferred. We may cancel credits obtained by fake or duplicate accounts."] },
    { title: "7. Share links", body: ["You decide what a share link includes. Anyone with the link can view it until it expires or you revoke it."] },
    { title: "8. Availability and changes", body: ["We work to keep Errorless available but cannot promise it will never be interrupted. We may change or remove features; if a change removes something you paid for, the Refund Policy applies."] },
    { title: "9. Liability", body: ["Errorless is provided as is. We are not liable for indirect losses, such as lost profits or data. Our total liability is limited to the amount you paid in the 30 days before the claim, except where the law does not allow this."] },
    { title: "10. Law and disputes", body: ["Indian law applies. We will first try to resolve any dispute by talking. If that fails, the courts at Anand, Gujarat, have jurisdiction."] },
    { title: "11. Changes to these terms", body: ["We may update these terms. The latest version, with its date, is always on this page."] },
  ],
}

export const LEGAL_LINKS = [
  { label: "Terms of Service", href: TERMS.path },
  { label: "Privacy Policy", href: PRIVACY_POLICY.path },
  { label: "Refund Policy", href: REFUND_POLICY.path },
] as const
