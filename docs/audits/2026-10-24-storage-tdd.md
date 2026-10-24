# Storage and egress audit — October 24, 2026

Scope: read-only production diagnosis, local fixes to misleading operational reporting, and a storage decision brief. Preserve raw observations, retention rules, scoring, schedules and existing work. No database deletion, provider migration or deployment.

Acceptance: distinguish host network traffic from metered client egress; retain WAL diagnostics; explicitly report a recent disk expansion even when new utilization is low. Replay real snapshots locally. Existing storage budgets must continue failing for oversized tables.

TDD Progress:
- [x] Step 1: Write failing test (RED)
- [x] Step 2: Run test - CONFIRM it fails
- [x] Step 3: Write minimal fix (GREEN)
- [x] Step 4: Run test - CONFIRM it passes
- [x] Step 5: Refactor if needed
- [x] Step 6: Run test - CONFIRM still passes

Hypotheses: (1) accumulated readings dominate growth; catalog delta verifies this; (2) retention stopped; latest archive/thin completion disproves this for last night; (3) old duplicated video text regressed; videos TOAST only 8 KiB disproves a large duplicate; (4) monitoring confuses host transmit with billed egress; live guard and source confirm; (5) transient disk usage triggered autoscaling; size change confirmed, exact trigger not sampled.

Evidence: first focused run failed two assertions for the intended reasons: host transmit compared to org egress, and no expansion alert. Minimal reporting fix passed 43 ops tests; final regression run passed 128 tests across storage guard, contracts, egress, retention and archive-chain suites. No refactor needed. Current-agent diff review and git diff --check passed; no delegated review (repository instruction requires sequential main-thread work). Real saved-snapshot replay now identifies 27,106 → 40,205 MiB expansion and labels 63.5 GiB/day host transmit as internal-inclusive, not billed egress. Existing oversized-table warnings remain. Production storage contract is still violated; these reporting fixes do not reclaim storage.

Workspace: ../vs-storage-audit; branch codex/storage-audit-20261024; base e987b0b. No runtime deployment. Existing dirty production checkout preserved. Production access consisted of catalog/metrics reads and a small archive ledger aggregate with a read-only transaction and 20-second timeout; no corpus export or table scan was needed.
