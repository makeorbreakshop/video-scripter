import { buildGuardReport, parseDiskMetrics, DISK_WARN_DAYS } from './storage-guard';
import type { StorageSnapshot, RelationSize } from './storage-contract';

const MB = 1024 * 1024;
const rel = (name: string, mb: number, o: Partial<RelationSize> = {}): RelationSize => ({
  name, kind: 'r', totalBytes: mb * MB, heapBytes: mb * MB, toastBytes: 0, indexBytes: 0,
  liveTuples: 1, deadTuples: 0, estBloatPct: 0, ...o,
});
const SIZE = 28_422_983_680;
const snap = (day: number, usedMb: number, rels: RelationSize[]): StorageSnapshot => ({
  at: new Date(Date.UTC(2026, 8, day, 11)).toISOString(), dbBytes: 0,
  disk: { sizeBytes: SIZE, availBytes: SIZE - usedMb * MB }, relations: rels,
});

describe('the daily guard report', () => {
  it('is clean when every table is within contract and the disk has months of room', () => {
    const r = buildGuardReport([snap(19, 10_000, [rel('videos', 4000)]), snap(26, 10_070, [rel('videos', 4010)])], [], []);
    expect(r.status).toBe('pass');
    expect(r.alerts).toEqual([]);
    expect(r.summary).toMatch(/disk 37 % of 27,106 MB/);
  });

  it('warns when the disk will reach the 90 % autoscale trigger within the warning window', () => {
    // The 2026-09 trajectory: ~400 MB/day with 17 GB of 27 GB used.
    const r = buildGuardReport([snap(19, 14_300, []), snap(26, 17_100, [])], [], []);
    expect(r.status).toBe('warn');
    expect(r.alerts.join('\n')).toMatch(/90 % autoscale trigger in 18 days at 400 MB\/day/);
    expect(DISK_WARN_DAYS).toBeGreaterThanOrEqual(30);
  });

  it('carries contract, growth and job alerts through', () => {
    const r = buildGuardReport(
      [snap(19, 10_000, [rel('video_score_history', 1392)]), snap(26, 10_000, [rel('video_score_history', 1392), rel('new_log', 50)])],
      [], [{ kind: 'ledger', job: 'null-video-text', everyHours: 24, maxSilentRuns: 3 }],
      new Date(Date.UTC(2026, 8, 26, 12)));
    const all = r.alerts.join('\n');
    expect(all).toMatch(/video_score_history is 1,392 MB/);
    expect(all).toMatch(/new_log is 50 MB and has no storage contract/);
    expect(all).toMatch(/null-video-text: no outcome ever recorded/);
    expect(r.status).toBe('warn');
  });

  it('says so when the disk metrics could not be read — a blind guard is not a passing guard', () => {
    const s = { ...snap(26, 0, []), disk: null };
    const r = buildGuardReport([s], [], []);
    expect(r.alerts.join('\n')).toMatch(/disk metrics unavailable/);
  });
});

describe('reading the data volume from the Prometheus text', () => {
  const text = [
    '# HELP node_filesystem_avail_bytes x',
    'node_filesystem_avail_bytes{device="/dev/nvme0n1p2",fstype="ext4",mountpoint="/"} 3.38e+09',
    'node_filesystem_avail_bytes{device="/dev/nvme1n1",fstype="ext4",mountpoint="/data"} 1.1277623296e+10',
    'node_filesystem_size_bytes{device="/dev/nvme1n1",fstype="ext4",mountpoint="/data"} 2.842298368e+10',
    'node_filesystem_size_bytes{device="/dev/nvme0n1p2",fstype="ext4",mountpoint="/"} 1.03e+10',
  ].join('\n');

  it('takes the /data mount, not the root filesystem', () => {
    expect(parseDiskMetrics(text)).toEqual({ sizeBytes: 28_422_983_680, availBytes: 11_277_623_296 });
  });

  it('returns null when the mount is missing', () => {
    expect(parseDiskMetrics('node_cpu_seconds_total 1')).toBeNull();
  });
});

