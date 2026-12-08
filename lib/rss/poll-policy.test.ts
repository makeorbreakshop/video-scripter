import {
  RSS_POLICY as P,
  stateForLastUpload,
  intervalSecFor,
  isDue,
  backoffAfter,
  perRunCap,
  parseRssEntries,
  decodeEntities,
  isUpdatedSince,
  hasFeedBodyChanged,
  isNewUpload,
  shouldStoreSample,
  SAMPLE_HEARTBEAT_MS,
  LAST_SAMPLES_SQL,
  SEED_SUBSET_SQL,
  SEED_ALL_SQL,
  DUE_CHANNELS_SQL,
  STATE_COUNTS_SQL,
} from './poll-policy';

const NOW = new Date('2026-09-03T12:00:00Z');
const ago = (ms: number) => new Date(NOW.getTime() - ms);
const mins = (m: number) => m * 60_000;
const days = (d: number) => d * 86_400_000;
const hours = (h: number) => h * 3_600_000;

describe('channel state', () => {
  it('is active while the channel uploaded inside the dormancy window', () => {
    expect(stateForLastUpload(ago(days(1)), NOW)).toBe('active');
    expect(stateForLastUpload(ago(days(59)), NOW)).toBe('active');
    expect(stateForLastUpload(ago(days(61)), NOW)).toBe('dormant');
    expect(stateForLastUpload(null, NOW)).toBe('dormant');
    expect(P.dormantAfterDays).toBe(60);
  });

  it('active/woken poll every 15 min, dormant daily', () => {
    expect(intervalSecFor('active')).toBe(900);
    expect(intervalSecFor('woken')).toBe(900);
    expect(intervalSecFor('dormant')).toBe(86_400);
  });
});

describe('isDue', () => {
  it('polls a never-polled channel immediately', () => {
    expect(isDue({ rss_state: 'active', rss_last_polled: null }, NOW)).toBe(true);
    expect(isDue({ rss_state: 'dormant', rss_last_polled: null }, NOW)).toBe(true);
  });

  it('honours the per-state interval', () => {
    expect(isDue({ rss_state: 'active', rss_last_polled: ago(mins(16)) }, NOW)).toBe(true);
    expect(isDue({ rss_state: 'active', rss_last_polled: ago(mins(5)) }, NOW)).toBe(false);
    expect(isDue({ rss_state: 'dormant', rss_last_polled: ago(mins(60)) }, NOW)).toBe(false);
    expect(isDue({ rss_state: 'dormant', rss_last_polled: ago(days(2)) }, NOW)).toBe(true);
  });

  it('a WebSub-woken channel polls on the next tick', () => {
    expect(isDue({ rss_state: 'woken', rss_last_polled: null }, NOW)).toBe(true);
  });

  it('respects a live back-off and the widened interval behind it', () => {
    expect(isDue({ rss_state: 'active', rss_last_polled: ago(days(1)), rss_backoff_until: new Date(NOW.getTime() + mins(5)) }, NOW)).toBe(false);
    expect(isDue({ rss_state: 'active', rss_last_polled: ago(days(1)), rss_backoff_until: ago(mins(1)) }, NOW)).toBe(true);
    expect(isDue({ rss_state: 'active', rss_last_polled: ago(mins(20)), rss_interval_sec: 3600 }, NOW)).toBe(false);
  });
});

describe('backoffAfter', () => {
  it('resets on 200 and 304', () => {
    expect(backoffAfter(200, 'active', 3600, NOW)).toEqual({ intervalSec: null, backoffUntil: null });
    expect(backoffAfter(304, 'active', 3600, NOW)).toEqual({ intervalSec: null, backoffUntil: null });
  });

  it('doubles on 429 and 5xx, capped at 6 hours', () => {
    expect(backoffAfter(429, 'active', null, NOW).intervalSec).toBe(1800);
    expect(backoffAfter(503, 'active', 1800, NOW).intervalSec).toBe(3600);
    expect(backoffAfter(429, 'active', 5 * 3600, NOW).intervalSec).toBe(P.backoffCapSec);
    expect(backoffAfter(429, 'active', 99 * 3600, NOW).intervalSec).toBe(6 * 3600);
  });

  it('does not escalate a plain 404 past one cycle', () => {
    expect(backoffAfter(404, 'active', 3600, NOW).intervalSec).toBe(900);
  });
});

