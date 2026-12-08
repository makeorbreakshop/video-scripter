import {
  CLOSED, BREAKER_POLICY, tickPlan, shouldTrip, trip, afterProbe, afterPoll, openDurationMs,
  retryAfterMs, parseBreakerState, isBlockStatus,
} from './circuit-breaker';

const now = new Date('2026-12-08T20:00:00Z');
const mid = () => 0.5; // no jitter

describe('RSS feed circuit breaker (2026-12-08 IP-wide 403 block)', () => {
  it('treats 403 and 429 as a block, nothing else', () => {
    expect([403, 429].every(isBlockStatus)).toBe(true);
    expect([200, 304, 404, 500, null].some(isBlockStatus)).toBe(false);
  });

  it('trips only on a sample that is mostly blocked', () => {
    expect(shouldTrip({ total: 10, blocked: 10 })).toBe(false); // too early to judge
    expect(shouldTrip({ total: 20, blocked: 16 })).toBe(true);
    expect(shouldTrip({ total: 100, blocked: 10 })).toBe(false); // ordinary dead-channel noise
  });

  it('backs off exponentially to a 6 h cap', () => {
    expect([1, 2, 3, 4, 5, 6, 7].map((t) => openDurationMs(t, mid) / 60_000)).toEqual([15, 30, 60, 120, 240, 360, 360]);
    const lo = openDurationMs(1, () => 0), hi = openDurationMs(1, () => 1);
    expect(lo).toBe(12 * 60_000); expect(hi).toBe(18 * 60_000);
  });

  it('honours a longer Retry-After', () => {
    const s = trip(CLOSED, now, 'blocked', 3 * 3600_000, mid);
    expect(new Date(s.openUntil!).getTime() - now.getTime()).toBe(3 * 3600_000);
    expect(retryAfterMs('120', now)).toBe(120_000);
    expect(retryAfterMs(new Date(now.getTime() + 60_000).toUTCString(), now)).toBe(60_000);
    expect(retryAfterMs('soon', now)).toBeNull();
  });

  it('sends nothing while open, probes after, and closes into a ramp on a good probe', () => {
    const open = trip(CLOSED, now, 'blocked', null, mid);
    expect(tickPlan(open, new Date(now.getTime() + 60_000)).action).toBe('skip');
    expect(tickPlan(open, new Date(now.getTime() + 16 * 60_000)).action).toBe('probe');
    const closed = afterProbe(open, now, { total: 10, ok: 9, blocked: 1 });
    expect(closed.mode).toBe('closed'); expect(closed.trips).toBe(0);
    expect(tickPlan(closed, now)).toEqual({ action: 'poll', capShare: BREAKER_POLICY.rampCapShare });
    let s = closed;
    for (let i = 0; i < BREAKER_POLICY.rampTicks; i++) s = afterPoll(s);
    expect(tickPlan(s, now)).toEqual({ action: 'poll', capShare: 1 });
  });

  it('re-opens for longer on a failed probe', () => {
    const open = trip(CLOSED, now, 'blocked', null, mid);
    const again = afterProbe(open, now, { total: 10, ok: 0, blocked: 10 }, null, mid);
    expect(again.trips).toBe(2);
    expect(new Date(again.openUntil!).getTime() - now.getTime()).toBe(30 * 60_000);
    expect(again.openedAt).toBe(open.openedAt);
  });

  it('starts closed on a missing or corrupt state file', () => {
    expect(parseBreakerState(null)).toEqual(CLOSED);
    expect(parseBreakerState('{nope')).toEqual(CLOSED);
  });
});