describe('temp-file spills', () => {
  const GB = 1024 ** 3;
  const t = (day: number, tempGb: number): StorageSnapshot => ({ ...snap(day, 10_000, []), tempBytes: tempGb * GB });

  it('reports the daily spill rate and stays quiet below the threshold', () => {
    const r = buildGuardReport([t(25, 100), t(26, 103.5)], [], []);
    expect(r.summary).toMatch(/temp spills 3\.5 GB\/day/);
    expect(r.alerts).toEqual([]);
  });

  it('alerts above it', () => {
    const r = buildGuardReport([t(25, 100), t(26, 160)], [], []);
    expect(r.alerts.join(' ')).toMatch(/temp-file spills 60\.0 GB\/day/);
  });

  it('does not page on temp that no query family accounts for (transient, not disk)', () => {
    const fam = (t: number) => [{ queryid: '1', label: 'x', calls: 1, rows: 0, tempBytes: t * GB, walBytes: 0 }];
    const r = buildGuardReport([{ ...t(25, 100), statements: fam(0) }, { ...t(26, 160), statements: fam(1) }], [], []);
    expect(r.alerts.join(' ')).not.toMatch(/temp-file/);
    expect(r.summary).toMatch(/temp spills 60\.0 GB\/day \(1\.0 attributed\)/);
  });

  it('ignores an interval across a stats reset', () => {
    const r = buildGuardReport([t(25, 900), t(26, 2)], [], []);
    expect(r.alerts).toEqual([]);
  });
});

describe('per-day deltas over a ~24 h window, attributed to query families (2026-09-28)', () => {
  const GB = 1024 ** 3;
  const at = (h: number) => new Date(Date.UTC(2026, 8, 27, 11) + h * 3_600_000).toISOString();
  const s = (h: number, o: Partial<StorageSnapshot>): StorageSnapshot => ({
    at: at(h), dbBytes: 0, disk: { sizeBytes: SIZE, availBytes: SIZE / 2 }, relations: [], ...o });

  it('measures against the snapshot nearest 24 h earlier, not merely the previous one', () => {
    // A manual run 2 h after the daily one used to make "per day" an extrapolated 2 h.
    const snaps = [s(0, { tempBytes: 0 }), s(22, { tempBytes: 10 * GB }), s(24, { tempBytes: 12 * GB })];
    const r = buildGuardReport(snaps, [], []);
    expect(r.summary).toMatch(/temp spills 12\.0 GB\/day/);
  });

  it('names the query families behind temp spills, WAL and rows', () => {
    const st = (id: string, label: string, temp: number, wal: number, rows: number) => ({ queryid: id, label, tempBytes: temp, walBytes: wal, rows, calls: 1 });
    const snaps = [
      s(0, { tempBytes: 0, walBytes: 0, transmitBytes: 0, statements: [st('1', 'launch enroll', 0, 0, 0), st('2', 'cache upsert', 0, 0, 0)] }),
      s(24, { tempBytes: 30 * GB, walBytes: 50 * GB, transmitBytes: 60 * GB,
              statements: [st('1', 'launch enroll', 25 * GB, 1 * GB, 100), st('2', 'cache upsert', 5 * GB, 40 * GB, 5_000_000)] }),
    ];
    const r = buildGuardReport(snaps, [], []);
    const all = r.alerts.join('\n');
    expect(all).toMatch(/temp-file spills 30\.0 GB\/day attributed.*launch enroll 25\.0 GB/);
    expect(all).toMatch(/WAL 50\.0 GB\/day.*cache upsert 40\.0 GB/);
    expect(r.summary).toMatch(/host transmit 60\.0 GB\/day \(includes internal traffic; not billed egress\)/);
  });

  it('skips a counter that went backwards (stats reset) instead of reporting a negative rate', () => {
    const r = buildGuardReport([s(0, { walBytes: 10 * GB }), s(24, { walBytes: 1 * GB })], [], []);
    expect(r.alerts.join(' ')).not.toMatch(/WAL/);
  });
});

