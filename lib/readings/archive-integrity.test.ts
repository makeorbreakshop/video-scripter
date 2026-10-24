const mockObjects = new Map<string, Buffer>();
jest.mock('@aws-sdk/client-s3', () => ({
  S3Client: jest.fn().mockImplementation(() => ({ send: async (cmd: any) => {
    if (cmd.kind === 'put') { mockObjects.set(cmd.input.Key, Buffer.from(cmd.input.Body)); return {}; }
    const bytes = mockObjects.get(cmd.input.Key);
    if (!bytes) throw Object.assign(new Error('missing'), { name: 'NoSuchKey' });
    return { ContentLength: bytes.length, Body: (async function* () { yield bytes; })() };
  } })),
  PutObjectCommand: class { kind = 'put'; constructor(public input: any) {} },
  GetObjectCommand: class { kind = 'get'; constructor(public input: any) {} },
}));
import { writeReadingsDay, readReadingsDay, verifyReadingsDay, openReadingsDayWriter } from './archive';
import { observationStateFromRows } from '../scoring/observation-bootstrap';
import { observationsFromState } from '../scoring/observation-state';
const cfg = { accountId: 'test', accessKeyId: 'test', secretAccessKey: 'test', bucket: 'test' };
const day = '2026-09-01';
const rows = [
  { video_id: 'v', at: `${day}T01:00:00.000Z`, views: 120, likes: 4, source: 'rss' as const,
    time_basis: 'rss', model_eligible: false, conflicted: true, received_at: `${day}T01:02:00.000Z` },
  { video_id: 'v', at: `${day}T02:00:00.000Z`, views: 130, likes: null, source: 'rss' as const,
    time_basis: null, model_eligible: true, conflicted: false, received_at: null },
];
beforeEach(() => mockObjects.clear());
test('a real Parquet archive restores every scoring-relevant field', async () => {
  await writeReadingsDay(cfg, 'rss', day, rows);
  expect(await readReadingsDay(cfg, 'rss', day)).toEqual(rows);
});
test('restoring the archive preserves the actual scoring observation output', async () => {
  await writeReadingsDay(cfg, 'rss', day, rows);
  const restored = (await readReadingsDay(cfg, 'rss', day))!;
  const score = (rs: any[]) => observationsFromState(observationStateFromRows('v', `${day}T00:00:00Z`, rs), Date.parse(`${day}T03:00:00Z`));
  expect(score(restored)).toEqual(score(rows));
});
test.each([
  { model_eligible: true }, { conflicted: false }, { received_at: `${day}T01:03:00.000Z` },
  { likes: 5 }, { time_basis: 'changed' },
])('verification rejects changed metadata %j despite identical ids/times/views', async patch => {
  await writeReadingsDay(cfg, 'rss', day, rows);
  const changed = [{ ...rows[0], ...patch }, rows[1]];
  expect((await verifyReadingsDay(cfg, 'rss', day, changed)).ok).toBe(false);
});
test('streaming writer and whole-day writer both round trip metadata', async () => {
  const writer = await openReadingsDayWriter(cfg, 'rss', day);
  await writer.push(rows.slice(0,1)); await writer.push(rows.slice(1)); await writer.finish();
  expect(await readReadingsDay(cfg, 'rss', day)).toEqual(rows);
  expect((await verifyReadingsDay(cfg, 'rss', day, rows)).ok).toBe(true);
});

test('streaming and whole-day receipts prove the same full payload, including flags', async () => {
  const whole = await writeReadingsDay(cfg, 'rss', day, rows);
  const writer = await openReadingsDayWriter(cfg, 'rss', day);
  await writer.push(rows.slice(0, 1)); await writer.push(rows.slice(1));
  const streamed = await writer.finish();
  expect(streamed.payloadChecksum).toMatch(/^[a-f0-9]{64}$/);
  expect(streamed.payloadChecksum).toBe(whole.payloadChecksum);
  const changed = await writeReadingsDay(cfg, 'rss', day, [{ ...rows[0], model_eligible: true }, rows[1]]);
  expect(changed.checksum).toBe(whole.checksum); // compatibility for existing ledger entries
  expect(changed.payloadChecksum).not.toBe(whole.payloadChecksum);
});

test('bounded live source fixture survives Parquet with identical scoring outputs', async () => {
  const fixture = require('../../docs/audits/evidence/2026-10-24-archive-sample.json');
  expect(fixture.rows).toHaveLength(100);
  const actual = fixture.rows.map((r: any) => ({ ...r, views: r.views == null ? null : Number(r.views),
    likes: r.likes == null ? null : Number(r.likes) }));
  await writeReadingsDay(cfg, 'rss', day, actual);
  const restored = (await readReadingsDay(cfg, 'rss', day))!;
  expect(restored).toEqual(actual);
  for (const video of fixture.videos) {
    const score = (rs: any[]) => observationsFromState(observationStateFromRows(video.id, video.published_at,
      rs.filter(r => r.video_id === video.id)), Date.parse('2026-10-24T16:00:00Z'));
    expect(score(restored)).toEqual(score(actual));
  }
});

test('new archive index persists its full-payload receipt for future restore verification', async () => {
  const written = await writeReadingsDay(cfg, 'rss', day, rows);
  const index = JSON.parse(mockObjects.get(`readings/source=rss/day=${day}/index.json`)!.toString());
  expect(index.payloadChecksum).toBe(written.payloadChecksum);
  expect(index.payloadVersion).toBe(1);
});
