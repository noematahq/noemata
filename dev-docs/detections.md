# Detections

For the proposed attribute schema, detector-specific event names, recommendations,
and default emission rules, see [Detection attributes and emission plan](detection-event-schema-plan.md).

Status: implemented through the §7 PR sequence; this document records the
design as of 2026-08-30, and some names in it have since changed. "The first
attempt" below is an earlier, unmerged PR stack (#962–#973); its review
findings are the regression ledger in §8. The first attempt's tests passed at
both reviewed tips while 43–52 defects remained. The companion documents are
`dev-docs/workflows-backlog.md` (the substrate) and
`dev-docs/connectors-and-secrets.md` (the respond layer, out of scope here).

Three rulings are revised from the first plan, each marked in place: the
alert machine advances state in TypeScript over the tables in hand rather
than in a generated query (§3), `metric_summary` is replaced by
`metric_histogram` (§4), and the heavy OTLP transport (worker thread, gRPC,
protobuf) is deferred until record volume demands it (§7 PR 5, §9).

## 1. The model

A detection definition compiles to one checkpointed workflow step with three
phases, one per tier:

- **detect** — the evaluation: a pure query pipeline over the variant's
  `from`/`where`/`group_by` and its variant-specific fields. Pure tier, so a
  frame can later host a dry run under its own `FilterContext` (deferred,
  §9).
- **alert** — the state machine: levels, persistence, carried per-instance
  state across runs. A TypeScript module inside the step (§3), consuming the
  0/1 enter/leave columns the evaluation computes. It always records its own
  transitions as `noemata.alert` events — the record phase is owned by the
  machine, never by an authored emit.
- **emit** — output records, uploaded as OTLP (logs and metrics) through the
  server's collector endpoints. Effect tier.

The authored expression surface is two ids: `@expr/detect` (the §2 union,
under `execute: { detect }`) and `@expr/emit` (§4, which also remains an
effect in authored steps). Effect tiering follows what a node does, not
where it sits. `@expr/detect` performs no I/O of its own: it compiles down
to a pipeline — the evaluation queries, then an internal `@expr/alert` node
(the §3 machine) when the definition carries an `alert` block, then the
emits. `@expr/alert` is likewise not an effect: it maps the evaluation
table to the output table plus the staged carried state, and its transition
records leave through `@expr/emit` only when a log output is authored. `@expr/emit` is
the only effect in the compiled pipeline — the only node that needs the
trigger context and its one-shot, journaled evaluation. The compiled
pipeline renders inside the one checkpointed detect step the fold produces,
so the dual-envelope crash contract (§7 PR 6) is unchanged. The first
attempt registered `@expr/detect`, `@expr/detection_step`, and an internal
`@expr/alert` as three sibling step seams; here `detect` is authored
surface only, `alert` is a registered non-effect operator inside the
compiled pipeline, and the effect classification is confined to `emit`.
`@expr/tap` is deleted with the legacy surface (§7 PR 3); a successor lands
as its own PR against `main` only when authored-step use cases need effect
branches again.

`alert` and `emit` split responsibility. Alert-lifecycle emissions
(transition logs, the state gauge) live under `alert.emit`; any
non-alerting emit — the required `extract` block, a recording threshold
with no alert, an extra emit alongside the alert defaults — lives at the
top level. `alert.emit` defaults to `true` when absent: a `noemata.alert`
log on every fire/escalate/de-escalate/resolve transition plus a sparse
`noemata.alert.state` gauge one data point per firing instance per
evaluation. `false` or `[]` opts both out (the state machine still
runs). An authored emit or non-empty array of leaf emits under
`alert.emit` replaces the defaults; log children route to transition
rows, metric children to the per-evaluation output. A top-level `emit`
alongside `alert` composes with the alert emit — the alert's metric
branch and the top-level emit both feed the per-evaluation output, and
`requiresCollector` covers both. The `recommendation` side-car decorates
transitions with action and impact metadata before log delivery. A
further optional block, `connect` (delivery to connectors — the respond
phase), is specified in `dev-docs/connectors-and-secrets.md` and lands
after this sequence.

**burn_rate's `alert` accepts `true`.** Alongside the object form and
`false`/absent (recording-only, no state machine), `alert: true` opts into
the SRE workbook's multi-window default lattice — `14.4× / 6× / 3× / 1×`
factors over paired long+short windows scaled to `window`. `false`
(or absent) leaves the SLO recording only; the detection publishes its
metrics and change records but no alert transitions fire.

Vocabulary: `detect` names the evaluation, `alert` names the lifecycle
machine, and the record types are `alert` (stateful, resolves), `change`
(point in time), and `extract` (copied rows). The docs' phase names follow
this surface.

