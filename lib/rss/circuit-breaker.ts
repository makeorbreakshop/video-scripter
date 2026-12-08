// Feed-wide circuit breaker for scripts/rss-poll.ts. Pure decisions; the poller does the I/O.
//
// WHY (2026-12-08): from 2:42 PM ET every feed request got Google's "Sorry..." 403 page, an
// IP-level block, not a per-channel answer. The per-channel backoff (poll-policy backoffAfter)
// treats a 403 as "this channel moved" and retries it next cycle, so the poller kept sending
// ~2,700 requests every five minutes into the block, which is the behaviour that prolongs one.
//
// The breaker sits above the per-channel policy:
//   closed    — normal polling. If a tick's first responses are mostly 403/429, it TRIPS: the
//               rest of the tick is abandoned and those channels stay due.
//   open      — no feed requests at all until openUntil. Each consecutive trip doubles the wait
//               (15 min, 30, 1 h, 2 h, 4 h, capped at 6 h) with +/-20 % jitter, and never
//               shorter than a Retry-After the block sent.
//   half-open — after openUntil, one tick sends a small probe (PROBE_CHANNELS at low
//               concurrency). Mostly OK closes the breaker and polling resumes at a reduced
//               cap for RAMP_TICKS ticks; still blocked re-opens it with the next, longer wait.
//
// WebSub stays the primary upload signal throughout: a channel with a verified lease is only on
// the daily RSS fallback anyway, so an open breaker delays fallback reads, not detection.

export type BreakerMode = 'closed' | 'open' | 'half-open';

export interface BreakerState {
  mode: BreakerMode;
  /** Consecutive trips without a successful probe in between. */
  trips: number;
  openedAt: string | null;
  openUntil: string | null;
  lastReason: string | null;
  /** Ticks left at the reduced cap after the breaker closes. */
  rampTicksLeft: number;
}

export const BREAKER_POLICY = {
  /** Judge a tick once this many responses are in. */
  minSample: 20,
  /** Trip when at least this share of the sample is a block (403/429). */
  tripShare: 0.8,
  baseOpenMs: 15 * 60_000,
  maxOpenMs: 6 * 60 * 60_000,
  jitter: 0.2,
  probeChannels: 10,
  probeConcurrency: 2,
  /** A probe closes the breaker when at least this share of it is OK (200/304). */
  probeOkShare: 0.7,
  rampTicks: 3,
  /** Share of the normal per-run cap used while ramping back up. */
  rampCapShare: 0.25,
} as const;

export const CLOSED: BreakerState = {
  mode: 'closed', trips: 0, openedAt: null, openUntil: null, lastReason: null, rampTicksLeft: 0,
};

export function isBlockStatus(status: number | null | undefined): boolean {
  return status === 403 || status === 429;
}

export function parseBreakerState(text: string | null | undefined): BreakerState {
  if (!text) return { ...CLOSED };
  try {
    const s = JSON.parse(text);
    if (s && (s.mode === 'closed' || s.mode === 'open' || s.mode === 'half-open')) return { ...CLOSED, ...s };
  } catch { /* corrupt file: start closed */ }
  return { ...CLOSED };
}

/** What this tick may do, given the stored state. */
export function tickPlan(state: BreakerState, now: Date):
  | { action: 'skip'; until: Date }
  | { action: 'probe' }
  | { action: 'poll'; capShare: number } {
  if (state.mode === 'open' && state.openUntil && new Date(state.openUntil).getTime() > now.getTime()) {
    return { action: 'skip', until: new Date(state.openUntil) };
  }
  if (state.mode === 'open' || state.mode === 'half-open') return { action: 'probe' };
  return { action: 'poll', capShare: state.rampTicksLeft > 0 ? BREAKER_POLICY.rampCapShare : 1 };
}

/** Running tally inside a tick: should the rest of the fetch be abandoned? */
export function shouldTrip(tally: { total: number; blocked: number }): boolean {
  return tally.total >= BREAKER_POLICY.minSample && tally.blocked / tally.total >= BREAKER_POLICY.tripShare;
}

/** Retry-After as milliseconds (delta-seconds or HTTP date), or null. */
export function retryAfterMs(header: string | null | undefined, now: Date): number | null {
  if (!header) return null;
  const secs = Number(header);
  if (Number.isFinite(secs) && secs >= 0) return secs * 1000;
  const at = Date.parse(header);
  return Number.isNaN(at) ? null : Math.max(0, at - now.getTime());
}

export function openDurationMs(trips: number, random: () => number = Math.random): number {
  const base = Math.min(BREAKER_POLICY.baseOpenMs * 2 ** Math.max(0, trips - 1), BREAKER_POLICY.maxOpenMs);
  const j = 1 + (random() * 2 - 1) * BREAKER_POLICY.jitter;
  return Math.round(base * j);
}

export function trip(state: BreakerState, now: Date, reason: string, retryAfter: number | null = null,
  random: () => number = Math.random): BreakerState {
  const trips = state.trips + 1;
  const ms = Math.max(openDurationMs(trips, random), retryAfter ?? 0);
  return {
    mode: 'open', trips, openedAt: state.mode === 'closed' ? now.toISOString() : (state.openedAt ?? now.toISOString()),
    openUntil: new Date(now.getTime() + ms).toISOString(), lastReason: reason, rampTicksLeft: 0,
  };
}

/** After a probe tick. */
export function afterProbe(state: BreakerState, now: Date, tally: { total: number; ok: number; blocked: number },
  retryAfter: number | null = null, random: () => number = Math.random): BreakerState {
  if (tally.total > 0 && tally.ok / tally.total >= BREAKER_POLICY.probeOkShare) {
    return { ...CLOSED, rampTicksLeft: BREAKER_POLICY.rampTicks };
  }
  return trip(state, now, `probe: ${tally.blocked}/${tally.total} blocked, ${tally.ok} ok`, retryAfter, random);
}

/** After a normal (closed) tick that did not trip. */
export function afterPoll(state: BreakerState): BreakerState {
  return state.rampTicksLeft > 0 ? { ...state, rampTicksLeft: state.rampTicksLeft - 1 } : state;
}
