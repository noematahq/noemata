/**
 * Well-known instrumentation scopes and metric names used across
 * Noemata. Centralized so server and browser emit identical series.
 */

/** Instrumentation scope for ClickHouse / database-engine metrics. */
export const METER_SCOPE_DB = '@noemata/clickhouse';

/** Instrumentation scope for browser RUM (web vitals, navigation). */
export const METER_SCOPE_BROWSER = '@noemata/browser';

/** Instrumentation scope for the frame engine (render errors, spans). */
export const METER_SCOPE_FRAMES = '@noemata/frames';

/** Worker task instrumentation scope. */
export const METER_SCOPE_WORKERS = '@noemata/workers';
/** Workflow scheduler, run, and delivery instrumentation scope. */
export const METER_SCOPE_WORKFLOWS = '@noemata/workflows';
/** Process and thread runtime metrics Noemata records itself (beside the OTel Node runtime instrumentation). */
export const METER_SCOPE_RUNTIME = '@noemata/runtime';
/** Discarded workflow telemetry batches, by reason. Counter. */
export const METRIC_WORKFLOW_DELIVERY_DROPPED_BATCHES = 'noemata.workflow.delivery.dropped.batches';
/** Discarded workflow telemetry candidate records before child filtering, by reason. Counter. */
export const METRIC_WORKFLOW_DELIVERY_DROPPED_RECORDS = 'noemata.workflow.delivery.dropped.records';
/** Failed projections, collector requests, or delivery tasks, by kind. Counter. */
export const METRIC_WORKFLOW_DELIVERY_FAILURES = 'noemata.workflow.delivery.failures';
/** End-to-end task time including encoding, queueing, execution and decoding, in seconds. Histogram. */
export const METRIC_WORKER_TASK_DURATION = 'noemata.worker.task.duration';
/** Accepted tasks that have not settled. UpDownCounter. */
export const METRIC_WORKER_TASKS_PENDING = 'noemata.worker.tasks.pending';
/** Live threads by idle/busy state. Gauge. */
export const METRIC_WORKER_THREADS = 'noemata.worker.threads';
/** Tasks waiting in a worker pool's queue for a thread. Gauge. */
export const METRIC_WORKER_QUEUE_PENDING = 'noemata.worker.queue.pending';

/** Shared table memory instrumentation scope. */
export const METER_SCOPE_SHARED_MEMORY = '@noemata/table';
/** Shared memory bytes by state: arena bytes, AST region bytes, or bound plan bytes. Gauge. */
export const METRIC_SHARED_MEMORY_BYTES = 'noemata.shared_memory.bytes';
/** Unreleased shared memory blocks: input tables, task result blocks, and kept results. Gauge. */
export const METRIC_SHARED_MEMORY_BLOCKS = 'noemata.shared_memory.blocks';
/** Published input tables evicted from shared memory. Counter. */
export const METRIC_SHARED_MEMORY_EVICTIONS = 'noemata.shared_memory.evictions';
/** Worker input and result bytes spilled into packets outside shared memory, by side and reason. Counter. */
export const METRIC_SHARED_MEMORY_SPILLED = 'noemata.shared_memory.spilled';
/** Worker tasks that waited for shared memory before their inputs and result block were acquired. Counter. */
export const METRIC_SHARED_MEMORY_WAITS = 'noemata.shared_memory.waits';
/** Time a worker task waited for shared memory, in seconds, for waits that acquired it. Histogram. */
export const METRIC_SHARED_MEMORY_WAIT_DURATION = 'noemata.shared_memory.wait.duration';
/** Result bytes copied out of shared memory on the main thread. Counter. */
export const METRIC_SHARED_MEMORY_COPIED = 'noemata.shared_memory.copied';

/**
 * Duration of a database client operation, in seconds. Histogram.
 * Name matches the OTel database-client semantic convention so it
 * lines up with standard dashboards.
 */
export const METRIC_DB_CLIENT_OPERATION_DURATION = 'db.client.operation.duration';

/** Count of database client operations. Counter. */
export const METRIC_DB_CLIENT_OPERATION_COUNT = 'db.client.operation.count';

/** Rows returned by a database operation. Histogram. */
export const METRIC_DB_CLIENT_RESPONSE_ROWS = 'db.client.response.returned_rows';

/**
 * Planned statement executions, by where they ran (`noemata.db.plan`), query
 * kind and component. Counter.
 */
export const METRIC_DB_QUERY_PLAN_COUNT = 'noemata.db.query_plan.count';

/** Exclusive synchronous query-preparation elapsed time, in seconds, by phase and outcome. Histogram. */
export const METRIC_QUERY_WORK_DURATION = 'noemata.query.work.duration';
/** Exclusive query-preparation thread CPU time, in seconds, by phase and outcome. Node only. Histogram. */
export const METRIC_QUERY_WORK_CPU_TIME = 'noemata.query.work.cpu.time';

