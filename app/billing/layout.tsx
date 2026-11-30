import type { Metadata } from "next"
import type React from "react"
import { privateMetadata } from "@/lib/seo/metadata"

export const metadata: Metadata = privateMetadata("Payment status | Errorless")
export default function Layout({ children }: { children: React.ReactNode }) { return <>{children}</> }
