---
name: instrumentation
description: Best practices for instrumenting Noemata with OpenTelemetry (traces, logs, metrics) via `@noemata/telemetry`. Use when adding or reviewing instrumentation — starting a span on a new code path, defining a metric, emitting a structured log, choosing which signal to use, or deciding what may go on a span vs a metric.
---

# Instrumenting Noemata

All telemetry goes through **`@noemata/telemetry`**. The OTel SDK is already
bootstrapped — server via `initServerTelemetry` (called from the shared
`run()` harness) and browser via `initBrowserTelemetry` (called first thing
in `main.tsx`). You never touch the SDK or providers in app code: import the
helpers below, and they are no-ops when telemetry is disabled or sampled out.

```ts
import { withActiveSpan, startSpan, addSpanAttributes, getMeter } from '@noemata/telemetry';
import { ATTR_NOEMATA_TENANT_ID, ATTR_DB_SYSTEM_NAME } from '@noemata/telemetry/semconv';
import type { Logger } from '@noemata/telemetry/logger';
```

## Choosing a signal

Most non-trivial code paths want a span. Add a metric when you need to
aggregate/alert without reading individual traces. Log discrete events and
errors. They compose: a log/metric emitted inside a span is auto-correlated to
it.

| Want to answer…                                     | Use        |
| --------------------------------------------------- | ---------- |
| "why was _this_ request slow / what did it call?"   | **trace**  |
| "what's the p95 latency / error rate / throughput?" | **metric** |
| "what happened, in order; what was this error?"     | **log**    |

Rule of thumb: **spans carry the high-cardinality context** (ids, the SQL
statement, the route). **Metrics carry only low-cardinality dimensions.**
Don't duplicate one signal as another — e.g. don't emit a counter that a span
attribute already lets you count.

## Tracing

### `withActiveSpan` — the default

Wrap a unit of work. `withActiveSpan` makes the span active while the callback
runs. Nested spans and auto-instrumented fetch/query spans become children.
It unwraps returned promises and observables, sets status, and ends the span.
It records a thrown exception **once**, including when the trace is sampled out.

Cancellation is not failure. An `AbortError` (thrown, rejected, or emitted by
an observable) and an unsubscribe before completion end the span with
`noemata.cancelled`. The span status stays unset, and no exception log is
emitted.

Pass `expectedError: (error) => boolean` for errors the caller handles as
outcomes, such as a lost compare-and-set race. A matching error ends the span
with status unset and no exception log. The error still propagates, so an
enclosing span that does not expect it records it.

Use `isAbortError` or `hasAbortCause` from `@noemata/std/abort.ts` in custom
error handling. `isAbortError` checks the `AbortError` name because browser
`fetch` and XHR aborts reject with `DOMException`, not `Error`.

The ClickHouse client rejects an aborted request with a plain
`Error('The user aborted a request.')`. At the database client boundary, check
`signal.aborted` in the catch block and normalize cancellation with
`abortError()`. This keeps the span status and duration/count metric attributes
consistent. Do not set `error.type` for a cancellation.

```ts
return withActiveSpan(
  'frame.query_view', // span name: operation, low-cardinality
  { scope: '@noemata/frames' }, // per-package instrumentation scope
  () => engine.query(compiled, options), // sync value | Promise | Observable
);
```

- **Always pass `scope`** — a package-qualified instrumentation scope
  (`@noemata/clickhouse`, `@noemata/frames`, `@noemata/browser`). It groups
  spans and the exception logger by subsystem.
- **Name = operation, not instance.** `SELECT`, `frame.query_view`,
  `autocomplete.columns` — never interpolate ids/SQL into the name.
- Set span kind for client/server calls: `{ kind: SpanKind.CLIENT }`
  (`SpanKind`/`SpanStatusCode` are re-exported from `@noemata/telemetry`).
- Put the high-cardinality detail in **attributes**, not the name.

### `startSpan` — manual lifecycle

When the work isn't bounded by one callback — a route transition (start on
navigate, end on resolve) or a reactive render (start on mount, end when
settled) — use `startSpan` and own the lifecycle. **You must `end()` it on
every path**, including teardown/cancellation.

```ts
const span = startSpan('router.navigate', { scope: '@noemata/browser' });
// …later, on resolve / error / unmount:
span.setStatus({ code: SpanStatusCode.OK });
span.end();
```