describe('perRunCap', () => {
  it('allocates enough capacity for the entire population within three ticks', () => {
    expect(perRunCap(52)).toBe(18);
    expect(perRunCap(5_853)).toBe(1_951);
    expect(perRunCap(1)).toBe(1);
    expect(perRunCap(0)).toBe(1);
  });

  it('retains the absolute safety ceiling', () => {
    const CORPUS = 5_853; // channel_rss_state, 2026-09-03
    expect(P.maxPerRun).toBeGreaterThan(CORPUS);
    expect(perRunCap(1_000_000)).toBe(P.maxPerRun);
  });
});

describe('shouldStoreSample (the change-based rss_samples rule)', () => {
  // Replaces the 30-day age gate. That gate wrote ~67K rows/hour (~200 MB/day) of mostly
  // repeated counts for young videos while discarding every reading for the back catalogue —
  // which is the population the long-tail fit has no data for.
  it('stores the first ever reading for a video', () => {
    expect(shouldStoreSample(null, 1000, NOW)).toBe(true);
    expect(shouldStoreSample(undefined, 1000, NOW)).toBe(true);
  });

  it('stores a reading whose count moved, however small the move', () => {
    expect(shouldStoreSample({ views: 1000, at: ago(mins(15)) }, 1001, NOW)).toBe(true);
    expect(shouldStoreSample({ views: 1000, at: ago(mins(1)) }, 999, NOW)).toBe(true);
  });

  it('skips a repeat of the count already on file inside 24h — the row that was pure noise', () => {
    expect(shouldStoreSample({ views: 1000, at: ago(mins(15)) }, 1000, NOW)).toBe(false);
    expect(shouldStoreSample({ views: 1000, at: ago(hours(23)) }, 1000, NOW)).toBe(false);
  });

  it('stores an unchanged count once a day, so a flat curve is evidence and not a gap', () => {
    expect(shouldStoreSample({ views: 1000, at: ago(hours(25)) }, 1000, NOW)).toBe(true);
    expect(shouldStoreSample({ views: 1000, at: ago(days(400)) }, 1000, NOW)).toBe(true);
    expect(SAMPLE_HEARTBEAT_MS).toBe(24 * 3_600_000);
  });

  it('keeps a dead 8-year-old at one row a day instead of 96, and a live video dense', () => {
    // 24 hours of 15-minute ticks (97 samples) on an unchanged count: only the heartbeats survive.
    let prev = { views: 500, at: ago(days(1) + mins(1)) };
    let stored = 0;
    for (let i = 0; i <= 96; i++) {
      const at = new Date(NOW.getTime() + i * mins(15));
      if (shouldStoreSample(prev, 500, at)) { stored++; prev = { views: 500, at }; }
    }
    expect(stored).toBe(2); // one at the start, one 24h later

    let live = { views: 0, at: ago(mins(15)) };
    let liveStored = 0;
    for (let i = 1; i <= 96; i++) {
      const at = new Date(NOW.getTime() + i * mins(15));
      if (shouldStoreSample(live, i * 37, at)) { liveStored++; live = { views: i * 37, at }; }
    }
    expect(liveStored).toBe(96);
  });

  it('stores the back catalogue too — no age gate any more', () => {
    // A 4-year-old video whose count moved is exactly the reading the long tail needs.
    expect(shouldStoreSample({ views: 100_000, at: ago(days(1.5)) }, 100_050, NOW)).toBe(true);
  });

  it('never stores a reading the feed did not carry', () => {
    expect(shouldStoreSample(null, null, NOW)).toBe(false);
    expect(shouldStoreSample({ views: 5, at: ago(mins(1)) }, undefined, NOW)).toBe(false);
  });

  it('stores when the stored reading has no count, or an undatable stamp', () => {
    expect(shouldStoreSample({ views: null, at: ago(mins(1)) }, 10, NOW)).toBe(true);
    expect(shouldStoreSample({ views: 10, at: 'not a date' }, 10, NOW)).toBe(true);
  });

  it('the last-reading lookup is one set-based query keyed on the feed video ids', () => {
    // rss_latest is trigger-maintained from rss_samples (one row per video). Reading the 2 GB
    // raw table here cost ~48 MB of cold reads per snapshot chunk (measured 2026-09-23).
    expect(LAST_SAMPLES_SQL).toContain('from rss_latest');
    expect(LAST_SAMPLES_SQL).toContain('= any($1::text[])');
    expect(LAST_SAMPLES_SQL).not.toContain('rss_samples');
  });
});

