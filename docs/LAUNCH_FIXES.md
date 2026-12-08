# Launch fixes (Stage 7 review)

This change set fixes findings E-02 to E-11 from the Stage 7 review. E-01 (package upgrades) is a
separate step below, because it must be tested on a Vercel preview.

## What changed

| Finding | Change |
| --- | --- |
| E-02 | `/api/devmode/generate` now uses Gemini directly. The proxy to a separate Python server (`ERRORLESS_AI_URL`) and the duplicate `/api/devmode` route are gone. |
| E-03 | Every paid AI call (debug, analyze, optimize, generate) has limits: 10 per minute and a daily cap per plan (free credits 10, Basic 40, Premium 120). The daily count lives in Supabase. |
| E-04 | Plan lists, FAQ, docs and the Dev Mode page no longer promise "permanent memory" or "priority processing". They say what is true: the last session is kept in this browser, and Premium has a higher daily limit. |
| E-05 | Analyze and Optimize send the Gemini key in a header, not the URL. |
| E-06 | When the AI fails, users get a clear error and can retry. No fake pattern-scan "analysis", no original code returned as "optimized", no setup instructions shown to customers. |
| E-07 | Convex code removed (`convex/`, its provider and the placeholder sync hook). It was not connected and had no sign-in checks. |
| E-09 | The Learn/quiz Supabase client uses `NEXT_PUBLIC_SUPABASE_URL` / `NEXT_PUBLIC_SUPABASE_ANON_KEY`, with no hard-coded project. The unused Supabase middleware helper is removed. |
| E-11 | Pricing cards show ₹209 / ₹419 for 30 days first. |

## After applying: three steps

1. **Supabase:** SQL editor → run `supabase/migrations/0003_ai_usage.sql`.
2. **Vercel env vars (optional):** `AI_DAILY_LIMIT_FREE`, `AI_DAILY_LIMIT_BASIC`, `AI_DAILY_LIMIT_PREMIUM`
   to change the daily caps. Check `GEMINI_MODEL` is a model your key can use. You can delete
   `ERRORLESS_AI_URL`, `NEXTAUTH_SECRET` and `NEXTAUTH_URL` if they are set.
3. **Learn/quiz pages:** make sure `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_ANON_KEY` are set.

## E-01: package upgrades (do on a branch, deploy a preview)

```bash
git checkout -b deps/security
npm uninstall convex @convex-dev/auth          # Convex code is gone
npm install next@^15.5.29 react@^19.2 react-dom@^19.2 @clerk/nextjs@latest zod@^3
npm audit fix
rm pnpm-lock.yaml                                # keep ONE lockfile; Vercel then uses npm
npm test && npm run build
git add -A && git commit -m "Security: upgrade Next.js, React, Clerk; one lockfile" && git push -u origin deps/security
```

On the Vercel preview, test: sign in and out, `/devmode` debug, analyze, generate, optimize (Premium),
a Razorpay **Test-mode** checkout, and `/ide`. Then merge.

If you prefer pnpm, delete `package-lock.json` instead and run the same upgrades with `pnpm add`.
