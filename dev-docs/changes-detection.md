# The `changes` detection

Status: implemented in September 2026 (the variant PR, on top of #1084,
#1085, #1086). This document records the design; some names have since
changed. This is PR 10 of the sequence in `dev-docs/detections.md` §7. Section
10 lists where the implementation departed from the design. The goal is the
smallest variant that satisfies the settled rulings in `detections.md` §2,
§5 and §6; where this design deviates from those rulings, §8 lists the
deviation and the reason. §7 lists the framework changes the variant needs,
each usable outside the variant.

The variant composes what exists: a bucketed timeseries query, the shipped
`@expr/changes` detector, the alert machine, and the `noemata.change`
record builder the identity variants already use. The only new state is a
per-series cursor.

## 1. Use case

A detector watches an aggregate per group over a lookback window, bucketed at a
fixed interval, and reports the buckets where the series changes regime: a
step in p95 latency after a deploy, a spike in request throughput, a trend
change in queue depth.

```json
{
  "service_version_latency_step": {
    "title": "Service version p95 latency stepped",
    "enabled": true,
    "schedule": {
      "every": "5m",
      "delay": "30s"
    },
    "execute": {
      "changes": {
        "from": "traces",
        "where": "IsEntrySpan AND ServiceName != '' AND ServiceVersion != ''",
        "group_by": ["ServiceName", "ServiceVersion"],
        "value": "quantile(0.95)(DurationMs)",
        "window": "24h",
        "kinds": ["step"],
        "min_magnitude": 1,
        "alert": {
          "levels": {
            "critical": "change_direction = 'up' AND change_magnitude >= 3",
            "warning": "change_direction = 'up'"
          }
        },
        "attributes": {
          "subject.type": {
            "literal": "service"
          },
          "subject.service.name": {
            "sql": "ServiceName"
          },
          "subject.service.version": {
            "sql": "ServiceVersion"
          }
        },
        "emit": {
          "log": {}
        }
      }
    }
  }
}
```

Every occurrence, the detector aggregates the last 24 hours of entry spans into
5-minute buckets per (service, version), runs the change detector over each
series, and records each confirmed step once as a `noemata.change` event.
With the `alert` block, a confirmed upward step also fires a `noemata.alert`
record at the level its predicates select.

## 2. Authored surface

```ts
interface DetectionChanges extends DetectionBase {
  /** One series per combination; absent = one series. */
  group_by?: QueryGroupByClause;
  /** The series: `value` aggregated per `interval` bucket. */
  value: QueryValueExpressionText;
  /**
   * Bucket width. Defaults to the schedule's `every` when that is a
   * duration; a calendar cadence requires an explicit interval.
   */
  interval?: WorkflowDuration;
  /** Lookback, quantized to whole buckets. Required. */
  window: WorkflowDuration;
  /**
   * The value of a bucket no source row falls in: `null` (default) leaves
   * the bucket out of the series, `0` counts it as a zero reading. Use `0`
   * for counts and sums, `null` for quantiles and averages.
   */
  fill?: 0 | null;
  kinds?: ChangeKind[];
  min_magnitude?: number;
  min_segment_size?: number;
  seasonality?: ChangesSeasonality;
  /** Per-finding classification; see §4. */
  alert?: DetectionClassification;
  emit?: ExprEmitProps;
}
```

The detector knobs (`kinds`, `min_magnitude`, `min_segment_size`,
`seasonality`) are `changesDetectorOptionFields` from
`changes_schema.ts`, the same fields `@expr/changes` and `@block/plot`'s
`changes` annotations accept, so the three surfaces cannot drift.

`window` is required. It is the knob with the largest effect on what the
detector reports (the segmentation is over the whole window, and a step is
only a step relative to the history in view), and no default is right
across a 1-minute and a 1-hour interval. The schema requires
`window / interval ≤ 10,000` points (the detector's `MAX_SERIES_POINTS`).

Group dimension names must not collide with the finding columns (§3.3); the
compile step reports a collision as `DetectionConfigError`.

### Reference detectors

Two detectors ship with the OpenTelemetry pack, both disabled by default like
the existing detectors: the p95 latency step per service version above, and a
throughput spike per service (`value: "countIf(IsEntrySpan)"`, `fill: 0`,
`kinds: ["spike"]`).

## 3. Evaluation

One occurrence evaluates in four stages inside the `@expr/changes_detect`
node (an internal node like `@expr/seen`, registered only by
`createWorkflowRegistries`). Stages 1 and 2 are expressions the node
compiles under its own timerange overlay; stages 3 and 4 run in memory.

### 3.1 The bucket series

A structured `@expr/timeseries_query` over the detection's `from` and
`where`, selecting the group dimensions under their output names and
`value`, grouped by the dimensions, with `resolution: { interval }` (§7 F1)
so every bucket is exactly `interval` wide. The query runs under a window
whose end is the occurrence end floored to a bucket boundary and whose
start is `end - window`, so every bucket in the result is complete. The
result then passes through `@expr/densify { along: _time_bucket, by:
<dimensions>, fill }`, so a bucket with no rows is a `0` or `null` reading
instead of a missing point; the detector skips `null` cells.

**Buckets are calendar-aligned.** `toStartOfInterval` in
the schedule's timezone puts bucket boundaries on multiples of the interval
from midnight, the same boundaries a dashboard's timeseries query produces.
A chart with `changes: true` over the same view and interval therefore
shows the same detections the detector records. The cost is latency: the newest
complete bucket can trail the occurrence end by up to one interval, so a
change is confirmed at most `(min_segment_size + 1) × interval + delay`
plus the schedule phase after it happens. `burn_rate` instead anchors buckets at the delay-shifted
occurrence grid, because its stored components must be reproducible per
occurrence; `changes` stores no buckets, so calendar alignment costs
nothing and buys agreement with the UI.

**The whole window is re-aggregated every occurrence.** This is the query
a dashboard runs on every load over the same window, bounded by `window`
and pruned on the view's timestamp. `detections.md` §6 calls for carrying
completed buckets in step state and querying only new ones; §8 lists that
as a deferred optimization. The seam is this stage: a carried-bucket cache
replaces the timeseries query and nothing downstream changes.

### 3.2 Detection

The `changes()` function from `changes.ts` runs directly over the densified
table with `value`, `along: _time_bucket`, `by: <dimensions>`, and the
authored knobs. Its `now` is the occurrence end, not the wall clock (§7
F2), so a replayed or caught-up occurrence reports the same `provisional`
flags the live occurrence did.

### 3.3 Findings

The detector's output is the source table annotated; the node keeps the
rows with a non-null `kind` and projects them to the findings table:

| Column                                                                                                                | Meaning                                                            |
| --------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| the group dimensions                                                                                                  | the series identity, typed as the query returned them              |
| `change_boundary`                                                                                                     | the bucket the change lands on, as an ISO instant                  |
| `change_type`, `change_direction`, `change_magnitude`, `change_severity`, `change_value_before`, `change_value_after` | the detector's annotation columns under the `change_` prefix (§10) |

Findings at or left of the series' cursor (§5) are dropped here. The
detector still sees the full window, because PELT needs the left context;
the cursor filters the node's output only.

### 3.4 Confirmation and records

A finding is confirmed when `provisional` is false, that is, at least
`min_segment_size` buckets follow the boundary. For every confirmed finding
whose boundary is right of the series' cursor the node:

1. records one `noemata.change` event: `change.kind = changed`,
   `change.of` = the authored `value` text, `change.from` / `change.to` =
   `value_before` / `value_after`, `change.magnitude`, `change.direction`,
   `change.type` = the finding's `kind`; timestamp = the boundary; event id
   = hash(workflow, instance, `changed`, boundary), so a replayed occurrence
   re-emits the same id;
2. advances the series' cursor to that boundary.

Provisional findings never record; they appear in the node's output (and
so in an authored `emit`) until they confirm or evaporate. A provisional
finding that the next occurrence no longer reports has left no trace.

## 4. The alert block

`alert` on `changes` is a per-finding classification with one-shot alert
records, the shape `appears` uses today: levels are SQL predicates over the
finding columns and the group dimensions, evaluated over the confirmed
findings the node is about to record, and each confirmed finding that
matches a level fires exactly once. `for` and `no_data` do not exist on this
surface (a confirmed change is a point in time; nothing accrues and nothing
resolves), so the schema is the classification shape, `DetectionClassification`
(§7 F5), plus the machine's `limit`, `order_by`, and `body`. Pipeline:

```
@expr/changes_detect → predicate flags → @expr/alert (one-shot staging) → emit
```

The machine runs with `alertOutputStaging()` as `appears` does: the output
flows on with `level` and `kind` appended, no machine state is carried, and
a fired record's `alert.value` is `magnitude`, with `alert.direction` and
`alert.change_type` as variant extras (§7 F3). The instance identity is the
group dimensions plus `boundary`, so two changes in one series are two
instances.

This is deliberately narrower than `detections.md` §7 PR 10, which
describes a stateful lifecycle: a provisional finding fires at a lower
level, confirmation escalates, evaporation resolves, and a boundary aging
out of the window resolves. That lifecycle needs three additions: an
identity matcher in the machine (a finding whose boundary is within
`min_segment_size` buckets of a tracked instance's boundary is that
instance), a `no_data` interpretation that holds only while the boundary is
still inside the window, and the machine state carried per boundary. The
one-shot form needs none of them and produces the same `noemata.change`
stream; the lifecycle form is an additive follow-up (the matcher is a data
prop on `AlertNodeProps`, §7 F6) once the flagship "provisional warning"
detector is wanted. One consequence of one-shot records to state in the docs:
the `alerts` view's `IsFiring` projection shows a change alert as firing
until a newer record for the same instance arrives, which for a change is
never, exactly as it does for `appears` today.

Without an `alert` block the detection is a recording detector: confirmed
changes record `noemata.change`, an authored `emit` sees every unrecorded
finding, and nothing else is written.

## 5. State

One entry, `noemata.changes`, an Arrow table with the group dimensions
under their typed columns and `cursor` (epoch milliseconds of the last
recorded boundary). The node reads it from `run.state` and stages it
through `@expr/set_step_state` like the seen set. A series with no cursor
has a cursor of negative infinity. A cursor row whose series produces no
finding for `window` is dropped, so the table is bounded by the number of
live series. A detector edit that changes `value`, `from`, `where`, or the
grouping keeps the cursors; they only drop findings older than a boundary
already recorded, so a stale cursor costs at most one missed change per
series inside the current window. Bumping the workflow's `version` resets
them, as for every `noemata.*` key.

## 6. Code budget

Estimated lines, source and tests, against the shipped `appears`/
`disappears` PR as the nearest comparable variant.

| Piece                                                      | Source | Tests |
| ---------------------------------------------------------- | -----: | ----: |
| Schema arm + plan                                          |    120 |    60 |
| `changes_evaluation.ts` (series query, densify, findings)  |    120 |   120 |
| `changes_cursor.ts` (state table, advance)                 |     80 |    80 |
| `changes_compiler.ts` (the node)                           |    160 |   200 |
| `prepareChangeEmit` extension for `changed`                |     30 |    40 |
| Framework changes F1–F5 (§7)                               |    120 |   100 |
| End-to-end scenario (`workflow_stack.integration.test.ts`) |      0 |   120 |
| Pack detectors, README, docs, changeset                    |     80 |     0 |
| **Total**                                                  |   ~710 |  ~720 |

The lifecycle form (§4, deferred) adds roughly 250 source lines: the
matcher, boundary snapping, and the window-bounded hold.

## 7. Framework changes

Each of these is a change outside `workflows/detection/`, listed so it can
be judged on its own. F1 to F5 are required for the variant; F6 only for
the deferred lifecycle form.

- **F1. Exact bucket width on `Resolution`.** `Resolution` is a bucket
  count (`low` / `high`) with optional clamps; a clamp bounds the width and
  the derivation steps along a ladder inside it (`timerange_utils.ts`
  `getBucketSize`), so no authored form requests an exact width. The
  variant needs buckets of exactly `interval`, and
  so does any dashboard that wants fixed 5-minute buckets regardless of
  the window. Add a third variant, `{ interval: TimeInterval }`, honoured
  verbatim by the derivation and carried into `TimeContext.buckets` like
  any other width, so `@expr/densify` and `@expr/changes` see the grid.
  Files: `packages/std/src/shared/resolution.ts`,
  `timerange_utils.ts`, the `Resolution` schema, `frame-schema.md`. The
  alternative is the `time_bucket` macro's own `interval` from #1016
  (parked); that path bypasses `TimeContext.buckets`, which densify needs.
- **F2. `changes()` takes `now`.** `changes.ts` decides whether a
  provisional flag is settled against `Date.now()`. Add `now?: number` to
  `ChangesOptions`; the `@expr/changes` operator leaves it unset, the
  detection passes the occurrence end. Without it a caught-up occurrence
  confirms changes the live occurrence would have called provisional, and
  the record stream depends on when the scheduler ran.
- **F3. `extras` on `AlertNodeProps`.** Variant columns snapshotted onto
  transition records as attributes (`alert.direction`,
  `alert.change_type`). #1016 has this as a small addition to
  `alert_compiler.ts`, `alert_advance.ts`, and `alert_emit.ts`; it moves
  here.
- **F4. `ChangeEvent` grows the `changed` fields.** `prepareChangeEmit`
  builds `appeared` / `disappeared` records; the `ChangeEvent` type and
  the emitted attribute set gain `of`, `from`, `to`, `magnitude`,
  `direction`, `type`, all optional and null for the identity kinds.
  `changeRecordBody` and `changeRecordAttributes` already accept them.
- **F5. `DetectionClassification`.** `ExtractClassification` (`{ levels }`
  of per-row predicates) is the classification shape `changes` needs too;
  rename it and let both variants import it. `changes` adds `limit`,
  `order_by`, and `body` from the machine's surface, so its `alert` type is
  `DetectionClassification & Pick<AlertStateDefinition, 'limit' | 'order_by' | 'body'>`.
- **F6 (deferred, lifecycle form only). Identity tolerance in the alert
  machine.** `AlertNodeProps.identity?: { column: string; toleranceMs:
number }`: before keying, a current row whose `column` value is within
  the tolerance of a carried instance's value in the same series takes
  that instance's value. Expressed as data so it stays testable in
  `alert_advance.test.ts` against synthetic tables.

Two checks, not changes, to make during implementation:

- The workflow runtime must seed the query context's timezone from
  `schedule.timezone`, or calendar-aligned buckets follow the server's
  zone. If the runtime seeds only `TimerangeContext` today, the detection
  overlays the timezone too; note where it comes from in the node's JSDoc.
- The densified table must carry `TimeContext.buckets` through
  `@expr/densify`; F1 provides it via the query context's `interval`, and
  the e2e scenario asserts a bucket with no source rows is present in the
  series.

## 8. Deviations from `detections.md`

To fold into `detections.md` §6 and §7 when this design is accepted.

1. **No carried buckets in v1.** §6 says the evaluator carries completed
   aggregate buckets and queries raw rows only for new ones, and the §8
   ledger has "only newly completed buckets are re-aggregated" against PR 10. This design re-aggregates the window each occurrence (§3.1) and
   defers the cache. The reason is code volume against measured need: the
   cache was the largest piece of the first attempt's variant (bucket
   runtime, merge, trim, metadata, hash invalidation), and the query it
   saves is the one every dashboard over the same view already runs. Land
   the cache when an enabled detector's evaluation cost is measured to matter,
   behind the §3.1 seam. The ledger row moves with it.