/**
 * Duration of a statement executed in memory, in seconds. Histogram, by query
 * kind and component. Recorded for every execution, including the ones whose
 * span is left out of the export for being fast.
 */
export const METRIC_DB_IN_MEMORY_DURATION = 'noemata.db.in_memory.duration';

/**
 * Seconds a database request waited for a concurrency permit. Histogram,
 * recorded for every permit-gated request — including the zeros — so the
 * distribution shows how often a limit actually binds.
 *
 * Carries no work-class dimension: only queued classes reach the queue, so it
 * would be constant. The class is on the span instead. Adding it here when a
 * second queued class exists means giving the up/down counters a matching
 * decrement, or the gauges split and never return to zero.
 *
 * Not the OTel `db.client.connection.wait_time`: that names a wait for a pooled
 * connection, whereas this gates logical requests over a connection pool the
 * driver manages separately.
 */
export const METRIC_DB_CLIENT_QUEUE_DURATION = 'noemata.db.client.queue.duration';

/** Requests currently waiting for a concurrency permit. UpDownCounter. */
export const METRIC_DB_CLIENT_QUEUE_PENDING = 'noemata.db.client.queue.pending';

/**
 * Seconds an HTTP client request waited for a socket from its agent pool.
 * Histogram. The aggregate view of the queue that sits *below* the request
 * limiter, so a saturated socket pool can be told from a slow server without
 * reading individual traces.
 */
export const METRIC_HTTP_CLIENT_SOCKET_WAIT = 'noemata.http.client.socket_wait.duration';

/**
 * Requests currently holding a permit — in flight to the database.
 * UpDownCounter. Read against the configured cap it gives the utilisation a
 * cap value is chosen from; `pending > 0` means the cap is the binding
 * constraint.
 */
export const METRIC_DB_CLIENT_REQUESTS_IN_FLIGHT = 'noemata.db.client.requests.in_flight';

/** Browser web-vital sample (LCP/FCP/TTFB), in milliseconds. Histogram. */
export const METRIC_BROWSER_WEB_VITAL = 'noemata.browser.web_vital.duration';

/** Browser cumulative layout shift score (unitless). Histogram. */
export const METRIC_BROWSER_CLS = 'noemata.browser.web_vital.cls';

/** Duration of a browser long task, in milliseconds. Histogram, with route. */
export const METRIC_BROWSER_LONG_TASK_DURATION = 'noemata.browser.long_task.duration';

/** Total blocking time accumulated per navigation, in milliseconds. Histogram, with route. */
export const METRIC_BROWSER_TOTAL_BLOCKING_TIME = 'noemata.browser.total_blocking_time';

/** Browser SPA route-transition duration, in milliseconds. Histogram. */
export const METRIC_BROWSER_NAVIGATION = 'noemata.browser.navigation.duration';

/** Frame render-to-settled duration, in seconds. Histogram. */
export const METRIC_FRAME_RENDER_DURATION = 'noemata.frame.render.duration';

/** ClickHouse autocomplete operation duration, in seconds. Histogram. */
export const METRIC_AUTOCOMPLETE_DURATION = 'noemata.autocomplete.duration';

/**
 * Bytes a database client sent per statement: the statement text plus any
 * external-table payload or insert body whose size is known before sending.
 * Counter, by component and query kind.
 */
export const METRIC_DB_CLIENT_REQUEST_BYTES = 'noemata.db.client.request.bytes';

/** Decoded response bytes a database client received per statement. Counter, by component and query kind. */
export const METRIC_DB_CLIENT_RESPONSE_BYTES = 'noemata.db.client.response.bytes';

/** Bytes the server read to answer statements (ClickHouse summary `read_bytes`). Counter, by component and query kind. */
export const METRIC_DB_SERVER_READ_BYTES = 'noemata.db.server.read.bytes';

/** Bytes the server wrote for statements (ClickHouse summary `written_bytes`). Counter, by component and query kind. */
export const METRIC_DB_SERVER_WRITTEN_BYTES = 'noemata.db.server.written.bytes';

/** Server-side wall time statements took, in seconds (ClickHouse summary `elapsed_ns`). Counter, by component and query kind. */
export const METRIC_DB_SERVER_DURATION = 'noemata.db.server.duration';

/** Number of results retained by the engine's query cache for replay. UpDownCounter, by database system. */
export const METRIC_DB_CACHE_ENTRIES = 'noemata.db.cache.entries';

/** Number of bytes in results retained by the engine's query cache. UpDownCounter, by database system. */
export const METRIC_DB_CACHE_BYTES = 'noemata.db.cache.bytes';

/**
 * Number of results dropped or refused by the engine's query cache, by
 * `noemata.db.cache.eviction.reason`. Counter. A rising `capacity` count
 * indicates that the entry or byte budget may be too small for the workload.
 */
export const METRIC_DB_CACHE_EVICTIONS = 'noemata.db.cache.evictions';