describe('parseRssEntries', () => {
  const xml = `<feed>
  <entry>
    <id>yt:video:XplV_L7gx6w</id>
    <yt:videoId>XplV_L7gx6w</yt:videoId>
    <yt:channelId>UCVUSDq6-oSpWAAPUppHFtZQ</yt:channelId>
    <title>I Built 2 Coffee Tables in 8 Hours</title>
    <published>2026-08-29T11:12:40+00:00</published>
    <updated>2026-09-03T09:06:25+00:00</updated>
    <media:group>
      <media:description>Boss vs Employee &amp;amp; more</media:description>
      <media:community>
        <media:starRating count="12129" average="5.00" min="1" max="5"/>
        <media:statistics views="985292"/>
      </media:community>
    </media:group>
  </entry>
  <entry>
    <yt:videoId>abcdefghijk</yt:videoId>
    <title>No stats here</title>
  </entry>
  <entry><title>no video id, skipped</title></entry>
</feed>`;

  it('reads id, title, description, timestamps and free stats', () => {
    const e = parseRssEntries(xml);
    expect(e).toHaveLength(2);
    expect(e[0].video_id).toBe('XplV_L7gx6w');
    expect(e[0].channel_id).toBe('UCVUSDq6-oSpWAAPUppHFtZQ');
    expect(e[0].title).toBe('I Built 2 Coffee Tables in 8 Hours');
    expect(e[0].description).toBe('Boss vs Employee &amp; more');
    expect(e[0].published).toBe('2026-08-29T11:12:40+00:00');
    expect(e[0].updated).toBe('2026-09-03T09:06:25+00:00');
    expect(e[0].views).toBe(985292);
    expect(e[0].likes).toBe(12129);
  });

  it('tolerates entries without stats and skips entries without a video id', () => {
    const e = parseRssEntries(xml);
    expect(e[1].views).toBeNull();
    expect(e[1].likes).toBeNull();
    expect(e[1].description).toBeNull();
  });

  it('decodes the entities YouTube escapes in titles', () => {
    expect(decodeEntities('Tom &amp; Jerry &quot;live&quot; &#39;26')).toBe(`Tom & Jerry "live" '26`);
    expect(decodeEntities('a &lt;b&gt; c')).toBe('a <b> c');
  });
});

describe('isUpdatedSince', () => {
  it('is true when the feed timestamp is newer than what we stored', () => {
    expect(isUpdatedSince('2026-09-03T09:06:25Z', '2026-09-01T00:00:00Z')).toBe(true);
    expect(isUpdatedSince('2026-09-03T09:06:25Z', '2026-09-03T09:06:25Z')).toBe(false);
    expect(isUpdatedSince('2026-09-03T09:06:25Z', null)).toBe(true);
    expect(isUpdatedSince(null, null)).toBe(false);
  });
});

describe('hasFeedBodyChanged (the unchanged-body rule)', () => {
  // A byte-identical feed means identical view/like counts too, so an rss_samples row would
  // duplicate the previous one. Nothing is written for the channel's videos on that poll.
  it('reports identical bodies without deciding whether heartbeat/evidence work is due', () => {
    expect(hasFeedBodyChanged('abc123', 'abc123')).toBe(false);
  });

  it('does the full poll whenever the body differs at all, including view-count-only changes', () => {
    expect(hasFeedBodyChanged('abc123', 'def456')).toBe(true);
  });

  it('does the full poll on the first ever sight of a channel', () => {
    expect(hasFeedBodyChanged(null, 'abc123')).toBe(true);
    expect(hasFeedBodyChanged(undefined, 'abc123')).toBe(true);
  });
});

