import type { Metadata } from "next"
import { buildMetadata } from "@/lib/seo/metadata"
import { LegalPage } from "@/components/legal/legal-page"
import { PRIVACY_POLICY } from "@/lib/legal/content"

export const metadata: Metadata = buildMetadata({ title: PRIVACY_POLICY.title, description: PRIVACY_POLICY.description, path: PRIVACY_POLICY.path })

export default function Page() {
  return <LegalPage doc={PRIVACY_POLICY} />
}