See `apps/noemata-app/src/browser/routes/instrument_router.ts` (returns a
teardown that closes any in-flight span) and
`packages/frames/src/browser/renderer/use_engine_snapshot.ts` (ends the span
in the effect cleanup if the frame never settled).

### `withNodeTelemetryContext` — attribute spans to an engine node

The frame engine runs each reducer cycle under a node context. The
`NodeContextSpanProcessor` registered by `initBrowserTelemetry` adds
`noemata.node.id` and `noemata.node.path` to spans started in that context,
including query, fetch, and async continuation spans. It adds
`noemata.node.type` when the context has a registered type. The ID is the
node's position. The path is the nearest declared-ID alias followed by the
positional remainder. The processor resolves the path
when it records each span because the block registers its alias during its
first cycle. The path for a span from that cycle uses the position; later
spans use the alias once it is registered. Without a declared alias, the path
remains the position. Telemetry queries group nodes by path because page edits
can change positions.

`useExecuteQuery` captures the consuming node's context when a subscription
starts and reapplies it to each query execution. Timerange and filter changes
can start another execution without entering a reducer cycle. If no node
context exists at subscription time, query spans use the compiling scope's
position and omit `noemata.node.type`.

Query executions also stamp `noemata.frame_id` and `noemata.route`
from the `_rootFrame` context seeded by the render host. The attributes hold
the resolved frame ID and route. A frame's spans therefore form a session,
telemetry can be scoped to one frame, and a page addressed by a name groups
with the other frames of its route. A consumer reading a shared,
page-wide capture (the debug panel) filters by the current frame id, keeping
spans with no frame id and composed sub-frames (their own id, but on a live
node) — see `buildFrameRunTelemetry`'s `currentFrameId`.

Everything recorded is also retained by the in-memory `TelemetryCapture`
(`@noemata/telemetry`, exposed as `CapturedSpan`/`CapturedLog` domain
records so consumers take no OTel SDK dependency). In the browser it is
always-on via the page singleton `getTelemetryCapture()`
(`@noemata/telemetry/browser`), feeding the debug panel; exporters remain
gated on `collector.hosts`. For headless frame runs, `runFrame` calls
`registerTelemetryCapture(capture)` (`packages/telemetry/src/shared/capture/late_binding.ts`),
which retains every span and log record until the returned function is
called. `runFrame` returns the result as `FrameRunTelemetry`
(`packages/frames/src/shared/debug/`), the same structure the panel renders.
Check `isTelemetryRecording()` before drawing conclusions from an empty
capture.

### `addSpanAttributes` — enrich the ambient span

To annotate the auto-instrumented HTTP server span (or whatever is active)
without starting a new one:

```ts
addSpanAttributes({ [ATTR_NOEMATA_TENANT_ID]: tenantId });
```

## Metrics

`getMeter(scope)` returns a memoized façade over the OTel metrics API.

```ts
// Module scope — create the handle ONCE, never per call.
const meter = getMeter(METER_SCOPE_DB);
const duration = meter.histogram(METRIC_DB_CLIENT_OPERATION_DURATION, { unit: 's' });

// Hot path:
duration.record(seconds, { [ATTR_DB_SYSTEM_NAME]: DB_SYSTEM_CLICKHOUSE, 'db.operation.name': op });
```

- **Hoist instrument handles to module scope.** `getMeter(...).histogram(...)`
  inside a per-query/per-render/per-keystroke path allocates a wrapper every
  call. The underlying instrument is created lazily on first `record`, so a
  module-scope handle is safe even before the SDK installs a `MeterProvider`.
- **Keep attributes low-cardinality.** Never put ids, SQL text, raw pathnames,
  or per-user values on a metric — they explode the time-series count. Route
  templates (`/frame/$`), operations (`SELECT`), and enums (`hit`/`miss`) are
  fine. (High-cardinality detail belongs on the span instead.) The SDK never
  drops an attribute set a stream has seen: past 2,000 sets it folds new ones
  into `otel.metric.overflow`, so a value that changes over a process's life
  (a thread id, a lease) leaks even when few are live at once; key it by a
  reused index instead (`noemata.thread.index`). Counters, histograms and
  synchronous gauges export cumulatively and repeat a set's last value after
  the code stops recording it. Observable gauges export with delta temporality
  (`withDeltaObservableGauges` wraps every metric exporter), so a set the
  callback stops observing leaves the export at the next collection.
