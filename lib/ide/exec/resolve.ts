import type { LanguageDef } from "../language.ts"
import type { ProviderLanguage } from "./judge0-client.ts"

/** "C++ (GCC 9.2.0)" -> [9, 2, 0]. Languages without a version sort lowest. */
export function versionOf(name: string): number[] {
  const m = /\(([^)]*)\)/.exec(name)?.[1] ?? name
  const v = /(\d+(?:\.\d+)*)/.exec(m)?.[1]
  return v ? v.split(".").map(Number) : []
}
const cmp = (a: number[], b: number[]) => { for (let i = 0; i < Math.max(a.length, b.length); i++) { const d = (a[i] ?? -1) - (b[i] ?? -1); if (d) return d } return 0 }

/**
 * Picks the provider language for a registry entry from the provider's OWN list. No ids are hardcoded:
 * a language is available only if the service actually lists it. Newest matching version wins.
 */
export function resolveLanguage(def: LanguageDef, list: ProviderLanguage[]): ProviderLanguage | null {
  const spec = def.judge0
  if (!spec) return null
  let m = list.filter((l) => spec.match.test(l.name))
  if (spec.prefer) { const p = m.filter((l) => spec.prefer!.test(l.name)); if (p.length) m = p }
  if (!m.length) return null
  return m.sort((a, b) => cmp(versionOf(b.name), versionOf(a.name)) || b.id - a.id)[0]
}
