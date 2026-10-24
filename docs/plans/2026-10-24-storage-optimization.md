---
title: Reduce Video Scripter storage safely
status: active
artifact_readiness: implementation-ready
execution: code
---
## Outcome
Deploy verified monitoring corrections, preserve archive recovery semantics, and reclaim proven physical index waste without changing raw observations or scoring. Qualify cold-history retirement separately; do not remove source rows while reader parity is unproved.
## Non-goals and protected behavior
Preserve collection cadence, all raw values, timestamps, eligibility/correction fields, chart behavior and scoring. No Firebase rewrite, paid tier change or unrelated project changes.
## Prior Learnings
October 24 audit: RSS11.59GB; two used indexes total4.35GB; active retention still grows. The generic archive decoder drops model_eligible/conflicted/received_at; narrow legacy checksum cannot validate recovery equivalence. Existing day archives are mutable under same-count corrections, and recovery/training still have rawSQL readers.
## Key Decisions
User's “Do it” authorizes the recommended optimization and scoped rollout. Use direct connection. Keep production edits scoped against exact source hashes and back up deployed files. Cold eviction must fail closed until all readers/restore proof are established; no arbitrary shorter retention.
## Acceptance Contract
Existing monitor regression128tests; actual Parquet round trip preserves scoring fields; full-payload digest rejects changed flags/likes/timestamps even when legacy checksum matches. Any index reclaim requires measured leaf-density waste, at least2x index-size free space, valid unique original index, bounded lock/build duration, concurrent rebuild, postcheckvalidity/size.
## Work Units
- [ ] Deploy monitor after production hash check and replay.
- [ ] RED/GREEN archive round-trip and full-field verification; keep legacy ledger checksums compatible.
- [ ] Measure RSS index density; TDD physical reclaim guard and run only if justified.
- [ ] Verify real-path archive/scoring parity on bounded live input, scoped tests and diff review.
- [ ] Record cold-history cutover readiness and unresolved dependencies.
## Verification Handoff
Pinned base e987b0b; isolated vs-storage-audit. Use real Parquet codecs with in-memory object transport for deterministic corruption tests; no cloud fixture overwrites. Real SQL sample at most20videos/2000rows/1MB under read-only20s transaction. Reindex returns only catalog summaries; no corpus download.
## Risks and Rollback
No logical data removal. Concurrent reindex retains old valid index untilswap; if failure inspect invalid leftovers without blinddrop. Abort on inadequate headroom, missing session connection or unexpected lock contention. Monitor/archive deployment rollback from preserved timestamped copies. Do not shrink provisioned disk.
## Stop Conditions and Budgets
No bulk cold export while org billing is unavailable. Index diagnostic once,30s; concurrent rebuild max10min with2slocktimeout and at most1build. Cloud archive validation <=2MB returned, no new bucket/PUT. Any checksum mismatch blocks rollout. Physical optimization does not qualify cold migration automatically.

## TDD Progress — archive and reclaim
- [ ] Write failing tests
- [ ] Confirm intended failures
- [ ] Minimal fixes
- [ ] Confirm passing tests
- [ ] Refine/review
- [ ] Rerun and real-path checks