/** Duration of a file-store call, in seconds. Histogram, by operation and component. */
export const METRIC_FS_OPERATION_DURATION = 'noemata.fs.operation.duration';

/** Bytes a file-store call read (stored bytes) or wrote (plaintext). Counter, by direction, area and component. */
export const METRIC_FS_BYTES = 'noemata.fs.bytes';

/** Scheduler ticks, by outcome (`completed` | `failed` | `skipped`). Counter. */
export const METRIC_SCHEDULER_TICKS = 'noemata.scheduler.ticks';

/** Duration of a scheduler tick, in seconds. Histogram, by outcome. */
export const METRIC_SCHEDULER_TICK_DURATION = 'noemata.scheduler.tick.duration';

/** Runs admitted on the instance and not yet settled. Gauge. */
export const METRIC_SCHEDULER_RUNS_INFLIGHT = 'noemata.scheduler.runs.inflight';

/** Due occurrences and resumes queued on the instance, waiting for capacity or a lease. Gauge. */
export const METRIC_SCHEDULER_RUNS_PENDING = 'noemata.scheduler.runs.pending';

/** The instance's run capacity (`workflows.max_concurrent_runs`). Gauge. */
export const METRIC_SCHEDULER_CAPACITY = 'noemata.scheduler.capacity';

/** Lease keys the instance holds. Gauge. */
export const METRIC_SCHEDULER_LEASES_HELD = 'noemata.scheduler.leases.held';

/**
 * Workflow run duration from admission to finish, in seconds. Histogram
 * grouped by `noemata.workflow.run.outcome`.
 */
export const METRIC_WORKFLOW_RUN_DURATION = 'noemata.workflow.run.duration';

/** Process CPU time, in seconds. Counter, by `cpu.mode`. Name per the OTel process semantic convention. */
export const METRIC_PROCESS_CPU_TIME = 'process.cpu.time';

/** Process resident set size, in bytes. Gauge. Name per the OTel process semantic convention. */
export const METRIC_PROCESS_MEMORY_USAGE = 'process.memory.usage';

/** CPU time of one thread kind (`main` or a worker kind), in seconds. Counter, by thread kind and `cpu.mode`. */
export const METRIC_THREAD_CPU_TIME = 'noemata.thread.cpu.time';

/** V8 heap used by one worker thread, in bytes. Gauge, by thread kind and id. */
export const METRIC_THREAD_HEAP_USED = 'noemata.thread.heap.used';

/** V8 heap limit of one worker thread, in bytes. Gauge, by thread kind and id. */
export const METRIC_THREAD_HEAP_LIMIT = 'noemata.thread.heap.limit';

/**
 * Live `ArrayBuffer` and `SharedArrayBuffer` bytes that one thread allocated, in
 * bytes. Gauge, by thread kind and index. Each buffer counts on one thread only.
 */
export const METRIC_THREAD_MEMORY_ARRAY_BUFFERS = 'noemata.thread.memory.array_buffers';

/** External memory V8 accounts to one thread's isolate, in bytes. Gauge, by thread kind and index. */
export const METRIC_THREAD_MEMORY_EXTERNAL = 'noemata.thread.memory.external';

/**
 * Bucket boundaries for a duration histogram recorded in seconds. The OTel SDK
 * default ladder (5, 10, 25, … 10000) is sized for milliseconds: in seconds
 * every Noemata operation lands in its first bucket and a quantile reads the
 * bucket ceiling. Pass as `advice.explicitBucketBoundaries` when creating the
 * instrument. The lower half follows the OTel HTTP server duration
 * recommendation; the upper half covers scheduler ticks and workflow runs.
 */
export const SECONDS_BUCKET_BOUNDARIES = [
  0.005, 0.01, 0.025, 0.05, 0.075, 0.1, 0.25, 0.5, 0.75, 1, 2.5, 5, 7.5, 10, 30, 60, 120, 300, 600,
];

/** Cache accesses by category and outcome. Counter, lookups. */
export const METRIC_QUERY_CACHE_LOOKUPS = 'noemata.query.cache.lookups';
/** Retained entries across live caches. Observable gauge, entries. */
export const METRIC_QUERY_CACHE_ENTRIES = 'noemata.query.cache.entries';
/** Retained SQL key length in UTF-16 code units. Observable gauge, characters. */
export const METRIC_QUERY_CACHE_KEY_CHARACTERS = 'noemata.query.cache.key.characters';
/** Live cache objects, excluding shared aliases. Observable gauge, caches. */
export const METRIC_QUERY_CACHE_INSTANCES = 'noemata.query.cache.instances';
/** Actual parser calls by SQL position and outcome. Counter, parses. */
export const METRIC_QUERY_SQL_PARSES = 'noemata.query.sql.parses';
/** Definition, instance, binding and composition counts. Counter, operations. */
export const METRIC_QUERY_TEMPLATE_OPERATIONS = 'noemata.query.template.operations';
