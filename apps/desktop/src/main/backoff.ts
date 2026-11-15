/**
 * Crash-restart backoff for utility processes (supervisor.ts): each restart within the last minute doubles the delay,
 * 0.5 s → 1 s → 2 s … capped at 10 s. Returns the pruned history including this restart.
 */
export function nextRestart(history: readonly number[], now: number): { history: number[]; delay: number } {
  const recent = history.filter((t) => now - t < 60000)
  recent.push(now)
  return { history: recent, delay: Math.min(10000, 500 * 2 ** (recent.length - 1)) }
}
