# State: storage optimization

## Current position
- Base: e987b0b.
- Candidate: codex/storage-audit-20261024, ../vs-storage-audit.
- Canonical runtime main:19460c1 and3a77ec3 installed (later receipt commit adds only a comment/docs).
- First incomplete requested unit: qualify full cold-history cutover; raw fallback/bootstrap/training dependencies remain.

## Completed
- [x] Monitoring reporting fixes deployed; rollback backup logs/deploy-backups/20261024-storage-130317.
- [x] RSS archive decoder keeps eligibility/conflict/received time; new writes verify all encoded fields and persist payload receipt alongside index. Legacy ledger checksum compatible.
- [x] Eight red archive regressions then green; separate persisted receipt red then green. Candidate158tests and canonical141scoped tests pass. Live100row/2video source fixture round-trips through realParquet with identical scoring observations.
- [x] Physical timestampindex reclaim:682,909,696→269,271,040bytes,413,638,656bytes saved. Valid/ready replacement, same definition and heapfile, no temporaryindex leftovers. First2slock attempt safely failed, cleaned; single10sretry succeeded166s.

## Partial / next safe action
- [ ] Cold-history eviction not enabled. Build immutable content-versioned/correction-aware archive receipts (existing same-countskip is insufficient), then cold-aware cache-loss bootstrap and training readers. Existing full-field receipts cover only newly written objects; old ledgers are not upgraded by this patch.
- [ ] End-to-end old/new scoring/chart/training parity, correction replay and restore checks before finite archived partition retirement. Do not replace this work with a shorter retention constant.
- [ ] Primarykey density diagnostic exceeded30s; no reclaim proposed on that index. Do not rerun large physical scans casually.
- [ ] No current provider invoice obtained; retain distinction between worker wirebytes and billed org-egress. Provisioned40GBdisk did not shrink.

## Required preflight
- git log --oneline e987b0b..HEAD
- git status --short
- git diff --stat
- Recheck canonical runtime hashes and preserve unrelated dirty files.
