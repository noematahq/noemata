# Workflow RSS benchmark

[Performance findings](../../../../../../dev-docs/performance-findings.md)
collects the results measured with this harness, the measurement rules and the
names of the removed per-PR reports. Put the numbers for a change in its PR
description; comparisons from different runs do not isolate the effect of one PR.

Run from the repository root with Node 24 and the repository's chDB installation.
The recorder uses its own in-process database. It does not query a deployment.
Database test helpers are imported only when recording; Linux replay rejects a
process that has loaded the chDB native library.

```sh
node packages/clickhouse/src/server/benchmarks/soak/run.ts record \
  --directory=test-output/workflow-soak --ticks=600 --services=16
node packages/clickhouse/src/server/benchmarks/soak/run.ts measure \
  --directory=test-output/workflow-soak --samples=3 \
  --output=test-output/workflow-soak.jsonl
```

The default run executes 6,000 occurrences over 50 simulated hours, with four
concurrent runs. Four shipped trace detectors and a service availability burn
detector each run against two disjoint service cohorts. One cohort uses aligned
windows; the other offsets its windows by 17.037 seconds. The synthetic dataset
has 16 services, four operations per service, changing error rates and traffic,
and installed rollups whose coverage ends three quarters through the run. The
benchmark rollups store the names that the error rate, error rate change and
burn detectors read. The throughput spike detector reads `count()`, which no
declared name answers, so its queries read the source table.

Each occurrence creates a runtime, executes the detector and pipeline, emits
records and metrics, and carries its latest state into the next occurrence. The production engine
wrapper marks queries as workflow work, bypassing the completed-result cache.
Responses are recorded as Arrow IPC or JSON. Replay reads one packet per active
occurrence from disk; it does not retain the recording in a process-wide map.
Exact rendered SQL, bound values, settings, inline tables, emitted results and
state must match. Pack documents and resource metadata are pinned in the recording.
Validation is disabled, matching the benchmark's runtime preparation boundary.

RSS and heap measurements use normal GC during execution. Checkpoints are taken
every 100 occurrences; peak RSS is sampled every 50 ms and every 100 completed occurrences, independent of owner count. The OS
high-water mark is also recorded. CPU and wall time include packet reads, decoding,
verification and pipeline execution, and exclude initial document preparation.
`cpuMs` covers every process thread. `mainThreadCpuMs` covers the main thread.
`--sql-workers=<n>` runs in-memory plans on up to `n` SQL worker threads, with
`inline_below_cells: 0`, matching the server's `sql` pool setting. The default
of 0 runs plans on the main thread.
`--idle-worker` starts the `--sql-workers` threads when the SQL task registers
and runs every plan on the main thread with `inlineBelowCells: Infinity`. With
an arena enabled, the workers receive no published tables and hold no arena
memory; the run fails if the arena records a pin or a live block. The result reports
`idleWorker: true`. Subtract the RSS of a `--sql-workers=0` run with the same
arena settings to estimate the fixed cost of idle workers. Compare runs
without `--buffers`, which changes RSS.
`--worker-young-mib=<n>` sets `max_young_generation_size_mb: n` for SQL and
telemetry workers. The setting gives each worker a V8 young-generation heap
limit of `n` MiB. Results report the value as `workerYoungMiB`, or `null` when
the option is omitted.
`SOAK_ENGINE_COUNTS=<file>` counts the in-memory statement work of the first
tick and of the later ticks (`EngineAccounting`, see the fleet README's owner
counts), writes the counts to `<file>` and their tables per occurrence to
`<file>.md`. The counts slow the run, so take no timings with it.
`loaded` and `prepared` report startup separately. `prepared` includes the
compiler modules the occurrences evaluate with, which a server's executor pool
loads when it is created. `released` reports three forced
GCs after runtime, state and document references have been released; it is not a
steady-state RSS measurement. RSS does not equal live heap size, and a V8 heap
collection does not require the allocator to return pages to the OS.

This measures the workflow execution path. It excludes the production scheduler,
durable state-file I/O, network latency and database execution. Exporter queues
are excluded unless `--telemetry` is set.
The service cardinality and signal patterns are synthetic. It cannot establish
an entire server's memory requirement or the effect of production query latency.

