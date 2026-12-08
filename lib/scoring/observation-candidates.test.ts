import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ObservationCandidates } from './observation-candidates';

describe('ObservationCandidates local cache (2026-12-08 lock contention)', () => {
  let dir: string;
  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'obs-cand-')); });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('lets two writers on the same file put without "database is locked"', () => {
    const file = path.join(dir, 'c.sqlite');
    const a = new ObservationCandidates(file);
    const b = new ObservationCandidates(file);
    const rows = (n: number, p: string) => Array.from({ length: n }, (_, i) => ({ videoId: `${p}${i}`, sampledAt: new Date('2026-12-08T20:00:00Z'), views: i }));
    for (let i = 0; i < 5; i++) { a.putApi(rows(200, `a${i}-`)); b.putApi(rows(200, `b${i}-`)); }
    a.close(); b.close();
  });

  it('prunes at most once per interval, across instances', () => {
    const file = path.join(dir, 'c.sqlite');
    const a = new ObservationCandidates(file);
    const b = new ObservationCandidates(file);
    const t = Date.now() + 60 * 60_000;
    expect(a.pruneIfDue(t)).toBe(true);
    expect(b.pruneIfDue(t + 1000)).toBe(false);
    expect(b.pruneIfDue(t + ObservationCandidates.PRUNE_EVERY_MS + 1)).toBe(true);
    a.close(); b.close();
  });
});
