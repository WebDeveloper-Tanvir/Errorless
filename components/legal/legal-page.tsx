import Link from "next/link"
import { Header } from "@/components/header"
import { Footer } from "@/components/footer"
import { LEGAL_LINKS, type LegalDoc } from "@/lib/legal/content"

/** Shared layout for the Terms, Privacy and Refund pages. Content lives in lib/legal/content.ts. */
export function LegalPage({ doc }: { doc: LegalDoc }) {
  return (
    <div className="min-h-screen bg-background">
      <Header />
      <main id="main" className="mx-auto max-w-3xl px-4 py-14 sm:px-6 lg:px-8">
        <article className="space-y-10 text-[15px] leading-relaxed text-muted-foreground [&_h2]:text-foreground [&_strong]:text-foreground">
          <header>
            <p className="font-mono text-xs uppercase tracking-[0.18em] text-brand">Legal</p>
            <h1 className="mt-3 text-4xl font-semibold tracking-tight text-foreground">{doc.title}</h1>
            <p className="mt-2 text-sm">Last updated: {doc.updated}</p>
            <p className="mt-4 text-base">{doc.intro}</p>
          </header>
          {doc.sections.map((s) => (
            <section key={s.title} className="space-y-3">
              <h2 className="text-xl font-semibold tracking-tight">{s.title}</h2>
              {s.body.map((b, i) =>
                Array.isArray(b) ? (
                  <ul key={i} className="list-disc space-y-2 pl-5">
                    {b.map((li) => <li key={li}>{li}</li>)}
                  </ul>
                ) : (
                  <p key={i}>{b}</p>
                ),
              )}
            </section>
          ))}
          <nav aria-label="Legal pages" className="border-t border-border pt-6 text-sm">
            {LEGAL_LINKS.filter((l) => l.href !== doc.path).map((l, i) => (
              <span key={l.href}>
                {i > 0 && " · "}
                <Link href={l.href} className="text-brand underline-offset-4 hover:underline">{l.label}</Link>
              </span>
            ))}
          </nav>
        </article>
      </main>
      <Footer />
    </div>
  )
}
