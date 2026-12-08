import { paceIntervalMs, slotOffsetMs, createPacer, PACING } from './pacing';

describe('RSS request pacing (2026-12-08)', () => {
  it('spreads a full tick across the fetch window', () => {
    // 2,000 channels over the 128 s window: one every ~57 ms (~17/s), not a 45/s burst
    expect(paceIntervalMs({ count: 2000, windowMs: 128_250 })).toBe(57);
    expect(paceIntervalMs({ count: 500, windowMs: 128_250 })).toBe(230);
  });
  it('never goes faster than the floor, and has sane defaults', () => {
    expect(paceIntervalMs({ count: 100_000, windowMs: 128_000 })).toBe(PACING.minIntervalMs);
    expect(paceIntervalMs({ count: 10, windowMs: null })).toBe(PACING.defaultIntervalMs);
    expect(paceIntervalMs({ count: 10, windowMs: 100_000, probing: true })).toBe(PACING.probeIntervalMs);
  });
  it('places slots evenly with bounded jitter', () => {
    expect(slotOffsetMs(10, 100, () => 0.5)).toBe(1000);
    expect(slotOffsetMs(10, 100, () => 0)).toBe(975);
    expect(slotOffsetMs(10, 100, () => 1)).toBe(1025);
    expect(slotOffsetMs(0, 100, () => 0)).toBe(0);
  });
  it('hands concurrent workers consecutive slots', async () => {
    let t = 0;
    const slept: number[] = [];
    const p = createPacer({ count: 4, windowMs: 400 / PACING.windowShare }, () => t, async (ms) => { slept.push(ms); }, () => 0.5);
    await Promise.all([p.wait(), p.wait(), p.wait(), p.wait()]);
    expect(p.intervalMs).toBe(100);
    expect(slept).toEqual([100, 200, 300]); // slot 0 starts at once
  });
});
