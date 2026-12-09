/**
 * Semantic attribute keys used across Noemata instrumentation.
 *
 * Noemata-specific keys live under the `noemata.*` namespace. The
 * `db.*` / `http.*` keys mirror the OpenTelemetry semantic conventions
 * but are defined here as string constants so callers don't depend on
 * the (still partly unstable) `@opentelemetry/semantic-conventions`
 * incubating entrypoints. Keep the values in sync with the spec.
 */

import { workClassOf, type DBWork } from '@noemata/std/db_work.ts';

/** Registered worker kind, such as sql. */
export const ATTR_NOEMATA_WORKER_KIND = 'noemata.worker.kind';
/** Why a workflow telemetry batch was discarded. */
export const ATTR_NOEMATA_DELIVERY_DROP_REASON = 'noemata.delivery.drop.reason';
/** Workflow delivery failure kind: projection, delivery, or task. */
export const ATTR_NOEMATA_DELIVERY_FAILURE_KIND = 'noemata.delivery.failure.kind';
/** Execution mode: worker or inline. */
export const ATTR_NOEMATA_WORKER_MODE = 'noemata.worker.mode';
/** Task outcome: completed, cancelled, rejected or failed. */
export const ATTR_NOEMATA_WORKER_OUTCOME = 'noemata.worker.outcome';
/** Thread state: idle or busy. */
export const ATTR_NOEMATA_WORKER_STATE = 'noemata.worker.state';
/**
 * Seconds a worker task waited before its handler started: queueing for a free
 * thread, starting a thread, and moving the input to it. Zero for an inline task.
 */
export const ATTR_NOEMATA_WORKER_QUEUE_WAIT = 'noemata.worker.queue.wait_s';
/** Seconds a worker task's handler ran, measured on the thread that ran it. */
export const ATTR_NOEMATA_WORKER_RUN = 'noemata.worker.run_s';

/**
 * Shared memory byte state: `budget`, `allocated`, `touched`, or `published`
 * for arena segments; `ast_regions` or `bound_plans` for outside bytes covered
 * by the budget.
 */
export const ATTR_NOEMATA_SHARED_MEMORY_STATE = 'noemata.shared_memory.state';
/** Side of a worker task whose table spilled out of shared memory: input or result. */
export const ATTR_NOEMATA_SHARED_MEMORY_SIDE = 'noemata.shared_memory.side';
/**
 * Why a table spilled out of shared memory: oversized, exhausted, fragmented,
 * or unaligned for an input; oversized, exhausted, fragmented, overflow, or
 * unaligned for a result.
 */
export const ATTR_NOEMATA_SHARED_MEMORY_REASON = 'noemata.shared_memory.reason';

/** Tenant identifier from the `/t/:tenantId` path segment. */
export const ATTR_NOEMATA_TENANT_ID = 'noemata.tenant.id';

/** Namespace identifier from the `/n/:namespaceId` path segment. */
export const ATTR_NOEMATA_NAMESPACE_ID = 'noemata.namespace.id';

/** Authenticated user identifier, set after authentication. */
export const ATTR_NOEMATA_USER_ID = 'noemata.user.id';

/**
 * `true` on the resource of a browser page that runs under automation: a
 * `noemata screenshot` render, or any browser reporting `navigator.webdriver`
 * (Playwright, WebDriver, headless Chrome). Absent on a page a person opened.
 */
export const ATTR_NOEMATA_HEADLESS = 'noemata.headless';

/** Git-assigned linked-worktree name of a process running from source. */
export const ATTR_NOEMATA_WORKTREE_NAME = 'noemata.worktree.name';

/** Git commit SHA of the build. Stamped at build time on every service resource. */
export const ATTR_NOEMATA_BUILD_ID = 'noemata.build.id';

/** Deployment role of a server process: `server`, `runner` or `viewer`. From `telemetry.role`. */
export const ATTR_NOEMATA_ROLE = 'noemata.role';

/** The server's `deployment.name`, recorded on its resource. */
export const ATTR_NOEMATA_DEPLOYMENT_NAME = 'noemata.deployment.name';

/** Per-tab session identifier, persisted in sessionStorage. Semconv `session.id`. */
export const ATTR_SESSION_ID = 'session.id';

/** Browser product name parsed from the user agent (e.g. `Chrome`, `Firefox`). Semconv `browser.name`. */
export const ATTR_BROWSER_NAME = 'browser.name';

/** Browser product version parsed from the user agent. Semconv `browser.version`. */
export const ATTR_BROWSER_VERSION = 'browser.version';

/** Operating system name parsed from the user agent (e.g. `macOS`, `Windows`). Semconv `os.name`. */
export const ATTR_OS_NAME = 'os.name';

/**
 * True when the frame engine settled with at least one errored node. The span
 * also carries an `exception` event for the first such error and an ERROR
 * status whose description is that error's message, so a failed render can be
 * grouped by cause without joining the node-scoped error log records.
 */
export const ATTR_NOEMATA_RENDER_ERROR = 'noemata.render.error';

