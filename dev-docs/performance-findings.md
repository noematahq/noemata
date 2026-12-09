# Performance findings

This document summarizes CPU and memory measurements of workflows, the
compiler, SQL workers and Arrow from September through November 2026. Findings
describe main unless listed under "Superseded". The source reports, results
JSON, reproducer patches and fixtures are available in Git history. Read a
report with
`git show 8fbda28a94:dev-docs/<report>.md`; the report names are listed at the
end of this document.

Run benchmarks with the soak harness
(`packages/clickhouse/src/server/benchmarks/soak/README.md`), the compiler
workload harness ([compiler-workload-benchmarks.md](compiler-workload-benchmarks.md))
and the production server harness
(`apps/noemata-app/benchmarks/server_memory/README.md`). Write results to
`test-output/`, and put the numbers that support a change in its PR description.

## Current workflow cost

Measured on 2026-11-15 at #3027 in a Linux container on an Apple M4 Max
(Node 24.21.0, 12 vCPUs). The replay ran 6,000 serial occurrences of one
detector over one window with 16 services, excluded 10 warm-up ticks, and
delivered telemetry through `createWorkflowEventEmitter` to a sink in a separate
process. The table reports CPU milliseconds per occurrence at 5 ms pacing or
without pacing.

| Configuration                    | Main thread | SQL worker | Telemetry worker | Process |
| -------------------------------- | ----------: | ---------: | ---------------: | ------: |
| No workers                       |     3.1–3.4 |          – |                – | 4.0–4.3 |
| One SQL and one telemetry worker |     1.4–1.5 |        2.0 |              0.4 | 4.6–4.8 |

- The main thread reaches about 300 occurrences per second without workers and
  about 700 with workers. Workers increase process CPU and peak RSS. At 50 ms
  pacing, peak RSS was about 670 MiB with workers and 473 MiB without.
- A main-thread profile of the serial replay with one SQL worker attributes 19%
  to planning, binding and SQL rendering and 17% to decoding results into
  Tables. SQL worker transport takes 11%, the expression runtime 11%, and rxjs
  about 2%. Workflows do not run the block engine.
- On the SQL worker, about half the CPU goes to Tables and Arrow (Flechette
  `Buffer` construction, `set`, UTF-8 encoding), followed by change detection
  (`scanForSpikes`, `pelt`). The telemetry worker spends most of its CPU on JSON
  serialization and request setup.
- The main thread still builds plans, decodes database responses and consumes
  results. A SQL worker task carries the statement's operation list, its
  expression records and fragment handles, the parameters and Arrow packets.
  It never carries query nodes or the ClickHouse AST.