describe('the 60-day dormancy rule end to end', () => {
  it('an active channel polls every 15 min and a dormant one gets a daily safety poll', () => {
    const active = { rss_state: stateForLastUpload(ago(days(3)), NOW), rss_last_polled: ago(mins(16)) } as const;
    expect(active.rss_state).toBe('active');
    expect(isDue(active, NOW)).toBe(true);
    expect(isDue({ ...active, rss_last_polled: ago(mins(13)) }, NOW)).toBe(false); // one minute scheduling slack

    const dormant = { rss_state: stateForLastUpload(ago(days(120)), NOW), rss_last_polled: ago(hours(25)) } as const;
    expect(dormant.rss_state).toBe('dormant');
    expect(isDue(dormant, NOW)).toBe(true);                                   // daily safety poll
    expect(isDue({ ...dormant, rss_last_polled: ago(hours(23)) }, NOW)).toBe(false);
  });

  it('a channel crossing the 60-day line flips active -> dormant, and a new upload flips it back', () => {
    expect(stateForLastUpload(ago(days(59.9)), NOW)).toBe('active');
    expect(stateForLastUpload(ago(days(60.1)), NOW)).toBe('dormant');
    expect(stateForLastUpload(ago(mins(1)), NOW)).toBe('active');
  });

  // A WebSub push writes rss_state='woken' and rss_last_polled=null (scripts/drain-touch-queue.ts).
  // Both halves matter: 'woken' must poll at the active cadence, and the null must make it due now.
  it('a WebSub push makes a dormant channel due on the very next tick at the active cadence', () => {
    expect(intervalSecFor('woken')).toBe(intervalSecFor('active'));
    expect(isDue({ rss_state: 'woken', rss_last_polled: null }, NOW)).toBe(true);
    expect(isDue({ rss_state: 'woken', rss_last_polled: ago(mins(16)) }, NOW)).toBe(true);
    expect(isDue({ rss_state: 'woken', rss_last_polled: ago(mins(2)) }, NOW)).toBe(false);
  });
});

describe('isNewUpload (what belongs in the touch queue)', () => {
  it('queues a genuinely new upload', () => {
    expect(isNewUpload(ago(hours(2)).toISOString(), NOW)).toBe(true);
    expect(isNewUpload(ago(days(6.9)).toISOString(), NOW)).toBe(true);
  });

  // The first full-corpus pass queued 17,864 ids; a 50-id sample was 94% Shorts/clips and 58%
  // older than a month. Old catalogue entries are a backfill question, not discovery.
  it('skips old catalogue entries the feed happens to still list', () => {
    expect(isNewUpload(ago(days(7.1)).toISOString(), NOW)).toBe(false);
    expect(isNewUpload(ago(days(400)).toISOString(), NOW)).toBe(false);
  });

  it('skips an entry with no published date rather than guessing', () => {
    expect(isNewUpload(null, NOW)).toBe(false);
    expect(isNewUpload(undefined, NOW)).toBe(false);
  });
});