/**
 * Frame ID a record describes (`@opentelemetry/services/cart`):
 * the rendered frame on a render span or statement, and the observed frame on
 * a detection record or gauge point. A statement under an embedded
 * `@block/frame` records the rendered frame here and the embedded frame as
 * {@link ATTR_NOEMATA_QUERY_FRAME_ID}.
 */
export const ATTR_NOEMATA_FRAME_ID = 'noemata.frame_id';

/**
 * Route of the frame {@link ATTR_NOEMATA_FRAME_ID} names, with a `{Name}`
 * segment for each segment that binds a param
 * (`@opentelemetry/services/{ServiceName}`), so the frames of one route group
 * together.
 *
 * Distinct from {@link ATTR_NOEMATA_SOURCE_PATH}, which names the document a
 * node was authored in — for a node pulled in via `@block/use`, that is a
 * `*.templates.json` rather than the frame that rendered it.
 */
export const ATTR_NOEMATA_ROUTE = 'noemata.route';

/**
 * Document id of the page or Markdown file a render shows
 * (`@opentelemetry/services/{ServiceName}`). Absent when the render shows no
 * workspace page, such as a workflow run.
 */
export const ATTR_NOEMATA_PAGE_ID = 'noemata.page_id';

/**
 * Frame id of the query frame: the frame whose view compiled a statement, which
 * is the nearest `@block/frame` or `@block/context { frame }` around the query,
 * else the rendered frame.
 */
export const ATTR_NOEMATA_QUERY_FRAME_ID = 'noemata.query.frame_id';

/** Route of the query frame. */
export const ATTR_NOEMATA_QUERY_ROUTE = 'noemata.query.route';

/**
 * Frame document id of the query frame's view source, such as the concrete
 * override `@opentelemetry/services/checkout`.
 */
export const ATTR_NOEMATA_QUERY_FRAME_DOCUMENT_ID = 'noemata.query.frame_document_id';

/**
 * Render-session id: the engine's lifetime — one page view of a frame. Stable
 * across refreshes/re-queries (same engine), fresh per page view. Stamped on
 * the `frame.render` span and on every query/work span, with
 * {@link ATTR_NOEMATA_RENDER_INDEX}, so a viewer can group a settle cycle's
 * spans without relying on span parentage (the render span is not an ambient
 * parent — see `use_engine_snapshot`).
 */
export const ATTR_NOEMATA_RENDER_SESSION_ID = 'noemata.render.session_id';

/**
 * 0-based render index within the session: `0` is the initial render, `1` the
 * first re-render, and so on — i.e. the number of renders that completed before
 * this one. Resets to `0` each new session.
 */
export const ATTR_NOEMATA_RENDER_INDEX = 'noemata.render.index';

/**
 * Identifies one CLI render of a frame (`noemata run`, `noemata screenshot`).
 * Stamped on **every** span and log record the run emits — including work with
 * no engine node behind it (param sampling, view compilation) and, for a
 * screenshot, every span and log record of the headless browser page — so the
 * whole run can be retrieved from the backend afterwards by the id the command
 * reports.
 *
 * Unlike {@link ATTR_NOEMATA_RENDER_SESSION_ID}, which the engine mints per page
 * view, this is minted by the invoking command and spans everything it does.
 */
export const ATTR_NOEMATA_RUN_ID = 'noemata.run.id';

/**
 * Marks a span whose work was cancelled before completion (aborted
 * request, superseded query, unsubscribed stream). Cancelled spans keep
 * an unset status — cancellation is expected control flow, not failure.
 */
export const ATTR_NOEMATA_CANCELLED = 'noemata.cancelled';

/** Semconv `process.exit.code` (incubating): the exit code of a command. */
export const ATTR_PROCESS_EXIT_CODE = 'process.exit.code';

/**
 * Positional engine node id an error or span belongs to (e.g.
 * `$/0/0/items/3`). Always a position: it is stamped at span start, and a
 * block's declared-id alias is registered only after its first reducer cycle.
 * It is the stable join key within one render; the readable path a stored
 * query can be grouped by is {@link ATTR_NOEMATA_NODE_PATH}, and in process
 * `Engine.readableNodeId` resolves a position to that path at any time.
 */
export const ATTR_NOEMATA_NODE_ID = 'noemata.node.id';

/**
 * Readable path of the engine node an error or span belongs to — the
 * nearest declared-id alias plus the positional remainder (e.g.
 * `token_cost/body/0`). Stamped on error log records and, resolved at span
 * start, on the spans the node's work produces.
 *
 * Always present beside {@link ATTR_NOEMATA_NODE_ID}. It equals the position
 * for a node under no declared id, and for a span started before the owning
 * block's first reducer cycle registered its alias. A query starts after that
 * cycle, so its spans carry the alias.
 */
export const ATTR_NOEMATA_NODE_PATH = 'noemata.node.path';

/**
 * Registered block or expression type associated with an engine span (e.g.
 * `@block/table`, `@expr/timeseries_query`). Omitted from query spans that use
 * the compiling scope's fallback context.
 */
export const ATTR_NOEMATA_NODE_TYPE = 'noemata.node.type';

