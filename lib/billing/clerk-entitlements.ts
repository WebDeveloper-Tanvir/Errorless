import { clerkClient } from "@clerk/nextjs/server"
import type { Entitlements } from "./service.ts"

/**
 * The entitlement the app already reads (publicMetadata.devmodePlan), plus devmodePlanUntil so access ends
 * on its own. Written ONLY here, after a verified payment. Accounts activated before billing existed have
 * no devmodePlanUntil and keep their access (see getDevmodePlan).
 */
export const clerkEntitlements: Entitlements = {
  async apply(userId, g) {
    const client = await clerkClient()
    const user = await client.users.getUser(userId)
    const m = user.publicMetadata ?? {}
    if (m.devmodePlan === g.planId && m.devmodePlanUntil === g.until) return
    await client.users.updateUserMetadata(userId, { publicMetadata: { devmodePlan: g.planId, devmodePlanSince: g.startDate, devmodePlanUntil: g.until } })
  },
  async revoke(userId) {
    const client = await clerkClient()
    await client.users.updateUserMetadata(userId, { publicMetadata: { devmodePlan: null, devmodePlanSince: null, devmodePlanUntil: null } })
  },
}
