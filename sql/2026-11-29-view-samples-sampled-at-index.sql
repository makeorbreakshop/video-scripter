-- Applied to production 2026-11-29 (disk IO budget). The BRIN index on sampled_at stopped pruning
-- once thinning reused heap space: one day's count read ~600 MB (8.8 M rows rechecked away).
-- With the btree it is an index-only scan of ~2 MB. Archive and thin run that count per day.
create index concurrently if not exists view_samples_sampled_at_idx on view_samples (sampled_at);
