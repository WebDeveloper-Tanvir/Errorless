import { ExecFailure } from "./types.ts"

/** In-process concurrency guard: global and per-user slots. Per server instance. */
export function createGuard(maxGlobal: number, maxPerUser: number) {
  let total = 0
  const per = new Map<string, number>()
  return {
    acquire(user: string): () => void {
      const mine = per.get(user) ?? 0
      if (mine >= maxPerUser) throw new ExecFailure("busy", `You already have ${maxPerUser} run${maxPerUser === 1 ? "" : "s"} in progress. Wait for it to finish or press Stop.`, true, 429)
      if (total >= maxGlobal) throw new ExecFailure("busy", "The execution service is busy. Try again in a few seconds.", true, 503)
      total++; per.set(user, mine + 1)
      let done = false
      return () => {
        if (done) return
        done = true
        total--
        const n = (per.get(user) ?? 1) - 1
        if (n <= 0) per.delete(user); else per.set(user, n)
      }
    },
    stats: () => ({ active: total }),
  }
}