- On GCP VMs with workers, main-thread CPU per occurrence fell from 18–21 ms
  (main at `c3f49fcfea`, Node 24, dedicated n2-standard-4) to about 5.6 ms at
  #3025 (Node 26, Batch Spot). The hosts and Node versions differ between these
  two values. Composing statements (#2934, #2968) gave the largest step: 91,640
  statement count fell from 91,640 to 38,280.

## Measurement method

- Run fresh processes one at a time under the checks lock (`withChecksLock`).
  Alternate the order (base, candidate, candidate, base) and rerun the base as
  a control; main drifted from 125 to 145 s within one series.
- Compare results only within one machine and one run. The same VM type measured
  130 s and 165 s for one control on different days. Spot instances measured
  about 30 s where dedicated VMs measured 46 s. Docker Desktop on a laptop
  showed ±10% CPU spread, which hides effects below 3%.
- macOS and Linux results are not comparable. V8's default heap limit in an
  8 GiB Linux container is 2,240 MiB against 4,288 MiB on macOS. macOS `vmmap`
  totals include shared mappings and are not process RSS.
- In these measurements, light load raised CPU per occurrence two to three
  times. At 50 ms pacing on macOS, main-thread CPU was 9.95 ms per occurrence.
  It was 4.26 ms while another process kept one core busy, so most of the
  difference comes from processor idle states. V8 also runs more full collections when allocation is
  slow (553 mark-compacts over 5,900 occurrences). Measure capacity at 5 ms
  pacing or unpaced, and report light-load cost separately.
- Exclude warm-up. JIT warm-up turned a 4% regression into an apparent 35% in a
  short batch. Use `--warmup-ticks` or skip the first 200 occurrences in
  thread counters. Short replays also miss growth: one change crossed main only
  after 4,000 occurrences. Run 12,000 responses as well as 6,000 when RSS might
  keep growing.
- Keep profiling, GC tracing, heap snapshots and forced-GC runs out of timing
  comparisons. Inspector profiler threads used 10.9–26.5 s of CPU in one replay.
  Snapshots collect garbage and change residency.
- Allocation sampling must include objects collected by minor and major GC.
  The default `surviving` mode drops them, and
  `includeObjectsCollectedByMinorGC: false` does not count promotions. Attribute
  samples by file, because V8 moves samples between named and anonymous
  functions. When code moves to a new file, group the old and new files.
- Peak RSS comes from the kernel high-water mark. Reset it with
  `/proc/self/clear_refs` after preparation. A 10 ms heap sampler misses peaks
  during synchronous planning; one plan boundary reached 510 MiB where the
  timer recorded 406 MiB.
- Report ranges from several fresh processes. Peak RSS for one configuration
  ranged from 619 to 895 MiB. Size memory from the upper peak.
- Do not add RSS, used heap, heap capacity, `external` and `arrayBuffers`.
  `arrayBuffers` is part of `external`, and the other measures overlap. Peaks
  from different threads occur at different times. RSS is process-wide and
  already includes worker memory. Cgroup `memory.current` includes the
  filesystem cache and charges shared file pages to the first cgroup that
  touched them.
- `arrayBuffers` counts the whole shared arena, including pages never touched.
  Arena address high-water marks and `touchedBytes` are addresses; measure
  resident pages with `mincore()`.
- Background V8 thread counters don't separate GC from compilation; use perf
  with DWARF stacks. Node 26 names these threads `node-V8Worker` and Node 24
  `V8Worker`. Basic perf maps misattribute JIT code after address reuse.
  Launch heaptrack on Node directly, not through a shell.
- Compare completed outcomes rather than cache-hit counts. One change recorded
  3.7 million node-cache hits while rebuilding 57,636 plans. A cache that was
  47% cheaper in a
  microbenchmark kept zero entries in the workflow replay.
- Verify output before timing: compare the request multiset and the output
  fingerprint. IPC bytes include transport query IDs, so decode payloads before
  comparing. Output hashes cover serialized Arrow bytes, so a metadata change
  such as a column format invalidates the recorded outcomes.
- Benchmark in-memory SQL through `executeSQLWorker`. Calling
  `executeInMemoryPlan` directly skips `TableBufferScope` and the sized writers.
- A replay process that imports the chDB test helper maps 109 MiB of
  `libchdb.so`. The Linux replay rejects such a process.
- In the measured cold-page workloads, registry and module loading accounted
  for 19–28% of sampled CPU, alongside document materialization and first-use
  scalar preparation. Reusing a compiler across occurrences does not remove a
  page's first execution. Rebuilding a document inside a warm process does not
  measure a first visit.

## Memory

### What drives RSS

- Live heap after GC stays at 65–110 MiB while peak RSS ranges from 650 to
  1,340 MiB across revisions. V8 page mappings hold most RSS: 930 of
  1,136 MiB in one mixed replay.
- Ordinary GC frees objects, but V8 keeps freed 256 KiB pages in its page pool.
  Only a memory-reducing GC unmaps them. After disposal and ordinary GC, RSS
  stays near its peak; a memory-reducing GC then releases 600–800 MiB while
  used heap falls about 6 MiB.
- The transient peak heap tracked RSS more closely than retained heap in these
  measurements. Objects that remain reachable while an occurrence evaluates
  survive scavenges and are promoted.
  In one comparison, promotion fell 3.1 GiB and V8 resident pages fell 137 MiB,
  with the same retained heap. In another, a 4.9 MiB retained-heap difference
  came with a 167 MiB peak-RSS difference.
- V8's old-generation limit determines the heap capacity between collections. After a
  mark-compact, the limit is the old-generation size multiplied by the growing factor, plus new
  space. In these measurements, the factor fell below its maximum of 4.0 when GC speed divided by
  old-generation allocation speed exceeded 43. Allocation-site pretenuring changes that speed
  without changing the allocating code. In soak comparisons with equal retained heap and
  allocation per occurrence, end RSS differed by 166 MiB on macOS and 49 MiB on Linux. With
  pretenuring disabled, the two builds ended within 12 MiB of each other on each system.
- Before attributing an RSS difference to a change, repeat the comparison with
  `--no-allocation-site-pretenuring` and with `--heap-growing-percent` fixed on both sides. A
  difference that disappears under either flag points to V8's GC behavior as its cause. Use these
  flags as diagnostic controls for the comparison.
- Allocation volume did not predict RSS in these measurements. One change cut
  compiler allocation by 70% and RSS by less than 1%. Reusing input bytes
  lowered CPU and raised RSS.
  Extra normalization work lowered the peak.
- The young generation sets RSS after bursts. Official Node 24 builds don't
  use pointer compression, so each isolate gets 128 MiB of new space. Node 26
  cut peak RSS by 11% on the native worker stack and CPU by 10–20%, partly
  through a smaller default young generation. The repository pins Node 24
  (`.nvmrc`).
- 55–62% of page faults have the scavenger on the stack. Most faults occur in
  the first 100 occurrences; later allocation reuses resident pages.
- The glibc allocator holds 143–150 MiB resident, more than heaptrack's
  78–128 MiB peak live malloc because of freed blocks and fragmentation.
  Memory-reducing GC doesn't lower it. `malloc_trim(0)` frees tens of MiB, up
  to 106 MiB in one run. jemalloc would affect only this native part.
- A `FinalizationRegistry` keeps a buffer until a major GC. In one probe it
  raised peak `arrayBuffers` from 15 to 70 MiB.
- Between sparse scheduled occurrences, idle GC released part of the peak
  (443 to 305 MiB). Back-to-back replays don't model this.

### Arrow and Flechette

- Building Flechette column readers in `createTable` causes most of the RSS rise
  from decoding responses. `decodeIPC` metadata parsing stays near the
  raw-buffer baseline. Reader construction grew the young generation from 2 to
  about 51 MiB while live heap after GC stayed near 5 MiB. Reusing schemas
  lowered CPU and left RSS unchanged.
- JSON parsing raises RSS the same way. PyArrow decoding the same corpus stays
  at about 56 MiB.
- Defining Flechette's accessors on prototypes (#3002,
  `patches/@uwdata__flechette@2.5.0.patch`) cut young space during table
  construction from 35 to 13 MiB.
