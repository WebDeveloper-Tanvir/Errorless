import { createBrowserClient } from "@supabase/ssr"

/**
 * Browser client for the Learn and quiz pages. Uses the public URL and anon key from the environment;
 * there are no hard-coded fallbacks, so a missing variable fails clearly instead of hitting another project.
 */
export function createClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL
  const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
  if (!url || !key) throw new Error("NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_ANON_KEY must be set.")
  return createBrowserClient(url, key)
}