## Prototypes

`--variant=planning-allocations` combines `requested-bindings` with the three
runtime changes from PR #2691. Compare it with `requested-bindings` to isolate
that PR. The measurement report is `dev-docs/planning-allocation-workflow-performance.md`
at commit `8fbda28a94`.
Historical variants require the source revision recorded in their report;
runtime checks enforce original and patched source hashes. Unit tests use fixed
patch fixtures so historical benchmarks do not constrain later production edits.

`--variant=requested-bindings` applies the exact runtime change from PR #2689,
including removal of the temporary requested-name set. Its source and patched
hashes are pinned separately from the earlier `lookup` prototype. Select it
explicitly; `all` and `combined` retain their original prototype selections.
The mixed workflow comparison at
`dev-docs/scalar-lookup-workflow-performance.md` (commit `8fbda28a94`) reports
five baseline/PR pairs and separate allocation profiles without server worker
pools.

`--variant=scope` lazily resolves resource-planning definition names rather than
allocating wrappers for every scalar at each query level. `--variant=placeholders`
limits the placeholder cache to two million key characters in addition to its
2,000-entry bound. `--variant=lookup` fetches requested scalar-presentation names
from each table instead of scanning every scalar. `--variant=combined` applies
all three source patches. `--variant=all --samples=3` runs all six variants in
rotating order, each in a fresh process.

`--variant=runtime` retains one runtime per workflow owner. This tests preparation
reuse together with the cost of retaining each runtime's existing compile caches.
The recording fixes the view and parameters. A production implementation would
need explicit invalidation and ownership for changing documents and bindings.

Source patches are applied only in the child process through a Node loader hook.
Their source and result hashes must match `prototypes/variants.json`. Unused patches
fail the process. Production source files remain unchanged.

For allocation diagnosis, pass `--profile` and a separate `--output` path. The
launcher writes a V8 allocation sample to `<output>.heapprofile`. Profiling affects
CPU and RSS; exclude those samples from comparisons. Use unprofiled fresh processes
and alternate variant order when comparing medians and ranges. Every measurement
holds the repository checks lock.

## Isolation controls

Create a zero-row response corpus without querying the database again:

```sh
node packages/clickhouse/src/server/benchmarks/soak/run.ts empty \
  --source=test-output/workflow-soak --directory=test-output/workflow-soak-empty
node packages/clickhouse/src/server/benchmarks/soak/run.ts measure \
  --directory=test-output/workflow-soak-empty --samples=3 \
  --output=test-output/workflow-soak-empty.jsonl
```

The preparation run keeps each response's schema, removes all rows, verifies
that every outgoing query still matches the full recording, and records the
empty pipeline's outcomes. Measurement then reads only these empty packets.
Compare their RSS separately: detector state and output intentionally differ.
Replay runs queries inline when `--sql-workers` is 0.

`--old-space-mib=256` tests V8 heap policy in the disposable child process. This
bounds old space, not RSS, and is not a proposed production server setting.
Allocation profiles default to a 16 MiB sampling interval for long runs; override
with `--sampling-interval=65536` for short attribution runs. Profile summaries
include cumulative sampled bytes and exclusive nearest-repository-frame totals.
These are estimates, not live memory measurements. Profiling requires one variant
and one sample per command so profile files are not overwritten within a batch.

## RSS attribution

Run a separate diagnostic process with `--diagnostics` and its own `--output`.
It enables the existing query-preparation metrics and writes cache entries,
key characters, lookup outcomes, resource-use counters, V8 heap spaces, and process
memory to `<output>.diagnostics/`. Captures occur after preparation, after 100 occurrences, just before the coverage
boundary, at completion
before collection, after collection with workflow owners retained, and after
owner release. On macOS, `vmmap` and `footprint` capture native memory regions
at each boundary; unsupported or denied OS inspection is recorded separately.
The final `memory-reduced` capture follows V8's diagnostic `last-resort` GC,
after owner release. Compare it with ordinary GC to investigate retained heap
capacity and allocator pages; it is not a proposed production GC policy.