/** Workspace path of the source document a node was authored in. */
export const ATTR_NOEMATA_SOURCE_PATH = 'noemata.source.path';

/** JSON pointer to the offending fragment within the source document. */
export const ATTR_NOEMATA_SOURCE_POINTER = 'noemata.source.pointer';

/** Result format requested from the database engine (`arrow` | `json`). */
export const ATTR_NOEMATA_DB_FORMAT = 'noemata.db.format';

/**
 * How the operation was served: `miss` ran the query, `bypass` ran it with the
 * cache skipped, `shared` joined an execution already in flight, `hit` replayed
 * a completed one, `memory` was answered in-process.
 *
 * Only `miss` and `bypass` did database work — see {@link DB_CACHE_EXECUTED}.
 * The rest carry no server-side counters (`noemata.db.server_elapsed`,
 * `.memory_usage`, the `read_*` scan attributes), because those describe the one
 * execution they rode along on and summing them per span would multiply it.
 */
export const ATTR_NOEMATA_DB_CACHE = 'noemata.db.cache';

/**
 * Reason the engine's query cache dropped or refused a result. See
 * {@link DBCacheEvictionReason}.
 */
export const ATTR_NOEMATA_DB_CACHE_EVICTION_REASON = 'noemata.db.cache.eviction.reason';

/**
 * `expired`: the result exceeded its TTL. `capacity`: the entry or byte budget
 * evicted the result. `replaced`: a newer result replaced the result under its
 * key. `oversized`: the result exceeded the per-result limit and was not
 * retained.
 */
export type DBCacheEvictionReason = 'expired' | 'capacity' | 'replaced' | 'oversized';

/**
 * The values {@link ATTR_NOEMATA_DB_CACHE} takes. Lives here, next to the
 * attribute, because producer (`@noemata/clickhouse`) and consumers
 * (`@noemata/frames`' run telemetry, the report, the debug panel) sit on
 * opposite sides of a dependency edge and would otherwise each keep their own
 * copy of the list.
 */
export type DBCacheState = (typeof DB_CACHE_STATES)[number];

/** Ordered costliest-first, which is also the chart palette's entry order. */
export const DB_CACHE_STATES = ['miss', 'bypass', 'shared', 'hit', 'memory'] as const;

/**
 * The states that ran a query on the server. Membership is the cost-attribution
 * boundary: only these may carry the server-reported counters, and only these
 * may be summed into a run's database cost.
 */
const DB_CACHE_EXECUTED: ReadonlySet<string> = new Set<DBCacheState>(['miss', 'bypass']);

/** Whether the operation ran a query — see {@link DB_CACHE_EXECUTED}. */
export function isExecutedDBCacheState(cache: string | undefined): boolean {
  // An operation that failed before reporting a state still executed: the
  // attribute is stamped after the await the error path never reaches.
  return cache === undefined || DB_CACHE_EXECUTED.has(cache);
}

/**
 * The SQL actually sent to the driver, with its bound values substituted in so
 * the statement stands on its own. Distinct from `db.query.text`, which keeps
 * the parameterized form as the statement's stable fingerprint: this is the
 * "inner"/executed query, captured to be read and re-run.
 *
 * Like {@link ATTR_NOEMATA_DB_SEMANTIC_SQL} it therefore carries literal values
 * — see {@link StatementCaptureMode}, whose `mode` governs `db.query.text`
 * rather than these Noemata-specific debug layers.
 */
export const ATTR_NOEMATA_DB_EXECUTED_SQL = 'noemata.db.executed_sql';

/**
 * The query as authored — the SQL the user wrote in `@expr/query`, BEFORE the
 * semantic view's CTEs/scalars and the timerange/filter predicates are injected
 * (the view compile). The "uncompiled" source, as opposed to
 * `db.query.text` (compiled). Present only for SQL-authored queries.
 */
export const ATTR_NOEMATA_DB_SOURCE_SQL = 'noemata.db.source_sql';

/**
 * The query rendered against the frame's semantic view, BEFORE the view's
 * CTEs/scalars are compiled in — the readable "semantic" statement (e.g.
 * `SELECT … FROM traces`, view columns by name) sitting between the authored
 * source and the executed statement (which resolves it to the physical table).
 * Present for both SQL-authored and structured queries, with its bound values
 * substituted in (see {@link ATTR_NOEMATA_DB_EXECUTED_SQL} on literal capture).
 */
export const ATTR_NOEMATA_DB_SEMANTIC_SQL = 'noemata.db.semantic_sql';

/**
 * The semantic statement with its `{Name:Type}` placeholders in place, as
 * {@link ATTR_NOEMATA_DB_SEMANTIC_SQL} is before its values are substituted.
 * Replanning it against the frame's view with
 * {@link ATTR_NOEMATA_DB_SEMANTIC_PARAMETERS} and the query-context attributes
 * produces the statement identified by {@link ATTR_NOEMATA_DB_PLAN_KEY}.
 */
export const ATTR_NOEMATA_DB_SEMANTIC_STATEMENT = 'noemata.db.semantic_sql.parameterized';

