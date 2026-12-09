---
name: noemata-clickhouse
description: ClickHouse correctness and performance for Noemata workspaces — view/query SQL traps, measures and metric readings, profiling and benchmarking, and ClickHouse vocabulary. Use when writing or reviewing view or frame SQL or `@expr/*query` expressions, when a panel is slow or a number looks wrong, when profiling with EXPLAIN or system.query_log, or when weighing a schema/index/projection change.
---

# ClickHouse in Noemata

ClickHouse-specific rules for querying data in a Noemata workspace. The
authoring model — views, queries, blocks, measures — is documented at
`@frames/@noemata/docs/` (start at `index.md`). This skill covers query
correctness, scan performance, and how to verify changes. These rules apply to
any ClickHouse database configured for a workspace.

## Ground rules

1. **Validate frame SQL against ClickHouse.** Static validation does not execute
   SQL against the schema. A shadowed column, unsupported function, or
   mis-scaled metric appears only when the frame renders. Render changed query
   logic with `noemata run <frame-id>`, which also reports per-query cost, or
   use `noemata test` to check a workspace.
2. **Compare query plans and summary counters.** ClickHouse cost depends on
   granule pruning, `Map`-column decompression, and analyzer planning. Compare
   `EXPLAIN indexes=1` and `X-ClickHouse-Summary` before and after a change
   ([benchmarking.md](references/benchmarking.md)).
3. **Check metric readings against independent data.** Use a hand-computed
   value, a known constant, or a second query ([measures.md](references/measures.md)).
4. **Prefer query changes.** Change the data layout with DDL only when it is
   the bottleneck ([performance.md](references/performance.md)).

## Reaching ClickHouse

- **Local** (`noemata compose up`): HTTP `8123`, native `9000` by default; the
  project's `noemata.json` is authoritative. Use this disposable database to
  prototype DDL.
- **External**: `db.clickhouse: { external: { hosts, … } }` in project config.

Query over HTTP with a **raw POST body** — never `--data-urlencode` (it
corrupts the SQL). Add `FORMAT Null` to skip result transfer and disable the
query caches when measuring:

```bash
curl -sS -o /dev/null -D /tmp/h 'http://localhost:8123/' \
  --data-binary 'SELECT … FORMAT Null SETTINGS use_query_cache=0, use_query_condition_cache=0'
grep -i '^x-clickhouse-summary' /tmp/h   # read_rows / read_bytes / elapsed_ns
```

Bind parameters via the URL query string (`?param_svc=frontend`) — multipart
(`-F`/`--form-string`) does not combine with a `--data-binary` body.

## References

Read the relevant reference before doing the work:

- [`correctness.md`](references/correctness.md) — results that go silently
  wrong: shadowing and capture, absence semantics (`''`, `-If` defaults,
  NULL-skipping clamps), data gaps and empty states, date and display
  handling.
- [`frame-sql.md`](references/frame-sql.md) — SQL mechanics in views and
  `@expr/*` queries and the error each mistake produces: aliasing and filter
  scoping, SELECT/GROUP BY naming, parameter binding, parser traps, nested
  types in results.
- [`measures.md`](references/measures.md) — metric readings: counter, level,
  rate, and histogram laws; what a measure declaration still leaves to you;
  the traps in hand-written metric SQL.
- [`performance.md`](references/performance.md) — where time goes, pruning
  rules, projections, the query-change levers, and the query-vs-DDL boundary
  with DDL technique and the safety protocol.
- [`benchmarking.md`](references/benchmarking.md) — measuring queries
  honestly: EXPLAIN variants, `system.query_log`, CPU A/Bs, cache traps,
  when a benchmark supports a rule.
- [`vocabulary.md`](references/vocabulary.md) — the ClickHouse idioms worth
  reaching for (combinators, map/array/window forms), and why names in the
  data — metrics, spans, attributes — must be enumerated, not assumed.