`--heap-snapshots` also writes snapshots at the two collected boundaries.
Snapshot construction changes memory usage. In particular, a snapshot taken
with owners retained contaminates subsequent native-memory measurements after
release. Use a separate run without snapshots to compare native-memory lifetimes.
Keep all diagnostic timings and RSS out of the uninstrumented comparison.

The cache gauges count entries and UTF-16 key characters, not object retained
sizes. V8 capacity, used heap, external buffers, OS resident mappings and macOS
physical footprint are overlapping accounts; do not sum them. Shared resident
pages reported by `vmmap` do not necessarily belong to process RSS.

## Buffer accounting

`--buffers=natural` and `--buffers=floor` measure table `ArrayBuffer` bytes,
V8 heaps, and arena pages on the main thread and each SQL worker. Both modes load
`buffer_accounting_register.ts`, which inserts counting calls into seven
production sources in the benchmark process. Use these runs to compare buffer
bytes. Their CPU and RSS do not match ordinary measurements.

```sh
node packages/clickhouse/src/server/benchmarks/soak/run.ts measure \
  --directory=test-output/workflow-soak --buffers=natural \
  --sql-workers=1 --arena-mib=64 --pacing-ms=50 \
  --output=test-output/workflow-soak-buffers.jsonl
```

Each buffer is counted once, under the place that allocated it:

| Origin           | Buffer                                                     |
| ---------------- | ---------------------------------------------------------- |
| `ipc`            | Arrow IPC bytes a table keeps, such as a database response |
| `copy_out`       | The copy of a SQL worker result taken from its arena block |
| `transport_copy` | A column copied for a worker message outside the arena     |
| `built`          | Any other buffer of a table constructed in the isolate     |

`natural` counts created bytes by origin and samples
`process.memoryUsage().arrayBuffers` every 50 ms and every 100 occurrences. It
does not change when a buffer is released. `arrayBuffers` on the main thread
includes the whole arena, touched or not; subtract the result's `arena.budgetBytes`.

`floor` registers each buffer with a `FinalizationRegistry` and forces major
collections every 100 occurrences. `collected` records the counters after
collection: `outstanding` counts buffers tables still hold, and
`endedOutstanding` counts those created by ended occurrences. Registered
buffers are released only after a major collection, so `before` overstates the
bytes an ordinary run holds. In a Node 24.21 probe that allocated and dropped
4 KiB buffers, registration raised peak `arrayBuffers` from 15 to 70 MiB. Each
worker collects every 640 tasks and reports `arrayBuffers` in `floors`.

The `natural` run's `arrayBuffers` minus the `floor` run's
`collected.arrayBuffers` estimates the maximum bytes explicit release could
free at that point.

Each snapshot also reports the isolate's V8 heap in `heap`: `heapTotal`,
`heapUsed`, `physical` (physical bytes of all spaces), `malloced` (V8 memory
outside the spaces), `committed`, `used` and `physical` bytes for each space
in `spaces` (`new_space`, `old_space`, `code_space`, `large_object_space`, and
the others V8 reports), and collection counts and pause times in `gc`. A
`PerformanceObserver` for `gc` entries counts collections in each isolate. Node
delivers the entries in a task after the collection, and a snapshot can miss
the most recent collections. In a Node
24.21 probe with about 2,000 scavenges in 1.2 s of CPU, the observer did not
add measurable CPU.

`arenaWrittenBytes` is the size of the arena pages that the isolate has
written since it started. On the main thread it covers the blocks that the
main thread allocated: input publications and task result blocks. In a SQL
worker it covers the parts of result blocks that the worker wrote. Pages that a
block covers are counted as written, even when the writer leaves some bytes of
the block untouched. The page size comes from `getconf PAGESIZE`. The arena's
`touchedBytes` is the allocator's highest end offset. It overstates the written
bytes because it includes every unused page below the highest block.