/** JSON object containing values bound to placeholders in {@link ATTR_NOEMATA_DB_SEMANTIC_STATEMENT}. */
export const ATTR_NOEMATA_DB_SEMANTIC_PARAMETERS = 'noemata.db.semantic_sql.parameters';
/**
 * JSON array of the nested query levels in
 * {@link ATTR_NOEMATA_DB_SEMANTIC_STATEMENT} that carry their own query
 * context: `{ offset, kind, …context }`, with `offset` the level's start in
 * UTF-16 code units, `kind` `select` or `set_operation` (a set operation
 * starts at the same offset as its first select), and the context in the
 * fields of the query-context attributes.
 * Absent when no nested level has its own context.
 */
export const ATTR_NOEMATA_DB_SEMANTIC_LEVELS = 'noemata.db.semantic_sql.levels';

/** The planned statement's identity (`QueryPlan.key`), shared by executions that differ only in bound values. */
export const ATTR_NOEMATA_DB_PLAN_KEY = 'noemata.db.plan_key';

/**
 * The statement plan ID (`QueryPlan.id`), also stored as `plan` in the
 * statement's `log_comment` and attached to {@link EVENT_NOEMATA_DB_PLAN_DEMAND}.
 */
export const ATTR_NOEMATA_DB_PLAN_ID = 'noemata.db.plan_id';

/**
 * Event name for a log record containing each qualifying statement level's
 * demand on its physical table as JSON. The engine emits the record when it
 * first plans the statement and at most once per hour while it keeps running.
 */
export const EVENT_NOEMATA_DB_PLAN_DEMAND = 'noemata.db.plan_demand';

/**
 * JSON array of the resources that the compile of a database statement read
 * or skipped (`ResourceUse[]`): `rollup` with the rollup's table, name, grain,
 * owner and raw-row window edges, `skipped_rollup` with the rollup name,
 * refusal code and reason, and `stored_column` with the table, column and
 * owner. Set on the database-client span of a statement planned from a
 * compile that read or skipped a resource. Capture mode `none` omits the
 * attribute, as does a JSON value over 16,384 characters.
 */
export const ATTR_NOEMATA_DB_RESOURCES = 'noemata.db.resources';

/** Selected time window applied to the query, in epoch ms (`DBQueryContext.timerange`). */
export const ATTR_NOEMATA_DB_TIMERANGE_START = 'noemata.db.timerange.start';
export const ATTR_NOEMATA_DB_TIMERANGE_END = 'noemata.db.timerange.end';

/** Time-bucket resolution the query ran at (`low` | `high`). */
export const ATTR_NOEMATA_DB_RESOLUTION = 'noemata.db.resolution';

/** Bucket-alignment timezone applied to the query (e.g. `UTC`). */
export const ATTR_NOEMATA_DB_TIMEZONE = 'noemata.db.timezone';

/**
 * Timerange transform applied, as JSON of the query's `transform`. A
 * `previous_period` shift is recorded as the comparison offset it moved the
 * window by (e.g. `{"shift":{"value":-1,"unit":"days"}}`).
 */
export const ATTR_NOEMATA_DB_TRANSFORM = 'noemata.db.transform';

/** Number of ad-hoc WHERE filters folded into the query at run time. */
export const ATTR_NOEMATA_DB_FILTER_COUNT = 'noemata.db.filter_count';

/**
 * JSON array of the ad-hoc filters folded into the query (`DBQueryContext.filters`):
 * `{ sql, parameters?, tables? }` per filter. The predicate uses the
 * connection dialect, and `tables` lists the view tables the filter applies to.
 */
export const ATTR_NOEMATA_DB_FILTERS = 'noemata.db.filters';

/** Bucket width the query ran with when the context fixed one (`DBQueryContext.interval`), such as `5m`. */
export const ATTR_NOEMATA_DB_INTERVAL = 'noemata.db.interval';

/** The selected end of a window expanded to the bucket grid, in epoch ms (`DBQueryContext.selectedEnd`). */
export const ATTR_NOEMATA_DB_SELECTED_END = 'noemata.db.selected_end';

/** The bucket width of the statement's query context in whole seconds, as `bucket_seconds` in `log_comment`. */
export const ATTR_NOEMATA_DB_BUCKET_SECONDS = 'noemata.db.bucket_seconds';

/** The length of the statement's time range in whole seconds, as `window_seconds` in `log_comment`. */
export const ATTR_NOEMATA_DB_WINDOW_SECONDS = 'noemata.db.window_seconds';

/** In-memory fast-path outcome (`accepted` | `refused`). */
export const ATTR_NOEMATA_DB_IN_MEMORY_OUTCOME = 'noemata.db.in_memory.outcome';

/**
 * The in-memory planner keyword for a refused statement, such as
 * `unsupported_function`, or `query_settings` for an unsupported `SETTINGS`
 * override.
 */
export const ATTR_NOEMATA_DB_IN_MEMORY_SKIP_REASON = 'noemata.db.in_memory.skip_reason';

/**
 * The dialect's refusal keywords for a refused statement, comma-separated,
 * such as `cast_keep_nullable`. Absent when the dialect refused nothing.
 */