describe('reading the transmit counter from the Prometheus text', () => {
  it('sums non-loopback interfaces', async () => {
    const { parseTransmitBytes } = await import('./supabase-metrics');
    const text = ['node_network_transmit_bytes_total{device="ens5"} 1.2e+12',
                  'node_network_transmit_bytes_total{device="lo"} 9e+12'].join('\n');
    expect(parseTransmitBytes(text)).toBe(1.2e12);
    expect(parseTransmitBytes('x 1')).toBeNull();
  });
});

describe('client egress in the daily report (lib/ops/egress-meter.ts ledger)', () => {
  const now = new Date(Date.UTC(2026, 8, 26, 12));
  const snaps = [snap(19, 10_000, []), snap(26, 10_010, [])];
  const e = (job: string, hoursAgo: number, postgres: number) => ({
    job, script: job, pid: 1, from: new Date(now.getTime() - hoursAgo * 3.6e6 - 60_000).toISOString(),
    at: new Date(now.getTime() - hoursAgo * 3.6e6).toISOString(), postgres, supabaseHttp: 0, other: 0, connections: 1 });

  it('reports the last 24 h of metered egress and pages over the total and per-job budgets', () => {
    const r = buildGuardReport(snaps, [], [], now, [e('score', 1, 2.5e9), e('rss-poll', 2, 0.9e9), e('rss-poll', 30, 50e9)]);
    expect(r.summary).toMatch(/client egress 3\.40 GB\/day \(score 2\.50, rss-poll 0\.90\)/);
    expect(r.alerts.some((a) => /^client egress 3\.40 GB\/day \(budget 3\.00\)/.test(a))).toBe(true);
    expect(r.alerts.some((a) => /^score: client egress 2\.50 GB\/day/.test(a))).toBe(true);
  });

  it('is quiet under budget, and pages when the meter has gone silent', () => {
    expect(buildGuardReport(snaps, [], [], now, [e('score', 1, 0.2e9)]).alerts).toEqual([]);
    expect(buildGuardReport(snaps, [], [], now, []).alerts[0]).toMatch(/no meter records/);
  });
});

describe('storage cost interpretation regression (October 24)', () => {
  it('does not compare backup/network traffic to the billed egress allowance', () => {
    const GB = 1024 ** 3;
    const r = buildGuardReport([
      { ...snap(25, 10_000, []), transmitBytes: 0, walBytes: 0 },
      { ...snap(26, 10_010, []), transmitBytes: 63.5 * GB, walBytes: 69.6 * GB },
    ], [], []);
    expect(r.alerts.join(' ')).not.toMatch(/network transmit.*(?:break-even|org egress)/);
    expect(r.alerts.join(' ')).toMatch(/WAL 69\.6 GB\/day/);
    expect(r.summary).toMatch(/host transmit 63\.5 GB\/day \(includes internal traffic; not billed egress\)/);
  });

  it('calls out a recent expansion even though the larger volume is only 60 percent used', () => {
    const before = snap(25, 23_000, []);
    const after = { ...snap(26, 24_000, []), disk: { sizeBytes: 40_000 * MB, availBytes: 16_000 * MB } };
    const r = buildGuardReport([after, before], [], [], new Date(after.at));
    expect(r.alerts.join(' ')).toMatch(/data volume expanded from 27,106 to 40,000 MB/);
    expect(r.alerts.join(' ')).toMatch(/does not mean data growth stopped/);
  });

  it('does not repeat old resize events beyond the seven-day reporting window', () => {
    const before = snap(18, 23_000, []);
    const expanded = { ...snap(19, 24_000, []), disk: { sizeBytes: 40_000 * MB, availBytes: 16_000 * MB } };
    const latest = { ...expanded, at: snap(27, 0, []).at };
    expect(buildGuardReport([before, expanded, latest], [], [], new Date(latest.at)).alerts.join(' ')).not.toMatch(/expanded/);
  });
});
