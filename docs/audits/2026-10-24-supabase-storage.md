# Video Scripter storage and egress decision — October 24, 2026

Checked at approximately noon ET using the direct PostgreSQL connection, Supabase host metrics, existing daily snapshots, worker wire-byte ledger and nightly archive logs. All sizes below use decimal GB unless explicitly marked MiB/GiB. No production data or settings changed.

## What reached 40, and why

The provisioned data volume expanded today between the 7:15 AM and 11:57 AM ET observations. Its filesystem capacity changed from 28.42 billion bytes (27,106 MiB) to 42.16 billion bytes (40,205 MiB), consistent with the reported 27 → 40 GB provisioned-disk step. Current filesystem used space is 25.48 GB (~60%), while PostgreSQL reports **22.91 GB of database data/indexes**. These measurements are different quantities; 40 is capacity, not 40 GB of video files.

Supabase documents 50% automatic expansion when usage reaches 90%. The observed step matches that mechanism. We did not capture the threshold-crossing instant or a provider resize event: this morning's earlier snapshot was ~84.5% used. Temporary files/WAL can raise instantaneous occupancy, but attributing this particular expansion to a specific query would be speculation. Cumulative temporary bytes are not simultaneous disk occupancy.

The database grew from 18.37 GB on October 13 to about 22.91 GB today. Roughly 3.03 GB of that increase was rss_samples (~67%). This is retained time-series data plus indexes, not an unexplained upload store.

| Largest relation | Approximate total size | Purpose |
| --- | ---: | --- |
| rss_samples | 11.59 GB | RSS view-count observations; ~35.5 million live rows |
| video_text | 2.31 GB | Descriptions, metadata and analysis text for ~1.32 million videos |
| videos | 1.59 GB | Video entities and indexes |
| video_obs_cache | 1.45 GB | Derived observations used for scoring/charts |
| view_snapshots | 1.25 GB | Historical API snapshots |
| view_samples | 1.16 GB | API observation time series |

rss_samples has just two indexes: a 3.67 GB primary key on (video_id, at), and a 0.68 GB timestamp index. Both have substantial recorded use; neither is an obvious unused-index deletion. Catalog bloat estimates are approximate and cannot justify an immediate multi-GB rewrite.

## Why retention has not stopped growth

Retention is working: last night's archive, thinning and snapshot steps all exited successfully. Thinning removed **1,381,148 rows**, with zero days skipped for an unverified archive. An autovacuum completed at 11:31 AM ET; the subsequent catalog estimate had zero RSS dead tuples. The old duplicated-text problem is not the present dominant cause: videos TOAST was only 8 KiB in today's snapshot.

Current policy retains native observations for four days, hourly through 14 days, daily through 60 days, then weekly. It additionally preserves the first six launch hours at native density and the first launch day hourly indefinitely, plus initial anchors. Weekly history also has no terminal expiry. This reduces density but is **not a fixed lifetime storage bound**, especially while the corpus grows.

The archive ledger records ~61.26 million RSS raw observations in ~4.84 GB of archived objects. Its last-thin counts still retain 17.18 million rows across 27 daily-tier days and 11.44 million across ten hourly-tier days, before recent dense data. These are ledger counts at thinning time, not a new full-table count or a fresh audit of every R2 object. Ordinary DELETE/VACUUM reuses internal space; it does not reliably return allocated disk to the provider.

The declared RSS budget was 8,000 MiB; actual is 11,049 MiB. The supposed plateau was too optimistic. Nine tables are over budget and two are undeclared at the 10 MiB threshold. Raising those ceilings would hide the issue, so they remain failing.

## Has egress improved?

Yes for the measured worker population. October 12 recorded 3.088 GB/day. Nine complete days after the October 13–14 changes (October 15–23) averaged **1.765 GB/day**, about **43% lower**, ranging 1.343–2.241 GB/day. Latest rolling 24 hours: **1.76 GB**. Workloads differ, so this is an observed reduction, not a controlled attribution experiment.

Largest current daily consumers: RSS 330 MB, observation materializer 323 MB, launch tracking 312 MB, archive 158 MB, scoring 144 MB and semantic processing 144 MB. Nightly exports were ~107 MB and fitting ~36 MB in that window.

The worker meter does not cover all Vercel/app consumers or every other project. Its PostgreSQL classification includes connections on standard database ports. It is a useful operational signal, not Supabase's invoice. **Whole-project and organization billed egress remain unverified.** Direct PostgreSQL does not provide the organization's billing ledger; the user requested finishing via direct access rather than dashboard sign-in.