2. **Calendar-aligned buckets** instead of the delay-shifted grid (§1 of
   `detections.md`, "variants that look further back express their lookback
   in whole grid buckets anchored at the occurrence end"). §3.1 gives the
   reason: agreement with `@block/plot` annotations, at the cost of up to
   one interval of latency. Shared buckets across occurrences stay
   bit-identical either way, which is what §6 requires of PELT's input.
3. **One-shot alerts** instead of the provisional lifecycle (§7 PR 10, §6).
   §4 gives the reason and the additive path back. The `alert.provisional`
   extra from §5's convention table is dropped for `changes` (every alert
   record is a confirmed change); `alert.direction` stays and
   `alert.change_type` is added.
4. **`window` is required** (§2 has it optional). §2 of this document gives
   the reason.
5. **`fill` is new.** §2 of `detections.md` has no gap policy; since #937
   tables arrive unfilled, and a count series needs zeros where a quantile
   series needs gaps, the detector states which.

## 9. Verification

Unit, no database:

- Series query composition: dimensions aliased, `value` selected,
  `resolution: { interval }`, the window floored to a bucket boundary in the
  schedule timezone, densify props derived from the grouping and `fill`.
- Findings projection over a synthetic annotated table: non-null `kind`
  rows only, boundary typed, cursor filtering at and left of the cursor.
