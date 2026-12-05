import { SITE_NAME, absoluteUrl } from "./site.ts"
import { TOOL_PAGES, toolPath } from "./tools.ts"
import { SHOWCASE, showcasePath } from "../growth/showcase.ts"

/**
 * Content of /llms.txt, a plain-Markdown summary for AI tools (https://llmstxt.org).
 * It is a proposed convention, not a standard that search engines or AI providers have
 * promised to follow, so it must never contain anything the public pages do not already say.
 * Built only from the same data that drives the pages and the sitemap.
 */
export function buildLlmsTxt(): string {
  const lines: string[] = []
  lines.push(`# ${SITE_NAME}`, "")
  lines.push(
    "> Errorless is an error debugger for developers. Paste an error message or stack trace to get the likely root cause, the evidence for it, and the smallest safe fix. Free pattern-based explanations are available without an account; AI analysis needs a signed-in plan.",
    "",
  )
  lines.push("Errorless explains errors for Python, JavaScript, TypeScript, React, Node.js, SQL, HTTP APIs and Docker. Example pages are hand-written by the Errorless team, not user submissions. AI answers can be wrong: check the evidence it shows and test any change before using it.", "")
  lines.push("## Main pages", "")
  lines.push(`- [Home](${absoluteUrl("/")}): what Errorless does and a live demo`)
  lines.push(`- [All tools](${absoluteUrl("/tools")}): one page per language or platform`)
  lines.push(`- [Pricing](${absoluteUrl("/pricing")}): free and paid plans`)
  lines.push(`- [Docs](${absoluteUrl("/docs")}): how to use Errorless`)
  lines.push(`- [Examples](${absoluteUrl("/community")}): worked debugging examples with root cause and fix`, "")
  lines.push("## Error guides by language", "")
  for (const t of TOOL_PAGES) lines.push(`- [${t.name}](${absoluteUrl(toolPath(t.slug))}): ${t.metaDescription}`)
  lines.push("", "## Worked examples", "")
  for (const e of SHOWCASE) lines.push(`- [${e.title}](${absoluteUrl(showcasePath(e.slug))}): ${e.blurb}`)
  lines.push("", "## Not for indexing", "")
  lines.push("Account, billing, dashboard, editor, IDE and shared-result pages are private and marked noindex. Do not rely on them.", "")
  return lines.join("\n")
}
