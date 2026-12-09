# Detection attributes and emission plan

Status: implemented in #1428 (2026-09-17); this document records the design.

## Scope

- Give every detector a common detection envelope and its own attribute namespace.
- Include `extract`, `appears`, `disappears`, `changes`, `value_change`,
  `threshold`, and `burn_rate`.
- Preserve source queries, SQL expression positions, grouping, algorithms,
  materialization, retention, initialization, and checkpoint behavior.
- Preserve alert admission through `alert.order_by` and `alert.limit`. These
  fields rank and cap tracked instances; they are not output query limits.
- Preserve persistent alert gates and the one-shot classification used by
  `changes` and `value_change`. Detector memory is independent of alert state.
- Preserve custom emission: SQL values, literal values, Handlebars bodies,
  resource attributes, entities, filters, ordering, limits, event IDs, and severity.
- Keep standalone `@expr/emit` generic. Emitting a log does not imply that an
  `extract` detector produced it.

## Event names and common envelope

Default event names are generated from the detector kind:

| Kind           | Default `EventName`              |
| -------------- | -------------------------------- |
| `extract`      | `noemata.detection.extract`      |
| `appears`      | `noemata.detection.appears`      |
| `disappears`   | `noemata.detection.disappears`   |
| `changes`      | `noemata.detection.changes`      |
| `value_change` | `noemata.detection.value_change` |
| `threshold`    | `noemata.detection.threshold`    |
| `burn_rate`    | `noemata.detection.burn_rate`    |

Future detector kinds receive corresponding names. Do not encode severity,
recommendation presence, workflow identity, or individual alert transitions in
the default event name. An authored `emit.log.event_name` may override the name;
the detection kind remains available as an attribute.

| Field or attribute                 | Type                             | Rule                                                                                                       |
| ---------------------------------- | -------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `EventName`                        | string                           | Default from the table above, unless overridden.                                                           |
| OTel severity fields               | severity                         | Default `info`; alerting or emit customization may change it.                                              |
| `Body`                             | existing log body representation | Generated description unless overridden.                                                                   |
| `Timestamp`                        | timestamp                        | Finding time, source time for extraction, or alert transition time; preserve explicit emit time overrides. |
| `noemata.detection.kind`           | kind enum                        | Generated from the same definition as the default event name.                                              |
| `noemata.detection.name`           | string                           | Human-readable name; default to the workflow reference.                                                    |
| `noemata.detection.instance`       | string                           | Stable identity within the workflow step.                                                                  |
| `noemata.detection.group.<column>` | source value                     | Grouping dimensions.                                                                                       |
| `noemata.event.id`                 | string                           | Replay-stable identity of the emitted event.                                                               |

Preserve workflow reference, step, definition hash, run ID, occurrence, frame,
and entity metadata in their existing scope, record, and resource locations.
Do not add a duplicate severity attribute.

Use an unambiguous encoding of grouping values for instance identity. Do not
use a display label joined with `/` as a collision-proof key. An ungrouped
detector has one instance within its workflow step. Extraction retains its
existing row deduplication identity; unrelated ungrouped source rows must not
collapse into one event. Event IDs distinguish findings and transitions within
an instance and reproduce on retry independently of the run ID.

## Detector attributes

Every attribute in this table has the prefix `noemata.`. Omit unavailable
attributes; do not replace missing readings with zero or an empty string.

| Namespace      | Fields                                                                                                                 |
| -------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `extract`      | `source.event_name`, when the source has an event name                                                                 |
| `threshold`    | `value`                                                                                                                |
| `burn_rate`    | `value`, `budget_remaining`, `exhausts_at`, `burn_long_1` through `burn_long_4`, `burn_short_1` through `burn_short_4` |
| `appears`      | `first_seen`, `last_seen`                                                                                              |
| `disappears`   | `last_seen`                                                                                                            |
| `changes`      | `type`, `direction`, `magnitude`, `severity_text`, `from`, `to`, `boundary`                                            |
| `value_change` | `from`, `to`                                                                                                           |

- Preserve numeric measurement types and the existing supported encoding of
  exact-value changes. Use ISO timestamps for timestamp-valued event attributes.
- `changes.type` identifies the detected shape, such as a step or spike.
  `changes.severity_text` is the detector's `info`, `warning`, or `critical` label.
  Default event severity normalizes it to `info`, `warn`, or `error`; alert
  classification and explicit emit severity can override it.
