import type { Metadata } from "next"
import { buildMetadata } from "@/lib/seo/metadata"
import { LegalPage } from "@/components/legal/legal-page"
import { TERMS } from "@/lib/legal/content"

export const metadata: Metadata = buildMetadata({ title: TERMS.title, description: TERMS.description, path: TERMS.path })

export default function Page() {
  return <LegalPage doc={TERMS} />
}