describe('SQL shape', () => {
  it('the runtime queries can be restricted to watch_subset', () => {
    for (const sql of [DUE_CHANNELS_SQL, STATE_COUNTS_SQL]) {
      expect(sql).toContain('watch_subset');
      expect(sql).toContain('$1::boolean');
    }
    expect(SEED_SUBSET_SQL).toContain('watch_subset');
  });

  // The group-by-with-EXISTS form of the subset seed reads 98K blocks and takes 56 s on this
  // DB (measured 2026-09-03); the LATERAL form takes 7 ms. Guard the shape, not just the text.
  it('the subset seed drives off watch_subset through a lateral, never a corpus group-by', () => {
    expect(SEED_SUBSET_SQL).toContain('cross join lateral');
    expect(SEED_SUBSET_SQL).not.toContain('group by');
    expect(SEED_SUBSET_SQL).toContain('from watch_subset w');
    expect(SEED_ALL_SQL).toContain('with recursive channels');
    expect(SEED_ALL_SQL).toContain('select min(channel_id)');
    expect(SEED_ALL_SQL).toContain('left join lateral');
    expect(SEED_ALL_SQL).not.toContain('group by v.channel_id');
    expect(SEED_ALL_SQL).not.toContain('watch_subset');
  });
  it('the due query carries the cadences and orders by the stagger key', () => {
    expect(DUE_CHANNELS_SQL).toContain('900');
    expect(DUE_CHANNELS_SQL).toContain('86400');
    expect(DUE_CHANNELS_SQL).toContain('rss_backoff_until');
    expect(DUE_CHANNELS_SQL).toContain('order by c.rss_last_polled nulls first');
    // 'woken' must fall through to the active cadence in SQL too, not just in isDue()
    expect(DUE_CHANNELS_SQL).toContain("when c.rss_state = 'dormant' then 86400");
  });
  it('neither seed demotes a channel a WebSub push woke', () => {
    expect(SEED_SUBSET_SQL).toContain("rss_state = 'woken'");
    expect(SEED_ALL_SQL).toContain("rss_state = 'woken'");
  });
});

describe('unknownEntryPlan (a feed entry we have no video row for)', () => {
  const { unknownEntryPlan } = require('./poll-policy');
  const now = new Date('2026-09-03T18:17:00Z');

  it('queues a genuinely new upload AND keeps its launch-minute reading', () => {
    expect(unknownEntryPlan({ published: '2026-09-03T18:14:00Z', views: 412 }, now))
      .toEqual({ queue: true, sample: true });
  });

  it('keeps the reading for an old catalogue entry it will not queue', () => {
    // rss_samples has no FK to videos (live check 2026-09-04: only PRIMARY KEY (video_id, at)),
    // so a back-catalogue trace can be stored for a video we may never import.
    expect(unknownEntryPlan({ published: '2024-01-01T00:00:00Z', views: 900_000 }, now))
      .toEqual({ queue: false, sample: true });
  });

  it('stores nothing when the feed carried no view count', () => {
    expect(unknownEntryPlan({ published: '2026-09-03T18:14:00Z', views: null }, now))
      .toEqual({ queue: true, sample: false });
    expect(unknownEntryPlan({ published: '2026-09-03T18:14:00Z' }, now).sample).toBe(false);
  });

  it('treats a missing published date as not-news', () => {
    expect(unknownEntryPlan({ published: null, views: 5 }, now).queue).toBe(false);
  });
});

describe('collector completion and unknown samples', () => {
  test('unchanged unknown IDs dedupe just like known videos', () => {
    const { unknownEntryPlan } = require('./poll-policy');
    const now = new Date('2026-09-04T14:00:00Z');
    expect(unknownEntryPlan({ published: '2026-09-04T13:00:00Z', views: 10 }, now, { views: 10, at: now }).sample).toBe(false);
  });
  test('aborted snapshot never advances fetched channel hashes', () => {
    const { completedChannelRows } = require('./poll-policy');
    const rows = [{ channel_id: 'fetched' }, { channel_id: 'error' }];
    expect(completedChannelRows(rows, new Set(['fetched']), new Set())).toEqual([{ channel_id: 'error' }]);
    expect(completedChannelRows(rows, new Set(['fetched']), new Set(['fetched']))).toEqual(rows);
  });
});

test('scheduler jitter does not turn the third five-minute tick into a fourth', () => {
  expect(isDue({ rss_state: 'active', rss_last_polled: ago(mins(15) - 12_000) }, NOW)).toBe(true);
  expect(isDue({ rss_state: 'active', rss_last_polled: ago(mins(13)) }, NOW)).toBe(false);
  expect(isDue({ rss_state: 'dormant', rss_last_polled: ago(days(1) - 12_000) }, NOW)).toBe(false);
  expect(isDue({ rss_state: 'active', rss_interval_sec: 1800, rss_last_polled: ago(mins(30) - 12_000) }, NOW)).toBe(false);
});

