---
title: 'Record conventions'
description: 'Detection event names, attributes, alert transitions, recommendations, and default metrics.'
---

Detections emit OTel log records named `noemata.detection.<kind>`. Supported kinds are `extract`, `threshold`, `burn_rate`, `appears`, `disappears`, `changes`, and `value_change`. Alerting and recommendation enrichment retain the detector's event name. `emit.log.event_name` can override it; `noemata.detection.kind` remains available for selection.

Severity defaults to `info`, except `changes`, which normalizes the detected change point's `info`, `warning`, or `critical` label to `info`, `warn`, or `error` (OTel `INFO`/9, `WARN`/13, or `ERROR`/17). Extraction classification and alerting override the default; explicit emit severity has final precedence. SQL `severity` uses the normalized default or classified value before an emit override.

## Detection identity

| Attribute                          | Value                                                                                                                     |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `noemata.detection.kind`           | Detector kind.                                                                                                            |
| `noemata.detection.name`           | Workflow reference, or authored `change.name`.                                                                            |
| `noemata.detection.instance`       | SHA-256 hash of `instance:` followed by the group key.                                                                    |
| `noemata.detection.key`            | Encoded `group_by` values in order; `~` for an ungrouped detector.                                                        |
| `noemata.detection.label`          | Group names and values in `group_by` order, for display. Absent for an ungrouped detector.                                |
| `noemata.detection.group.<column>` | Each grouping dimension's value.                                                                                          |
| `noemata.frame_id`                 | Frame ID described by the row (see [The described frame](#the-described-frame)). Absent when the rule describes no frame. |
| `noemata.route`                    | Route of that frame.                                                                                                      |

Use `noemata.detection.instance` with `noemata.workflow.ref` and `noemata.workflow.step` to identify a detector instance. The key contains `group_by` values in order, joined by commas. It encodes NULL as `~null`, an empty string as `~empty`, `~` as `~~`, and `,` as `~,`. An ungrouped detector has one instance with key `~`. Change-point boundaries identify individual findings but do not change the group key. Extraction event IDs distinguish source rows. `noemata.event.id` stays the same when a log record is retried.

`noemata.detection.label` has the form `ServiceName="checkout", Version=NULL`. Fields follow `group_by` order. Values are quoted, with `\`, `"`, and newlines escaped as `\\`, `\"`, and `\n`. NULL is written without quotes, and an empty string is `""`. Use the key or hash to identify an instance. Persistent alert bodies use the same label text.

## Detector measurements

All fields below have the prefix `noemata.`. Missing readings are omitted.

| Namespace      | Fields                                                                                                                                         |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `extract`      | `source.event_name`, when present on the source. Selected source attributes are also retained.                                                 |
| `threshold`    | `value`, and `values` when alert history is captured.                                                                                          |
| `burn_rate`    | `value`, `budget_remaining`, `exhausts_at`, `burn_long_1` through `burn_long_4`, `burn_short_1` through `burn_short_4`, and captured `values`. |
| `appears`      | `first_seen`, `last_seen`.                                                                                                                     |
| `disappears`   | `last_seen`, and captured `values` of the absence count.                                                                                       |
| `changes`      | `type`, `direction`, `magnitude`, `severity_text` (`info`, `warning`, or `critical`), `from`, `to`, `boundary`, and captured `values`.         |
| `value_change` | `from`, `to`.                                                                                                                                  |

Timestamp attributes use ISO strings. Numeric readings retain their numeric types. Authored `change.of`, `change.from`, and `change.to` use the corresponding detector namespace. Missing-data recovery omits unavailable current measurements.

## Alert state

Persistent alerts emit events only on transitions. Quiet evaluations and unchanged firing evaluations do not emit default logs. Resolution is a transition, including when the instance is absent and `no_data: resolve` applies. When a workflow's `version` changes, or the workflow is disabled (`enabled: false` or `schedule: false`) or deleted, the scheduler closes firing instances with a `retired` transition without evaluating them. A retired transition runs no `then` branches and writes the final `noemata.alert.level` point.

| Attribute                                    | Value                                                                             |
| -------------------------------------------- | --------------------------------------------------------------------------------- |
| `noemata.alert.transition`                   | `fired`, `escalated`, `de-escalated`, `resolved`, or `retired`.                   |
| `noemata.alert.state`                        | Resulting persistent state: `firing` or `quiet`.                                  |
| `noemata.alert.level`                        | Held `info`, `warning`, or `critical` level; absent on resolution and retirement. |
| `noemata.alert.previous_level`               | Prior level on escalation, de-escalation, resolution, or retirement.              |
| `noemata.alert.fired_at`                     | Episode start, including on its resolution or retirement.                         |
| `noemata.alert.reason`                       | On `retired`: `version`, `disabled`, or `deleted`.                                |
| `noemata.alert.evaluated_level`              | Instantaneous matching level, when present.                                       |
| `noemata.alert.evaluated_levels`             | Captured evaluation history.                                                      |
| `noemata.alert.condition` / `condition.<op>` | Entered level's predicate or comparator operand.                                  |

Levels map to OTel severities `info`, `warn`, and `error`. Resolution and retirement default to `info`. `appears`, `changes`, and `value_change` use one-shot classification: a qualifying finding has `transition: fired` and a level, with no persistent state, recovery event, or default alert gauge. Unmatched one-shot findings still emit with no alert attributes, using detector severity for `changes` and `info` for `appears` and `value_change`. Matched findings emit once at the classified severity. Extraction adds `noemata.alert.level` and `noemata.alert.condition` on matched rows, without a lifecycle transition, state, recovery event, or gauge. Unmatched extraction rows have no alert attributes.

`alert.limit` caps tracked instances and retains their slots until recovery. `alert.order_by` ranks admissions. Emit filters and limits run after state updates and cannot remove tracked instances from evaluation.

One-shot event timestamps use finding time: the change-point boundary, appearance first-seen time, or exact-value change source time. Persistent alert events use transition time. Extraction preserves source time. Explicit emit time overrides these defaults.

Evaluation history `noemata.alert.evaluated_levels` is chronological: `""` means a present evaluation matched no level; `null` means no input data. Array positions are preserved and align with the detector measurement history.

## Recommendations

Every detector accepts `recommend: { title, body, name?, where?, attributes? }`. When `where` matches, the event carries `noemata.recommendation.name`, `noemata.recommendation.title`, and `noemata.recommendation.body`. A false or SQL NULL predicate leaves the event without recommendation attributes. The name defaults to the workflow reference and groups instances of the same advice. Recommendations retain the event body, name, severity, and alert lifecycle.

`title` is a literal short imperative sentence. `body` holds details for one instance and accepts literal, SQL, or Handlebars values. `attributes` accepts ordinary emit values; use custom attributes for estimates and units. Attribute precedence is detector attributes, matching recommendation attributes, then emit attributes. Authored maps cannot override reserved `noemata.*` attributes.

SQL enrichment reads detector output and alert results. Threshold expressions that need source columns or aggregates, in `recommend` or in detector `attributes`, project those values at the source grain before enrichment. Missing source values on recovery remain missing. Use `where` to restrict advice to the appropriate transition.

## Default emission

| Detector                             | Without alerting                          | With alerting                                                 |
| ------------------------------------ | ----------------------------------------- | ------------------------------------------------------------- |
| `threshold`, `burn_rate`             | Evaluation events and measurement gauges. | Transition events, measurement gauges, and alert-level gauge. |
| `appears`, `changes`, `value_change` | Finding events.                           | All findings; matched findings are classified.                |
| `disappears`                         | One event per absence episode.            | Transition events and alert-level gauge.                      |
| `extract`                            | Selected source-row events.               | Classified source-row events.                                 |

Detector `emit` owns detector events and measurements. `alert.emit` owns transition events and the alert-level gauge. Omitted or `true` selects defaults; `false` disables that location's output; custom emission replaces that location's defaults. Disabling output preserves evaluation and state updates. Under persistent alerting, custom detector logs receive transitions. For one-shot detectors, custom detector logs also receive unmatched findings. Custom detector metrics receive present evaluation rows. Custom alert metrics receive settled state, including resolution and retirement rows.

Measurement gauges include healthy evaluations independently of alert admission. Missing or non-finite measurements produce no point.

| Metric                               | Reading                                            | Additional attributes                                            |
| ------------------------------------ | -------------------------------------------------- | ---------------------------------------------------------------- |
| `noemata.threshold.value`            | Threshold evaluation value.                        | None.                                                            |
| `noemata.burn_rate`                  | Burn multiple over one distinct trailing window.   | `noemata.burn_rate.window_seconds`, numeric duration in seconds. |
| `noemata.burn_rate.max`              | Maximum burn across the long windows.              | None.                                                            |
| `noemata.burn_rate.budget_remaining` | Unspent fraction of the SLO window's error budget. | None.                                                            |

Burn-rate gauges use unit `1`. Equal window durations emit one point per instance and evaluation, even when used by multiple window pairs. Filter or group by window duration; do not sum overlapping windows. All windows and aggregate readings share the detection instance. Metric name, resource, scope, and data-point attributes distinguish metric series; timestamps, severity, and alert episodes do not enter the instance hash.

`noemata.alert.level` emits held ranks `1`, `2`, or `3` while firing and one final `0` on resolution or retirement. Retirement writes the final point when the carried alert state includes metric settings. Quiet instances produce no further points. A no-data hold emits the held rank. Each point carries `noemata.alert.fired_at`, the episode start, and `noemata.alert.level_since`, the occurrence when the instance entered the reported level. On resolution or retirement, `noemata.alert.level_since` is the occurrence that closed the alert. Retirement records carry the frame of the run that last stored the alert state. These timestamps distinguish metric series across episodes and level changes. The scope's `noemata.workflow.interval_seconds` gives the schedule interval in seconds. A reading is valid from its timestamp until one interval later. Other default dimensions contain detection identity and grouping; level, transitions, advice, run IDs, and event IDs do not split the series.

## The runtime layer

Records produced by Noemata workflows use the `noemata.workflows` instrumentation scope. Scope attributes include `noemata.workflow.ref`, `noemata.workflow.title`, `noemata.workflow.step`, `noemata.workflow.hash`, and `noemata.workflow.interval_seconds`. The title is the workflow's `title` when the run starts. The interval is the number of seconds between scheduled occurrences; runs without an evaluation window omit it. The hash fingerprints the authored `execute` definition, referenced block and expression helpers, literal template parameters, and evaluation schedule. Unused templates, the configured workflow reference, state version, and values resolved later from runtime context do not affect the hash. Bump `version` to reset carried state after changing the definition. Views select a record's stream by its top-level `EventName`; the instrumentation scope identifies its producer.

Record attributes the runtime stamps:

| Attribute                                              | Value                                                                                                                                                |
| ------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `noemata.event.id`                                     | Deterministic dedup identity. Delivery is at-least-once; a re-send carries the same id.                                                              |
| `noemata.workflow.run_id`                              | The producing run.                                                                                                                                   |
| `noemata.workflow.occurrence`                          | ISO occurrence time of the evaluation that produced the record.                                                                                      |
| `noemata.workflow.frame_id` / `noemata.workflow.route` | The frame of the workflows file, whose view the workflow uses: its frame ID and route. Absent for a workflow without a host frame.                   |
| `noemata.component`                                    | `workflow` on a run's own records; every log record the server emits carries the component it ran for (`api`, `scheduler`, `workflow`, `bootstrap`). |

Log records include `noemata.event.id`, `noemata.workflow.run_id`, and `noemata.workflow.occurrence`. Metric data points omit those per-record attributes. Metric attributes include authored attributes, `noemata.frame_id` and `noemata.route` when the row describes a frame, and `noemata.workflow.frame_id` and `noemata.workflow.route` when the workflow uses a frame view.

Authored attributes may not use the `noemata.*` namespace or `event.name`; validation rejects them.

## The subject

A detection names the object its records are about with OpenTelemetry resource attributes in `resource_attributes`. Use the [semantic conventions](https://opentelemetry.io/docs/specs/semconv/) keys, such as `service.name`, `host.name`, or `k8s.pod.uid` with `k8s.cluster.name`, `k8s.namespace.name`, and `k8s.pod.name`:

```json no-validate
"resource_attributes": {
  "k8s.pod.uid": { "sql": "any(nullIf(K8sPodUid, ''))" },
  "k8s.cluster.name": { "sql": "K8sClusterName" },
  "k8s.namespace.name": { "sql": "K8sNamespaceName" },
  "k8s.pod.name": { "sql": "K8sPodName" }
}
```

Each value can read a `group_by` column. `threshold`, `appears`, `disappears`, and `value_change` detections can also aggregate source columns or read aggregate scalars from the `from` view table by name. A bare read of a column outside `group_by` fails validation. `changes` and `burn_rate` detections cannot project source aggregates or aggregate scalars. Detection state stores `resource_attributes` for each instance. A `resolved` or `retired` record for an absent instance retains its last resource values. Later occurrences use the latest aggregate value. `attributes`, alert bodies, and recommendation bodies use current occurrence values and are omitted when the instance is absent. A NULL value omits the attribute.

The logs view reads `ServiceName`, `HostName`, `K8sNamespaceName`, and the other resource columns from these attributes, so detection records filter and group like the source telemetry.

Subjects without semantic-conventions attributes, such as Noemata-native `agent`, `database`, `mcp_server`, and `pipeline`, use `subject.type` and `subject.*` pairs in `attributes`.

The `alert_brief` report names a subject by its host, service, namespace, session, or user, in that order, or by the alert instance key. It writes one brief per rule and alert instance. Outbound dependency context applies to alerts whose resource has `service.name`.

### The described frame

`noemata.workflow.frame_id` and `noemata.workflow.route` identify the frame of the workflows file, whose view the workflow uses. `noemata.frame_id` and `noemata.route` identify the frame each detection record or gauge point describes. Set `observed_route` to the route of that frame. `{Column}` placeholders read values from the evaluation output; for example, `@opentelemetry/services/{ServiceName}` reads the `ServiceName` column. If `observed_route` is omitted, the runtime considers descendant routes whose parameters all appear in `group_by` and selects the route with the most parameters. When tied routes include a parent and its subroute, the runtime selects the parent. For example, `@claude_code/mcp/servers/{McpServerName}` takes precedence over `@claude_code/mcp/servers/{McpServerName}/tools`. A tie between unrelated routes, such as `sessions/{SessionId}` and `tools/{ToolName}`, leaves `noemata.frame_id` and `noemata.route` unset. A NULL or empty placeholder omits `noemata.frame_id`; `noemata.route` still contains the route pattern. Placeholder values use the same route-segment encoding as frame URLs.

## `noemata.workflow.run`

One record describes each finished execution slice. The server emits it without waiting for export. A killed process may not emit a terminal record. The record uses the `noemata.workflows` scope and carries `noemata.workflow.ref`, `noemata.workflow.hash`, `noemata.workflow.run_id`, `noemata.workflow.occurrence`, and `noemata.event.id`. Runs that use a frame view also include `noemata.workflow.frame_id` and `noemata.workflow.route`. The timestamp marks when the slice finished. Event identity includes the outcome; yielded slices also include their start time.

The record carries the trace and span IDs of the run's active context.

| Attribute            | Value                                                                                          |
| -------------------- | ---------------------------------------------------------------------------------------------- |
| `run.outcome`        | `completed` · `failed` · `aborted`.                                                            |
| `run.trigger`        | What started the run; `schedule` today.                                                        |
| `run.phase_ms`       | Milliseconds the schedule's phase deferred the run past its occurrence.                        |
| `run.duration_ms`    | Wall-clock milliseconds of this execution slice, including admission and state publication.    |
| `run.evaluated_rows` | Rows in a completed declarative detection's evaluation table; absent for pipelines and errors. |
| `run.steps`          | Completed steps, including those retained at a deliberate initialization yield.                |
| `run.failed_step`    | The index of the step that failed, `failed` only.                                              |
| `run.error`          | The failure message, `failed` only.                                                            |

Severity follows the outcome: `completed` is `info`, `aborted` is `warn`, `failed` is `error`. The body is a generated sentence naming the workflow, the outcome, the step count, and the duration.

## The views

`@core/views/detections` selects the seven default detection event names and records with `ScopeName = 'noemata.workflows'`. A custom `emit.log.event_name` is excluded from these views. Query custom streams through `logs` with an explicit `EventName` filter. Bound default detector queries by time and event name. Event-name selectivity does not guarantee index pruning; check the deployed ClickHouse schema and query plan.

- `@core/views/detections` defines `frame_detections`, parameterized by `frames`, an array of frame IDs. The table selects records whose workflow frame or described frame is a listed frame or a frame below it. An empty-string element selects every detection record. It exposes `EventName`, `EventId`, `RunId`, `DetectionKind`, `WorkflowRef`, `WorkflowName`, `WorkflowTitle`, `WorkflowId`, `Instance`, `InstanceKey`, `Transition`, `State`, `Level`, `PreviousLevel`, `LevelRank`, `FiredAt`, `ConditionAbove`, `ConditionBelow`, `RecommendationName`, `RecommendationTitle`, `Recommendation`, `ChangeOf`, `ValueBefore`, `ValueAfter`, `IsAlert`, `IsChange`, `IsRecommendation`, `Label`, `Summary`, `DisplayRow`, `DisplaySeverity`, `DisplayBefore`, `DisplayAfter`, `IsWindow`, and `DetectionCount`. It inherits `FrameId`, `Route`, `WorkflowFrameId`, `WorkflowRoute`, `OwnerFrameId`, and `SubjectFrameId` from `logs`: the described frame, the workflow frame, the owner of the workflows file, and the described frame or else the workflow frame. The `detections` table sets `frames` to `[_host_frame_id]`.
- `@opentelemetry/views/alerts`, `@opentelemetry/views/recommendations`, and `@opentelemetry/views/changes` read `frame_detections` with `frames` set to `[""]`.
- `@opentelemetry/views/alerts` selects alert transitions. It exposes `Kind`, `State`, `Level`, `PreviousLevel`, `Value`, `FiredAt`, and `EvaluatedLevel`. Aggregate `IsFiring` by workflow and instance; one-shot findings do not represent an active persistent alert.
- `@opentelemetry/views/recommendations` selects advice presence. It exposes `RecommendationName`, `RecommendationTitle`, `RecommendationBody`, `AlertTransition`, `AlertState`, and `Value`. Advice may be conditional, so its latest record alone does not establish current alert state; use the alerts view for that.
- `@opentelemetry/views/changes` selects `appears`, `disappears`, `changes`, and `value_change`, including associated alert recovery events. It exposes `Kind`, `Of`, `ValueBefore`, `ValueAfter`, `Magnitude`, `Direction`, `ChangeType`, `FirstSeen`, and `LastSeen`. Use `AlertTransition` to distinguish a finding from its recovery.
- `@opentelemetry/views/extractions` selects extraction detections and standalone `noemata.extract`, `noemata.report`, and `noemata.brief` records. `Level` reads OTel severity and `SourceEventName` identifies the copied source.
- `@core/views/workflows` exposes run outcomes, durations, evaluated rows, and errors from `noemata.workflow.run` in `workflow_runs`, and the `workflow.run` spans in `workflow_run_spans`.
- Open alert state comes from the `noemata.alert.level` gauge in `alert_readings` from `@core/views/detections`. The table binds `all_frame_alert_readings` to the page's `_host_frame_id`, just as `detections` binds `all_frame_detections`. `all_frame_alert_readings` keys each series by `WorkflowRef` and `Instance`. It defines the `AlertLevel` (latest) and `PeakAlertLevel` (maximum) measures, which remain available when an importing frame rebinds `frames` through `from: "all_frame_alert_readings"`.

  An episode whose only reading in the window is the final `0` has an empty `Level`. The `@core/detections.templates.json#/expr/alert_episodes` template returns one row per episode with readings in the selected window. `Status` is `resolved` when the last reading is `0`, `stale` when the last reading is above `0` and more than two schedule intervals old relative to the window end (capped at now), and `firing` otherwise. Rules with `alert.emit: false` and custom alert metrics without the default gauge have no open state in these views.
