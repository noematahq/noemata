# Compiler workload benchmarks

Run from the repository root with Node 24 and `pnpm install`. Recording uses
local chDB with synthetic OTel data. No external database is contacted. The
harness reconstructs the page and workflow scenarios from the archived
`reuse-census-measurements.zip` and `definition-preparation-measurements.zip`
experiments; it does not require those archives.
See [performance-findings.md](performance-findings.md) for findings from these
benchmarks and the workflow benchmarks.

## Record and measure

```sh
node packages/clickhouse/src/server/benchmarks/run.ts record \
  --directory=test-output/compiler-fixtures
node packages/clickhouse/src/server/benchmarks/run.ts measure \
  --directory=test-output/compiler-fixtures --samples=5 --mode=time \
  --output=test-output/compiler-time.jsonl
node packages/clickhouse/src/server/benchmarks/run.ts measure \
  --directory=test-output/compiler-fixtures --samples=5 --mode=allocations \
  --output=test-output/compiler-allocations.jsonl
node packages/clickhouse/src/server/benchmarks/compare.ts test-output/compiler-time.jsonl
```

Use `--cases=services-raw,burn-rollup` to select cases. Each measurement acquires
the repository checks lock before starting a fresh child process. Results append
to the chosen JSONL file. Keep timing and allocation runs in separate files.
Recordings and results belong in `test-output/` and are not committed. Commit the
harness and production changes before collecting a revision comparison.

## Workloads and boundaries

- **Pages:** Services, Hosts and Service Overview from the shipped packs, over a
  fixed one-hour window. Every sample starts with cold document, expression and
  compiler caches. `prepare` creates the document store and database engine and
  parses the recorded resource catalog expressions;
  `page.first` resolves the view and runs the block engine to a settled snapshot.
  `page.cold` includes both. There is no warm-up or repeated mount in this result.
- **Workflows:** complete burn, threshold and changes detectors over 24 successive
  one-minute occurrences. The document store, view node and database engine
  survive the sequence. Every occurrence creates its runtime through
  `frameRuntime`, as the executor does. Exported state feeds the next
  occurrence. The first occurrence includes view preparation; following
  occurrences are reported separately, with their individual rows retained.
- **Resources:** `raw` has no installed resources. `rollup` provides one-minute
  and five-minute request rollups, including the shipped `entry_requests`
  dimensions and measures. `edges` offsets workflow windows by 17.037 seconds,
  so a routed read takes the whole buckets from a rollup and the edges from
  the source rows. `coverage` advances windows across the end of the installed
  rollups' coverage. An installed rollup need not answer every panel: Service
  Overview includes queries that read the source tables. `rollupRequests`
  reports the number of queries per render or occurrence that read a rollup
  target. A window without a whole bucket of any variant reads the source
  rows. These cases exercise matching and refusal.
- **Data:** four services and four hosts, 13 hours of spans and host logical-CPU
  gauge samples. Other OTel tables exist but are empty. This bounds application
  work reproducibly; it does not model a high-cardinality deployment or every
  host metric.

Schema validation is disabled explicitly. The page harness runs the application
block engine in Node; React rendering, DOM/layout, network latency and database
execution are excluded. `modules` measures the workload module import separately
from document setup. It includes benchmark imports and Node server modules, so it
is not a browser bundle startup measurement. `page.first` and the first
occurrence include lazy block and expression module loads, including the preload
before the first render.

Recording executes every remote query against chDB. Replay decodes recorded Arrow
responses and runs the complete application pipeline, including in-memory queries.
Each response lookup requires identical bound SQL, query settings and intermediate
table rows. Every sample verifies the request multiset and page values or complete
workflow outputs, emitted records, metrics and state. Page filter predicates and stored workflow expressions are compared as rendered
SQL and bindings, independently of their query-node representation.
Catalog expressions are recorded as SQL using the resource ledger definition shape,
then parsed into each revision’s query nodes during `prepare`. Recordings contain
no serialized query nodes. Unknown requests and changed outputs fail the run. Recording timings include database work and must not be used
as application performance results.

CPU is process CPU time, including V8 background work. Allocation runs use V8's
16 KiB sampling with collected objects included; their CPU/wall times include
profiler overhead. The post-GC heap delta retains the store, engine and final
workflow state, and includes lazily loaded modules. Allocation runs also retain
heap checkpoints after occurrences 0, 11 and 23. These are short-sequence retention
indicators, not a long-running leak test or exact allocation counts. Replay key
construction, response decoding and bookkeeping remain in the measurements;
output verification runs outside each measured phase.

## Compare revisions

Use two separate worktrees with the same benchmark commit applied and dependencies
installed. Record once, then pass the **same absolute fixture directory** to both
checkouts. Alternate one sample from each checkout (`--samples=1`) for at least
five pairs, with separate output files. Run the allocation pairs separately.

```sh
node packages/clickhouse/src/server/benchmarks/compare.ts \
  /absolute/path/main-time.jsonl /absolute/path/candidate-time.jsonl
```

The comparator checks revision consistency, clean trees, Node versions, CPU models, pack and
response hashes, request fingerprints, query counts and output fingerprints.
It reports the median across fresh processes. Following-occurrence values are
means within each sequence, followed by the median across sequences. Keep the
per-occurrence rows to inspect warm-up and coverage transitions. A changed SQL
plan requires reviewing the change and regenerating compatible recordings before
comparing timings; do not accept unmatched replay requests.

Prioritize cold-page totals and following-workflow CPU/allocation results when
choosing compiler work. Run a browser render check separately before claiming a
user-visible page-load improvement. Broaden fixture cardinality and host metrics
before generalizing results to larger deployments.