The old guard also reported 63.5 GiB/day host transmit against an org-egress break-even. That comparison is wrong: host traffic includes internal traffic and WAL shipping. WAL generation was 69.6 GiB/day over the sampled interval. Neither host transmit nor host transmit minus WAL establishes billed client egress.

## Cost exposure

Under standard gp3 pricing with 8 GB included, a 40 GB provisioned disk costs approximately **(40−8) × $0.125 = $4/month** in disk overage. Going from 27 to 40 adds about **$1.63/month**, prorated by provisioned hours. This excludes plan, compute, add-ons, other projects and egress, and assumes the standard disk type. It is a pricing calculation, not a verified invoice line.

At 1.76 GB/day, these measured workers would produce ~52.8 GB in 30 days. If every byte were marginal uncached overage after the shared allowance, that is about **$4.75/month** at $0.09/GB. The allowance is organization-wide, so this cannot be treated as a guaranteed free allocation to Video Scripter or a ceiling on the total bill.

The disk expansion alone is not a runaway financial event. Persistent growth and write amplification deserve attention for reliability, I/O and future compute pressure. Historical October 13 billing evidence was for an older cycle and is not today's invoice.

## Recommendation

**Keep PostgreSQL for live application state; make historical observations genuinely cold. Do not undertake a Firebase rewrite to save the current disk increment.**

1. Use the existing R2 archive as the raw historical source, with verified manifests, checksums, immutable/correction-aware versions and tested restore. Keep a measured, explicitly bounded recent window in PostgreSQL, plus compact scoring anchors and current state. Before removing any older row, prove every scoring/training/chart reader can obtain equivalent data and that missing/corrupt archives fail safely. Existing R2 archives are active; this does not authorize a new provider cutover or lift the earlier migration hold.
2. Partition hot observation storage by time after rehearsing ingest, keys, triggers and correction behavior. Retire only verified archived partitions after preserving required compact anchors; this addresses physical space reuse and churn. Partitioning alone does not cap history or guarantee a smaller invoice. Avoid an emergency VACUUM FULL or blanket DELETE.
3. Apply an explicit expiry/size model to derived caches, completed queue payloads, feed events and description history. Preserve dedupe keys and user-visible history. The cache already grew to ~1.45 GB against a 650 MiB budget; benchmark a compact representation before changing reader semantics.
4. Verify a sustained seven-day operational budget and provider billing when available. Include raw counts/checksums, correction replay, score parity, rendered chart equivalence, cache loss recovery, bounded returned bytes, indexed EXPLAIN plans, peak temporary disk and restore rehearsal in the next migration's TDD acceptance contract.

Cloudflare R2 is already part of this project. Standard object storage is $0.015/GB-month with no egress fee, but PUT/GET operations cost money; it is not a SQL database. Batch immutable history objects instead of rewriting per-video histories on every observation. For perspective, moving 10 GB saves only about $1.10/month in nominal storage rates before operations and included allowances, and reducing used space does not automatically shrink provisioned disk.

If “cloud base” meant Firebase/Firestore: it bills document/index reads, writes and deletes as well as storage. This write-heavy relational pipeline would require substantial redesign and is not demonstrated cheaper. If leaving Supabase later becomes worthwhile, retaining PostgreSQL semantics on another managed PostgreSQL provider is a more natural evaluation than a document-database rewrite. No provider migration is justified by the 40 GB number alone.

## TDD work completed locally

Two reproductions failed before implementation: misleading host-transmit billing comparison, and absence of an expansion warning once utilization fell on the new disk. The local guard now labels internal-inclusive host traffic honestly, retains WAL diagnostics and measured client budgets, and reports a recent volume expansion. Replay of the real snapshots confirmed both outputs. **128 tests pass across five scoped suites**, including unchanged archive and retention behavior. Storage-budget violations remain visible.

Branch: codex/storage-audit-20261024 in ../vs-storage-audit, based on e987b0b. No merge, deployment, database deletion, paid changes or migration. These monitoring fixes improve diagnosis; they do not solve retention growth.

Evidence: evidence/2026-10-24-direct.json; evidence/2026-10-24-snapshots.json; evidence/2026-10-24-replay.json. TDD record: 2026-10-24-storage-tdd.md.

Sources checked October 24:
- https://supabase.com/docs/guides/platform/database-size
- https://supabase.com/docs/guides/platform/manage-your-usage/disk-size
- https://supabase.com/docs/guides/platform/billing-on-supabase
- https://developers.cloudflare.com/r2/pricing/
- https://firebase.google.com/docs/firestore/pricing
