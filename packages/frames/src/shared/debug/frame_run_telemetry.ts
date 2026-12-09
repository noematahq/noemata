import type { ResourceUse } from '@noemata/db/resources/resource_use.ts';

/** JSON-serializable telemetry captured during a frame run. */

export interface RunSourceLocation {
  /** Workspace path of the document the inspectable is authored in. */
  path: string;
  /** 1-based source line within that document, when resolved. */
  line?: number;
  /** Authored source around the location. */
  snippet?: string;
  /** highlight.js language id for the snippet (e.g. `json`, `sql`). */
  language?: string;
}

/** Terminal disposition of a query execution. */
type RunQueryStatus = 'ok' | 'cancelled' | 'error';

/** The block/expression a query was authored under. */
interface RunQueryOwner {
  /** Readable engine node id of the owning inspectable, e.g. `token_cost/body/0`. */
  id: string;
  /** Where that block is authored, when resolved. */
  source?: RunSourceLocation;
}

/** Query context captured from `noemata.db.*` span attributes. */
export interface RunQueryContext {
  /** Selected time window, epoch ms. */
  timerangeStart?: number;
  timerangeEnd?: number;
  /** Time-bucket resolution, as `formatResolution` renders it (`high`, `high[>=1m]`). */
  resolution?: string;
  /** Bucket-alignment timezone (e.g. `UTC`). */
  timezone?: string;
  /** Timerange transform as JSON (e.g. `{"shift":{"value":-1,"unit":"days"}}`). */
  transform?: string;
  /** Number of ad hoc `WHERE` filters. */
  filterCount?: number;
  /** Bucket width of the query, as `formatTimeInterval` renders it (`30s`, `5m`). */
  interval?: string;
}

/** One query execution during the frame's lifetime. */
export interface RunQuery {
  id: string;
  /** Authored SQL, or the semantic or compiled SQL for a structured query. */
  sourceSQL: string;
  /** Block or expression that issued the query. */
  owner: RunQueryOwner;
  /** Compiled SQL sent to the database, with parameter placeholders. */
  compiledSQL: string;
  /** SQL resolved against the frame's semantic view, when available. */
  semanticSQL?: string;
  /** The identity of the planned statement, when reported; equal for executions of one statement with different bound values. */
  planKey?: string;
  /** SQL executed by the backend, when reported. */
  executedSQL?: string;
  /** The run-time query context (timerange/resolution/…), when captured. */
  context?: RunQueryContext;
  /** Epoch milliseconds. */
  start: number;
  /** Epoch milliseconds. */
  end: number;
  /** Execution result: `ok`, `cancelled`, or `error`. */
  status: RunQueryStatus;
  /** Cache outcome, when reported: `miss`, `bypass`, `shared`, `hit`, or `memory`. */
  cache?: string;
  /** Rows returned by the query, when reported. */
  returnedRows?: number;
  /** Response payload size in bytes, when reported. */
  responseBytes?: number;
  /** Operation name (e.g. `SELECT`), when reported. */
  operation?: string;
  /** Wire format (`arrow` | `json`), when reported. */
  format?: string;
  /** Database and namespace used by the query, when reported. */
  database?: string;
  /** Frame ID of the rendered route. */
  frameId?: string;
  /** Identifies the frame whose view compiled the query. */
  queryFrameId?: string;
  /** Render session (page view) the query ran in, when known. Stable across refreshes. */
  renderSessionId?: string;
  /** 0-based render within the session (`0` = initial render), when known. */
  renderIndex?: number;
  /** Server-assigned query ID, when reported. */
  queryId?: string;
  /** Rows scanned by the server, when reported. */
  scannedRows?: number;
  /** Bytes the server scanned, when reported. */
  scannedBytes?: number;
  /** Server estimate of total rows to read, when reported. */
  totalRowsToRead?: number;
  /** Result rows reported by the server. */
  resultRows?: number;
  /** Server-side execution time in milliseconds, when reported. */
  serverElapsedMs?: number;
  /** Client-side limiter wait in milliseconds, when the request queued. */
  queueWaitMs?: number;
  /** Server-side limiter wait in milliseconds, when reported by the proxy. */
  proxyQueueWaitMs?: number;
  /** Proxy upstream request duration in milliseconds, excluding queue wait. */
  proxyUpstreamMs?: number;
  /** Peak server memory used to answer the query, in bytes, when reported. */
  memoryBytes?: number;
  /** Values bound to {@link compiledSQL}, when captured under the `full` statement policy. */
  parameters?: Record<string, unknown>;
  /**
   * The resources the statement's compile read or skipped
   * (`noemata.db.resources`), when the span carries them.
   */
  resources?: ResourceUse[];
  /**
   * The body of the `noemata.db.plan_demand` log record of the query's plan,
   * when the capture holds it: the record whose `noemata.db.plan_id` is the
   * plan ID of {@link planKey}. The engine emits a plan's record when it first
   * plans the plan in an hour, so the capture holds it until Clear empties
   * the capture or newer log records evict it. Queries of one plan share the
   * body.
   */
  demand?: string;
}

/** Runtime error attached to an inspectable. */
export interface RunError {
  id: string;
  /** Error class name, such as `RuntimeError`. */
  name: string;
  message: string;
  stack?: string;
  /** Ids of queries (within the same inspectable) this error came from. */
  queryIds: string[];
}

export interface RunInspectable {
  /** Readable engine node id, e.g. `token_cost/body/0`. */
  id: string;
  source?: RunSourceLocation;
  queries: RunQuery[];
  errors: RunError[];
  children: RunInspectable[];
}

export interface FrameRunTelemetry {
  inspectables: RunInspectable[];
  /** Epoch ms of the earliest captured query, or 0 when none ran. */
  loadStart: number;
}
