# First storage optimization rollout — October 24, 2026, 1:07 PM ET

User authorized proceeding. The first phase is deployed; the full cold-history cutover remains incomplete.

## Production result

Rebuilt `public.idx_rss_samples_at` using `REINDEX INDEX CONCURRENTLY`. It shrank from 682,909,696 to 269,271,040 bytes: **413,638,656 bytes (~414 MB) reclaimed**, or 61% of this index. The compact-size assertion failed before and passed after. The replacement is valid and ready, with the same definition. The RSS heap file is unchanged. No observations were deleted, and no temporary indexes remain.

Available headroom was 17.74 GB against a 1.37 GB copy/temp reserve. The first attempt hit its 2-second lock timeout. After verifying that the original remained healthy and the temporary index was invalid, only the temporary index was removed. A single retry with a 10-second lock timeout succeeded in 166 seconds. The primary-key density probe exceeded its 30-second deadline; that index was not rebuilt.

The final live guard check reports disk usage at 57% of 40,205 MiB, database size at 21,472 MiB, and measured client egress at 1.76 GB/day. It correctly reports the recent disk expansion and labels host transmit separately from billed egress. Exit code 2 reflects 16 remaining growth, storage-contract, and WAL alerts. Physical reclamation does not reduce the provisioned 40 GB allocation or its bill.

## Deployed source changes

Canonical `video-scripter` main contains commits `19460c1` and `3a77ec3`. Four runtime files matched the tested candidate before deployment. Rollback originals and their SHA256 manifest are in `logs/deploy-backups/20261024-storage-130317`. Existing unrelated dirty work was preserved. No push, Vercel build, new resource, or plan upgrade occurred.

- The guard distinguishes host/internal network traffic from measured client egress and reports recent disk expansion.
- The archive decoder now preserves `model_eligible`, `conflicted`, and `received_at`, which were previously dropped despite being present in Parquet.
- New reading archives compute a checksum covering every encoded field, persist it in the index sidecar, and require matching payload verification before marking the write verified. The legacy three-column ledger checksum remains compatible. Existing receipts have not been upgraded retroactively.

## TDD and verification

Eight archive regressions failed before the fixes, then passed. A separate persisted-receipt test failed before adding the checksum to the sidecar. All 158 candidate tests across nine suites and 141 deployed tests across seven scoped suites passed. Deployed Jest reported pre-existing nested-worktree package collisions, without test failures.

A bounded live fixture of 100 rows across two videos round-tripped through the real Parquet codec with exact scoring-observation equality. The indexed source query took about 247 ms; its fixture and plan total about 33 KB. Tests mock object transport; no production archive was overwritten for testing. The full scheduled nightly archive run has not occurred yet.

Rollback hash verification and `git diff --check` passed. Review was sequential in the main agent, following the repository instruction.

## Remaining work

Full cold-history retirement requires further implementation: cache-loss bootstrap, fallback, and training queries still depend on raw PostgreSQL history. Older archives can skip corrections that leave row counts unchanged, and legacy receipts cover only ID, time, and views. Immutable, correction-aware receipts and cold-aware readers need parity and restore checks before retained history can be deleted.

No retention window was shortened and no source partition was dropped. Continuation details: `docs/plans/CODEX_STATE-storage-optimization.md`.

Evidence: `evidence/2026-10-24-index-reclaim.json` and `evidence/2026-10-24-archive-sample.json`. Concurrent rebuild semantics: [PostgreSQL REINDEX documentation](https://www.postgresql.org/docs/15/sql-reindex.html).