describe('spreading the active set across its three five-minute ticks', () => {
  it('keeps a synchronized 6,419-channel start within tick capacity and polls each every 15 minutes', () => {
    const total = 6419;
    const channels = Array.from({length:total}, (_,id)=>({id,at:null as Date|null,seen:[] as number[]}));
    const cap = perRunCap(total);
    for(let tick=0;tick<9;tick++) {
      const now = new Date(NOW.getTime()+tick*300_000);
      const due = channels.filter(c=>isDue({rss_state:'active',rss_last_polled:c.at},now))
        .sort((a,b)=>(a.at?.getTime()??0)-(b.at?.getTime()??0)||a.id-b.id).slice(0,cap);
      // One third of the population per tick removes the measured all-channel IO burst.
      expect(due.length).toBeLessThanOrEqual(Math.ceil(total/3));
      for(const c of due) {c.at=now;c.seen.push(tick);}
    }
    for(const c of channels) {
      expect(c.seen).toHaveLength(3);
      expect(c.seen[1]-c.seen[0]).toBe(3);
      expect(c.seen[2]-c.seen[1]).toBe(3);
    }
  });
});

// ---------------------------------------------------------------- WebSub demotion (2026-09-06)
import { intervalSecFor as intervalSecFor2, RSS_POLICY as POLICY2, DUE_CHANNELS_SQL as DUE, rssSamplesEnabled, LEASED_INTERVAL_SQL, perRunCapSplit } from './poll-policy';

describe('poll cadence is set by the WebSub lease, not by the channel alone', () => {
  it('polls a channel with a verified lease once a day (2026-12-08 decision: push is the signal)', () => {
    expect(intervalSecFor2('active', true)).toBe(24 * 3600);
    expect(intervalSecFor2('woken', true)).toBe(24 * 3600);
  });

  it('keeps the 15-minute cadence when the lease is missing or unverified, so coverage never drops', () => {
    expect(intervalSecFor2('active', false)).toBe(15 * 60);
    expect(intervalSecFor2('woken', false)).toBe(15 * 60);
  });

  it('leaves dormant channels on their daily safety poll either way', () => {
    expect(intervalSecFor2('dormant', true)).toBe(24 * 3600);
    expect(intervalSecFor2('dormant', false)).toBe(24 * 3600);
  });

  it('defaults to the unleased cadence when nothing is known', () => {
    expect(intervalSecFor2('active')).toBe(POLICY2.activeIntervalSec);
  });

  it('the due-channel SQL applies the spread daily cadence to leased channels only', () => {
    expect(DUE).toMatch(/last_verified_at is not null/);
    expect(DUE).toMatch(/lease_expires_at > now\(\)/);
    expect(DUE).toContain(`when l.channel_id is not null then ${LEASED_INTERVAL_SQL}`);
    expect(LEASED_INTERVAL_SQL).toContain('hashtext(c.channel_id)');
    expect(DUE).toMatch(new RegExp(`else ${POLICY2.activeIntervalSec} end`));
  });

  it('sizes the tick for the split population', () => {
    // all 8,189 leased: ~57 a tick (2x the 28/tick a day needs), not 2,730
    expect(perRunCapSplit(0, 8189)).toBe(57);
    expect(perRunCapSplit(600, 8189)).toBe(200 + 57);
    expect(perRunCapSplit(0, 0)).toBe(1);
  });
});

describe('rss_samples writes are on unless explicitly disabled', () => {
  const prev = process.env.RSS_SAMPLES;
  afterEach(() => { if (prev === undefined) delete process.env.RSS_SAMPLES; else process.env.RSS_SAMPLES = prev; });

  it('is on by default', () => {
    delete process.env.RSS_SAMPLES;
    expect(rssSamplesEnabled()).toBe(true);
  });

  it('turns off with RSS_SAMPLES=0', () => {
    process.env.RSS_SAMPLES = '0';
    expect(rssSamplesEnabled()).toBe(false);
  });
});