- Follow OTel error convention: add `error.type` (the error class name) only
  when the operation failed; omit it otherwise.
- Declare names + units in `packages/telemetry/src/shared/metrics/metric_names.ts`
  so server and browser emit identical series. Reuse OTel metric names where
  one exists (e.g. `db.client.operation.duration`, seconds).
- Instruments: `counter` (monotonic), `upDownCounter` (e.g. pool size),
  `histogram` (durations, sizes).

## Logging

The `Logger` is dependency-injected, not imported as a global. Thread it
through constructors/options (`logger: Logger`).

```ts
logger.info({ [ATTR_NOEMATA_TENANT_ID]: tenantId }, 'resolved tenant');
logger.error(err); // pass the Error; it's serialized with stack
const reqLogger = logger.child({ [ATTR_NOEMATA_TENANT_ID]: tenantId }); // request-scoped bindings
```

- **Prefer a child logger** with stable bindings (tenant/namespace/request)
  over repeating fields on each call — see
  `packages/noemata-api/src/server/api/context/api_context_plugin.ts`.
- **Don't log an error you also throw** through a `withActiveSpan` — that
  helper already records it once. Double-logging is the most common noise
  source.
- Trace correlation is automatic: on the server a pino `mixin` injects
  `trace_id`/`span_id`/`trace_flags` when a span is active; on the browser the
  OTel logger correlates via context. Just make sure the log happens inside the
  span. Don't reach for `@opentelemetry/instrumentation-pino` — it patches the
  `pino` module, and pino is imported as a static ES module with no loader hook,
  so it silently injects nothing (see `server_logger_provider.ts`).
- Levels: `trace`/`debug` for development detail, `info` for notable
  lifecycle events, `warn` for recoverable problems, `error`/`fatal` for
  failures. Secrets are redacted by the server logger's redact list — extend
  it (`server_logger_provider.ts`) rather than hand-scrubbing.

## Attributes & semantic conventions

Use the constants in **`@noemata/telemetry/semconv`** — don't hand-write key
strings. Noemata-specific keys live under `noemata.*`; database/HTTP keys
mirror the OTel spec (`db.system.name`, `db.query.text`, `http.route`, …). Add
new keys there so they stay consistent and discoverable. Never mint a
non-spec key inside a spec namespace (`http.*`, `db.*`, …) — a Noemata-only
concept gets the `noemata.` prefix, and anything spec-shaped uses the exact
spec name and unit (this is why the access log carries
`http.server.request.duration` in **seconds**, matching the semconv metric,
not a home-grown `_ms` variant).

### Resource identity

`createTelemetryResource` stamps every resource with `service.name` /
`service.namespace`, plus a fresh **`service.instance.id`** UUID per process
(server) or page load (browser) — instances are distinguished by that id, not
by host/pid heuristics. `telemetry.service_version` (the CLI stamps the
product version into the generated `server.yml`) and `telemetry.environment`
become the semconv `service.version` and `deployment.environment.name`.
`run` derives resource defaults from development context before loading telemetry:
`development` for a source checkout and `production` otherwise. Linked worktrees
also emit `noemata.worktree.name` with Git's assigned name. Config files and
`NOEMATA_TELEMETRY_*` overrides take precedence. Other telemetry loaders retain
the TypeScript-source versus JavaScript-bundle environment default.

### SQL / PII on spans

SQL can contain user data and high-cardinality literals. Capture it with the
policy helper, never by hand:

```ts
const statement = formatStatement(sql, params); // honors telemetry.tracing.statement
// → string | undefined; spread conditionally so 'none' mode omits it cleanly
```

The policy (`tracing.statement`: `parameterized` default | `full` | `none`,
truncated to `maxLength`) is set once at init. `parameterized` keeps bound
params as placeholders so literal values never reach the backend. Statement
text goes on **spans only**, never on a metric or a span name.

## Attributing work to a component

Every span, log record and database statement carries `noemata.component`
(`api` | `scheduler` | `workflow` | `bootstrap`): on whose behalf the work
runs. Enter it once, where work of one kind begins:

```ts
import { withComponentContext } from '@noemata/telemetry';

await withComponentContext('scheduler', () => this.tick());
```