- Preserve selected extraction attributes and source severity classification.
- Retain authored `change.of`, `change.from`, and `change.to` configuration;
  project these fields into the corresponding detector namespace using the
  existing evaluation and override rules. `change.name` supplies the common name.
- Remove all generated `noemata.change.*` attributes.
- Put measurement history under the corresponding detector's `.values` when
  the alert implementation already captures it. Do not add history to detectors
  that do not currently capture numeric readings.
- On missing-data recovery, omit unavailable current measurements. A previous
  reading must not be presented as a reading from the recovery evaluation.

## Alert attributes and severity

Persistent alerting appends these fields to the detection record. Attribute
names below have the prefix `noemata.alert.`.

| Field                           | Type                                             | Meaning                                                      |
| ------------------------------- | ------------------------------------------------ | ------------------------------------------------------------ |
| `state`                         | `quiet` or `firing`                              | State after evaluation.                                      |
| `transition`                    | `fired`, `escalated`, `de-escalated`, `resolved` | Transition in this occurrence; absent when there is none.    |
| `level`                         | `info`, `warning`, `critical`                    | Held level after evaluation; absent when quiet.              |
| `previous_level`                | level                                            | Previous level on escalation, de-escalation, and resolution. |
| `evaluated_level`               | level                                            | Instantaneous matching level; absent when no level matches.  |
| `fired_at`                      | ISO timestamp                                    | Start of the episode, including on its resolution event.     |
| `condition` or `condition.<op>` | predicate or comparator operand                  | Entered level's condition.                                   |
| `evaluated_levels`              | existing history representation                  | Chronological evaluated-level history when captured.         |

Keep names, grouping, and instance identity in the common detection envelope.
Keep detector readings, measurement history, change direction, and budget
values in the detector namespace. Preserve the history distinction between a
clear evaluation (`""`) and an occurrence with no data (`null`), preserving array positions.

On resolution, `state` is `quiet`, `level` is absent, and `previous_level`
contains the resolved-from level. Default event severity is `info` on resolution;
otherwise map alert levels `info`, `warning`, and `critical` to existing emit
severities `info`, `warn`, and `error`. Explicit log severity has final precedence.

One-shot classification emits `transition: fired` and the classified `level`.
It omits persistent `state` and `fired_at`, generates no recovery event, and
produces no default alert-level gauge. Each qualifying finding is independent.

## Persistent transitions

Keep existing condition priority, enter/leave hysteresis, persistence, and
admission behavior. `critical` ranks above `warning`, which ranks above `info`.
Level changes are immediate. `for.up` gates entry; `for.down` gates recovery.

| Previous state   | Evaluation                      | Result                                      | Default event            | Alert gauge          |
| ---------------- | ------------------------------- | ------------------------------------------- | ------------------------ | -------------------- |
| Quiet            | No match                        | Quiet                                       | None                     | None                 |
| Quiet            | Match, admission rejected       | Quiet                                       | None                     | None                 |
| Quiet or pending | Match, entry gate incomplete    | Pending internally                          | None                     | None                 |
| Quiet or pending | Match, entry gate satisfied     | Firing                                      | `fired`                  | Current rank         |
| Pending          | Clear                           | Quiet; reset entry progress                 | None                     | None                 |
| Firing           | Same held level                 | Firing                                      | None                     | Current rank         |
| Firing           | Higher level                    | Firing at higher level                      | `escalated`              | New rank             |
| Firing           | Lower level after hysteresis    | Firing at lower level                       | `de-escalated`           | New rank             |
| Firing           | Clear, recovery gate incomplete | Firing                                      | None                     | Held rank            |
| Firing           | Clear, recovery gate satisfied  | Quiet                                       | `resolved`               | Zero once            |
| Tracked          | Missing, `no_data: hold`        | Preserve state and freeze gates             | None                     | Held rank if firing  |
| Tracked          | Missing, `no_data: resolve`     | Process as clear through the existing gates | `resolved` when eligible | Held rank, then zero |

A failed evaluation produces no transition or state sample and is not treated
as missing source data. Coverage holds in materialized detectors retain their
existing behavior; incomplete input must not become a successful clear evaluation.

Preserve the lifecycle input of each detector:

- `appears`: sighting, debounce, absence, and remembering behavior.
- `disappears`: missing-identity evaluation, return recovery, and forgetting.
- `threshold` and `burn_rate`: their existing condition evaluation.
- `changes` and `value_change`: one-shot classification of confirmed findings.
- `extract`: per-row classification without a persistent alert lifecycle.

Join prior state into evaluation so absent instances can produce resolution
rows. Evaluate all state transitions before output filters and emit limits.

## Recommendations

Use the same optional block on all seven detectors:

```ts
recommend?: {
  name?: string;
  body: EmitBodyValue;
  where?: QueryValueExpressionText;
  attributes?: Record<string, EmitValue>;
}
```

- Replace `recommendation` with `recommend`, and `action` with `body`.
- Remove dedicated `impact` and `impact_unit` fields. Authors may express
  benefits in the body or in custom attributes.
- Run recommendation enrichment after alerting when configured, otherwise
  after the detector. No alert block is required.
- Evaluate `where` against the detector and alert output, including generated
  severity. False or SQL NULL preserves the row without recommendation attributes.
- When matched, add `noemata.recommendation.name` and
  `noemata.recommendation.body`; default the name to the workflow reference.
- Evaluate `attributes` using existing emit literal and SQL conventions and
  apply them only on matching rows. These are ordinary custom attributes;
  existing reserved-name restrictions apply.
- Attribute precedence is detector attributes, matching recommendation
  attributes, then emit attributes. Later values override earlier custom values.
- Recommendations do not change event name, severity, lifecycle, or event body.
  They do not generate a separate event stream.
- Evaluate recovery predicates against available recovery columns. Do not
  substitute historical source values without an explicit expression.
- Preserve SQL evaluation at the correct grain. Project source-dependent values
  before a stage discards their inputs; apply enrichment after alert evaluation.

## Default emits and customization

| Configuration                         | Events                                 | Metrics                           |
| ------------------------------------- | -------------------------------------- | --------------------------------- |
| `extract`                             | One per selected source row            | None                              |
| `threshold`, no alert                 | One per evaluation row                 | Threshold value                   |
| `burn_rate`, no alert                 | One per evaluation row                 | Burn-rate measurements            |
| `appears` or `disappears`, no alert   | One per detector finding               | None                              |
| `changes` or `value_change`, no alert | One per confirmed change               | None                              |
| Persistent alert                      | Transitions only, including resolution | Detector defaults and alert level |
| One-shot alert classification         | One per matching, admitted finding     | None                              |

The no-alert threshold/burn-rate rule specifies evaluation events because
there is no alert transition to select. Custom emission can suppress these
events. Alerting replaces the raw default detection event with its transition
event; do not emit duplicate defaults for the same finding.

Make detector `emit` optional with type `boolean | ExprEmitProps`. Preserve
`alert.emit` and its existing authored forms. Resolve ownership as follows:

| Location        | Default outputs                                                     |
| --------------- | ------------------------------------------------------------------- |
| Detector `emit` | Detector metrics and, without alerting, detector events             |
| `alert.emit`    | Transition events and, for persistent alerts, the alert-level gauge |

At either location, omitted or `true` selects defaults, `false` suppresses
that location's outputs, and custom emission replaces that location's defaults.
Preserve any accepted empty-array opt-out for `alert.emit`. Suppressing output
does not suppress computation, cursor advancement, or alert state updates.

Custom detector logs receive transition rows when alerting is enabled, and
finding/evaluation rows otherwise. Custom detector metrics receive evaluation
rows. Custom alert logs receive transitions; custom alert metrics receive the
settled alert output including resolution rows. Two authored logs may intentionally
route the same transition to different destinations.

Keep custom filters and overrides at their existing expression boundaries.
Retain the restriction on a shared `multi` context across different row sets;
reject ambiguous routing rather than silently dropping wrapper context.

Default measurement gauges are:

- `noemata.threshold.value`.
- `noemata.burn_rate`, one series per distinct trailing window, with numeric
  `noemata.burn_rate.window_seconds`.
- `noemata.burn_rate.max`, the maximum long-window burn, and
  `noemata.burn_rate.budget_remaining`, the unspent SLO-window budget fraction.
  All burn-rate gauges use unit `1` and share the grouped detection instance.

