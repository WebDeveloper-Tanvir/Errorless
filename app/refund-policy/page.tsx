import type { Metadata } from "next"
import { buildMetadata } from "@/lib/seo/metadata"
import { LegalPage } from "@/components/legal/legal-page"
import { REFUND_POLICY } from "@/lib/legal/content"

export const metadata: Metadata = buildMetadata({ title: REFUND_POLICY.title, description: REFUND_POLICY.description, path: REFUND_POLICY.path })

export default function Page() {
  return <LegalPage doc={REFUND_POLICY} />
}
