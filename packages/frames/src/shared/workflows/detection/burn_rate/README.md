# Burn-rate evaluation

- Require `from` to name a view table and `sli` to name an SLI on that table. The SLI references good and total counters; the detector owns `objective`, `window`, grouping, and alert conditions.
- Resolve the SLI from the declared view before executing SQL. Reject missing, non-SLI, or unlowerable references without a metadata query.
- Evaluate all distinct trailing windows in one SQL statement at the occurrence endpoint. Each window uses normal query compilation and rollup routing: a window that a rollup answers reads its whole buckets, with raw edges when needed, and any other window reads the source table.
- Missing rollups or source history do not hold evaluation; no retention guarantee is inferred from a successful query or an absent group.
- Sum good and total counts before calculating burn. A zero-total, zero-good window burns zero. Reject invalid counts before updating alert state or emitting measurements.
- Persist alert state through the shared alert pipeline. Burn-rate evaluation does not maintain component buckets or publish internal component metrics.
- Use the frame-schema reference for authoring and the ClickHouse burn-rate workflow and SLI rollup integration tests for result and routing coverage.
