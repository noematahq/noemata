# Workflow fleet memory benchmark

Measures main-thread memory as a function of the number of active workflow
definitions. Use it to compare per-definition retention, such as alert
machines, detection instances, and in-memory plans, between revisions.

Run from the repository root with Node 24 and the repository's chDB
installation. Record once, then measure any counts up to the recorded count:

```sh
node packages/clickhouse/src/server/benchmarks/fleet/run.ts record \
  --directory=test-output/workflow-fleet --workflows=6000 --old-space-mib=16384
node packages/clickhouse/src/server/benchmarks/fleet/run.ts measure \
  --directory=test-output/workflow-fleet --workflows=100,1000,3000,6000 \
  --old-space-mib=16384 --output=test-output/workflow-fleet.jsonl
```

`record` and `measure` run each count in a fresh process under the
repository checks lock. `measure` appends one JSON line per count to
`--output` and prints Markdown tables of the final memory, the allocation and
collections of each occurrence, the object counts when `--census` is set, the
statements by family, each thread's heap, programs and codes, and the
per-workflow slopes (see [Measurements](#measurements)). On an Apple M-series
laptop, recording takes 1 to 1.5 minutes per 1,000 workflows, and measuring
takes about 35 s per 1,000 workflows plus the census. A 6,000-workflow
measurement takes about 4 minutes.

For 5,000 or 10,000 workflows, record with one SQL worker, so that the main
thread does not keep the decoded in-memory plans, and measure with the same
worker count:

```sh
node packages/clickhouse/src/server/benchmarks/fleet/run.ts record \
  --directory=test-output/workflow-fleet-10k --workflows=10000 --sql-workers=1 --old-space-mib=8192
node packages/clickhouse/src/server/benchmarks/fleet/run.ts measure \
  --directory=test-output/workflow-fleet-10k --workflows=200,1000,5000,10000 --sql-workers=1 \
  --old-space-mib=8192 --output=test-output/workflow-fleet-10k.jsonl
```

The recording holds the responses of one chunk of 250 workflows in memory,
writes about 45 MB of packets per 1,000 workflows, and keeps one state file
per workflow in the OS temporary directory. Its main-thread heap is about the
measured heap of the largest count plus that chunk's responses.

The final memory and slope tables report `kept regions`, the chunk buffers of
the process's kept AST regions (`astRegionBytes(true)`). The server's
`shared_memory.budget_mb` covers these bytes. With `--arena-mib`, the arena
also accounts for run-region buffers and encoded bound plans when limiting its
blocks (`sqlArenaOutsideBytes`). The result's `arena` field contains the arena,
publication, and SQL task counters after the last occurrence
(`SharedArena.stats`, `ArenaPublications.stats`, and `SQLWorkerArena.stats`).

## Attribution loop

`evaluate.ts` is the loop for changes to per-workflow memory. It replays a
recording at a few counts, reports each occurrence's main-thread allocation
and collections, writes a heap snapshot after the last occurrence while every
workflow is still active, and attributes each snapshot's reachable bytes to the classes that own
workflow engine state:

```sh
node packages/clickhouse/src/server/benchmarks/fleet/evaluate.ts \
  --directory=test-output/workflow-fleet --workflows=200,1000 \
  --output=test-output/fleet-evaluate [--class=QueryTemplate] [--sql-workers=2] [--profile] \
  [--owner-counts] [--assert-disposal]
```

Each count runs `worker.ts measure` in a fresh process, which fails when an
outcome or a request differs from the recording. On an Apple M-series
laptop, 200 workflows take about 10 s and 1,000 workflows about 50 s, with
5 occurrences, plus about 30 s to attribute both snapshots. `--output` holds
`<count>.json`, `<count>.heapsnapshot`, and `<count>.stderr.log`. Each
worker run holds the repository checks lock, as `run.ts measure` does. The
attribution reads the snapshot files without the lock. The memory numbers
follow forced collections and do not depend on load.

- `--workflows`: comma-separated counts; defaults to `200`. Two counts add the
  per-workflow slope, which excludes the fixed cost of modules and views.
- `--sql-workers`: defaults to 2. With 0, in-memory plans and their decoded
  form stay on the main thread. Compare heap numbers only between runs with
  the same worker count, because `run.ts` and a direct `worker.ts` run default
  to 0. On main, the `heapUsed` slope is about 850 KB per workflow with 0
  workers and about 320 KB with 2, for 100 → 300 and 200 → 1,000 workflows
  alike.
- `--class=<name>`: also prints who holds the instances of the class and the
  bytes each of its fields reaches; may repeat.
- `--profile`: writes `<count>.cpuprofile` of the second occurrence.
- `--old-space-mib`: the heap limit of the worker and of the attribution;
  defaults to 8192.
- `--owner-counts`: counts instead of attributing; see
  [Owner counts](#owner-counts). The run writes `<count>.owners.json` and no
  snapshot.
- `--assert-disposal`: disposes the `WorkflowRuntimeHost` and then the frame
  store after the measurements. The run fails when a second heap snapshot
  holds a `ViewInstanceNode`, a `WorkflowInstanceNode`, an `InstanceStatement`,
  a `PreparedStatement`, a `ViewNode`, a `WorkflowNode`, or a
  `ParameterizedViewNode` other than the empty view and its lowered view,
  which the process host owns. It also fails when a node host or a lease of a
  host entry was garbage collected without disposal, and when the store's
  `QueryInterningTable` is reachable without passing through a `FrameStore`
  object. The worker still references the disposed store, so the snapshot
  holds three tables, and two of them are reachable outside a store: the
  process table and the table of the scenario fixtures. The failure names the
  holders of those objects and the retainer paths of the tables.

`attribute.ts <workflows>:<snapshot>…` attributes existing snapshots, such as
one from `run.ts measure --heap-snapshot`. Its rows are `OWNER_GROUPS` in
`heap_attribution.ts`. Each row names the planned owner of
`dev-docs/node-hosts.md` that its objects belong to, and the rows of a
shorter-lived owner come first:

| Planned owner                                | Rows                                                                                                                                                                                                                                                                        |
| -------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `WorkflowRuntimeHost`                        | `LevelShape`; `PreparedStatement`; `InstanceStatement`; alert machines; detection steps and instances; the rest of the `WorkflowInstanceNode`s; `ViewInstanceNode`s, the empty view's included; the runtime host with its cache entries (`NodeHostEntry`, `HostedWorkflow`) |
| `PageRenderHost`                             | `PageInstanceNode`s, which the fleet does not create                                                                                                                                                                                                                        |
| `FrameStore`: resolved tier                  | `WorkflowNode`s; view invocations, parameterized views and relations, resources, view scalars, view relations, and `ViewNode`s                                                                                                                                              |
| `FrameStore`: documents and definition nodes | every `…DefinitionNode` and `WorkflowInvocationNode`; source, override, and merged documents                                                                                                                                                                                |
| interned query nodes                         | the node and syntax caches of every interning table (`QueryInterningTable` and its `InternedEntries`)                                                                                                                                                                       |
| everything else                              | query templates; in-memory plans; the `LRUCache` instances; `other`, which holds modules, the store, and the engine                                                                                                                                                         |

A resolved connector or resource entry is a plain object. It counts in the row
of the node that holds it, or in `other` when only the store's file entry
does.

The attribution prints two partitions. In the first, the interned row follows
every node owner, so an interned node counts in the interned row even when an
owner holds it. In the second, the interned row comes first: it counts the
nodes that only the caches hold, and an interned node that an owner holds
counts with the last owner that reaches it. The table by planned owner shows
both, and the second as `with its interned nodes`.

- `exclusive heap KB/wf`: heap bytes that become unreachable when only the
  row's instances are removed, per workflow.
- `heap KB/wf` and `buffers KB/wf`: the partition. A row counts the bytes that
  become unreachable when its instances are removed in addition to those of
  the rows above it, so a byte that several rows reach counts in the row that
  removes its last path, and the rows sum to `reachable`. `buffers` are
  `ArrayBuffer` backing stores, which `process.memoryUsage()` reports in
  `arrayBuffers`; the heap columns correspond to `heapUsed`.
- The slope tables divide the change of each row or planned owner between two
  counts by the change in workflows. The table by planned owner adds the
  least-squares line through every count: its slope, and its intercept as the
  fixed part. `other by class` lists the classes in `other` that grow most.
- `Node and document classes that no row removes` lists the classes named
  `…Node` or `…Document` with at least 1 KB in `other`. A tier class in that
  list has no row.

Reachability follows strong edges from the snapshot root and holds a WeakMap
value while its key and its table are reachable. Weak references and
finalization registries do not retain.

## Owner counts

`evaluate.ts --owner-counts` runs each count with `FLEET_OWNER_COUNTS` and
prints what `owner_accounting.ts` records through the node accounting hook
(`nodeAccounting`). The recorder holds every interned node, so these runs
measure no memory. The worker loads each workflows file and resolves each
view inside a bracket named for its owner. It runs each workflow inside its
own owner bracket.

- **Node cache entries**: the entries of every node cache and syntax cache
  before the runs, after the first occurrence, and after the last. `module
constants` are the entries a cache held when the recorder first saw it.
  `evicted` counts the entries a cache's bound removed.
- **Lookups by source and outcome**: `intern` and `text` are the cached
  builders, `syntax` is the interned syntax of a position and text, and
  `probe` is the uncached builders, which read the caches and store nothing.
- **Acquisitions inside workflow runs**: an acquisition is a lookup of a
  cached builder that returned a node. `distinct nodes` counts each node once
  per run, and `roots` counts the acquired nodes that no later acquisition of
  the run holds as a child. The recorder captures the call site of each
  acquisition in the first and the last occurrence: the first stack frame
  outside `packages/sql/src/shared/`. One table sums both occurrences by the
  directory of the call site, and another lists the call sites of the last
  occurrence. The capture makes the first occurrence about twice as slow.
- **Workflows per interned node**: the interned nodes by the number of
  workflows whose runs acquired them.
- **Bytes per workflow of owner counts and owner lists**: 8 bytes per list
  entry and per count field. What a workflow keeps is its first occurrence
  minus the last one, because every run repeats the acquisitions of the last.
  The lower bound lists the roots, the upper bound lists every acquisition and
  adds a count field to each node the workflow added to the caches.
- **Statement compiles**: the compiles of statement invocations by occurrence:
  those of an instance statement, the occurrences served by its prepared form,
  newly compiled statements, prepared forms kept, and prepared forms replaced
  by a compile against another view instance. Only an instance statement's
  compile can be prepared. The `kept on new statement nodes` column counts
  prepared forms of instance statements whose queries no earlier occurrence
  compiled. A count above zero after the first occurrence means that the
  occurrence built a statement and prepared its compile.
- **In-memory statements**: the work of each statement that reached
  `tryInMemoryQuery` (`EngineAccounting` in
  `packages/sql/src/shared/engine/engine_accounting.ts`), for the first
  occurrence and per later occurrence, each by the source of the compiled
  statement: `prepared` for the compile that an instance statement keeps as
  its prepared form, `instance` for another compile of an instance
  statement, `node` for a statement node that the run built,
  `inline` for a statement over inline tables only. It counts compiles, the
  routes of `tryInMemoryQuery`, compositions, plannings and whether an earlier
  planning of the engine had the statement key and the same value types,
  value presence, input schemas and settings, SQL prints, database requests,
  walks for tables and fragment program reads, and lists the statements that
  were not prepared and ran in memory by the start of their SQL text.

## Worker environment

`run.ts` passes its environment to the worker. `evaluate.ts` sets the
variables of its options. Both accept these switches:

| Variable                       | Effect                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `FLEET_PROFILE_TICK=<t>`       | Writes a CPU profile of occurrence `t` (0-based) to `<FLEET_PROFILE_PREFIX>.cpuprofile`, sampled every 250 µs.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `FLEET_OUTCOME_DUMP=<prefix>`  | Writes the outcome text and request fingerprints of each workflow in `FLEET_OUTCOME_DUMP_WORKFLOWS` (default `0,1,2`) to `<prefix>.<t>.<i>.json`. Diff two dumps to find the field an outcome mismatch comes from.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `FLEET_STATEMENT_PAGES=<file>` | Writes the HTML page `<file>` and its `-ast.html` sibling (`statement_pages.ts`): each statement the first workflow of each kind plans in its third occurrence, including statements over inline tables, as the run passes it in and as the compiled statement the run executes, against the second occurrence. The worker records each compiled statement the engine of a recorded workflow plans. The first occurrence reads no earlier state, so its statements can differ. Every node is marked by its origin: constructed with the workflow definition (its parse, or its detection lowered to query nodes) or with its view, while the documents load; cached; the same uncached node in both runs' input, shared with up to eight other workflows of the kind or held by this workflow only; only in an earlier run's input; built by an earlier compile; or built in the third run, passed in or compiled. A node of the third run with the key of a node of the second is also marked rebuilt. An interned node carries the mark of the phase that first constructed it. The `-ast` page also shows the ClickHouse tree that each node's printed SQL parses to. The recorded statements stay reachable, so leave it unset when measuring memory. |
| `FLEET_NODE_COUNTS=<file>`     | Writes the query node constructions by kind and path, node cache lookups by source and outcome, traversals with their visited nodes, and rewrites with the number that returned their input unchanged, over every occurrence, to the JSON file `<file>` (`NodeCounts` in `node_accounting.ts`). A traversal driver without a pass name is named by its caller's `path:line`. The counts slow the run, so take timings without it.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `FLEET_STATEMENT_KEYS=<file>`  | With `FLEET_NODE_COUNTS`, writes which workflows plan each statement key, the decoded tree and the start of the SQL text of its first planning, the keys of each workflow's second occurrence, and the estimated bytes of five untyped plans by field to the JSON file `<file>` (`statement_keys.ts`).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `FLEET_RETAIN_PLANS=1`         | With `FLEET_NODE_COUNTS`, retains the untyped plan of each statement key in the engine accounting (`EngineAccounting.retainPlans`), so that the heap after the run shows what kept untyped plans would hold, and lists the retained plans in the node counts file. It exists for that measurement.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `FLEET_OWNER_COUNTS=<file>`    | Writes the node cache entries, the lookups of each owner bracket, the owners of every interned node, and the prepared statements and in-memory statement work of each phase to the JSON file `<file>` (`FleetOwnerCounts` in `owner_report.ts`); see [Owner counts](#owner-counts). It cannot be combined with `FLEET_NODE_COUNTS`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `FLEET_MEMORY_DETAIL=1`        | Adds `memoryDetail` to the result: V8 heap and space statistics, `external`, and `arrayBuffers` of every thread, the RSS, and a `vmmap` of the process on macOS. Worker threads answer because `run.ts` and `evaluate.ts` start the worker with `--import` of `memory_probe.ts` (`MEMORY_PROBE_IMPORT`).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `FLEET_MEMORY_SNAPSHOTS=<dir>` | With `FLEET_MEMORY_DETAIL`, writes `thread-<id>.heapsnapshot` of every thread to `dir`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `FLEET_MEMORY_SETTLE_MS=<ms>`  | With `FLEET_MEMORY_DETAIL`, waits before `vmmap`, so V8 can release pooled pages.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |

## Options

`record` takes the fleet parameters and stores them in `config.json`:

| Option              | Default                                                             | Meaning                                                        |
| ------------------- | ------------------------------------------------------------------- | -------------------------------------------------------------- |
| `--workflows`       | required                                                            | The largest count the recording serves.                        |
| `--occurrences`     | `3`                                                                 | Occurrences of every workflow, at least 2.                     |
| `--frames`          | `8`                                                                 | Host frames, each with its own view node.                      |
| `--files-per-frame` | `4`                                                                 | Workflows files in each frame.                                 |
| `--mix`             | `threshold:5,threshold_ungrouped:2,changes:1,appears:1,burn_rate:1` | Relative weight of each workflow kind; omitted kinds get 0.    |
| `--seed`            | `1`                                                                 | Seeds the definition generator.                                |
| `--services`        | `16`                                                                | Services in the synthetic traces and in the generated filters. |
| `--groupings`       | `5`                                                                 | Distinct `group_by` values of grouped thresholds, 2 to 155.    |

`measure` takes:

- `--workflows=<counts>`: comma-separated counts up to the recorded count;
  defaults to the recorded count.
- `--output`: the JSON lines file; defaults to `test-output/workflow-fleet.jsonl`.
- `--census`: also counts live instances of the classes listed under
  [Measurements](#measurements). Each class adds about 8 s per GiB of heap.
- `--heap-snapshot`: writes `<output>.<count>.heapsnapshot` at the largest
  count, after the census.
- `--assert-disposal`: as for `evaluate.ts`.
- `--mark`: after the last occurrence, marks the store's interning table 7
  times (`FLEET_MARK_RUNS` sets another number) and once more with a
  recording mark for the counts (`FrameStore.markLiveOwners`). A mark deletes
  nothing. The report adds a
  table with the first and the median time of a mark, the median CPU time of
  the main thread, the holders entered, the references followed, and the
  table entries reached and not reached.
- `--release-after=<n>`: releases the store's interning table after
  occurrence `n`, counted from 1 (`FrameStore.releaseInterned`). The run
  fails when an object still holds a released entry after a forced
  collection, when a mark meets a value it cannot enter, such as a function
  or an instance of a class without `markInterned`, and when
  an outcome of a later occurrence differs from the recording. The report
  adds the entries that the next occurrence stores.
- `--churn=<share>`: after the last occurrence and the measurements, releases
  the table, adds a workflows file, removes that share of the workflows
  files in one update, and replaces the frame file of one host frame. Each
  step fails as a `--release-after` release does. The report adds, for each
  step, the time of the step, whether the store marked, and the table
  entries before and after. The
  runtime host of a churn run reads the store's workflow for each scenario
  workflow, so it retires the instances of the removed workflows alone.
- `--sql-workers=<n>`: runs in-memory plans on up to `n` SQL worker threads
  with `inline_below_cells: 0`, as an enabled server `sql` pool does. The
  default, 0, runs them on the main thread, as the server does by default.
- `--arena-mib=<n>`: with `--sql-workers`, passes worker tables through a
  shared arena of `n` MiB. The server's default budget is 64 MiB. The main
  thread's `arrayBuffers` includes the whole arena budget.

Both actions accept `--old-space-mib`, which sets `--max-old-space-size` in
the worker. At 3,000 workflows the heap exceeds 2.4 GiB, and above about
4,500 workflows it exceeds Node's default 4 GiB limit. The limit does not
change the measurements, which follow forced collections.

## Workflows

`definitions.ts` generates workflow `i` from the seed and `i` alone, so the
first `n` workflows are the same for every count. Each workflow draws its
kind from the mix and varies its definition:

- `threshold`: the reading (`EntryErrorRate`, `ErrorRate`, `DurationP95`,
  `DurationP99`, quantile and average latency, request and error counts) on
  `traces` or `entry_requests`, `group_by` (one or two dimensions), zero to
  two `where` filters, the `require` volume guard, one to three levels with
  drawn operands (`above`, `below`, hysteresis, `between`, `outside`),
  `for`, `no_data`, `limit`, `body`, `alert.emit`, detector `emit`,
  attributes, resource attributes, and `recommend`.
  `--groupings` sets how many groupings a grouped threshold draws from:
  the first entries of `THRESHOLD_GROUPINGS`. The first five are the
  groupings of the default fleet. The other 150 are the combinations of one
  to three columns that the seeded spans set, alternating between `traces`
  (`ServiceName`, `SpanName`, `ServiceVersion`, `StatusCode`, `SpanKind`,
  `DeploymentEnvironment`, `TelemetrySdkLanguage`) and `entry_requests`
  (the same with `Operation` for `SpanName` and `SpanKind`, and `HttpMethod`
  and `HttpRoute`). The option changes the `group_by` of a grouped threshold
  and the draws that follow it in the same workflow, so the default
  reproduces earlier recordings. A `config.json` without `groupings` is read
  with the default.
- `threshold_ungrouped`: the same without `group_by`.
- `changes`: the value, grouping, filters, `interval`, `window` (6 to 24
  hours), `kinds`, `min_magnitude`, predicate levels, and `alert.limit`.
- `appears` (the seen-set detector): the identity columns, filters,
  `remember`, `initialization`, and the alert block.
- `burn_rate`: grouping, filters, `objective`, `window` (1 to 7 days), and
  `alert` (the default lattice, recording only, or authored levels).

Workflow `i` lives in `@frames/@fleet/frame-<i mod frames>/rules-<j>.workflows.json`,
where `j` is `floor(i / frames) mod files_per_frame`. Each frame directory has a
copy of `@opentelemetry/index.frame.json`, so every frame has its own route
view of the shipped OpenTelemetry tables, and every file has its own
detection plans. The unit tests pin the kind counts of the default mix at
1,000 workflows and check that 300 generated workflows pass schema
validation.

## Execution

The worker creates one `WorkflowRuntimeHost` over its store and engine, as the
server does. The host keeps one view instance per host frame and one
`WorkflowInstanceNode` per workflow, and each occurrence leases its instance
from the host for the run, so every occurrence compiles against the same
nodes with `compileStatement`. Each occurrence creates its runtime
with `frameRuntime` and runs the `WorkflowNode` the store loaded under the
workflow's scenario ref (`scenarioWorkflow`), with `runOccurrence` from
`detection_scenario.ts`. Occurrence `t` of
every workflow ends at the same five-minute boundary, and occurrences run
serially, workflow by workflow. The first occurrence plans against an empty
alert state; later occurrences read the carried state. Carried state goes to
disk between occurrences in the workflow store's JSON encoding, so the
measured heap holds no workflow state.

## Recording and replay

`record` seeds the soak harness's synthetic traces (`../soak/seed.ts`) and
rollups in an in-process chDB database and runs every occurrence against it.
The recorder stores the responses of each occurrence of 250 consecutive
workflows in `tick-<occurrence>-<chunk>.bin`, sharing identical responses
within the packet. Replay reads one packet at a time and releases it before
the measurement. Each workflow's outcome and its sorted request fingerprints
must match the recording. The outcome digest reads state tables as rows and
sorts the emitted records, so a recording made with plans on the main thread
also verifies a replay with `--sql-workers`. A request whose SQL, settings, or
inline tables differ fails with `Unrecorded request`. Record again after a change to the
rendered SQL, the generator, or the pack documents, which are pinned in
`packs.json`. A recording of 3,000 workflows with three occurrences takes
133 MB of disk.

The fleet reuses the soak harness's seed data, database setup, rollup
catalog, request fingerprints, and occurrence driver. It has its own worker
because the soak worker records one packet per owner and occurrence for up
to 100 copies of five shipped detectors, keeps carried state in memory, and
reports RSS over thousands of occurrences. This benchmark needs thousands of
distinct definitions, a few occurrences each, and the heap after forced
collection.

## Measurements

After every occurrence of all workflows, the worker runs three full
collections and records `process.memoryUsage()`. The report shows `heapUsed`
after the first occurrence and after the last, `arrayBuffers`, `external`,
and RSS. Every JSON line also holds the memory after loading and after
preparation, before the first occurrence, per-occurrence wall time,
main-thread CPU time, and process CPU time, and the time spent in forced
collections and the census. Both CPU times include state and packet I/O.
Process CPU time also covers SQL workers and chDB threads. The report shows
both CPU times per workflow, averaged over the occurrences after the first.
Preparation loads the compiler modules the occurrences evaluate with, as a
server's executor pool does when it is created, so no occurrence loads them.

During each occurrence, the worker reads V8's used heap size before and after
every main-thread collection with `v8.GCProfiler`, which does not change when
collections run. The used size grows only by allocation and shrinks only in a
collection on the main thread. The sum of its growth between collections is
therefore the number of bytes allocated on the main thread's heap. For a loop
of 112-byte objects, the sum is within 0.03% of the expected bytes
(`allocation.test.ts`). Two background activities also change the used size
without a collection: the optimizing compiler's threads add code and
trusted-space objects, and concurrent sweeping frees pages after a
mark-compact. Each changed a window's count by up to 0.7 MiB, independent of
the window's size. That is under 0.1% of an occurrence at 200 workflows, but a
large share of a single run's window. Node 24's
`v8.getHeapStatistics()` has no `total_allocated_bytes`. The sampling heap
profiler, with collected objects included, estimates the same sum within 1% at
its default 32 KB interval but adds about 35% CPU to an allocation loop, so
the worker doesn't use it. Each tick in the JSON line holds:

- `allocation`: the bytes allocated during the whole occurrence, and the
  count and total pause of minor collections, mark-compacts, and all
  collections including incremental marking steps.
- `runAllocatedBytes`: the bytes allocated inside workflow runs, which create
  the runtime, run the occurrence, and dispose the runtime. The rest of
  `allocation.bytes` is the benchmark's packet reads, state files, and
  outcome digests, plus about 1 KB per run for the run meter itself.

Neither window includes the forced collections after an occurrence. Neither
counts `ArrayBuffer` backing stores or SQL worker threads. The report shows
the allocated bytes and the collection pause time per workflow in the last
occurrence, because the second occurrence still allocates about twice as much
as the third and later ones. It also shows a table of every occurrence with its
allocation per workflow, collection counts and pauses, and the pause time as
a share of main-thread CPU time.

The heap snapshot, the census, and `final` follow the last occurrence while
every workflow is still active. The store, its parsed definitions, the
resolved views with their detection plans, the engine, and its caches are
alive, and a further occurrence would run against them. No run is in flight
at that point. The worker disposes each run's runtime when its occurrence
ends, as `InProcessWorkflowExecutorPool.execute` does in the server, so the
snapshot holds what a workflow keeps between runs. A snapshot holds one
`WorkflowDefinitionNode`, one `WorkflowInstanceNode`, and two
`WorkflowNode`s per workflow: the store's, and the worker's copy under
the scenario ref (`scenarioWorkflow`), which holds the instance. The
allocation counters cover the time while runs are in flight.

The worker sums the bytes of the distinct buffers that live
`SharedInMemoryPlan`s hold, which are part of `arrayBuffers`. With
`--census`, it also counts live instances of `QueryTemplate`,
`SharedInMemoryPlan`, `WorkflowDefinitionNode`, `WorkflowInstanceNode`,
`DetectionStepNode`, `DetectionInstanceNode`, `AlertMachine`,
`PreparedStatement`, and `KeptStatement`. Both use the inspector's
`Runtime.queryObjects`, which collects all garbage and walks the heap once
per class.

The statements table counts the prepared statements that a mark of the
store's live owners reaches (`statement_families.ts`), and the distinct kept
statements (`KeptStatement`) of each family, as `kept / prepared`. The
family is the statement's role in its detection instance:

- `ClickHouse`: a statement that reads a table other than the inline inputs
  of a node query run (`NODE_QUERY_SOURCE`, `PRIOR_SOURCE`,
  `GROUPING_SET_SOURCE`), such as a threshold's evaluation.
- `transition`: held by an alert machine's `AlertTransitionStatements`.
- `record emit`: an emit of the instance's `@expr/alert_record` stage, which
  writes transition log records and alert metrics.
- `settled emit`: an emit of `DetectionInstanceNode.emits`, over the settled
  rows.
- `other in-memory`: every other statement, such as an alert machine's
  state and output projections.

The `kept` column counts a kept statement that two families share once.
The counts read the mark and the product's public fields; a statement whose
holder the mark does not reach, such as a replaced prepared statement that
the interning table still lists, is not counted.

After the last occurrence, every thread answers a memory probe
(`memory_probe.ts`): the main thread, then each SQL worker thread by thread
ID. The threads table shows each thread's used heap, `arrayBuffers`, and
`external` after forced collection, and the live `InMemoryFragmentProgram`s
and `InMemoryFragmentCode`s that the thread's inspector finds: all programs,
the kept programs that `FragmentPrograms` holds (`kept`), all codes, and the
codes that hold a compiled closure. Each count queries the heap of every
thread twice; on the main thread that takes about 8 s per GiB of heap.

The slope between two counts is the difference of the final measurements
divided by the difference of the counts. It excludes the fixed cost of the
store, the views, and the modules. With more than two counts, the slope table
ends with the slope between the smallest and the largest count. Besides the
main thread's memory, the table shows the used heap of each SQL worker, the
`arrayBuffers` of all workers, the prepared and kept statements, and the
programs and codes of all threads, per added workflow.

## Limits

- `heapUsed`, `arrayBuffers`, and `external` of the memory table cover the
  main thread only. The threads table and the worker slope columns cover
  each SQL worker. Plans that run on the main thread keep their decoded form
  there, so the main-thread heap per workflow depends on `--sql-workers`.
- Emit batches are materialized for verification and dropped; no telemetry
  exporter or worker runs.
- It excludes the scheduler, the workflow store, run records, the HTTP
  server, and database latency. Occurrences run serially, so no two runs
  overlap.
- The synthetic data has 16 services with four operations each, so each
  workflow tracks few alert instances. A fleet with more groups per
  workflow carries larger state tables.
- The heap includes the store's parsed workflows files and the benchmark's
  list of workflows, which grow with the count.
- RSS follows allocator behavior and does not return to the heap size after
  collection. Compare `heapUsed` and `arrayBuffers` across revisions, and RSS
  only between runs on the same machine.