Include healthy measurements regardless of alert admission and output filtering.
Keep `exhausts_at` as an event timestamp attribute. Preserve SLO component
publication and completeness records independently of these default gauges.

The default `noemata.alert.level` gauge has values `0` for resolved, `1` for
info, `2` for warning, and `3` for critical. Emit one point per successful
evaluation while firing and one final zero on resolution. Use held state,
including hysteresis and recovery persistence. Quiet instances produce no
further points. An unchanged held alert may produce a point under `no_data: hold`.

Default metrics contain stable detector identity and grouping dimensions.
Exclude event IDs, run IDs, occurrence attributes, current level, transitions,
measurement values, and recommendation text from metric identity. Escalation
and recovery must update the same series. Keep authored metric attributes
available as an explicit customization.

## ClickHouse event selection

Use detector-specific names to allow native-column filtering before attribute
reads. Expected high-volume streams include extraction and unalerted periodic
evaluations; alert transitions and confirmed changes may be much sparser.
Treat these distributions as workload hypotheses until measured.

The upstream exporter table template inspected on 2026-09-17 has a native
`EventName String`, no dedicated EventName index, and sorting key
`(toStartOfFiveMinutes(Timestamp), ServiceName, Timestamp)`. It has attribute-map
indexes. Verify deployed DDL separately; do not substitute the mimesis schema.
Source: [upstream logs table template](https://github.com/open-telemetry/opentelemetry-collector-contrib/blob/main/exporter/clickhouseexporter/internal/sqltemplates/logs_table.sql).

- Filter the raw EventName column in derived views. Avoid wrapping the hot
  filter in the logs view's attribute fallback expression.
- Select known detector kinds with explicit equality or `IN` predicates.
- Select alert transitions with an additional alert-transition attribute predicate.
- Select recommendations with recommendation attribute presence. Recommendation
  presence does not change the event name.
- Preserve discoverability of custom event names through detection attributes
  and workflow scope. Document whether a view selects default names only or
  includes custom outputs; do not silently exclude custom detector events.
- Compare single-detector, all-alert, and all-recommendation queries using
  `EXPLAIN indexes=1`, read rows, and read bytes at representative time windows.
- Test distributions dominated by extraction, periodic evaluation, and mixed
  sparse transitions. Granule composition determines skip-index effectiveness.
- Do not claim proportional scan savings from selective names alone. Consider
  an indexed/materialized alert discriminator only after measuring alert queries.

## Implementation sequence and acceptance

1. Centralize event names, common identity, detector attributes, alert attributes,
   and metric descriptors. Define public expression-column mappings explicitly;
   detector kind and alert transition must have distinct names in authored SQL.
2. Separate evaluation, finding, and transition row sets in emit planning.
   Preserve detector state, admission, deduplication, and checkpoint ownership.
3. Apply detector-specific defaults, transition-only alert logs, and final-zero
   alert gauges. Cover extraction selection and source-event metadata.
4. Replace recommendation record generation with conditional enrichment and
   custom attribute layering. Remove dedicated impact handling.
5. Update shipped views, reports, filters, and templates together. Update
   record-conventions docs, detector docs, integration README files, and shipped
   overview examples. Regenerate schemas and add the user-facing changeset.
6. Verify runtime and consumer behavior with focused tests, live frame validation
   for changed SQL, `pnpm all`, and the pre-push gates before shipping code.

Required regression coverage:

- Every persistent transition in the table, persistence reset, hysteresis,
  no-data hold/resolve, failed evaluations, and coverage holds.
- Admission caps retain tracked instances and cannot be changed by emit filtering.
- One-shot classification has no synthetic resolution or persistent state gauge.
- All seven detector namespaces, severity defaults, and source extraction identity.
- Recommendation true/false/NULL predicates, SQL and template bodies, attribute
  precedence, recovery rows, and operation without an alert block.
- No duplicate default events; custom logs remain transition-only under alerting.
- Healthy detector metrics, firing alert metrics, one final zero, and unchanged
  metric identity across escalation, de-escalation, and recovery.
- Custom emit opt-outs, SQL values, event names, severity, time, IDs, resources,
  and grouped identity values containing separators.
- Replay-stable event IDs, checkpoint retry behavior, updated views, and absence
  of generated legacy change/alert/recommendation record conventions.