export const ATTR_NOEMATA_DB_IN_MEMORY_REFUSAL_REASON = 'noemata.db.in_memory.refusal_reason';

/**
 * Where a planned statement ran (see {@link DBPlan}). On the
 * `noemata.in_memory_query` span and the `noemata.db.query_plan.count` metric.
 */
export const ATTR_NOEMATA_DB_PLAN = 'noemata.db.plan';

/**
 * The values {@link ATTR_NOEMATA_DB_PLAN} takes. `in_memory` ran in-process
 * over the statement's inline tables. `database` went to the database because
 * the statement reads a database table. `unsupported` went to the database
 * although every table it reads is inline, because the in-memory planner cannot
 * execute part of it.
 */
export type DBPlan = 'in_memory' | 'database' | 'unsupported';

/** Cells an in-memory plan works on: the input rows it touches times the columns it reads. */
export const ATTR_NOEMATA_DB_IN_MEMORY_CELLS = 'noemata.db.in_memory.cells';

/** Number of external tables uploaded with the query. */
export const ATTR_NOEMATA_DB_EXTERNAL_TABLES = 'noemata.db.external_tables';

/** Size of the database response in bytes (Arrow IPC payloads). */
export const ATTR_NOEMATA_DB_RESPONSE_BYTES = 'noemata.db.response.bytes';

/**
 * The statement's query id, which names its `system.query_log` row. Noemata
 * chooses it client-side (`dbStatementTags`) and stamps it on the active span
 * as the statement is dispatched, so a cancelled or failed statement — which
 * never returns a result to read `X-ClickHouse-Query-Id` off — carries it too.
 */
export const ATTR_NOEMATA_DB_QUERY_ID = 'noemata.db.query_id';

/** Rows the server SCANNED to answer the query (ClickHouse `read_rows`). */
export const ATTR_NOEMATA_DB_READ_ROWS = 'noemata.db.read_rows';

/** Bytes the server SCANNED (ClickHouse `read_bytes`). */
export const ATTR_NOEMATA_DB_READ_BYTES = 'noemata.db.read_bytes';

/** Estimated total rows to read the server reported (`total_rows_to_read`). */
export const ATTR_NOEMATA_DB_TOTAL_ROWS_TO_READ = 'noemata.db.total_rows_to_read';

/** Rows in the result set the server reported (`result_rows`). */
export const ATTR_NOEMATA_DB_RESULT_ROWS = 'noemata.db.result_rows';

/** Server-side execution time in seconds (ClickHouse `elapsed_ns`). */
export const ATTR_NOEMATA_DB_SERVER_ELAPSED = 'noemata.db.server_elapsed_s';

/**
 * Seconds the request waited for a concurrency permit before the hop that owns
 * this span dispatched it: the browser's limiter on a browser query span, the
 * server's on a server-issued one. Stamped only when the request queued, so its
 * absence means the hop dispatched it without waiting. Subtract it from the
 * operation's duration to isolate database and network time.
 *
 * A browser query passes two limiters, so its span carries two waits: this one
 * and {@link ATTR_NOEMATA_DB_PROXY_QUEUE_WAIT}, the same measurement taken one
 * hop later and relayed back.
 */
export const ATTR_NOEMATA_DB_QUEUE_WAIT = 'noemata.db.queue.wait_s';

/**
 * Requests already waiting for a permit when this one joined the queue. Like
 * {@link ATTR_NOEMATA_DB_QUEUE_WAIT} it describes the queue of the hop that owns
 * this span. It has no relayed counterpart, because `Server-Timing` reports
 * durations: the proxy sends its wait onward and its depth stays on its own
 * span.
 */
export const ATTR_NOEMATA_DB_QUEUE_DEPTH = 'noemata.db.queue.depth';

/**
 * Seconds the relayed request waited for a permit on the *server's* limiter, as
 * the proxy reported it back (`Server-Timing`). It is the same measurement as
 * {@link ATTR_NOEMATA_DB_QUEUE_WAIT}, taken one hop later, and it lands on the
 * client's span because only the client's span covers the whole round trip
 * these phases divide up.
 */
export const ATTR_NOEMATA_DB_PROXY_QUEUE_WAIT = 'noemata.db.proxy.queue.wait_s';

/**
 * Seconds the proxy spent on its request to the database, from dispatch to that
 * response's headers, excluding {@link ATTR_NOEMATA_DB_PROXY_QUEUE_WAIT}. It
 * covers the database's own execution ({@link ATTR_NOEMATA_DB_SERVER_ELAPSED})
 * plus the relay around it, and the proxy reports it beside the wait above.
 */
export const ATTR_NOEMATA_DB_PROXY_UPSTREAM = 'noemata.db.proxy.upstream_s';

/**
 * What the request is for (`panel`, `autocomplete`, `schema`, …) — declared by
 * the caller, and the input to how it is scheduled.
 */
export const ATTR_NOEMATA_DB_QUERY_KIND = 'noemata.db.query_kind';