Each SQL worker reports a sample every 16 tasks and every 50 ms. The 50 ms
reports run between tasks, and they are the only reports of a worker without
tasks. A worker sample adds `tasks`, `peakArrayBuffers`, and `peakHeap`, the
reported heap with the highest `physical` size. `buffers.workers` holds the
last sample of each worker at the end of the run. Each buffer checkpoint holds
the samples received by then in `workers`. `workersAtPeakRSS` holds the samples
received when the main thread recorded its peak RSS. A sample can be up to
50 ms older than the checkpoint or peak that holds it.

`arena.publications.pins` counts the pins that task acquisitions took.
`arena.publications.adopted` counts result blocks that an occurrence kept as
the publication of the result table, shrunk to the bytes the result uses,
which a later task of the occurrence reads as its input without a copy. `arena.pinsPerPublish` divides `pins` by
the number of copies of a table into the arena: live publications plus
evictions plus releases, minus `adopted`. The ratio is the average number of
pins per copy.

`arena.outsideBytes` reports bytes covered by the budget outside the arena's
segments at the end of the run. `keptRegions` and `runRegions` are the chunk
buffers of kept AST regions and run regions (`astRegionBytes`). `boundPlans`
is the size of encoded bound plans (`boundPlanBufferBytes`). `peak` is the
highest outside-byte total the arena read. The arena's `outsideBytes` and
`peakOutsideBytes` counters report the current and peak totals, respectively.

`arena.waits` counts SQL tasks that waited for arena memory before their
inputs and result block were acquired, including cancelled waits.
`arena.waitMs.total` and
`arena.waitMs.max` are the total and the longest wait in milliseconds of the
waits that acquired. `arena.spilledBytes.input` and
`arena.spilledBytes.result` hold the bytes of the tables that travelled in
packets outside the arena, by reason: `oversized`, `exhausted`, `fragmented`,
and `unaligned` for inputs; `oversized`, `exhausted` and `fragmented` for a
task without a result block, `overflow` for a result larger than its block, and
`unaligned` for results. `arena.publications.resultSpills` counts the tasks
without a result block by reason. `arena.copiedBytes` counts result bytes
copied out of the arena.

`--arena-mib=<n>` sets the shared arena budget for worker tables to `n` MiB.
The default arena budget, 0, disables the arena. Each occurrence frees the arena
blocks of its input tables and results when it ends, as the workflow executor
does; `--retain-publications` runs every occurrence without a lifetime, which
keeps input blocks until eviction and frees each result block once the result
is copied. A SQL worker detaches
unshared table buffers when `ArrayBuffer.prototype.transfer` is available;
`--retain-task-buffers` leaves them to garbage collection. `--pacing-ms=<n>`
sets the minimum interval between occurrence starts. Wall time includes pacing
waits.

`--telemetry=inline` or `--telemetry=worker` sends each occurrence's emit batches
through the server's workflow event emitter, which encodes OTLP/HTTP JSON and
posts it to `otlp_sink.ts` in a separate process. `inline` delivers on the main
thread; `worker` delivers on one telemetry worker, as the server's `telemetry`
pool does. The sink's process is not measured. Without the flag, each
occurrence materializes its records on the main thread for verification.
Delivered runs replace that check: per-occurrence outcomes and `verification`
are not compared, and the sink's log record and metric point counts must equal
the recording's `emittedRecords` and `emittedMetrics`. `delivered` reports the
sink's request and record counts. Only `measure` accepts the flag.

`--warmup-ticks=<n>` starts CPU and wall time after the first `n` ticks. A
positive value excludes startup and compilation work performed during those
ticks; the default, `0`, includes startup in the measurement.
`measuredOccurrences` counts occurrences after the warm-up ticks. `workerCpuMs`
reports CPU by worker kind over the measured ticks. Worker samples follow a
task by at most one second. `cpuMs` covers every process thread, including V8
and libuv threads.

## Detector matrix

`matrix.ts record` records eleven cases, each with 6,000 occurrences and 16 services.
The five detector definitions run individually with ten owners. The service-error
threshold also runs with one and 100 owners, and with ten and 100 separate frame
roots. Separate roots retain the same shipped view imports and query inputs.
`viewCompilations` reports the actual number of resolved compilation objects.