- Cursor advance: first confirmation records and advances; a re-reported
  confirmed boundary at the cursor records nothing (ledger row for PR 10,
  restated for the one-shot form: "a recorded boundary never re-records");
  a provisional finding leaves the cursor unchanged; a stale series' row
  is dropped.
- Records: one `noemata.change` per newly confirmed finding with the §3.4
  attributes and the boundary as timestamp and id input; replay reproduces
  ids.
- Classification: predicates over finding columns lower to flags; one-shot
  fired records with `alert.value = magnitude` and the extras; `limit`
  bounds admissions.
- Schema: `window / interval` bound, `for` / `no_data` rejected, dimension
  name collisions rejected.
- F1: `{ interval }` resolution yields exactly that width for any window;
  F2: a settled-vs-provisional flag depends on `now`.

End to end (chDB, `workflow_stack.integration.test.ts`): three occurrences
over a seeded step in a per-service count. Occurrence 1 reports the step as
provisional and records nothing; occurrence 2 (after `min_segment_size`
buckets) records one `noemata.change` and fires one alert; occurrence 3
records nothing and the cursor holds. The `changes` view returns the row
with `change.from` / `change.to` and the subject attributes.

## 10. As built

- **The findings and the cursors are queries.** Under the series-window
  overlay one pipeline runs the bucket query, the densify, the
  `@expr/changes` operator (which judges `provisional` at the overlay's end,
  #1095), the settled-findings query (`change_type IS NOT NULL AND
provisional = false`), and an `@expr/_derive` step that spells the change
  bucket as the ISO `change_boundary` and as an internal epoch-millisecond
  number. Two queries over the findings and the carried cursors then keep
  the findings past each series' cursor plus the tolerance (a null-safe left
  join), and advance the cursors with a full join of each series' newest
  boundary, taken in a sub-query, that drops a cursor behind the window
  (`changes_query.ts`). The
  cursor is the epoch-millisecond number, so every comparison is arithmetic
  in any dialect; the series value column is the plain identifier
  `changes_value`, since `@expr/changes` reads a dotted name as a computed
  expression.
- **The variant extras are attribute reads, not a machine prop.** The
  alert machine advances as queries (`alert_query.ts`) and carries every
  evaluation column through to the transition step, so `alert.direction`
  and `alert.change_type` are `{ identifier }` reads of `change_direction`
  and `change_type` passed in `AlertNodeProps.attributes`; §7 F3's `pick`
  prop does not exist.
- **Finding columns carry the `change_` prefix.** The machine appends
  `level` and `kind` to every detection's output, and a dimension may have
  any name, so the findings are `change_boundary`, `change_type` (the
  detector's `kind`), `change_direction`, `change_magnitude`,
  `change_severity`, `change_value_before`, `change_value_after`, mirroring
  the `change.*` attributes they record as.
- **The output is the confirmed changes only, without `provisional`.** A
  finding the detector still flags provisional never leaves the node: an
  authored `emit` would otherwise re-copy it every occurrence with drifting
  scores, and the one-shot alert would re-fire it. Since every output row is
  settled, the column is not output.
- **Cursor tolerance.** A confirmed segment boundary (a step, trend or
  distribution change) records only when it is at least `min_segment_size`
  buckets past the series' cursor. The segmentation can move a boundary by
  a bucket or two once more points follow it; without the tolerance that
  re-detection would record a second change. It is safe because the
  detector places two segment boundaries at least one segment apart. A
  transient (a spike or dip) sits on a single point and does not move, and
  the detector reports two transients as close as two buckets apart, so its
  tolerance is one bucket. The cursor still advances to the recorded
  boundary, and a cursor older than the series window is dropped.
- **Window floor.** A window shorter than `2 × min_segment_size + 1` buckets
  can never settle a change, so `changesGrid` rejects it with the remedy.
- **Provisional flags in practice.** The series holds complete buckets
  only, and the detector places a boundary only with `min_segment_size`
  points on each side, so a step is confirmed on the first occurrence that
  reports it; only an edge transient (a spike or dip in the last buckets)
  stays provisional, and it is never output. F2's `now` keeps the flags
  reproducible under replay.
- **Timezone.** The query layer buckets in UTC (`view_invocation.ts`
  rejects any other zone today), so the series window floors to the UTC
  grid; the timezone check in §7 resolves to that.
- **`interval` defaults to the occurrence window's width** rather than the
  schedule's `every` text: the node reads the width off the timerange
  context, so a calendar cadence needs no special case.