/**
 * How much someone is waiting on it (`interactive` | `foreground` |
 * `background`), derived from the kind.
 *
 * A span attribute only — the queue metrics deliberately carry no class
 * dimension (see {@link METRIC_DB_CLIENT_QUEUE_DURATION}), so auditing a
 * scheduling policy means querying spans: a span with this class and a
 * {@link ATTR_NOEMATA_DB_QUEUE_WAIT} is a class that queued, and if it is one
 * that should not have, the map is wrong.
 */
export const ATTR_NOEMATA_DB_WORK_CLASS = 'noemata.db.work_class';

/**
 * How a {@link DBWork} appears on a span — both attributes together, since a kind
 * without its class cannot be sliced against the scheduling policy.
 *
 * Beside the keys it writes, and reachable by every engine: the vocabulary lives
 * in `@noemata/std`, which this package already depends on.
 */
export function workAttributes(work: DBWork): Record<string, string> {
  return {
    [ATTR_NOEMATA_DB_QUERY_KIND]: work.kind,
    [ATTR_NOEMATA_DB_WORK_CLASS]: workClassOf(work.kind),
  };
}

/**
 * Seconds an HTTP client request waited to be assigned a socket from its agent
 * pool — the wait that is otherwise indistinguishable from a slow server,
 * because the request span opens before the socket exists.
 */
export const ATTR_NOEMATA_HTTP_SOCKET_WAIT = 'noemata.http.socket_wait_s';

/**
 * Whether the assigned socket was an already-connected pooled one. When true no
 * DNS/connect/TLS phase runs, so those attributes are absent by definition
 * rather than by failure.
 */
export const ATTR_NOEMATA_HTTP_SOCKET_REUSED = 'noemata.http.socket_reused';

/**
 * Connection phases, each in seconds **from socket assignment** rather than from
 * the previous phase — the shape `PerformanceResourceTiming` uses, where a
 * common origin lets each phase be derived by subtraction and a phase that never
 * runs (TLS on plain HTTP) simply has no value instead of skewing its successor.
 *
 * Reported only on the `agent` transport: undici publishes its connect events at
 * pool level with no request identity, so splitting them per request would be a
 * guess. There, establishment time is inside
 * {@link ATTR_NOEMATA_HTTP_SOCKET_WAIT} instead, which
 * {@link ATTR_NOEMATA_HTTP_SOCKET_REUSED} disambiguates.
 */
export const ATTR_NOEMATA_HTTP_DNS = 'noemata.http.dns_s';
export const ATTR_NOEMATA_HTTP_CONNECT = 'noemata.http.connect_s';
export const ATTR_NOEMATA_HTTP_TLS = 'noemata.http.tls_s';

/**
 * Which client stack carried the request: `agent` for Node's `http.Agent` (the
 * `@clickhouse/client` paths) or `undici` for global `fetch` (the browser query
 * proxy and external-table uploads). The two pool independently and behave
 * differently under load, so a shared histogram is only readable split by it.
 */
export const ATTR_NOEMATA_HTTP_TRANSPORT = 'noemata.http.transport';

/** Peak server memory used to answer the query, in bytes (ClickHouse `memory_usage`). */
export const ATTR_NOEMATA_DB_MEMORY_USAGE = 'noemata.db.memory_usage';

/**
 * Values bound into the compiled statement, as a JSON string — the structured
 * companion to `db.query.text`, which keeps its placeholders. High-cardinality
 * and potentially sensitive, so captured only under the `full` statement policy
 * — the same gate that governs literal values in statement text — and omitted
 * past a size cap (`formatParameters`).
 */
export const ATTR_NOEMATA_DB_PARAMETERS = 'noemata.db.parameters';

/**
 * On whose behalf a unit of work runs. Set as ambient context at each entry
 * point (`withComponentContext`) and stamped on every span and log record
 * started under it; a span with no ambient component inherits its parent
 * span's. `api` is an HTTP request the server handles, `scheduler` the
 * workflow scheduler's own passes and journal/lease/cursor I/O, `workflow` a
 * workflow run's evaluation and delivery, `bootstrap` server start-up work
 * (schema upgrades, pack installation).
 */
export const ATTR_NOEMATA_COMPONENT = 'noemata.component';

/** The values {@link ATTR_NOEMATA_COMPONENT} takes. */
export const NOEMATA_COMPONENTS = ['api', 'scheduler', 'workflow', 'bootstrap'] as const;

export type NoemataComponent = (typeof NOEMATA_COMPONENTS)[number];

/** Rows the statement wrote (ClickHouse summary `written_rows`). */
export const ATTR_NOEMATA_DB_WRITTEN_ROWS = 'noemata.db.written_rows';

/** Bytes the statement wrote, uncompressed (ClickHouse summary `written_bytes`). */
export const ATTR_NOEMATA_DB_WRITTEN_BYTES = 'noemata.db.written_bytes';

/** Bytes of the result set as the server produced it, before transport compression (summary `result_bytes`). */
export const ATTR_NOEMATA_DB_RESULT_BYTES = 'noemata.db.result_bytes';

/**
 * Bytes the client sent for the statement: the statement text plus any
 * external-table payload or insert body whose size is known before sending.
 */