The `global-10` and `global-100` controls redistribute the one-owner recording's
same 6,000 windows across ten and 100 independent state owners. Each owner is
evaluated every tenth or hundredth window. These controls hold query inputs,
responses, order and upstream query work fixed, while changing state continuity. Preparation
verifies every query against the donor and records each control's own outcomes.

All matrix occurrences run serially. Identical queries therefore execute once
per occurrence without in-flight deduplication. Each owner has independent state.
Occurrences run back-to-back; simulated windows do not impose wall-clock waits,
so this replay does not model idle GC between scheduled runs.
The ordinary cases use consecutive five-minute windows per owner. Changing owner count changes the number of
windows per owner: 6,000, 600 or 60. Rollup coverage ends 75% through each case;
the duration, state warmup and signal history still differ. Use the same-owner
shared/separate-root pair to isolate view ownership. Do not interpret the owner
count comparison as a pure owner-retention experiment.
Separate roots are resolved concurrently before execution timing; their
preparation peaks include that concurrency. Use the collected live-owner
diagnostics to distinguish retained graphs from temporary preparation objects.

```sh
node packages/clickhouse/src/server/benchmarks/soak/matrix.ts record
node packages/clickhouse/src/server/benchmarks/soak/matrix.ts measure --samples=3
```

Completed recordings are skipped when resuming recording. Cases rotate across
samples and each measurement starts a fresh child process. `--case=burn` selects
one case; `--profile --samples=1` or `--diagnostics --samples=1` runs a separate
instrumented sample. Raw records and expected outcomes are verified on every
replay. The recorder reuses identical database responses within a tick; replay
still decodes and executes each occurrence independently.

For Linux, create a disposable Node 24 container with a Docker volume at `/work`.
Copy the repository into the volume and install Linux dependencies using
`corepack pnpm install --frozen-lockfile --ignore-scripts`. Copy the completed
recording directories into the same relative location under `/work`. Keep source
files synchronized with the host checkout. Before replay, the host verifies a
SHA-256 manifest of tracked package and application files inside the container. Run from the host:

```sh
node packages/clickhouse/src/server/benchmarks/soak/matrix.ts measure \
  --linux-container=noemata-soak --samples=3
```

The host acquires the shared checks lock for each `docker exec` measurement.
Use relative repository paths for recordings and outputs. Results identify the
worker's Node version, platform, architecture and kernel. Allocation profiles and
diagnostics are written inside the container; copy them out after the run.
The replay has no database connection, query workers or host bind-mounted files.

Linux diagnostics collect `/proc/self/smaps_rollup` and `/proc/self/status` for
process RSS, PSS, anonymous residency, file residency and swap. They also collect
cgroup v2 `memory.current`, `memory.peak`, `memory.stat` and `memory.events`.
Cgroup charges include filesystem cache and other container processes. Its peak
covers the container's lifetime, including installation and earlier samples;
use the worker's `maxRSS` for per-process peaks. Container and process counters
must not be added. The diagnostic reader expects a cgroup v2 container with its
own cgroup mounted at `/sys/fs/cgroup`.

## Startup and low-activity controls