- `NodeContextSpanProcessor` stamps the ambient component on every span
  started under it, and `ComponentLogRecordProcessor` on every log record. A
  span with no ambient component inherits its parent span's stamp, which is
  how an HTTP request's statements resolve to `api`: the server span is
  stamped at start (`startIncomingSpanHook`, `traceIncomingRequest`) and the
  request body's parsing re-binds the context, so the key alone would be lost.
- `activeComponent()` reads it for a metric attribute; `dbLogComment(work)`
  puts it, the query kind and the emitting instance in the ClickHouse
  `log_comment` setting so `system.query_log` (the only source of a
  statement's CPU time) can be grouped by component without joining spans.
- Timers created under a component inherit it. Work that starts from a timer
  registered at start-up (a poll loop, a heartbeat, a buffer flush) must enter
  its own component explicitly, or it reports whatever was ambient when the
  timer was created.
- Add a value to `NOEMATA_COMPONENTS` in `semconv.ts` before using it; the
  processors stamp only known values.

## Database statements outside the engine

Every transport tags its statement through `dbStatementTags(work)`, which
chooses the `query_id`, builds the `log_comment`, and stamps the id on the
active span before the statement goes out. Call it inside the span that
owns the statement: a cancelled or failed statement returns no response to
lift an id off, and that id is the only join to its `system.query_log`
row.

A path that holds a raw `@clickhouse/client` (it needs `insert` or `command`)
gets its instrumentation from `instrumentClickHouseClient(client, { work,
database })` (`packages/clickhouse/src/server/client/instrumented_client.ts`):
one `CLIENT` span per statement with `db.query.text`, a client-chosen
`query_id`, the server summary (`noemata.db.read_bytes`, `.written_bytes`,
`.result_bytes`, `.server_elapsed_s`, …), the `log_comment` tag, and the
shared `db.client.*` / `noemata.db.*` metrics by component and query kind.
The connection wraps its storage client as `file_store` and the channel its
KeeperMap client as `coordination` and passes `isKeeperConflictError` as
`expectedError`, so lost lease and claim races keep `error.type` without
setting an error status. A new raw-client user takes a wrapped client from
there rather than the driver's. The channel also suppresses the
auto-instrumented HTTP client span for its address
(`suppressOutgoingRequestSpans`): the statement span replaces it, and the
generic span carried every parameter in `http.url`.

## Runtime metrics

`registerProcessMetrics` (server init) reports `process.cpu.time`,
`process.memory.usage`, and the main thread's `noemata.thread.cpu.time` and
`noemata.thread.memory.*`. Worker threads report their own CPU, heap, and
memory outside the V8 heap. A Node worker entry calls
`serveNativeWorker` (`@noemata/workers/native_worker_protocol.ts`). It sends a
sample before the ready message. After a task, it samples if at least one second
has passed since the previous sample. If work has finished since the previous
sample, it also samples when that one-second interval expires. A long task
produces no sample until it ends. The pool manager's
`ThreadStatsRegistry` records `noemata.thread.cpu.time` per kind and
`noemata.thread.heap.*` and `noemata.thread.memory.*` per thread. The manager
records each thread's index among its kind's live threads as
`noemata.thread.index`. `serveNativeWorker` includes the thread's start time
and handler duration in each result. The manager adds those values to
`worker.task` as `noemata.worker.queue.wait_s` and
`noemata.worker.run_s`; the browser protocol (`serveBrowserWorker`) sends the
same timing. Observable instruments (`meter.observable`) are created at
registration, so register them from code that runs after telemetry
initialization; a module-scope registration lands on the no-op meter.

**A duration histogram in seconds needs explicit bucket boundaries.** The SDK
default ladder is sized for milliseconds; pass
`advice: { explicitBucketBoundaries: SECONDS_BUCKET_BOUNDARIES }` or every
observation lands in the first bucket and a quantile reads its ceiling.

## Performance

- **Instrument at choke points, not every call site.** One span on the shared
  factory (e.g. `createClickHouseDBEngine.query`) covers every caller —
  server and browser both — instead of N scattered spans. Prefer generalizing
  the mechanism over special-casing each path.
- Hoist metric handles (above). Avoid building attribute objects you'll throw
  away on a hot path.
- Span/attribute work is on the request path; keep per-call computation cheap
  (the statement formatter truncates; operation extraction is a small regex).
- **The exporter drops some recorded spans.** `ExportElisionSpanProcessor`
  (`packages/telemetry/src/shared/tracing/export_elision.ts`) wraps every
  exporting processor and drops spans that did no remote work: a query the
  client cache served (`noemata.db.cache` = `hit` / `shared`), and an in-memory
  query under `IN_MEMORY_EXPORT_MIN_DURATION_MS` (25 ms) together with the
  `worker.task` spans under it. A span with ERROR status is always exported,
  because its exception log record names it. The in-process capture still
  records every span, so the debug panel lists them. A frequent, cheap operation needs a metric for
  its count and duration before its span joins that list
  (`db.client.operation.count` by cache state,
  `noemata.db.query_plan.count`, `noemata.db.in_memory.duration`), and a
  stored query must not count it from spans.

## Teardown & lifecycle (browser)

The most common instrumentation bugs are lifecycle bugs:

- A `startSpan` that isn't ended on the error/cancel/unmount path leaks an
  open span. End it in the `finally`, the effect cleanup, or the teardown.
- `PerformanceObserver`s and `addEventListener` calls must be disconnected /
  removed — return a teardown and run it on shutdown; stop collecting after a
  one-shot flush (see `packages/telemetry/src/browser/web_vitals.ts`).
- **Record before you flush.** If you force-flush metrics on `visibilitychange`
  to catch page-lifecycle vitals, record the vitals _before_ invoking the
  flush, in the same handler — a flush that runs first exports nothing.
- Bound any in-memory accumulation over a long session (cap maps, keep top-N).

## Testing instrumentation

Recording is always safe with no provider installed, so most code needs no
telemetry-specific tests. When you do want to assert what's emitted, install an
in-memory provider:

- Metrics: `MeterProvider` + `PeriodicExportingMetricReader` +
  `InMemoryMetricExporter`, then `await provider.forceFlush()` and read
  `exporter.getMetrics()` (see `metrics/get_meter.test.ts`).
- Logs: `LoggerProvider` + `SimpleLogRecordProcessor` +
  `InMemoryLogRecordExporter`, then `exporter.getFinishedLogRecords()` (see
  `tracing/with_active_span.test.ts`, which asserts one exception log across
  nested spans).
- Reset module caches between tests with `resetMeterCache()` and
  `logs.disable()`.

## Reference implementations

Copy the pattern from the nearest existing one:

| Pattern                                     | File                                                                                  |
| ------------------------------------------- | ------------------------------------------------------------------------------------- |
| Client span + metrics at a DB choke point   | `packages/clickhouse/src/shared/db/create_clickhouse_db_runtime.ts`                   |
| Server span on a network call               | `packages/clickhouse/src/server/client/connection.ts`                                 |
| Request-scoped logger + span enrichment     | `packages/noemata-api/src/server/api/context/api_context_plugin.ts`                   |
| Manual span over a router lifecycle         | `apps/noemata-app/src/browser/routes/instrument_router.ts`                            |
| Manual span over a reactive render          | `packages/frames/src/browser/renderer/use_engine_snapshot.ts`                         |
| Observers, page-hide flush, teardown        | `packages/telemetry/src/browser/web_vitals.ts`                                        |
| Error log at a state-transition choke point | `packages/frames/src/shared/blocks/runtime/engine.ts` (`recordErrorTelemetry`)        |
| Component context around a scheduled pass   | `packages/workflows/src/server/scheduler/workflow_scheduler.ts` (`tick`)              |
| Spans + metrics on a raw driver client      | `packages/clickhouse/src/server/client/instrumented_client.ts`                        |
| Call-level span with per-area byte counters | `packages/clickhouse/src/server/fs/create_clickhouse_file_store_client.ts` (`traced`) |
| Worker-thread CPU and heap samples          | `packages/workers/src/native_worker_protocol.ts`, `thread_stats_registry.ts`          |
| Decision counter + duration at a planner    | `packages/frames/src/shared/db/in_memory_query.ts` (`tryInMemoryQuery`)               |

The engine's `recordErrorTelemetry` is the pattern for emitting an error log
outside a span: `recordException(error, scope, attributes)` with `noemata.*`
context attributes (node path, source path/pointer), gated on the transition
into the errored state so a persistently failing node emits once per episode,
and suppressed for abort causes.