export const ATTR_NOEMATA_DB_REQUEST_BYTES = 'noemata.db.request.bytes';

/**
 * File-store operation a span represents: one of the `FileStoreClient` operations
 * (`read` | `write` | `delete` | `entry` | `exists` | `version` | `find` |
 * `search`) when a bulk call carries one kind, `bulk` when it mixes them.
 */
export const ATTR_NOEMATA_FS_OPERATION = 'noemata.fs.operation';

/** Number of operations in a file-store bulk call. */
export const ATTR_NOEMATA_FS_OPERATIONS = 'noemata.fs.operations';

/** Number of distinct paths a file-store call addresses. */
export const ATTR_NOEMATA_FS_PATHS = 'noemata.fs.paths';

/**
 * Ids of the file-store areas (comma-joined, sorted) the call's paths fall
 * into; `''` for paths outside every area.
 */
export const ATTR_NOEMATA_FS_AREAS = 'noemata.fs.areas';

/** The id of one file-store area, as a metric dimension; `''` outside every area. */
export const ATTR_NOEMATA_FS_AREA = 'noemata.fs.area';

/** Direction of file-store bytes on a metric: `read` | `written`. */
export const ATTR_NOEMATA_FS_DIRECTION = 'noemata.fs.direction';

/** Stored bytes of the blobs a file-store call returned (base64 for binary and encrypted contents). */
export const ATTR_NOEMATA_FS_BYTES_READ = 'noemata.fs.bytes.read';

/** Plaintext bytes of the contents a file-store call wrote. */
export const ATTR_NOEMATA_FS_BYTES_WRITTEN = 'noemata.fs.bytes.written';

/** Blobs a file-store call returned. */
export const ATTR_NOEMATA_FS_FILES_READ = 'noemata.fs.files.read';

/** Blobs a file-store call inserted. */
export const ATTR_NOEMATA_FS_FILES_WRITTEN = 'noemata.fs.files.written';

/** Scheduled workflows a scheduler tick considered. */
export const ATTR_NOEMATA_SCHEDULER_WORKFLOWS = 'noemata.scheduler.workflows';

/** Due occurrences a scheduler tick offered to the dispatcher. */
export const ATTR_NOEMATA_SCHEDULER_CANDIDATES = 'noemata.scheduler.candidates';

/** Admissions a dispatcher pull found eligible before capacity applied. */
export const ATTR_NOEMATA_SCHEDULER_ELIGIBLE = 'noemata.scheduler.eligible';

/** Admissions a dispatcher pull reserved capacity for. */
export const ATTR_NOEMATA_SCHEDULER_ADMITTED = 'noemata.scheduler.admitted';

/** Runs a dispatcher pull launched (admitted, leased, and recorded). */
export const ATTR_NOEMATA_SCHEDULER_LAUNCHED = 'noemata.scheduler.launched';

/** Runs in flight on the instance when a pull began. */
export const ATTR_NOEMATA_SCHEDULER_INFLIGHT = 'noemata.scheduler.inflight';

/**
 * How a scheduler tick ended: `ok` | `failed` | `paused` (the source is
 * unavailable, so no run starts) | `skipped` (a previous tick still running) |
 * `disposed`.
 */
export const ATTR_NOEMATA_SCHEDULER_TICK_OUTCOME = 'noemata.scheduler.tick.outcome';

/** Slots (runs, steps, requests) a journal call carried. */
export const ATTR_NOEMATA_JOURNAL_SLOTS = 'noemata.journal.slots';

/** Keys a coordinator call addressed. */
export const ATTR_NOEMATA_COORDINATION_KEYS = 'noemata.coordination.keys';

/**
 * The workflow ref associated with a database statement, in the form
 * `<workflows file>#<name>`. The value matches `workflow` in `log_comment` and
 * the `workflow.run` span's attribute.
 */
export const ATTR_NOEMATA_WORKFLOW_REF = 'noemata.workflow.ref';

/**
 * Frame ID associated with the workflows file that defines a workflow: the frame
 * whose view the workflow's queries compile against.
 */
export const ATTR_NOEMATA_WORKFLOW_FRAME_ID = 'noemata.workflow.frame_id';

/** Route of the frame {@link ATTR_NOEMATA_WORKFLOW_FRAME_ID} names. */
export const ATTR_NOEMATA_WORKFLOW_ROUTE = 'noemata.workflow.route';

/** Seconds between a run's admission and the start of its pipeline. */
export const ATTR_NOEMATA_WORKFLOW_ADMISSION_WAIT = 'noemata.workflow.admission_wait_s';

/** Whether a run resumes the committed continuation of an occurrence that an earlier run yielded. */
export const ATTR_NOEMATA_WORKFLOW_RESUMED = 'noemata.workflow.resumed';

/**
 * Which thread a runtime metric describes: `main`, or the worker kind
 * ({@link ATTR_NOEMATA_WORKER_KIND}) of a worker thread.
 */
export const ATTR_NOEMATA_THREAD_KIND = 'noemata.thread.kind';