See the measured Linux results in
[Performance findings](../../../../../../dev-docs/performance-findings.md#server-and-startup).

Record a control with `--control=<name>`, then replay its directory with the same
launcher and Linux container support:

```sh
node packages/clickhouse/src/server/benchmarks/soak/run.ts record \
  --control=workflow-once --directory=test-output/startup-controls/workflow-once
node packages/clickhouse/src/server/benchmarks/soak/run.ts measure \
  --directory=test-output/startup-controls/workflow-once \
  --linux-container=noemata-soak --samples=3 \
  --output=test-output/startup-controls/workflow-once-linux.jsonl
```

Controls share the same application imports and pinned pack documents:

- `modules` imports the runtime without creating a document store or engine.
- `documents` creates the store and engine without listing workflows.
- `catalog-disabled` also lists all authored workflows, with every definition
  disabled. This isolates catalog discovery from view preparation and execution.
- `workflow-ready` enables only the shipped `service_error_rate` detector and
  resolves its view without executing it.
- `workflow-once` and `workflow-ten` execute that one owner once or ten times,
  creating a fresh runtime for each advancing five-minute window.
- `pages-once` loads Services with all workflows disabled and skips workflow listing. `pages-three` loads
  Services, Service Overview for `service-0`, and Hosts sequentially through one
  store and engine. Each page creates a fresh block runtime and must settle
  without errors. The engine retains its default interactive result-cache policy.

Replay verifies each operation's requests and outputs and releases its response
packet after verification. Workflow state, the engine and the view instance remain
reachable through idle measurements. Page snapshots and block runtimes are
released when each load finishes. Page and workflow controls use synthetic data
with 16 services, four operations per service, four hosts and installed rollups.

Each replay remains idle for 30 seconds, sampling at five and 30 seconds. Use
`--idle-ms` when recording to select another duration. No forced GC occurs during
preparation, execution or idle time. The usual post-release collection and
separate `--diagnostics` controls remain available. `loaded` precedes application
imports; phase rows include import, document, engine and per-operation CPU/memory.
Use fresh processes, rotate case order and exclude recording/diagnostic runs from
normal RSS comparisons. These controls run no scheduler, HTTP server, browser
layout, exporter or query worker. They measure the shared frame/workflow runtime,
not complete production server or browser memory.

## Native allocation and page residency profiling

Use `--native-profile=perf` or `--native-profile=heaptrack` with `--diagnostics`,
`--linux-container` and one sample. Give each run a fresh output path; the launcher
refuses to overwrite a native capture. Results remain subject to the same replay
verification. Profiling changes CPU, GC timing and RSS, so keep these runs
separate from uninstrumented comparisons. See the native RSS findings in
[Performance findings](../../../../../../dev-docs/performance-findings.md#what-drives-rss).

Install `linux-perf`, `heaptrack` and `binutils` in the disposable Linux container.
For perf, create it with `--cap-add PERFMON --cap-add SYS_PTRACE --cap-add SYS_ADMIN
--security-opt seccomp=unconfined`, then mount tracefs inside that container:

```sh
docker exec noemata-soak mount -t tracefs tracefs /sys/kernel/tracing
node packages/clickhouse/src/server/benchmarks/soak/run.ts measure \
  --directory=test-output/startup-controls/workflow-once \
  --linux-container=noemata-soak --diagnostics --native-profile=perf \
  --output=test-output/workflow-once-perf.jsonl
```

The worker records timestamped GC events, V8 counters and individual `/proc/self/smaps`
mappings under `<output>.native/`. Perf records every page fault and mmap, munmap,
madvise and mprotect entry/exit from process launch, using the monotonic clock.
Node enables JS perf maps and interpreter frames. The wrapper preserves the perf
map after exit. Cancellation terminates the profiler and worker process group.

Decode in the same container, where the recorded binaries and `/tmp/perf-PID.map`
are available. Restore the saved map to `/tmp/` if necessary. Request symbol fields
explicitly: otherwise perf can omit syscall callchains from its textual output.

```sh
perf script --show-lost-events --ns -i CAPTURE/perf.data \
  -F +pid,+tid,+ip,+sym,+dso > CAPTURE/perf.txt 2> CAPTURE/decode.log
node packages/clickhouse/src/server/benchmarks/soak/native_summary.ts CAPTURE
heaptrack_print -f CAPTURE/heaptrack.gz -n 8 -s 2 -T 0 -a 0 \
  -F CAPTURE/native-peak.folded --flamegraph-cost-type peak > CAPTURE/heaptrack-report.txt
```

The summary matches successful mapping calls by thread, handles partial unmapping
and address reuse, and attributes each smaps region only when its entire address
range has one known origin. File mappings and the native brk heap are separate.
Virtual reservation and syscall byte counts are not resident bytes. Lost events,
unmatched exits and unresolved mappings must accompany any interpretation. Fault
stacks identify the code touching pages; they do not identify retaining objects.
Basic JS perf maps can be ambiguous when JIT code addresses are reused. Use native
stacks for mapping ownership and V8 allocation profiles for application allocation
sites. Heaptrack's malloc totals exclude V8's direct page allocations. Its shutdown
leak count does not measure retained application memory during execution.
