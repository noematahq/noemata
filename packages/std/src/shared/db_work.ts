/**
 * The whole vocabulary of database work: the kinds, the classes they fall into,
 * how each class is admitted, and the name a kind travels under. Adding or
 * re-tuning a kind is an edit here and nowhere else — the one thing that lives
 * elsewhere is how a kind appears on a span (`workAttributes`, beside the
 * attribute keys it writes in `@noemata/telemetry/semconv`).
 *
 * It lives in `std` rather than `@noemata/db` because every layer that schedules
 * or labels a query needs it — the engine, the limiter, the relay, the telemetry
 * mapping — and `std` is already beneath all of them.
 */

/**
 * What a database request is for. The only thing a call site chooses — how it is
 * then scheduled is policy, and policy lives in the tables below so re-tuning it
 * is one edit rather than an audit of callers.
 */
export type DBQueryKind =
  /** A value lookup or column probe issued while someone is typing. */
  | 'autocomplete'
  /** A `DESCRIBE`-style schema probe behind the editor. */
  | 'schema'
  /** A query whose result is rendered into a view someone is waiting on. */
  | 'panel'
  /** Noemata's own state: the file store, sessions. */
  | 'file_store'
  /** Claims and leases through the coordinator (KeeperMap). */
  | 'coordination'
  /** Listing or dropping databases, and other operator-initiated statements. */
  | 'admin'
  /** A user-invoked workflow run someone is watching. */
  | 'action'
  /** A scheduled workflow evaluation or effect; nothing is waiting on it. */
  | 'workflow';

/**
 * How much someone is waiting, which is what scheduling actually turns on.
 *
 * Deliberately not an ordinal — encoding the classes as 0/1/2 would imply a
 * single scale that does not exist. `interactive` differs from `foreground` by
 * *admission*. `background` currently differs from `foreground` only in what it
 * labels — both queue FIFO — and exists so spans and metrics attribute
 * scheduled work correctly; whether the queued classes also need distinct
 * admission or ordering is a policy call deferred until the workflow runner
 * produces real load to tune against.
 */
export type DBWorkClass = 'interactive' | 'foreground' | 'background';

/** The class each kind belongs to. */
export const DB_QUERY_KIND_CLASS = {
  // A person is typing; a queue would blow the latency budget outright.
  autocomplete: 'interactive',
  schema: 'interactive',
  // A person is waiting for something to appear, but not keystroke-by-keystroke.
  panel: 'foreground',
  file_store: 'foreground',
  coordination: 'foreground',
  admin: 'foreground',
  // A person clicked run and is watching the run unfold.
  action: 'foreground',
  // Nobody is waiting; the label attributes scheduled work on spans and metrics.
  workflow: 'background',
} as const satisfies Record<DBQueryKind, DBWorkClass>;

/**
 * How each class is admitted under a channel's concurrency limit.
 *
 * `immediate` is a policy choice, not a property of the class: `interactive` work
 * is exempt because only it has a keystroke latency budget, and because the
 * exempt paths bound their own cost server-side. Flipping it to `queued` is a
 * one-line change here rather than a rescale.
 *
 * The two queued classes deliberately share one FIFO — no priority between
 * them. Strict foreground-first was considered and rejected: it starves
 * scheduled evaluation exactly when dashboards saturate the budget (incident
 * time). If real load shows the FIFO hurting either side, the class attribute
 * on spans is how that gets measured before a policy is chosen.
 */
const DB_WORK_CLASS_ADMISSION = {
  interactive: 'immediate',
  foreground: 'queued',
  background: 'queued',
} as const satisfies Record<DBWorkClass, 'immediate' | 'queued'>;

/**
 * Whether a completed result may be replayed to a later identical request
 * from the engine's short-TTL result cache. Rendering and editor reads reuse
 * freely — the same panel re-asking within the TTL wants the same answer. An
 * evaluation whose result is *recorded* (a workflow checkpoint, a user-invoked
 * run) must observe the database at evaluation time: a scheduled rule's SQL is
 * often byte-identical across occurrences (a raw-table query has no window in
 * its text), and replaying the previous occurrence's rows would journal a
 * stale evaluation. `fresh` skips only the settled-entry replay — concurrent
 * identical requests still collapse onto one in-flight call.
 */
export const DB_QUERY_KIND_RESULT_REUSE = {
  autocomplete: 'replay',
  schema: 'replay',
  panel: 'replay',
  file_store: 'replay',
  coordination: 'replay',
  admin: 'replay',
  action: 'fresh',
  workflow: 'fresh',
} as const satisfies Record<DBQueryKind, 'replay' | 'fresh'>;

/** What a caller declares alongside a request. */
export interface DBWork {
  kind: DBQueryKind;
}

/**
 * The kind's name on the wire, for a hop that only sees HTTP and so has no other
 * way to tell a keystroke lookup from a panel — the browser→server relay, whose
 * queries reach the database through a proxy route.
 */
export const QUERY_KIND_HEADER = 'x-noemata-query-kind';

/**
 * What to assume when nothing said. The cautious choice of the queued kinds: an
 * unlabelled request is treated as something a person is waiting on, never as
 * something exempt, so a client that says nothing cannot talk its way out of the
 * budget by staying silent.
 */
export const DEFAULT_QUERY_KIND: DBQueryKind = 'panel';

/** The class `kind` is scheduled as. */
export function workClassOf(kind: DBQueryKind): DBWorkClass {
  return DB_QUERY_KIND_CLASS[kind];
}

/** Whether `kind` waits for a permit, or is dispatched straight away. */
export function isQueued(kind: DBQueryKind): boolean {
  return DB_WORK_CLASS_ADMISSION[workClassOf(kind)] === 'queued';
}

/**
 * The kind `value` names, or `undefined` if it names none — for a kind that
 * arrived from somewhere unverified, such as a header on a relayed request.
 * Derived from the policy table, so a kind added there is accepted here.
 */
/**
 * The kind a request declared on the wire, falling back to
 * {@link DEFAULT_QUERY_KIND} for anything else — an unknown value, or a client
 * that said nothing. Takes `string[]` because HTTP permits a repeated header and
 * Node hands those over as an array; the first wins.
 *
 * The header is unverified, so it is only ever as trustworthy as the client
 * holding the session. That is tolerable because the kinds it can claim are the
 * ones that bound their own cost server-side (autocomplete and schema probes
 * carry sub-second `max_execution_time` caps): it buys exemption from the queue,
 * not from the database.
 */
export function declaredQueryKind(value: string | string[] | null | undefined): DBQueryKind {
  const first = Array.isArray(value) ? value[0] : value;
  return parseQueryKind(first) ?? DEFAULT_QUERY_KIND;
}

export function parseQueryKind(value: string | null | undefined): DBQueryKind | undefined {
  // `hasOwn`, not `in`: the table is an object literal, so `in` also answers to
  // `constructor` and friends — which would then class as neither `interactive`
  // nor `foreground` and fall out of the queue entirely.
  return value !== null && value !== undefined && Object.hasOwn(DB_QUERY_KIND_CLASS, value)
    ? (value as DBQueryKind)
    : undefined;
}