/**
 * Position of a worker thread among the live threads of its kind, from 0. A
 * new thread takes the lowest index no live thread of its kind holds.
 */
export const ATTR_NOEMATA_THREAD_INDEX = 'noemata.thread.index';

/** CPU mode of a CPU-time series: `user` | `system`. Mirrors OTel `cpu.mode`. */
export const ATTR_CPU_MODE = 'cpu.mode';

/** A single recorded browser web vital (`lcp` | `fcp` | `ttfb`). */
export const ATTR_NOEMATA_WEB_VITAL = 'noemata.web_vital';

/** Autocomplete operation name (`columns` | `values` | …). */
export const ATTR_NOEMATA_AUTOCOMPLETE_OPERATION = 'noemata.autocomplete.operation';

/** Database system name. Mirrors OTel `db.system.name`. */
export const ATTR_DB_SYSTEM_NAME = 'db.system.name';

/** Database (schema) the statement runs against. Mirrors OTel `db.namespace`. */
export const ATTR_DB_NAMESPACE = 'db.namespace';

/** The database query text. Mirrors OTel `db.query.text`. */
export const ATTR_DB_QUERY_TEXT = 'db.query.text';

/** The database operation name (e.g. `SELECT`). Mirrors OTel `db.operation.name`. */
export const ATTR_DB_OPERATION_NAME = 'db.operation.name';

/** Number of rows returned by the operation. Mirrors OTel `db.response.returned_rows`. */
export const ATTR_DB_RESPONSE_RETURNED_ROWS = 'db.response.returned_rows';

/** Name of the Kubernetes pod the process runs in. Mirrors OTel `k8s.pod.name`. */
export const ATTR_K8S_POD_NAME = 'k8s.pod.name';

/** Namespace of that pod. Mirrors OTel `k8s.namespace.name`. */
export const ATTR_K8S_NAMESPACE_NAME = 'k8s.namespace.name';

/** Node the pod is scheduled on. Mirrors OTel `k8s.node.name`. */
export const ATTR_K8S_NODE_NAME = 'k8s.node.name';

/** Matched HTTP route template. Mirrors OTel `http.route`. */
export const ATTR_HTTP_ROUTE = 'http.route';

/** HTTP request method. Mirrors OTel `http.request.method`. */
export const ATTR_HTTP_REQUEST_METHOD = 'http.request.method';

/** HTTP response status code. Mirrors OTel `http.response.status_code`. */
export const ATTR_HTTP_RESPONSE_STATUS_CODE = 'http.response.status_code';

/** Request URL path component (no query string). Mirrors OTel `url.path`. */
export const ATTR_URL_PATH = 'url.path';

/** Request URL scheme (`http` | `https`). Mirrors OTel `url.scheme`. */
export const ATTR_URL_SCHEME = 'url.scheme';

/** Host address handling the request. Mirrors OTel `server.address`. */
export const ATTR_SERVER_ADDRESS = 'server.address';

/** Port the request was sent to. Mirrors OTel `server.port`. */
export const ATTR_SERVER_PORT = 'server.port';

/** Client address (de-proxied via `X-Forwarded-For` when present). Mirrors OTel `client.address`. */
export const ATTR_CLIENT_ADDRESS = 'client.address';

/** Original `User-Agent` header value. Mirrors OTel `user_agent.original`. */
export const ATTR_USER_AGENT_ORIGINAL = 'user_agent.original';

/** Request body size in bytes (from `Content-Length`). Mirrors OTel `http.request.body.size`. */
export const ATTR_HTTP_REQUEST_BODY_SIZE = 'http.request.body.size';

/** Application-layer protocol version (e.g. `2.0`, `1.1`). Mirrors OTel `network.protocol.version`. */
export const ATTR_NETWORK_PROTOCOL_VERSION = 'network.protocol.version';

/** Type (class name) of the error that caused a span to fail. Mirrors OTel `error.type`. */
export const ATTR_ERROR_TYPE = 'error.type';

/**
 * Server request duration in seconds, as an access-log attribute. Named and
 * scaled after the OTel `http.server.request.duration` metric semconv.
 */
export const ATTR_HTTP_SERVER_REQUEST_DURATION = 'http.server.request.duration';

/** Value of {@link ATTR_DB_SYSTEM_NAME} for the ClickHouse database. */
export const DB_SYSTEM_CLICKHOUSE = 'clickhouse';

/** Synchronous query-preparation phase; values are defined by QueryWorkPhase. */
export const ATTR_NOEMATA_QUERY_PHASE = 'noemata.query.phase';
/** Whether a synchronous query-preparation callback returned or threw: ok | error. */
export const ATTR_NOEMATA_QUERY_OUTCOME = 'noemata.query.outcome';

/** Query preparation cache category. */
export const ATTR_NOEMATA_QUERY_CACHE = 'noemata.query.cache';
/** SQL grammar position used by a parser call. */
export const ATTR_NOEMATA_SQL_POSITION = 'noemata.sql.position';
/** Query template operation. */
export const ATTR_NOEMATA_TEMPLATE_OPERATION = 'noemata.template.operation';