**The occurrence grid.** The scheduler already tiles time:
`occurrenceWindow` (`packages/workflows/src/server/scheduler/schedule_math.ts`)
gives every occurrence the span back to the previous one, both bounds shifted
by `delay` — gapless, non-overlapping, agreed across distributed instances.
The occurrence window is the evaluation bucket: `delay` is the settle time
for late telemetry, and a bucket is evaluated once, when it completes.
Variants that look further back (`changes.window`, burn_rate's lattice)
express their lookback in whole grid buckets anchored at the occurrence end,
so consecutive runs see bit-identical shared buckets. Bucket boundaries are
anchored at the grid origin shifted by `delay` — the first attempt anchored
fill ranges at unshifted interval boundaries, and a detector with `delay: 30s`
could never read back its own stored buckets.

## 2. The detection surface

Authored under `execute: { detect: <DetectionDefinition> }`; each variant is
also a top-level `execute` key (`execute: { extract: … }` is sugar for
`execute: { detect: { extract: … } }`, normalized before the fold and the
workflow hash, so both spellings execute and hash identically). All field names
snake_case; `QueryValueExpressionText` and friends are the existing query
vocabulary.

Authored values are SQL — that is the vocabulary users expect — and they
enter the evaluation statement the detection already runs. Generated
transformations never are: SQL is dialect-specific and sends work to the
database, so classification verdicts, severity derivation, and convention
defaults are computed in memory over the evaluation's columns. The extract
evaluation is one expression: the authored `@expr/query`, extended to an
`@expr/pipeline` whose later stages are in-memory nodes (`@expr/_fn`,
`@expr/derive`, …) when the detection generates transformations of its own.
The classification lowers each authored predicate into the query's select as
a 0/1 flag column (a predicate may reference source columns the authored
select drops, so the flags belong in the authored statement) and picks the
winning level in a piped `@expr/_fn` stage — the same lowering rule §3 sets
for the alert machine.

```ts
/** What a detection evaluates: a view table, a structured sub-query, or an
 * expression producing a table. */
type DetectionSource = QueryTableIdentifierText | StructuredQuery | ExprQuery;

/** Shared by every variant. `attributes` is the subject mapping (`subject.*`
 * by convention) plus any extra stamps; `resource_attributes` overlays the
 * emitted records' resource. Both are inherited by the alert block's records
 * and by every emit, emit-level maps overriding per key. Values follow §4's
 * `EmitValue`: literals unless SQL is opted into with `{ sql: … }`. */
interface DetectionBase {
  from: DetectionSource;
  where?: QueryWhereClause;
  attributes?: Record<string, EmitValue>;
  resource_attributes?: Record<string, EmitValue>;
}

/** Threshold levels as data rather than SQL: recordable as event attributes
 * (`alert.condition.*`), renderable as lines and bands in the UI. */
type ValueComparator =
  | { above: number }
  | { below: number }
  | { between: [number, number] } // alert while inside the band
  | { outside: [number, number] }; // alert while outside it

interface DetectionThreshold extends DetectionBase {
  group_by?: QueryGroupByClause;
  /** The reading: an aggregate under the grouping. */
  value: QueryValueExpressionText;
  /** Guard ANDed into every level's enter, never leave. Necessary, not
   * sugar: comparator levels cannot hold volume guards. */
  require?: QueryValueExpressionText;
  /** Deterministic top-k evaluation — a cost guard. Rows trimmed here never
   * reach the machine, so they read as absent and `no_data` applies. */
  order_by?: QueryOrderByClause;
  limit?: number;
  alert?: AlertStateDefinition<ValueComparator>;
  emit?: EmitDefinition;
}

interface DetectionChanges extends DetectionBase {
  /** One series per combination; absent = one series. */
  group_by?: QueryGroupByClause;
  /** The series: `value` aggregated per `interval` bucket over `window`. */
  value: QueryValueExpressionText;
  /** Bucket width. Defaults to the occurrence window's width; calendar-aligned (UTC). */
  interval?: WorkflowDuration;
  /** Lookback, quantized to whole buckets. Required; at most 10,000 buckets. */
  window: WorkflowDuration;
  /** A bucket with no source rows: `null` (default) leaves it out, `0` is a zero reading. */
  fill?: 0 | null;
  kinds?: ChangeKind[];
  min_magnitude?: number;
  min_segment_size?: number;
  seasonality?: ChangesSeasonality;
  /** One-shot classification of confirmed changes (the `appears` shape):
   * predicates over the finding columns `change_type`, `change_direction`,
   * `change_magnitude`, `change_severity`, `change_value_before`,
   * `change_value_after`, `change_boundary`. Instance identity is (series,
   * boundary). */
  alert?: DetectionClassification & {
    limit?: number;
    order_by?: QueryOrderByClause;
    body?: EmitValue;
  };
  emit?: EmitDefinition;
}

interface DetectionAppears extends DetectionBase {
  /** The identity being watched — required, it is the mechanism. */
  group_by: QueryGroupByClause;
  /** How long an absent identity stays known before its return counts as new
   * again; occurrences or duration. Also the seed horizon at enable.
   * Default 7d. */
  remember?: TimeWindow | number;
  /** One-shot: nothing resolves an appearance. `for: n` = present in n
   * consecutive occurrences before it records (debounce). Levels are
   * predicates over the row. */
  alert?: AlertStateDefinition<QueryValueExpressionText>;
  emit?: EmitDefinition;
}

interface DetectionDisappears extends DetectionBase {
  group_by: QueryGroupByClause;
  /** Absent this long (or this many occurrences) → dropped from state,
   * auto-resolving anything firing. Defaults to 7d — an omitted `forget`
   * still bounds carried state. The schema requires `forget` to expire
   * after `for.up`, or the detection can never fire. */
  forget?: TimeWindow | number;
  /** Subsumes heartbeat: `for` is the grace, levels are predicates over
   * misses / last_seen_at, reappearance resolves. */
  alert?: AlertStateDefinition<QueryValueExpressionText>;
  emit?: EmitDefinition;
}

interface DetectionBurnRate extends DetectionBase {
  group_by?: QueryGroupByClause;
  bad: QueryValueExpressionText;
  total: QueryValueExpressionText;
  /** SLO target percentage, e.g. 99.9. */
  objective: number;
  /** The SLO window the budget spans. */
  window: TimeWindow;
  /** `true` opts into the SRE-workbook default lattice (14.4x/6x/3x/1x
   * factors over paired long+short windows scaled to `window`). `false`
   * or absent runs recording-only — the detection still publishes SLO
   * metrics and change records, but no state machine runs. An authored
   * `AlertStateDefinition` uses that instead; authored levels are
   * predicates over the synthesized columns (value, budget_remaining,
   * per-window burns). */
  alert?: boolean | AlertStateDefinition<QueryValueExpressionText>;
  emit?: EmitDefinition;
}

interface DetectionExtract extends DetectionBase {
  /** Shape of the copied record; with group_by, one summarized row per group. */
  select?: QuerySelectClause;
  group_by?: QueryGroupByClause;
  /** Dedup identity per copied row; defaults to a hash of the selected
   * values and the row time, plus an ordinal among identical rows. Re-runs
   * re-emit the same ids, the sink dedups. */
  id?: QueryValueExpressionText;
  /** Defaults to source time descending. */
  order_by?: QueryOrderByClause;
  /** Row cap per occurrence. */
  limit?: number;
  /** Stateless row classification: bare level predicates evaluated per row,
   * the winning level stamped on the copy as the `level` column. No
   * lifecycle, no transition events — and no `enter`/`leave` transitions:
   * hysteresis has no meaning on a per-row verdict, so this is its own
   * shape, not a Pick of AlertStateDefinition. */
  alert?: { levels: Partial<Record<'info' | 'warning' | 'critical', QueryValueExpressionText>> };
  emit: EmitDefinition;
}

type DetectionDefinition =
  | { threshold: DetectionThreshold }
  | { changes: DetectionChanges }
  | { appears: DetectionAppears }
  | { disappears: DetectionDisappears }
  | { burn_rate: DetectionBurnRate }
  | { extract: DetectionExtract };
```

`order_by`/`limit` are deliberately absent from three variants, enforced in
the schema: **burn_rate** (the evaluation runs once per lattice window; a
per-window top-k selects different instance sets per window and the join
treats absence as burn 0), **appears/disappears** (a truncated sighting set
reads as absence — a false fire for disappears, a silent miss for appears),
and **changes** (the series axis owns the ordering; a row limit over a series
is meaningless). Their only cardinality bound is `alert.limit`.

## 3. The alert block

```ts
/** Shorthand: a bare condition is `enter`, with `leave` defaulting to its
 * negation; spell both for hysteresis. */
type AlertStateTransition<T> = T | { enter: T; leave?: T };

/** Occurrences (number) or elapsed time (duration, judged against occurrence
 * timestamps — robust under missed occurrences; the preferred spelling). */
type AlertPersistence = number | WorkflowDuration;

interface AlertStateDefinition<T> {
  /** How long a condition must hold: `up` gates a quiet instance entering,
   * `down` gates a firing instance leaving (absorbs keep_firing_for).
   * A bare value is `up`. Default 1 occurrence both ways. */
  for?: AlertPersistence | { up?: AlertPersistence; down?: AlertPersistence };
  /** At least one level; critical > warning > info. Level changes of an
   * already-firing instance are immediate — `for.up` gates only
   * quiet → firing. */
  levels: Partial<Record<'info' | 'warning' | 'critical', AlertStateTransition<T>>>;
  /** A previously-seen instance absent from this evaluation: resolve
   * (default) treats absence as clear, hold freezes level and counters —
   * including duration-based `for` gates, which do not advance while held. */
  no_data?: 'resolve' | 'hold';
  /** Cap on tracked instances. Admission semantics: tracked instances keep
   * their slot until they resolve or forget; new instances are admitted
   * worst-first only while under the cap, and an at-capacity occurrence
   * emits a run-telemetry warning. The cap bounds machine state only —
   * rows it rejects still reach authored emits. */
  limit?: number;
  /** The admission ranking — what "worst" means under `limit`. Default:
   * level rank descending, then distance from the condition (comparator
   * distance, magnitude, misses). Tie-breaks compare code units, never
   * locale collation. */
  order_by?: QueryOrderByClause;
  /** Overrides the generated record body — §4's `EmitValue`. */
  body?: EmitValue;
  /** Alert-lifecycle emit. `true`/absent (the default) opts into the pair:
   * a `noemata.alert` log on every fire/escalate/de-escalate/resolve
   * transition, and a sparse `noemata.alert.state` gauge — one data point
   * per firing instance per evaluation, absent when quiet, value = the level
   * rank (info=1, warning=2, critical=3), `alert.level` on the attributes.
   * `false` or `[]` opts both out (state machine still runs, nothing
   * emitted). A single emit or a non-empty array of leaf emit kinds
   * overrides the defaults; log children route to transitions, metric
   * children to per-evaluation output. A top-level `emit` alongside
   * `alert` composes with `alert.emit` — the alert's metric branch and
   * the top-level emit both feed the per-evaluation output. */
  emit?: true | false | EmitDefinition | EmitKind[];
}
```

The machine carries, per instance, a ring buffer of the last 10
(value, evaluated level) pairs — a fixed constant, no knob. The buffer keeps
appending on quiet occurrences while the instance is tracked, so a late
`fired` record still shows the run-up. Evaluations are otherwise ephemeral
(nothing records them unless an emit does), so this buffer is the only
run-up context a transition event can carry.

The machine advances state through three chained queries over the joined
evaluation and prior-state rows. The queries derive the transition step,
advance persistence gates and history, select retained state, and project
transition records. Enter and leave conditions lower to flag columns in the
evaluation query, or the transition computes them (below). Instance labels
join the `group_by` values with `/`. Persistence gates use occurrence-count
and elapsed-time columns.

In-memory machine statements depend on authored structure: the measure,
filters, `require` guard, group-by columns, source and whether `limit` is set.
Detections that differ only in alert configuration share those statements.
The ClickHouse evaluation of a threshold whose flags it selects also depends
on the comparator kinds configured at each level
(`threshold_statement_shapes.test.ts`):

- **Levels.** Every evaluation or transition writes the enter and leave flag
  of all three levels; a level that is not configured flags `0` to enter and
  `1` to leave. The verdict, the ranks, the severity and the condition
  distance are fixed three-level `CASE`s. A prior level that is no longer
  configured keeps its rank.
- **Computed threshold flags.** A threshold without a `require` guard and
  without an authored leave comparator (`flags: 'transition'` in
  `AlertMachineInput`) selects only the group columns, the value, the
  projections and the key in ClickHouse. The transition's join reads the
  evaluation through `SELECT *, 1 AS present, <flags> FROM <evaluation>`,
  where each level enters with `CASE WHEN m THEN 1 ELSE 0 END`, leaves with
  `CASE WHEN m THEN 0 ELSE 1 END`, and `m` reads the level's comparator
  parameters:

  ```sql
  kind = 'above' AND v > low OR kind = 'below' AND v < low
    OR kind = 'between' AND v >= low AND v <= high
    OR kind = 'outside' AND (v < low OR v > high)
  ```

  A NULL reading leaves every level. Such detections share one evaluation
  statement per source and grouping, and one transition statement for every
  comparator configuration. In chDB 26.7, an evaluation without the flag and
  `present` columns took 3.44 ms per query against 3.96 ms with them.

- **Selected threshold flags.** Any other threshold selects a comparison for
  each configured level using its comparator kind and literal bounds. Enter
  flags also include the `require` guard when one is configured. An authored
  leave uses its own comparator; the default leave negates the enter
  comparison. For example, an `above` comparator produces
  `coalesce(v > bound, 0)` for a matched flag and `NOT coalesce(v > bound, 0)`
  for an unmatched flag. An unconfigured level selects `0` to enter and `1`
  to leave. Detections with the same comparator kinds at the same levels
  share the evaluation statement. In chDB 26.7, analysis took about 20 µs per
  function in the measured statements; the flag expressions therefore
  contain only the comparisons their levels configure.
- **Comparator parameters.** The transition reads each level's condition
  kind (`none` for a level without a condition, `predicate` for an authored
  predicate) and its low and high bound as the parameters
  `_alert_<level>_kind` (`String`), `_alert_<level>_low` and
  `_alert_<level>_high` (`Float64`, `LEVEL_COMPARATORS`).
- **Parameter types.** Every numeric parameter of a transition is a
  `Float64` placeholder: the comparator bounds, the gate thresholds, the
  instance limit and the occurrence end `_alert_occurrence_ms`. The driver
  writes a number of a `Float64` placeholder into the statement text as
  float text (`2.0`, `clickhouseLiteralValue`), which ClickHouse and the
  in-memory planning type as `Float64` whatever the value is, so every
  configuration plans the transition with the same value types. An integer
  placeholder's value is written as integer text and types by its
  magnitude, so the transition declares no integer placeholder
  (`alert_transition_parameter_types.test.ts`).
- **Conditions.** Every transition has the five condition columns
  (`ALERT_CONDITION_COLUMNS`), each a three-level `CASE` over each level's
  condition kind, bounds and predicate text; a level without a condition of
  the column's kind yields NULL, and the emitter skips NULL attributes.
- **Gates and `no_data`.** The transition computes both progress values;
  each gate reads a `*_duration` Boolean slot and its threshold, the
  parameter `_alert_up_threshold` or `_alert_down_threshold` (`Float64`,
  `GATE_THRESHOLDS`): an occurrence count or a duration in milliseconds,
  compared with the progress, which is a double. The Boolean `hold` slot is
  `true` under `no_data: hold` and for a run that holds absent instances.
- **`limit`.** A machine with a limit binds the template with window ranks,
  one without binds the template without them. The limit is the parameter
  `_alert_limit` (`Float64`), which the join casts to `Int64`: the rejected
  count subtracts the occupied count from it, and the cast keeps that
  arithmetic in integers. A machine without a limit selects the rejected
  count as `CAST(0 AS Int64)`, so the join gives machines with and without
  a limit one schema, and the statements after it share their plans.
- **Key.** An alerting detection's evaluation selects the instance key
  (`groupKey` over the machine's group dimensions) as its last column,
  `noemata.internal.alert.key` (`AlertGroupsNode.keyItem`). Threshold and
  burn-rate evaluations select the key in their ClickHouse statement.
  Identity and changes evaluations append it to their in-memory predicate
  flags. The join reads the evaluation directly and matches its key to the
  carried key with `=`. The duplicate count and instance hash read the key.
  Group values remain named columns. A machine with a limit uses those
  values, each in its own type, to break ties in the admission ranking. A
  detection without an alert computes no key. The output projection drops
  the key with the other internal columns.
- **Emits.** An emit source is `SELECT *` with the detection columns,
  unless the table has a column that the source replaces. An emit projects
  an identifier as `column AS column`, once, and every other value under
  `__e<n>`; the child plan maps aliases to attributes.

The carried state stores the key as its first column. A run discards a
state table without the key column, which an earlier layout wrote, and the
workflow starts without state; a table of this layout without a column of
the machine fails with a `DetectionConfigError`. A run without carried
state joins an empty state table (`emptyAlertState`) whose fields have the
nullability of the state projection's columns: `history_values`,
`history_levels`, `last_occurrence_ms` and `held` are not nullable, and the
other columns are. The first occurrence's transition therefore reads the
input schema of later occurrences, and the kept transition plans one
specialized plan for both.

The level set is `levels`, the record property is `severity` — two words
kept deliberately: different value sets (`critical`/`warning`/`info` versus
OTel's `error`/`warn`/`info`/`debug`), different carriers, and a mapping
rather than an identity (a `resolved` from critical emits at `info`).

### Custom `alert.emit`

An authored emit under `alert.emit` **replaces** the defaults rather than
extending them. `{ log: {} }` produces log-only (no state gauge);
`{ metric_gauge: { name: 'x', value: 'v' } }` produces the custom gauge
only (no transition log); `[{ log: {} }, { metric_gauge: … }]` produces
both. Restoring the shipped defaults means writing `alert.emit: true` (or
omitting the field) — the resolver expands that into
`{ multi: { events: [{ log: {} }, defaultGauge] } }`.

The two child kinds route differently — this is the core routing rule of
the alert pipeline:

- **Log children** run over the alert machine's transition rows: one row
  per fire, escalate, de-escalate, or resolve. The transition-record
  compiler folds §5's alert-record convention onto the child, so an
  authored `log: {}` becomes a full `noemata.alert` record. Authored
  fields override the defaults per key: `event_name`, `severity`, `body`,
  `id`, and per-key entries in `attributes` / `resource_attributes`.
  `where` on a log child narrows the transition rows (columns include
  `kind`, `level`, `previous_level`, the group columns, and every
  evaluation column the machine carried through).
- **Metric children** run over the per-evaluation settled output: one row
  per instance per occurrence, with the detection's `group_by` folded as
  the point's series identity attributes. Metric emits are decoupled from
  the transition stream — they can fire while the machine holds a level
  or quiet, filtered by `where` on the metric child. The default gauge
  filters with `where: level IS NOT NULL` so its series is absent while
  the instance is quiet.

The detection-level `attributes` and `resource_attributes` maps layer
under both child kinds, emit-level maps overriding per key (see §5's
layering). A `body` on the alert block overrides the generated
transition-record body for every log child under `alert.emit`.

## 4. The emit block

```ts
/** A per-row value states its meaning: `{ literal: … }` is that value on
 * every record, `{ sql: … }` reads or computes per row, and bare numbers and
 * booleans are literals (nothing to disambiguate). A bare string is invalid —
 * elsewhere in the authored surface a bare string is SQL, and a value
 * position is where that reading is a trap (`"kind": "fired"` — the word, a
 * column, or an expression?). The row-set properties (`where`, `order_by`,
 * `limit`) are where a query is being written and stay SQL text. */
type EmitValue =
  number | boolean | { literal: string | number | boolean } | { sql: QueryValueExpressionText };

/** The body adds `{ handlebars: … }`: rendered per row, its variables
 * reading the input columns by name, in memory. */
type EmitBodyValue = EmitValue | { handlebars: string };

interface EmitRowContext {
  /** Filter over the detection's output rows (SQL). */
  where?: QueryValueExpressionText;
  /** Per-row record time; defaults to the occurrence window end. */
  time?: EmitValue;
  attributes?: Record<string, EmitValue>;
  resource_attributes?: Record<string, EmitValue>;
  /** Sugar for resource_attributes['service.name']. */
  service_name?: EmitValue;
}

/** Row-set controls live on the shared context only: a `multi` child narrows
 * with `where` and overlays `time` and the maps, but never re-orders or
 * re-caps the shared row set. */
interface EmitBase extends EmitRowContext {
  order_by?: QueryOrderByClause;
  /** Row cap, after `where` and `order_by`. */
  limit?: number;
}

interface LogEmit extends EmitRowContext {
  /** Defaults to the hosting variant's convention (§5); a free-standing
   * authored emit defaults to `noemata.extract`, so every record lands in a
   * shipped view. */
  event_name?: string;
  /** Defaults derived from the row's level when the detection classifies.
   * A bare string must be one of the four values (schema enum); a per-row
   * severity is a value expression, spelled `{ sql: … }`. */
  severity?: 'debug' | 'info' | 'warn' | 'error' | { sql: QueryValueExpressionText };
  body?: EmitBodyValue;
  /** Dedup identity — SQL only, inherently per-row; defaults to a hash of
   * the emitted values and time, plus an ordinal among identical rows —
   * replay reproduces the same ids, genuine duplicates stay distinct. */
  id?: { sql: QueryValueExpressionText };
}

interface MetricEmitBase extends EmitBase {
  name: string;
  description?: string;
  unit?: string;
}

/** Delta temporality, monotonic. Reads dedupe with max per (identity, time)
 * then sum — exact because recomputing a deterministic aggregate over
 * grow-only source data is monotone, so the max per bucket is the freshest
 * computation. */
interface MetricSumEmit extends MetricEmitBase {
  value: QueryValueExpressionText;
  /** Point start. Defaults to the occurrence window start; required
   * (schema-enforced) when `time` is authored, so per-row bucket times
   * never produce overlapping delta intervals. */
  start_time?: QueryValueExpressionText;
}
interface MetricGaugeEmit extends MetricEmitBase {
  value: QueryValueExpressionText;
}
/** A histogram with no boundaries and one +Inf bucket: a pre-aggregated
 * count and sum without claiming a distribution. Replaces the earlier
 * `metric_summary` ruling — OTLP Summary is a legacy type that collectors
 * increasingly drop, and the first attempt's switch to histograms held up. */
interface MetricHistogramEmit extends MetricEmitBase {
  count: QueryValueExpressionText;
  sum: QueryValueExpressionText;
  start_time?: QueryValueExpressionText;
}

type EmitKind =
  | { log: LogEmit }
  | { metric_sum: MetricSumEmit }
  | { metric_gauge: MetricGaugeEmit }
  | { metric_histogram: MetricHistogramEmit };

/** One emit, or `multi`: the shared row context (where/order_by/limit/time/
 * attributes/resource) applies first, each child narrowing (`where` ANDs)
 * or overlaying (maps, per key). */
type EmitDefinition = EmitKind | { multi: EmitBase & { events: EmitKind[] } };
```

The row-set properties stay SQL — one vocabulary with the rest of the
detection — while value positions are literals unless SQL is opted into
with `{ sql: … }` (`EmitValue` above). An emit compiles to a single query
over the in-memory input table, and only opted-in values enter it; `multi` is one evaluation with N projections, and the
input table is uploaded at most once per emit. Row controls using
`order_by`/`limit` or supported `where` comparisons run in memory; unsupported predicates
or computed values send the table to the database — one query per emit per
occurrence, off the render path. The first attempt moved values to CEL to
avoid that round trip; the bounded query is the smaller cost, and the shared
vocabulary is worth more. Time values are read type-aware from the Arrow
table — ClickHouse `DateTime` arrives as uint32 epoch seconds and
`DateTime64(3)` as epoch milliseconds; the first attempt read both as
milliseconds and stamped records in 1970. An unparseable authored `time`
fails that record's projection, never the batch.

Metric data points additionally get the `group_by` columns auto-stamped as
attributes by column name (the series identity of a recording detector, without
restating it), then the authored maps overlay. A numeric attribute always
encodes as a double: one wire type per key, never flipping between int and
double by runtime value. Delta points carry StartTime/Time from the bucket
the row describes, so backfilled and repaired points are self-describing and
never overlap.

## 5. Record conventions

Layering, later layers winning per key: runtime (reserved `noemata.*`,
non-overridable) → variant convention (`alert.*` / `change.*` / `extract.*`,
non-overridable within the detector's own records, open to BYO producers) →
detection-level `attributes`/`resource_attributes` → emit-level fields.

### Runtime layer (every record)

| Field                                  | Value                                                                                                       |
| -------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| ScopeName / ScopeVersion               | `noemata.workflows` / server version — the stream filter                                                    |
| ScopeAttributes                        | `noemata.workflow.ref`, `noemata.workflow.step`, `noemata.workflow.hash` — the executable workflow identity |
| `noemata.workflow.run_id`              | record attribute, **logs only**                                                                             |
| `noemata.workflow.occurrence`          | record attribute, ISO occurrence time, **logs only**                                                        |
| `noemata.event.id`                     | record attribute, deterministic dedup identity, **logs only**                                               |
| `noemata.workflow.frame_id` / `.route` | record attributes, only when a frame is at or above the workflows file                                      |
| Resource                               | the emitter by default; `resource_attributes` overlays subject identity                                     |

Revised with PR 11 (this table originally excluded only `run_id` from
metrics): metric data points carry **no** runtime record attributes. A data
point's attributes are its series identity, so an id, run, or occurrence
stamp forks the series — per point, per run, per occurrence — which breaks
any generic consumer's series hashing and bloats every point. Metrics need
no dedup id: a replayed batch lands as identical rows, which the
max-then-sum read absorbs; the workflow identity stays on the scope, and a
point's provenance is its own bucket bounds.

`EventName` is the top-level OTLP field only — no `event.name` attribute
mirror (records travel through our own endpoints, which understand the field).

### `noemata.alert` — recorded by the alert block, always

Timestamp = occurrence window end. Event id =
hash(ref, step, instance, kind, occurrence).

| Attribute                                 | Value                                                                                                                                                                                               |
| ----------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `alert.name`                              | human-facing alert name; defaults to the workflow ref, authorable                                                                                                                                   |
| `alert.kind`                              | `fired` · `escalated` · `de-escalated` · `resolved`                                                                                                                                                 |
| `alert.level`                             | current level; for `resolved`, the level resolved from                                                                                                                                              |
| `alert.previous_level`                    | on `escalated` / `de-escalated` / `resolved`                                                                                                                                                        |
| `alert.label`                             | `Name="value", …` label for the grouped instance                                                                                                                                                    |
| `alert.group.<name>`                      | Value of the named grouping column                                                                                                                                                                  |
| `alert.value`                             | the reading — **always a double or omitted** (misses for disappears, magnitude for changes; appears omits it)                                                                                       |
| `alert.fired_at`                          | ISO instant the instance first fired, on every kind                                                                                                                                                 |
| `alert.values` / `alert.evaluated_levels` | the ring buffer, oldest→latest; evaluated levels are the instantaneous verdicts (`''` = none), distinct from the held `alert.level`                                                                 |
| `alert.evaluated_level`                   | this occurrence's instantaneous verdict                                                                                                                                                             |
| `alert.condition.*` / `alert.condition`   | the entered level's comparator flattened (`alert.condition.above: 5`), or the predicate text; enter-kinds only                                                                                      |
| variant extras                            | `alert.budget_remaining` and `alert.exhausts_at` (burn_rate; the ISO instant the budget runs out at the current burn, absent while nothing burns); `alert.direction`, `alert.change_type` (changes) |

`alert.values` and `alert.evaluated_levels` are positionally paired; the
OTLP array encoding preserves NULL elements (a no-data occurrence) rather
than dropping them, or the pairing silently shifts.

Severity: `fired`/`escalated` from the current level (critical → `error`,
warning → `warn`, info → `info`); `de-escalated` from the new lower level;
`resolved` = `info`. The mapping is one exported function, consumed by the
machine, the emit compiler, and any generated SQL.
Body: a generated sentence per kind, overridable via `alert.body`.

### `noemata.alert.state` — the default state gauge, sparse while firing

An OTel gauge instrument, emitted by the alert block when `alert.emit`
defaults or is `true`. One data point per firing instance per evaluation;
the series is absent when the instance is quiet, so storage is proportional
to firing time rather than to fleet cadence.

| Field           | Value                                                             |
| --------------- | ----------------------------------------------------------------- |
| `name`          | `noemata.alert.state`                                             |
| `value`         | level rank — info=1, warning=2, critical=3                        |
| Data-point time | occurrence window end                                             |
| `alert.level`   | data-point attribute; the held level                              |
| Series identity | the detection's `group_by` columns (folded on every metric child) |

Consumers plot it directly as a step function of severity over time, or
stack by `alert.level` for a fleet-wide firing profile.

### `noemata.change` — appears / disappears, and `changes` at confirmation

Timestamp = when the change happened (first sighting; the occurrence that
concluded absence, with the sighting in `change.last_seen`; the boundary
bucket). Severity `info`. Event id = hash(workflow ref, instance, kind, that
timestamp).

| Attribute                                                 | Value                                                              |
| --------------------------------------------------------- | ------------------------------------------------------------------ |
| `change.name` / `change.instance` / `change.group.<name>` | as above                                                           |
| `change.kind`                                             | `appeared` · `changed` · `disappeared`                             |
| `change.of`                                               | what changed — the value expression's name, or the identity itself |
| `change.from` / `change.to`                               | value_before / value_after for `changed`                           |
| `change.magnitude` / `change.direction` / `change.type`   | the finding columns (changes variant)                              |
| `change.first_seen` / `change.last_seen`                  | appears / disappears                                               |

### Extract records

EventName defaults to `noemata.extract`, overridable; a source row's own
EventName is preserved as `extract.source.event_name`. Selected columns land
as attributes verbatim; classification stamps `extract.level` with severity
derived from it — never `alert.kind`, no lifecycle claim. Timestamp defaults
to the source row's time. `extract.name` is not stamped by Noemata's own
detectors: the view's `ExtractionName` falls back to the scope's `noemata.workflow.ref`,
so stamping it would duplicate the scope on every record — the attribute
stays reserved for BYO producers and a future authorable detector name.

### Run records

`noemata.workflow.run`, one per finished run, emitted by the executor through
the Logs API (server telemetry, not the emit path) once the journal holds the
outcome. Scope `noemata.workflows` with no scope attributes — the SDK keys
loggers by name, so the identity (`noemata.workflow.ref`, `.hash`, `.run_id`,
`.occurrence`, `noemata.event.id`, `noemata.workflow.frame_id`) is on the record.
Attributes `run.outcome` (`completed` · `failed` · `aborted`), `run.trigger`,
`run.duration_ms`, `run.steps`, and for a failure `run.failed_step` and
`run.error`; severity from the outcome. Event id = hash(ref, run id, outcome).
The run executes under a `workflow.run` span; this record and every emitted
detection record carry that span's trace and span ids.

### Views

The `alerts` view reads `noemata.alert` (EventName filter, `IsFiring` honest
by construction because change records live elsewhere); the `changes` view is
its sibling over `noemata.change`, and the `extractions` view reads
`noemata.extract`. All three hoist scope and record attributes; `subject.*`
is the join key across record types. The identity variants record
`noemata.change` with `change.kind` — the first attempt's separate
`noemata.appears`/`noemata.disappears` EventNames and per-name views are not
adopted; three record types, three views.

## 6. Windowed evaluation

**burn_rate** reads the good and total counters of its named SLI through the
normal query compiler. One statement combines every distinct lattice window.
A window level that a rollup answers by name reads the rollup's whole buckets
and raw rows at the edges (`db-engine-resources.md` §4.5); any other level
reads the source table. Counts are validated before alert
state or emissions change. The detector keeps its objective and window; the
measure defines the good and total populations.

The evaluation reads eight readings for every lattice: each distinct window
of the default pairs and the SLO window. A reading's columns are named by
its index, its window is an option of its level, and the budget terms and
the SLO window are literal slot values, so burn-rate detections that differ
in `objective`, `window` and the alert gates share every kept statement
(`burn_rate_statement_shapes.test.ts`). A kept instance node prepares the
evaluation once: each reading binds its window under a placeholder suffix
of its own, and a later occurrence binds the windows of its readings and
re-checks the rollup route of each reading against them. The default level predicates read
the burn columns against the pairs' fixed factors and are equal for every
lattice. The default gauges read module-constant columns and carry the
window as a literal attribute, which enters no statement.

**changes** reads its lookback through the normal rollup routing each
occurrence, which reads raw rows for a level no rollup answers: one fixed-width
timeseries query over `window` whole calendar-aligned buckets ending at the
last bucket boundary at or before the occurrence end, densified per series,
then the `@expr/changes` detector in memory with the occurrence end as its
settling instant. Only complete buckets enter the series; a change is
confirmed once `min_segment_size` buckets follow it, so confirmed latency is
`min_segment_size × interval` plus `delay`, the schedule phase, and up to one
interval of calendar alignment. The node carries a per-series cursor (last recorded
boundary); a confirmed finding records only when its boundary is at least
`min_segment_size` buckets past the cursor, which absorbs a boundary the
segmentation moves once more points follow it (two distinct changes are
never closer than a segment). A recorded change is never re-litigated. The
detection's output is the confirmed changes of the occurrence; a finding the
detector still flags provisional never leaves the node, and the output has no
`provisional` column. Carrying aggregate buckets in step state and
querying only new ones is deferred behind the series-query seam
(`dev-docs/changes-detection.md` §8).

**appears/disappears** seed the seen-set once at first run with a single
lookback query over `remember` and register silently; from then on "is this
new" is a state lookup. Persisted identity state decodes through explicit
external variants — malformed state fails with `DetectionConfigError`,
absent state stays distinct from null timestamps. **extract**'s cursor is
the occurrence window itself.

## 7. Implementation sequence

Every PR targets `main` and merges before the next starts — no stack. Each
PR is green in isolation (`pnpm all` plus its tests), carries its changeset
(docs-only PRs excepted) and docs updates, and passes the quality gates. Aim
under ~1,500 added lines; when a PR grows past that, split it — a stack of
big PRs is what this sequence exists to avoid. The integration suite in
`packages/clickhouse/src/server/workflows/` grows with each variant PR.

Standing rules, each traceable to a first-attempt finding (§8):

- **No ClickHouse-specific SQL in generated queries.** Everything the
  detection compilers generate goes through the `QueryNode` layer
  (`packages/sql/src/shared/query_node.ts`) and renders through the
  dialect's `lowerMacro`. Known needs: origin-anchored grid bucketing
  (ClickHouse lowering `toStartOfInterval(ts, INTERVAL n MILLISECOND,
origin)`) → a bucket macro carrying an explicit interval and origin (the
  existing `time_bucket` reads the render context's resolution, which is not
  the schedule's grid); conditional aggregation (`maxIf`) → an `agg_if`
  macro; attribute-map access (`Attributes['k']`) → a `map_value` macro.
  Each macro lands in the PR that first needs it. Pack-authored view SQL
  stays database-scoped, as all view SQL is today.
- **Schemas are `ts.exact`-checked, never `as Schema<...>`-asserted.** The
  first attempt's severity-enum regression passed `pnpm all` because an
  assertion gave the compiler nothing to check.
- **Every validated option has a consumer in the same PR.** The first
  attempt shipped `no_data` validated and documented but hardcoded to
  `resolve` in three variants, and a severity constant with zero importers
  beside four hand-written SQL copies.
- **Cross-field constraints live in the schema** (`forget` versus `for.up`,
  `start_time` versus `time`, batch size versus queue size), not in a throw
  at first use.
- **`AbortSignal` is required through the delivery path**, per the
  repository's cancellation convention; the emitter's lifetime is the
  scheduler's.
- **A detection whose records have nowhere to go fails before evaluation** —
  no collector configured means a failed run, never state mutation with
  every record discarded.
- **Errors keep the outcome contract**: configuration problems are
  `DetectionConfigError` with the failing step index; a bare `TypeError`
  never escapes a pipeline.

### PR 1 — query-tag operator forms (enabler)

`@expr/range_query`, `@expr/timeseries_query`, and `@expr/unbound_query`
take the operator form `@expr/query` already accepts: the from-less
structured query with the incoming value bound as the driving relation.
SQL-text and `{ sql }` bodies stay standalone-only and report
`QueryOperatorTextError` in the operator position; `@expr/paired_query`
keeps no operator form. The PR adds the `OPERATOR_EXPR_IDS` entries,
`normalizeQueryOperatorInput`, per-tag operator schemas and compilers, tests,
and the `queries.md` docs section. Independent of PRs 2–3;
these three can land in any order. The emit compiler (PR 5) consumes this
for row controls.

### PR 2 — workflow compiler warm-up (enabler)

Port `preload_workflow_modules.ts` and its test: a run warms every reachable
expression compiler before rendering, because a lazily-loaded compiler
throws `BlockSuspendSignal` and the retry re-executes shared chains — which
re-performs effects. Main's existing `@expr/emit` is exposed to this today;
the fix stands on its own.

### PR 3 — delete the legacy surface

Remove `packages/frames/src/shared/workflows/alert/` wholesale
(`alert_schema.ts`, `alert_evaluation.ts`, `alert_transitions.ts`,
`burn_rate.ts`, `alert_errors.ts`, `alert_nested_compiler.ts`, tests), the
`@expr/alert_step` compiler in `runtime/`, the `execute: { alert }` key in
`workflow_definition.ts`, every pack detector authored against the surface, the
legacy `alerts` view, and the alerts docs page. Also remove
`@expr/tap` (`effects/tap_schema.ts`, `tap_compiler.ts`, its registration,
docs, and tests): detections compile their own chain, so nothing needs
effect branches in authored steps; a successor returns as its own PR when
something does. What stays: `@expr/emit` (rewritten in PR 5),
`@expr/merge_map` (a general table operator), the journal and step-state
machinery, the scheduler, and `@expr/changes`/`@expr/baseline`.

- **No data migration.** Records already in ClickHouse from the legacy
  emitter keep their shape; the new views (PR 4) key on the top-level
  `EventName` field and hoist the new attribute names, so legacy rows fall
  out structurally. Nobody depends on them.
- Accepted cost: between this PR and PR 8 the workspace ships no alert
  detectors; the default-on set returns variant by variant.

### PR 4 — record conventions and the stream views

New module `packages/frames/src/shared/workflows/records/`: the event-name
constants, typed per-record-type attribute builders, the reserved-name
patterns, the level→severity mapping (including the per-kind rules from §5),
deterministic event-id derivation, the body template functions, the scope
constants, and the `alert.value` numeric-or-omitted contract. The `alerts`
view rewritten and the `changes` and `extractions` views added in the
OpenTelemetry pack, plus the convention pages in `@noemata/docs`.

- **One source of truth for names and severities.** The machine (PR 7) and
  the emit compiler (PR 5) import the builders; no record name, attribute
  key, or severity value appears as a string literal at a call site.
- **The module is browser-reachable.** Schemas import it, so no
  `node:crypto`: id hashing uses the repo's existing content-hash idiom.
- **Views key on `EventName`, not ScopeName.** The conventions are open to
  BYO producers (a CI deploy marker emitting `noemata.change` through the
  collector has its own scope), so `EventName` selects the stream and
  `ScopeName = 'noemata.workflows'` distinguishes this framework's records
  within it — provenance, not membership. `IsFiring` stays an
  `argMax(kind, Timestamp)` projection per (`AlertName`, `Instance`), honest because
  change records live in the sibling view.
- **Event ids are hashes of documented tuples** (per record type, §5), so
  at-least-once emission dedups without coordination.
- Verification: view queries against hand-inserted rows on live ClickHouse —
  no producer exists yet, and that is the point.

### PR 5 — `@expr/emit` v2, logs

The §4 schema minus the metric kinds (those land in PR 11 with their
encoder), and its compilation: input table in, log records out.

- **Transport is the path main already has**: the in-process OTLP/JSON POST
  to the server's collector endpoint, extended with a required
  `AbortSignal` tied to the scheduler lifetime, drain-on-shutdown, and
  emission before the step checkpoint (at-least-once; deterministic ids
  absorb replays). No worker thread, no gRPC, no protobuf — that transport
  layer is deferred until volume demands it (§9), and with it the whole
  class of cross-run batching findings.
- One evaluation per emit: `multi` shares the base's
  `where`/`order_by`/`limit`/`time` and maps, each child narrowing or
  overlaying, one upload of the input table, N projections.
- Time values read type-aware from Arrow (§4); default ids carry the
  identical-row ordinal; a malformed row projection fails alone, sibling
  projections continue; an emit with no surviving rows never reaches the
  transport. Column names that collide with SQL literals (`null`, `true`,
  `inf`) go through the existing `aliasedSelectItem` quoting.
- The OTLP log encoding preserves NULL array elements (§5) and encodes
  numeric attributes as doubles only.
- Verification: table-in/records-out unit tests covering layering,
  defaults, dedup ids under reordering and replay, severity (enum and
  per-row), and the row-control pipeline; plus the ported emitter tests
  that apply to the in-process path.

### PR 6 — `execute: { detect }` and `extract`

The seam and the first variant in one PR — the variant proves the seam, and
`extract` is the smallest one (stateless, no machine): the union grows one
arm per variant PR from here on.

- `DetectionBase`, the fold rewrite (`execute.detect` → one internal
  checkpointed step), `noemata.workflow.hash` (content hash of the authored
  execution, literal template parameters, and evaluation schedule), the collector-required check before
  evaluation, `DetectionConfigError`, and frame stamps plumbed as a dormant
  optional context read. Standalone only — no operator/step-position form
  of `detect` (§9).
- **One checkpointed composite step.** Evaluation, machine (from PR 7), and
  emits share a single journaled checkpoint with the dual-envelope crash
  contract: emit, then persist; a journal hit never re-emits; a crash
  replay re-emits identical event ids. Independent emit projections
  evaluate concurrently. Inside the step, `detect` compiles to a pipeline —
  the evaluation queries, then `@expr/alert`, then the emits — with
  `@expr/emit` the only effect-tier node (§1).
- `extract` per §2: `select` columns map to attributes by name, a source
  `Body` passes through as default body, the source `EventName` moves to
  `extract.source.event_name`, classification is per-row levels stamping
  `extract.level`, `order_by` defaults to source time descending under
  `limit`, and the schema requires `emit`.
- Ships the first log-forwarding detectors (Kubernetes warning events) and the
  first end-to-end integration test: definition → scheduler occurrence →
  records in ClickHouse → `extractions` view row.

### PR 7 — the alert machine

`AlertStateDefinition` and the TypeScript machine per §3,
variant-independent, wired into the PR 6 step for variants that carry an
`alert` block. The machine is the compiler of the internal `@expr/alert`
node in the compiled pipeline — registered in the workflow registries but
not through `registerEffectCompilers`, since it performs no I/O (§1).

- The module surface: join prior state with the evaluation per instance
  key, advance each row (evaluated level → no-data policy → persistence
  gates → transition kind), split into output/carried-state/transitions.
  Unit-tested against synthetic tables; no database anywhere in the tests.
- Behaviors with their §8 regression tests: `de-escalated` with the
  cross-level hysteresis hold (a de-escalating instance holds its lower
  level, never resolves through it); the ring buffer appending on quiet
  occurrences; `no_data: hold` freezing duration-based `for` gates;
  `limit` bounding machine state without trimming authored emit rows;
  code-unit tie-breaks.
- Transition records go through PR 5's emit path against PR 4's builders —
  an internally-generated log emit, not a parallel path.
- The carried state rides the existing `step_value_codec`; the ring buffer
  is list columns if the codec round-trips them, else JSON strings behind
  the codec.

### PR 8 — `threshold`

The first stateful variant, proving the full detect → alert → emit chain.

- Comparator lowering to enter/leave 0/1 columns (`{ above: 5 }` →
  `value > 5`; `leave` defaults to the negation; hysteresis is two
  comparators), `require` ANDed into every level's enter, `order_by`/`limit`
  as query nodes on the composed evaluation.
- The per-level comparators travel to the machine as metadata so
  `alert.condition.*` lands on enter-kind records.
- Tests must cover the trims-to-absent interaction (an instance dropped by
  the query `limit` resolves or holds per `no_data`) — the one
  easy-to-misread behavior in the surface.
- Re-authors the threshold pack detectors (service error rate, filesystem,
  Claude Code tool failure rate); end-to-end integration test through the
  `alerts` view.

### PR 9 — `appears` + `disappears`

One PR, one mechanism: a shared seen-set module with two variant surfaces
(fire-on-new and fire-on-missing projections of the same carried state:
identity, `first_seen`, `last_seen`, consecutive present/absent counts).

- Seeding is first-run behavior (§6) — state absence is the signal, the
  same pattern burn_rate uses for backfill.
- `remember`/`forget` accept occurrences or durations, judged against
  occurrence timestamps like `for`; both default to 7d so carried state is
  always bounded. The schema enforces `forget` outlasting `for.up` (§2) —
  the first attempt shipped a disappears that could never fire.
- Appears' `for` is the consecutive-sightings debounce; disappears exposes
  `misses`/`last_seen_at` to level predicates and resolves on reappearance.
  `no_data` reaches the machine (a consumer in the same PR, per the
  standing detector).
- Change records are timestamped at the change (§5), not the occurrence.
- Re-authors the heartbeat pack detector (host stopped reporting) as
  `disappears`.
- The seen set advances as a query (`seen_query.ts`): the sightings
  full-join the carried identities on the group dimensions with
  `is_not_distinct_from`, the counters advance per row, the horizon is the
  `where`, and the variant's rows are a projection of the result. Uploaded
  tables declare their columns `Nullable` so the unmatched join side reads
  NULL on ClickHouse. The advance reads the identity columns, `first_seen`,
  `last_seen` and `recorded` through the full join, so they are nullable,
  and casts the counters from `coalesce` over the carried set, so they are
  not. The seed's rows take that nullability on the main thread
  (`seenSeedRows`), so the statements that read the seen set read one
  schema at the first occurrence and at later ones. Staging the seen set
  (`TableStateStaging`) selects its columns with `Table.select`, which
  declares every field nullable, so every carried seen set has one schema.
- Each variant has one advance statement. The debounce and the horizon are
  the parameters `_seen_debounce` and `_seen_horizon` (`Float64`,
  `SEEN_GATE_PARAMETERS`), an occurrence count or a duration in
  milliseconds that each advance run passes, the gate kinds are the Boolean
  slots `debounce_duration` and `horizon_duration`, and `no_data: hold` is
  the Boolean slot `hold`; each gate reads `CASE WHEN <duration> THEN
<elapsed> ELSE <occurrences> END >= <threshold>`. The seed and the advance
  read the occurrence end from `_seen_occurrence_ms` (`Float64`). The
  progress, the counters and `last_present_occurrence_ms` are doubles, so
  no statement of the seen set declares an integer placeholder, and every
  threshold and occurrence gives its parameter one type
  (`seen_parameter_types.test.ts`). The output rows and the predicate flags
  are bound once per instance node with its builders. Identity detections
  that differ in `remember`, `forget`, `for`, `no_data` and
  `initialization` share every kept statement
  (`identity_statement_shapes.test.ts`); a changes detection
  that differs in `window`, `interval` and the detector's knobs shares every
  kept statement but the predicate flags of its authored levels
  (`changes_statement_shapes.test.ts`).

The machine itself advances as queries (`alert_query.ts`,
`alert_transition_query.ts`): the evaluation full-joins the carried state
on the instance key, the hysteresis verdict
is a CASE over the flag columns and the prior level, admission under `limit`
is a `row_number()` window against the free slots, and three chained
queries advance each instance: the first names its step (`hold`, `idle`,
`fire`, `accrue_up`, `firing`, `resolve`, `accrue_down`), accrues the gate
progress and pushes the reading onto the ring buffer
(`arraySlice(arrayConcat(history, [reading]), -10)`); the second derives
the kind, the state columns and whether the row is retained from the step;
the third derives the record columns from the kind, the event id as
`sha256_hex` over `(workflow, step, instance, kind, occurrence)`. The state,
the output and the transition emit are projections of its rows. The carried
table is flat: the instance key, the group values, `gate_occurrences` /
`gate_elapsed_ms` and two history lists. The one cell TypeScript reads is the per-instance row count, to fail
a `group_by` that does not identify each instance once.

### PR 10 — `changes`

Built per `dev-docs/changes-detection.md`, which records the deviations from
the plan below: the alert block is one-shot (the `appears` shape) rather
than the provisional lifecycle, the whole window is re-aggregated each
occurrence with the carried-bucket cache deferred, buckets are
calendar-aligned, `window` is required, and `fill` states the gap policy.
The framework pieces it needed landed first as their own PRs: an exact
`{ interval }` resolution, `now` on `changes()`, and the `changed` fields on
`ChangeEvent`; the finding's direction and kind reach the transition record
as attribute reads of the evaluation columns the machine carries through.

- **The evaluation is composition**: a fixed-width `@expr/timeseries_query`
  feeding `@expr/densify` and the `changes()` detector with the knobs
  passed through; the finding columns carry the `change_` prefix
  (`change_type` for the detector's `kind`) so none collides with a
  dimension or the machine's `level`/`kind` columns, and `provisional` is
  not output (the node outputs settled findings only).
- **No machine extension.** Instance identity is the series plus the
  boundary; the per-series cursor with a `min_segment_size` tolerance
  replaces the tolerance matcher, and the machine runs one-shot with its
  state discarded.
- **The cursor filters the node's output.** PELT sees the full window;
  findings within the tolerance of the cursor are dropped before anything
  records.
- Ships the reference detectors (service-version latency step, throughput
  spike).

### PR 11 — OTLP metrics in the emitter, and the metric emit kinds

`ExportMetricsServiceRequest` encoding beside the logs encoder — delta sums,
gauges, histograms — on the same in-process OTLP/JSON transport, plus the
§4 metric kinds in the `@expr/emit` schema and compiler.

- Batch shape: records group by distinct resource-attribute set into one
  `ResourceMetrics` each, one `ScopeMetrics` per batch (the scope is stable
  per workflow by construction); points with the same name/description/unit
  merge under one metric.
- Group-column auto-stamping, the double-only attribute rule, and per-row
  `start_time`/`time` bucket bounds (§4) live here.
- Verification: wire-JSON assertions per metric kind; one end-to-end test
  through a live collector into ClickHouse.

### PR 12 — `burn_rate`

The authored surface is described in `packages/docs/content/docs/reference/frame-schema.md`,
and the evaluation rules in
`packages/frames/src/shared/workflows/detection/burn_rate/README.md`. Window queries read rollups or the source
table through the normal compiler.

- **The evaluation is one statement**: each distinct lattice window and the
  SLO window is a tagged sub-query under a `window` timerange transform
  (the one framework change), full-joined null-safely on the group
  dimensions one level at a time, the statement declaring the `join_use_nulls`
  setting so a source table's unmatched side reads NULL. The burns level
  spells each burn from two exact integers of the objective, the synthesized
  level adds `value` and `budget_remaining`, and the outer query projects
  the row with the machine's flag columns.
- **The levels are predicates**, projected as the flag columns by the
  evaluation statement itself through the identity variants' flag items;
  the default lattice is a generated definition, so it takes the same path
  as an authored one.
- **Rejected at plan time**: a query-expression `from` (it evaluates once
  under the occurrence window, so the trailing windows could not read past
  it), an objective outside (0, 100) (also in the schema), and a window
  under one day.
- Transition records carry `alert.budget_remaining` as an attribute read of
  the evaluation row.
- Ships the disabled `service_error_budget` detector on the OpenTelemetry pack
  (entry-span errors, 99.9% over 7 days).

### PR 13 — sweep

Docs and terminology only: the phase vocabulary across `@noemata/docs`, the
`noemata-overview` skill, and the integration READMEs; a dead-code pass
(`pnpm knip`) over what the sequence obsoleted; confirm every pack detector
validates on the new surface.

## 8. Regression ledger

**Regression ledger.** Each row is a review finding that the named PR must
close with a test:

| Behavior under test                                                                  | PR  |
| ------------------------------------------------------------------------------------ | --- |
| Severity mapping has one source, imported by machine, emit, and generated SQL        | 4   |
| Records module stays free of `node:crypto` (browser-reachable schema path)           | 4   |
| `DateTime` (uint32 seconds) and `DateTime64` read correctly as record times          | 5   |
| An unparseable `time` fails one projection, not the batch                            | 5   |
| Default event ids distinguish identical rows and survive reordering/replay           | 5   |
| Columns named `null`/`true`/`inf` are quoted, not parsed as literals                 | 5   |
| `multi` uploads the input table once                                                 | 5   |
| `severity` is schema-enum-checked; the emit schema is `ts.exact`                     | 5   |
| OTLP arrays keep NULL elements; numeric attributes are always doubles                | 5   |
| No collector → the run fails before evaluation or state mutation                     | 6   |
| Config faults surface as `DetectionConfigError` with a step index, never bare errors | 6   |
| Independent emit projections evaluate concurrently                                   | 6   |
| `de-escalated` fires with the cross-level hysteresis hold (not `resolved`)           | 7   |
| The ring buffer appends on quiet occurrences of a tracked instance                   | 7   |
| `no_data: hold` freezes duration-based `for` gates                                   | 7   |
| `alert.limit` bounds machine state only; authored emits keep the rows                | 7   |
| Admission ordering is locale-independent                                             | 7   |
| A query-`limit` trim reads as absence and follows `no_data`                          | 8   |
| `forget` must outlast `for.up` (schema); omitted `forget` still bounds state         | 9   |
| `no_data` reaches the identity machines (consumed, not just validated)               | 9   |
| A boundary re-detected within the cursor tolerance never records twice               | 10  |
| Delta points carry the row's own bucket bounds; no overlapping intervals             | 11  |
| Trailing windows end at the scheduled occurrence boundary                            | 12  |
| Group identities round-trip typed (DateTime and Int64 group-bys survive persistence) | 12  |
| Queries retain their requested time bounds                                           | 12  |
| A levels-only edit keeps query results unchanged                                     | 12  |

**Findings the review explicitly refuted — do not re-raise**: the SQL ring
buffer's `arraySlice`/`assumeNotNull` handling; NULL/type preservation in
`toJSONString(tuple(...))`; Arrow IPC buffer transfer (flechette returns an
exclusive buffer); burn-rate division by zero; level precedence ordering;
`provisional === false` comparisons; multi-emit child concurrency.

## 9. Deferred

Deliberately after this sequence: the heavy OTLP transport (worker thread,
gRPC, protobuf, cross-run batching — the first attempt's
`packages/telemetry/src/server/otlp/` layer and worker protocol; revisit
when measured record volume outgrows the in-process path); frame-hosted
dry-run detection (frame-hosted runs default to full evaluation with no
records and no state writes; recording is an explicit opt-in — the frame
stamps in §5 keep the stream honest when armed); the `connect` block (PR C
in `dev-docs/connectors-and-secrets.md`; its PRs A–B run in parallel with
this sequence); an operator/step-position form of `detect` (nested detects,
detect-over-steps); a successor to `@expr/tap` if authored steps need
effect branches; reshaping `@expr/set_step_state` into a pure table
operator — receives a table, stages it whole under a `key` prop, passes it
through, with any shaping done by earlier pipeline stages — plus the
symmetric `@expr/get_step_state` read (the current form takes programmatic
selectors, which the alert node's composite result needs until its state
and output travel as separate pipeline branches); the
deviation/budget/forecast variants; and the catalog tier (the #891
use-case catalog).

**Receipt-gated emits (`await_delivery`).** The first attempt's emit kinds accepted
`await_delivery: true`, delaying the step checkpoint until the collector
request completed; the rewrite dropped it because `TriggerCapabilities.emit`
is a void sink. Reintroducing it changes the capability contract: `emit`
returns a delivery receipt, and a step that authored `await_delivery` gates
its checkpoint on the receipt — so a dead collector fails (and retries) the
run instead of silently costing history, while the default stays
fire-and-forget. The receipt is also the natural handle once OTLP conversion
moves to its own worker (`workflows-backlog.md` §4).

**Loss-free extraction.** `extract` reads its tiling occurrence window, so a
row arriving later than `schedule.delay`, or past `limit`, is never copied —
fine for a feed, wrong for a ledger. Design options, in preference order:

1. **Ingest-time high-water mark.** Cursor on an insertion timestamp (a
   `MATERIALIZED now64()` column, or the collector's received time), stored
   in the workflow's carried state; the read is `ingest_ts > cursor` plus a
   loose event-time bound (`_ts > cursor − max_lateness`) so primary-key
   pruning survives on the time-bucket-first OTel tables. Deterministic
   event ids provide the dedup that makes at-least-once effectively
   exact. Costs the pure occurrence-window replayability runs have today.
2. **Materialized-view push.** An MV forwards matched rows into a TTL'd
   staging table at insert time; the workflow drains the staging table.
   Extraction cost moves to the ingest path.
3. **Ruled out:** the Kafka engine (needs Kafka) and `LIVE VIEW`/`WATCH`
   (experimental) — poll-based scheduling has nothing to attach them to.