- Each bundle must contain one Flechette ESM copy.
- `Table.id` must not be rebound to reused storage.

### SQL arena

- With fresh inputs, a larger budget gets no cache hits and raises RSS.
  Sending every result through packets instead of the arena raised peak RSS by
  about 36%, so a result block is sized from recent results
  (`ArenaResultSize`): a statement with an owner across runs keeps its own
  size, and every other task shares the size that the arena keeps. A size held
  by an object that lives for one run is 0 at every task, and an input-sized
  block does not hold the result of an expanding operation such as
  `@expr/densify`.
- The address-ordered allocator reuses low addresses but doesn't decommit
  resident pages: after a 32 MiB fill, 32 MiB stays resident.
- The arena does not bound sort indices, join maps, reader objects or result
  copies. `SQLWorkerArena.receiveResult` copies each result before decoding it.
  Zero-copy result leases raised peak RSS by 13.6%.
- Detaching task buffers in the worker (#3009, #3015) cut the worker's peak
  `arrayBuffers` from 26.6 to 11.4 MiB without changing RSS.
- Tables of ended occurrences hold 0.01 MiB after collection. Buffers above
  that are unreachable and wait for GC.
- The publication caches (`published` in `arrow_transport.ts`, `sharedColumns`
  in `arrow_transport_storage.ts`, the `DeferredArrow` packet) are weak-keyed,
  so GC decides when a cached publication is reclaimed. Cached publications
  promote more bytes (8 against 3 MiB) and cause more major GCs (11 against 2)
  with the same peak old-space occupancy.

### Server and startup

- Enabling the scheduler with every definition disabled adds about 97 MiB of
  peak RSS. `frame_store_workflow_source.ts` resolves and validates all
  catalog definitions before applying `enabled`; schema validation accounts
  for 99 MiB of sampled allocation.
- Cold server memory is mostly imported code, strings, validation and worker
  isolate heaps (about 11 MiB each). The server's page proxy builds no compiler
  graph; page compilation runs in the browser.
- Keeping CLI and API modules out of a workflow-only runner saved about 17 MiB.

### Object layout

- A class doesn't shrink field storage; plain objects get V8 shapes too.
  An external variant costs more only when it adds an object.
- Structured clone drops prototypes, so a class or prototype discriminant can't
  be a worker message type.
- `delete` on object fields in place grew retained heap from 109 to 166 MiB.
  Rebuilding the objects without the fields saved about 19 MiB.
- `lru-cache` with `max` preallocates its arrays: 22 caches of 16,384 entries
  reserved about 7.5 MiB. The interning tables (`QueryInterningTable`) hold their
  nodes and syntaxes in `Map`s without a count bound.
- A WeakMap cache keyed by AST nodes keeps its values alive while the ASTs are
  reachable (+9–11 MiB live heap).
- A cached error keeps its captured stack and everything the stack references.
  `syntax_trees.ts` stores parse failures as data; this saved 31 MiB of
  retained heap.

## SQL workers

- `Atomics.wait` loops (Piscina) receive the next task without returning to the
  event loop. The native backend returns to the event loop between requests,
  so V8's foreground incremental-marking tasks run. SQL-worker major GCs rose
  from 26 to 402 with similar allocation; about 79% of the extra background CPU
  was concurrent marking. Later changes brought CPU 11.5% below the Piscina
  baseline.
- External memory churn likely sets GC timing. V8's available-space check counts
  external allocation since the last major GC, and removing result copy-outs
  cut main-thread major GCs from 90 to 42. No controlled test confirms this.
- Posting cost comes from cloning message metadata, not IPC bytes. Converting
  owned buffers into shared buffers adds a copy. Splitting work into smaller
  messages loses sharing between messages.
- A busy synchronous worker cannot process a cancellation message. Terminating
  the worker preempts it; yielding between jobs does not interrupt a long plan.
- Running more SQL inline raises throughput but blocks the main thread: at
  50,000 cells, event-loop p99 reached 934 ms.
- Under a one-CPU quota, one worker beat two (230 against 200 tasks per second).
  Short idle timeouts (0.5–5 s) raised task p95 from 15 to about 220 ms through
  repeated worker starts.
- Keeping zero-cell plans inline cut RSS by 10.2% and CPU by 5% in one
  measurement. `create_sql_worker.ts` inlines structural projections; it doesn't
  inline other zero-cell plans.

## Query compiler and planning

- Iterating a map to look up a few names allocates an entry pair per entry.
  Direct lookups in `getViewScalarBindings` cut 26.8 GiB of allocation to
  0.03 GiB over a replay.
- An identity-keyed cache misses every time when its key is built per call.
- Unwrapping an invocation into a concrete root before planning loses
  prepared-body reuse. `compileStatement` compiles from
  `QueryInvocationNode.body`.
- `abort()` without a reason builds a `DOMException` with a stack. Reusing one
  reason for settled work cut `runAbortable` sampled time from 6.98 to 0.62 s
  and halved GC time (`run_abortable.ts`).
- Build schema validators once at module level. A validator built per template
  invocation cost about 40 MiB of allocation per Service Overview render.
- Hashing a node's payload with its children's keys makes all-subtree keys
  linear (4.2 s to 0.16 s at depth 256), but root-only keys allocate four times
  more.
- The statement cache cut repeated fixed parses from 568 to 43 ms and raised
  cold parsing of 500 distinct statements from 183 to 322 ms.
- Caching validation of immutable definitions cut repeated-validation CPU from
  9.13 to 1.03 s.
- Binding a template slot creates 2 objects per occurrence where rebuilding the
  detector body created 254. A copy-on-write rewrite must walk the tree to find
  the changed leaf; a slot index avoids the walk.
- Making a cache smaller can raise CPU without saving RSS. Cutting scalar
  classification from 512 to 16 entries saved 13 MiB of heap and cost 3.8 times
  the CPU.
- Sharing one compiler across views cut CPU by 11% and raised retained heap
  from 88 to 200 MiB.

## ClickHouse and the file store

- A projection doesn't prune under `FINAL`. A full-row projection doubles disk
  use.
- Smaller granules reduce bytes read and raise CPU. A 64-row granularity uses
  299 KB of primary-key memory against 2.4 KB at 8,192.
- A leading `area` sort key column hurts pruning on `path` when the query has no
  `area` predicate.
- The scan counter in the initial HTTP response header is incomplete. Read the
  completed `system.query_log` row.
- Native `UInt64` subtraction can give a negative signed result for a large
  difference (`burn_rate_query.ts`).
- Timestamp expressions that depend on the session timezone prevent rollup
  matching. Exact quantiles stay on raw tables when the resource stores
  approximate states.
- In-process chDB RSS is database memory, not workflow memory.

## Approaches tried and rejected

| Approach                                           | Result                                                    |
| -------------------------------------------------- | --------------------------------------------------------- |
| Retaining whole workflow runtimes                  | +50% peak RSS, no extra compile hits across windows       |
| Caching complete statements or subtree strings     | RSS 926 → 1,447 MiB, and slower                           |
| Raising the plan branch limit from 4 to 64         | Replanning continued; retained heap 271 MiB               |
| A global content-keyed classification cache        | Stable serialization was 8.8 of 10.6 MiB extra allocation |
| Moving ownership onto view nodes without less work | +0.09% allocation                                         |
| Zero-copy SQL result leases                        | +13.6% peak RSS                                           |
| Streaming large Arrow responses                    | −38% peak at +72% CPU                                     |
| Splitting small responses into async chunks        | Arrow JS 113 → 158 MiB                                    |
| Flechette 2.8                                      | Same as 2.5                                               |
| Arrow JS 21.2                                      | Lower peak, more CPU                                      |
| glibc `MALLOC_*` tuning                            | Small difference                                          |
| Periodic or forced GC, `malloc_trim` in production | Diagnostic only                                           |
| Reverting the sized column writers                 | −50 MiB inline, +7.4% CPU                                 |
| Deno                                               | 3× CPU, out of memory at 2–4 GiB                          |

Heap limits, semi-space sizes, `--no-incremental-marking-task`,
`--jitless`, `--optimize-for-size` and Node upgrades are runtime-flag levers and
are out of scope for fixes. As diagnostics: a 256 MiB old-space limit roughly
halved RSS at +83% CPU, `--max-semi-space-size=16` cost 11.9% CPU, and
`--no-incremental-marking-task` cut SQL-worker major GCs from 402 to 6 while
raising peak RSS.

## Open items

- The in-memory join writes every selected cell through a column writer with
  `column.at(row)` and re-encodes strings (`in_memory_join.ts`).
- `MADV_NOHUGEPAGE` on the arena range cut resident arena data from 6 to
  0.34 MiB under transparent huge pages. It isn't applied.
- The arena doesn't reserve bytes before ingestion or reserve operator-state
  memory.
- The scheduler validates disabled workflow definitions at startup.
- The SQL worker pool's per-isolate cost hasn't been measured since the native
  backend replaced Piscina.

## Superseded

- The native backend's CPU regression (#2983, #2985) was reversed by later
  changes; #3014 runs below the Piscina baseline.
- Piscina tuning: Piscina was removed in #2983.
- Arena inputs held until eviction: #3007 releases publications at the end of a
  run, and #3016 keeps result blocks for later tasks of the run.
- The string sort regression at #3014: `compareUTF8` returns early on equal
  strings and compares natively without surrogates; `orderby.ts` sorts a
  number-array permutation.
- JavaScript-array gathers for sort: typed gathers from Arrow buffers (#3012).
- The placeholder cache key growth: keys fell to about 0.37 million characters
  after the query node stack.
- Per-bind compilers without reuse across windows: compiled statements per
  workflow instance (#2897) and `compileStatement` (#2912).
- Hook scopes and replay subscriptions in workflows: workflows no longer use the
  block engine (#2938–#2972); #2780 and #2783 apply to pages.
- The burn-rate component store: replaced by SLI measures and the
  `2026-10-27-detector-rollups` migration.
- The prepared query core and prepared query structure: replaced by
  [templated-queries.md](templated-queries.md) and
  [query-node-compilation.md](query-node-compilation.md).

## Removed reports

Read these with `git show 8fbda28a94:dev-docs/<name>`.

- Workflow CPU and SQL workers: `workflow-2968-benchmark.md`,
  `workflow-2968-d5190-benchmark.md`, `workflow-2968-rss-investigation.md`,
  `workflow-2980-benchmark.md`, `workflow-2980-cpu-profiles.md`,
  `workflow-2983-gc-events.md`, `workflow-2983-native-stacks.md`,
  `workflow-2985-benchmark.md`, `workflow-2985-cpu-profiles.md`,
  `workflow-2985-stack-benchmark.md`, `worker-transfer-isolate-attribution.md`,
  `worker-transfer-main-benchmark.md`, `worker-transfer-native-benchmark.md`,
  `worker-transfer-pacing-benchmark.md`, `workflow-3001-benchmark.md`,
  `workflow-3002-benchmark.md`, `workflow-host-main-benchmark.md`,
  `workflow-node26-benchmark.md`, `workflow-3014-benchmark.md`,
  `workflow-3016-benchmark.md`, `workflow-3025-benchmark.md`,
  `workflow-3025-vs-3014-results.md`, `workflow-result-leases-benchmark.md`.
- Arrow, arena and buffers: `arrow-rss-control.md`,
  `flechette-rss-attribution.md`, `response-rss-baseline.md`,
  `sql-rss-inline-investigation.md`, `arrow-rss-3001-3002.md`,
  `arrow-rss-3007.md`, `arrow-rss-3014.md`, `arrow-rss-3014-followup.md`,
  `arrow-rss-promotions.md`, `arena-sizing.md`,
  `occurrence-arena-publications.md`, `occurrence-buffer-accounting.md`,
  `sql-worker-task-buffers.md`, and the fixtures `response-rss-fixtures.tgz` and
  `sql-rss-join-fixture.tgz`.
- Workflow and server RSS: `detector-matrix.md`, `native-rss-attribution.md`,
  `server-memory-controls.md`, `startup-memory-controls.md`,
  `workflow-rss-comparison.md`, `runtime-rss-causal-analysis.md`,
  `workflow-compile-accounting.md`, `workflow-node-allocation.md`,
  `workflow-instance-reuse.md`, `workflow-instance-reuse-main.md`,
  `workflow-level-reuse.md`, `workflow-level-reuse-main.md`,
  `workflow-repeated-work.md`, `workflow-step-reuse.md`.
- Compiler and planning: `compiler-workload-comparison.md`,
  `query-node-performance.md`, `scalar-preparation-performance.md`,
  `node-lowering-allocation-performance.md`,
  `planning-allocation-workflow-performance.md`,
  `scalar-lookup-workflow-performance.md`,
  `query-node-fact-allocation-performance.md`,
  `statement-reuse-page-performance.md`,
  `statement-reuse-workflow-performance.md`,
  `table-instance-allocation-performance.md`,
  `table-resource-allocation-performance.md`,
  `view-node-stack-allocation-performance.md`,
  `literal-slot-stack-performance.md`, `table-binding-stack-performance.md`,
  `query-node-visitor-stack-performance.md`,
  `query-advise-facts-performance.md`, `query-lowering-stack-performance.md`,
  `resource-advice-stack-performance.md`,
  `changes-execution-stack-performance.md`.
- Earlier runner and planning work: `workflow-runner-memory-performance.md`,
  `burn-rate-component-store-benchmark.md`, `burn-rate-sli-benchmark.md`,
  `changes-rollup-benchmark.md`, `workflow-current-state-benchmark.md`,
  `resource-planning/` and `prototypes/file-read-cache/`.
