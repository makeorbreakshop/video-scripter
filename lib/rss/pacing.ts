// Even request pacing for scripts/rss-poll.ts. The peak request rate, not only the daily
// volume, is what a rate limiter sees: a tick that sends 2,000 feed requests in 45 s looks like
// a burst; the same 2,000 spread across the fetch window does not. Cadence and which channels
// are polled are unchanged; only the spacing between requests is.

export const PACING = {
  /** Use this share of the fetch window, leaving slack for slow responses at the end. */
  windowShare: 0.9,
  /** Never faster than this (ms between request starts). */
  minIntervalMs: 50,
  /** Without a run budget (manual runs): about 8 requests a second. */
  defaultIntervalMs: 125,
  /** Probe ticks are a handful of requests; space them well apart. */
  probeIntervalMs: 500,
  /** Each slot moves by up to +/- this share of the interval, so the spacing is not metronomic. */
  jitterShare: 0.25,
} as const;

export function paceIntervalMs(o: { count: number; windowMs: number | null; probing?: boolean }): number {
  if (o.probing) return PACING.probeIntervalMs;
  if (o.windowMs == null || o.windowMs <= 0 || o.count <= 0) return PACING.defaultIntervalMs;
  return Math.max(PACING.minIntervalMs, Math.floor((o.windowMs * PACING.windowShare) / o.count));
}

/** Slot k (0-based) start offset in ms from the pacer's start. Pure. */
export function slotOffsetMs(k: number, intervalMs: number, random: () => number = Math.random): number {
  const jitter = (random() * 2 - 1) * PACING.jitterShare * intervalMs;
  return Math.max(0, Math.round(k * intervalMs + jitter));
}

/** Shared by all fetch workers: each wait() claims the next slot and sleeps until it. */
export function createPacer(o: { count: number; windowMs: number | null; probing?: boolean },
  now: () => number = Date.now, sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms)),
  random: () => number = Math.random) {
  const intervalMs = paceIntervalMs(o);
  const start = now();
  let next = 0;
  return {
    intervalMs,
    async wait(): Promise<void> {
      const at = start + slotOffsetMs(next++, intervalMs, random);
      const ms = at - now();
      if (ms > 0) await sleep(ms);
    },
  };
}
