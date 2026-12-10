# Workflows — data reference

This reference describes the workflow records and tables in `@core/views/workflows`.

## Identity

- **Ref:** A workflow ref is `<workspace path>#<name>`, such as `@frames/@opentelemetry/detectors.workflows.json#log_error_rate`. The name is a key in the file's `workflows` map. It must match `^[a-zA-Z_][a-zA-Z0-9_-]*$` and cannot contain `#`. The final `#` separates the path and name. A machine-local variant (`*.workflows.local.json` or a `.local` directory selected by `workflows.selection: local`) has a ref such as `@frames/.local/<instance id>/<path>#<name>` and keeps separate state.
- **Workflow frame:** A workflow uses the view of the frame of its workflows file, the deepest frame at or above the file. `foo.workflows.json` resolves to a frame at `foo`, then to the frame of its folder. `foo/index.workflows.json` resolves to a frame at `foo`, then the matching `{Param}` frame, then the parent frame. Template workflows use the frame of the configured file. Run records, detection records, gauge points, and `workflow.run` spans include the frame id in `noemata.workflow.frame_id` (for example, `services/redis`) and the route in `noemata.workflow.route` (for example, `services/{ServiceName}`). Both attributes are absent if no frame is at or above the file.
- **Owner:** The owner of a workflow is the frame above the `+` segment of its workflow frame, or the workflow frame outside a `+` layer. A workflow in `@clickhouse/+/detections/x.workflows.json` has workflow frame `@clickhouse/+/detections` and owner `@clickhouse`. The detections pages place a workflow under its owner as `OwnerFrameId`.
- **Name per frame:** Workflow names must be unique within an owning frame. Validation reports `workflow_name_conflict` for duplicates. `<owner>/+/detections/workflows/<name>` identifies a workflow. A machine-local variant shares its shared workflow's route, name, and frame.
- **Hash:** `noemata.workflow.hash` fingerprints the executable definition, its helpers, literal template parameters and schedule. Editing one of these values changes the hash. Changing `version` resets carried state; changing the hash does not.
- **Title and step:** Detection and custom records emitted during a run carry `noemata.workflow.title` and `noemata.workflow.step` as scope attributes. The `noemata.workflow.run` record and `workflow.run` span do not carry these attributes.

## Sources

The workflow list's outcome breakdown selects `RunCount` grouped by `Outcome`.

| Data                | Stored in                                                  | Carries the workflow frame | View table                       |
| ------------------- | ---------------------------------------------------------- | -------------------------- | -------------------------------- |
| Definitions         | Workspace files, read through `@expr/from_workflows`       | `FrameId`                  | none; a page expression          |
| Current state       | Coordinator record and `state-*.bin` payloads              | no                         | none; frames cannot read it      |
| Run records         | `otel_logs`, `EventName = 'noemata.workflow.run'`          | yes                        | `workflow_runs`                  |
| Run spans           | `otel_traces`, `SpanName = 'workflow.run'`                 | yes                        | `workflow_run_spans`             |
| A run's work        | `otel_traces`, the direct children of its `workflow.run`   | no                         | none; join on `ParentSpanId`     |
| ClickHouse cost     | `system.query_log`, `log_comment.workflow`                 | no                         | `workflow_queries`               |
| Detection events    | `otel_logs`, `EventName = 'noemata.detection.<kind>'`      | yes                        | `workflow_alerts`                |
| Detection gauges    | `otel_metrics_gauge`, `ScopeName = 'noemata.workflows'`    | yes                        | `workflow_readings`              |
| Custom emits        | Authored event and metric names, `noemata.workflows` scope | yes                        | none                             |
| Scheduler telemetry | Spans and metrics per server instance                      | no; not per workflow       | none; `@noemata/views/scheduler` |

## Definitions

Author workflows under `workflows.<name>` in a `*.workflows.json` file, or under `workflows` in a `*.frame.json` file. The `*.workflows.overrides.json` file overrides workflow definitions. Authored fields:

- `title` (required) and `description`, a one- or two-sentence summary.
- `guide`: Markdown or `{ use: { ref, params } }` naming a block template. Relative paths in `block` cells and `{ use }` refs resolve against the defining file. Detection pages do not load guide template files in advance, so use `@block/use_lazy` or `@expr/use_lazy` for template refs inside guide cells. A `{ use }` guide template loads with the files it references, so it uses `@block/use` and `@expr/use`. Guides receive `instance_key` and `workflow` (the workflow's row from `@expr/from_workflows`). On an instance page, `instance_key` is that page's key. On a workflow page, it is the key of the only instance in the **Instances** table. In the rule drawer, it is set only when all matching events have the same non-null `target_key`. Otherwise, `instance_key` is `null`. See the instance page in `@frames/+/detections/README.md` for templates that read instance data.
- `enabled` (required): `false` stops scheduling.
- `schedule` (required): `false`, or `{ every, window?, delay?, catch_up?, phase?, timezone? }`. `every` is a duration such as `5m` or a calendar cadence (`{ day: { at } }`, `{ week: { on, at } }`, `{ month: { on, at } }`).
- `timeout`, capped at the cadence interval.
- `version`, default `1`.
- `execute` (`{ steps }`, `{ detect }`, or a detector kind as the key) or `use` (a template ref with `params`).

`@expr/from_workflows` returns resolved workflow definitions, including disabled and unscheduled ones. `filter.paths` and `filter.owner` (`self` or `subtree`, relative to the route the expression runs on) select the files it reads, and `where`, `order_by`, and `limit` apply to the rows. Route scope does not apply. The columns are `Ref`, `Name`, `Path`, `FrameId`, `Route`, `OwnerFrameId`, `Local`, `Enabled`, `Change`, `Title`, `Description`, `Guide`, `GuideBlock`, `Kind`, `Detection`, `Stateful`, `Scheduled`, `Schedule`, `IntervalMs`, `Definition`, and `Error`. A row has `Error` set when its workflow file failed to load or its workflow failed to resolve or validate; see `@frames/@noemata/docs/pages/expressions/queries.md`.

- A workflow in a local file has a ref under `@frames/.local/…`. `FrameId` and `Route` hold the frame id and route of the frame of the defining file, and `OwnerFrameId` holds its owner. Run records carry the same values in `WorkflowFrameId`, `WorkflowRoute`, and `OwnerFrameId`.
- A view table cannot use `@expr/from_workflows` as its source. Join the expression inside a query to add workflow metadata: `"inner_join": { "from": { "@expr/from_workflows": {} }, "as": "catalog", "on": "WorkflowRef = catalog.Ref" }`.
- `@expr/from_workflows` does not return calendar cadence fields, `delay`, `window`, `phase`, `timeout`, `version`, the hash, or the template ref.

## Current state

A workflow stores state under `<folder of the defining file>/.shared/workflows/<file name>/<name>/`.

- **Current record:** `{ workflow_ref, last_attempted, updated_at_ms, version, state: { created_at_ms, content_hash, byte_length } | null }`. `last_attempted` is the occurrence cursor. ClickHouse Keeper stores the record at `r:<state directory>schedule.json` in the `<database>.<namespace>_coordination` KeeperMap table. Without Keeper, the coordinator stores it in `.data/coordination/`.
- **Carried state:** `<state directory>state-<ms>-<hash>.bin`. Runtime keys include `noemata.alert` (alert level, fire time, and evaluation history per instance), `noemata.seen`, `noemata.value_change`, and `noemata.changes`.
- **Leases:** The coordinator holds `wf-chain:<ref>` for a stateful workflow. The instance-level `noemata.scheduler.leases.held` gauge reports these leases.
- Frames cannot read workflow state. The frame store excludes `**/.shared/**`; `@expr/workflow_state` is available only inside a run.

## Run records (`noemata.workflow.run`)

The server emits one record when each execution slice finishes. The record uses the `noemata.workflows` scope and the server resource (`service.namespace = 'noemata'`). All attributes in the table are log attributes:

| Attribute                                  | Value                                                                 |
| ------------------------------------------ | --------------------------------------------------------------------- |
| `noemata.workflow.ref`, `.hash`, `.run_id` | Identity of the workflow, its definition and the run.                 |
| `noemata.workflow.occurrence`              | ISO occurrence time.                                                  |
| `noemata.event.id`                         | Dedup identity; includes the outcome.                                 |
| `noemata.workflow.frame_id`, `.route`      | The workflow frame; absent without one.                               |
| `noemata.component`                        | `workflow`.                                                           |
| `run.outcome`                              | `completed`, `failed`, `aborted`, or `yielded`.                       |
| `run.trigger`                              | `schedule`.                                                           |
| `run.phase_ms`                             | Milliseconds the schedule phase deferred the run past its occurrence. |
| `run.duration_ms`                          | Wall-clock milliseconds of the slice, from admission.                 |
| `run.evaluated_rows`                       | Rows in a completed detection's evaluation table; absent otherwise.   |
| `run.steps`                                | Completed steps.                                                      |
| `run.failed_step`, `run.error`             | Failed runs only.                                                     |

- A detector can yield during initialization. Each initialization slice emits a `yielded` record with the same run ID. The final slice emits a terminal record.
- A killed process can leave a run without a terminal record. The scheduler does not retry failed or crashed occurrences.
- The run record's `TraceId` and `SpanId` identify its `workflow.run` span. A scheduler pull can launch several runs, each with its own trace. Join each run record to its span by `SpanId`.
- Telemetry is the only run history. Workflows have no durable run directory.

## Run spans and a run's work

The `workflow.run` span uses the `noemata.workflows` scope. It carries `noemata.workflow.ref`, `.run_id`, `.occurrence`, `run.trigger`, `run.phase_ms`, `noemata.workflow.admission_wait_s` (seconds from admission to pipeline start), and `noemata.workflow.resumed` (`true` when the run resumes the continuation of an occurrence that an earlier run yielded). A run falls due at its occurrence plus `run.phase_ms`. A run with a workflow frame also carries `noemata.workflow.frame_id` and `noemata.workflow.route`. On completion, the span adds `noemata.workflow.hash`, `run.outcome`, and `run.steps`. The span does not carry `run.evaluated_rows`. Each scheduled run is a root span (`ParentSpanId` is empty) with one link to the `scheduler.pull` span that launched it. Every `scheduler.pull` span is a child of the `scheduler.tick` span of the latest tick, including a pull that starts after that tick span ended.

Child spans record the queries and storage operations performed during a run. They include ClickHouse statements (`@noemata/clickhouse`, with `noemata.db.query_id`), `noemata.in_memory_query`, `worker.task`, `journal.commit`, and `fs.*` calls. The `db_statements`, `workers`, and `file_store` views read these spans. `noemata.db.query_id` links a statement span to its `system.query_log` row, which reports CPU time.

## ClickHouse cost (`system.query_log`)

Each ClickHouse statement issued by a scheduled run sets `log_comment` to a JSON object with `app`, `component`, `workflow`, and `kind`. It also includes `service`, `instance`, and `environment` when configured. Example: `{"app":"noemata","component":"workflow","workflow":"<ref>","kind":"workflow","service":"<service>","instance":"<instance>","environment":"<environment>"}`.

The `clickhouse_cost` view exposes tagged rows as `noemata_queries`, derived from `queries` of `@clickhouse/views/queries`. The table includes `CpuMs`, `DurationMs`, `ReadRows`, `ReadBytes`, `WrittenBytes`, `ResultBytes` and `PeakMemoryBytes`. Its aggregates include `QueryCount`, `FailedQueryCount` (cancellations excluded), `CancelledQueryCount`, `FailureRate`, `CpuTimeTotal`, `DurationTotal`, `ReadBytesTotal`, `PeakMemoryMax`, `DurationP50` and `DurationP95`. The tag includes the workflow ref but not the run ID or workflow frame. Reading `system.query_log` requires `SELECT` permission. The table includes only statements run on the workspace's ClickHouse instance.

## Detection events and gauges

See `@frames/@noemata/docs/reference/record-conventions.md` for the full attribute lists. Workflow views use these detection records and gauges:

- Detection event names use `noemata.detection.<kind>`. Scope attributes identify the workflow with `noemata.workflow.ref`, `.title`, `.step` and `.hash`. Log attributes include detection identity (`noemata.detection.instance`, `.key`, `.label`, and `.group.<column>`), alert fields such as `noemata.alert.transition`, `.state` and `.level`, the described frame in `noemata.frame_id` and `noemata.route`, and the workflow frame in `noemata.workflow.frame_id` and `noemata.workflow.route`.
- Detection records use the observed subject's resource. `ServiceName` identifies the subject. Filter these records with `ScopeName = 'noemata.workflows'`; `ServiceNamespace` does not identify them.
- Default gauges include `noemata.threshold.value`, `noemata.burn_rate` (with `noemata.burn_rate.window_seconds`), `noemata.burn_rate.max`, `noemata.burn_rate.budget_remaining` and `noemata.alert.level`. `noemata.alert.level` reports the level rank (1 info, 2 warning, 3 critical) on each evaluation while the alert is firing. It emits one final `0` when the alert resolves. Gauge points carry the detection identity, group columns, and the described and workflow frames.

## Scheduler telemetry (per instance)

These signals describe a server instance and carry no workflow ref:

- Spans `scheduler.tick`, `scheduler.pull`, `scheduler.renew`, `scheduler.resume_scan`, `scheduler.housekeeping`, `journal.*` and `coordination.*`.
- Gauges `noemata.scheduler.runs.inflight`, `.runs.pending`, `.capacity` and `.leases.held`.
- Counter `noemata.scheduler.ticks` by `noemata.scheduler.tick.outcome`.
- Histograms `noemata.scheduler.tick.duration` and `noemata.workflow.run.duration`. The run histogram's only attribute is `noemata.workflow.run.outcome`.
- Counters `noemata.workflow.delivery.dropped.batches`, `.dropped.records` and `.failures` for record delivery.

The `@noemata/views/scheduler` view reads these signals. The signals have no frame scope.

## `@core/views/workflows`

The view imports `logs`, `traces`, `metrics_gauge`, and `frame_detections`. It also imports `noemata_queries` from `@noemata/views/clickhouse_cost`; the cost view's `FailureRate` is exposed as `RunFailureRate`. The log, trace, and gauge imports provide frame and workflow fields. `frame_detections` provides detection fields, including `WorkflowRef`.

| Table                      | Rows                                                                          | Scalars and aggregates                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| -------------------------- | ----------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `workflow_runs`            | One per run record                                                            | `WorkflowRef`, `WorkflowPath`, `WorkflowName`, `WorkflowHash`, `WorkflowFrameId`, `WorkflowRoute`, `OwnerFrameId`, `RunId`, `Occurrence`, `Outcome`, `Trigger`, `PhaseMs`, `RunDurationMs`, `EvaluatedRows`, `Steps`, `FailedStep`, `Error`, `ErrorCause`, `IsCompleted`, `IsFailed`, `IsAborted`, `IsYielded`, `IsFinished`; `RunCount`, `FailureCount`, `AbortCount`, `YieldCount`, `RunFailureRate`, `LastRunAt`, `LastOutcome`, `LastRunDurationMs`, `LastPhaseMs`, `LastFailureAt`, `LastError`, `LastEvaluatedRows`, `RunDurationAvg`, `RunDurationP95`, `RunDurationMax`, `RunTimeTotal` |
| `workflow_run_spans`       | One per `workflow.run` span                                                   | `WorkflowRef`, `WorkflowName`, `WorkflowHash`, `WorkflowFrameId`, `WorkflowRoute`, `OwnerFrameId`, `RunId`, `Occurrence`, `Outcome`, `PhaseMs`, `Steps`, `AdmissionWaitS`, `Trigger`, `Resumed`, `StartLatenessS` (seconds from the due time, `Occurrence` plus `PhaseMs`, to the span start), `DurationMs`; `RunSpanCount`, `AdmissionWaitP95`, `SpanTimeTotal`                                                                                                                                                                                                                                |
| `workflow_queries`         | One per tagged `system.query_log` row                                         | The `noemata_queries` columns plus `WorkflowName`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `workflow_alerts`          | One per alert transition from a workflow                                      | The `frame_detections` columns (`Transition`, `State`, `Level`, `FiredAt`, …) plus `DetectionKey`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `workflow_health_alerts`   | The `workflow_alerts` rows of the four `@noemata` workflow-health rules       | `MonitoredRef`, the ref of the workflow an alert describes. No route scope applies                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `workflow_readings`        | Timeseries of the gauges a workflow emits; no route scope applies             | `WorkflowTitle`, `WorkflowStep`, `DetectionKind`, `DetectionName`, `Instance`, `DetectionKey`, `InstanceKey` (`DetectionKey`, or `~` when empty), `FrameId`, `Route`, `WorkflowFrameId`, `OwnerFrameId`, `SubjectFrameId`, `FiredAt` (`noemata.alert.fired_at`), `LevelSince` (`noemata.alert.level_since`), `IntervalSeconds` (`noemata.workflow.interval_seconds`), `BurnWindowSeconds`; measures `AlertLevel` (latest × max), `FiringInstances` (latest `Value > 0` × sum), `ThresholdValue`, `BurnRate`, `BurnRateMax` (latest × max), `BudgetRemaining` (latest × min)                     |
| `frame_workflow_readings`  | The `workflow_readings` points with route scope                               | The `workflow_readings` columns and measures                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `workflow_health_readings` | The `noemata.alert.level` points of the four `@noemata` workflow-health rules | `MonitoredRef`, the ref of the workflow an alert describes. No route scope applies                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |

- `RunCount`, `RunFailureRate` and duration aggregates include finished runs. `RunTimeTotal` also includes yielded slices.
- Changing a workflow hash does not create a new `workflow_readings` series.
- `ErrorCause` is `Error` without its `Workflow step N failed:` and `… DB::Exception:` prefixes, cut before `in scope` and `(while …`, at most 160 characters.

## `workflow_states`

`@frames/@core/workflows.templates.json#/expr/workflow_states` is an `@expr/query` with one row per workflow in its `workflows` param, including workflows without a run. Pass an `@expr/from_workflows` expression as `workflows`: `{ "@expr/use": { "ref": "…#/expr/workflow_states", "params": { "workflows": { "@expr/from_workflows": { "filter": { "owner": "subtree" } } } } } }`. The query reads `workflow_runs` and `workflow_health_alerts`, so the frame must import both.

- `IntervalMs` is the duration schedule from `@expr/from_workflows`. `LagMs` is the time from the occurrence the latest run evaluated to that run's record. `Lagging` is true for an enabled interval workflow whose `LagMs` exceeds two intervals.
- `State` uses this priority:
  1. `invalid` when the catalog row has an `Error`: the workflow file failed to load, or the workflow failed to resolve or validate.
  2. `off` when the workflow is disabled.
  3. `failing` when `workflow_failing` is firing or the last run failed.
  4. `silent`, `slow`, or `noisy` when the matching workflow-health rule is firing.
  5. `not in range` when the workflow is scheduled and has no run in the selected range.
  6. `ok` in all other cases.
- `StateRank` orders states from 0 (`invalid`) through 7 (`off`). `Tone` maps states to `critical`, `warning`, `info`, `neutral`, or `ok`; `invalid` is `critical`.
- `Error` is the catalog row's `Error`. `Enabled`, `Scheduled`, `Detection`, and `IntervalMs` are NULL for an `invalid` row. `Title` is the workflow's `Name` when the row has no title.
- The table matches workflow-health alerts by `MonitoredRef`. `workflow_health_readings` disables automatic route scoping because the rules emit under `@noemata`. A rule fires when its latest `noemata.alert.level` point in the selected range is above 0. Without workflow-health rules, states are `failing` (from the latest run), `not in range`, `ok`, or `off`.
- `FrameId` and `OwnerFrameId` are the `WorkflowFrameId` and `OwnerFrameId` of the latest run, or the `FrameId` and `OwnerFrameId` of `@expr/from_workflows` for a workflow without a run.
- `Description` is the authored value, or `''` when omitted.
- Other columns: `Ref`, `Name`, `Title`, `Pack`, `Enabled`, `Scheduled`, `Detection`, `RunCount`, `FailureCount`, `RunFailureRate`, `LastOutcome`, `LastError`, `LastRunAt`, `DurationP95`, `PhaseMs`, `RunTimeMs`, `RowsTotal`, and the labels `RunTimeLabel`, `P95Label` and `FailedShareLabel`.

## The `workflows` section of `+/detections`

- **Workflow list:** `workflow_states` over `@expr/from_workflows` with `owner: "subtree"`, so it lists workflows owned by the host frame and the frames below it. The State column shows a status badge. The grid groups workflows by `FrameId`; the table sorts by `StateRank` and most recent run.
- **Runs:** the stat counts finished runs by `Outcome` from a `workflow_runs` timeseries. Its caption gives the failed-run count. The failure table groups runs by `ErrorCause`. Selecting a cause opens a drawer with failure counts over time, the latest error message, affected workflows, and paginated failed runs. Failed-run links open `+/detections/workflows/{WorkflowName}/runs/{WorkflowRunId}` under the workflow's owner. Run records contain an error message but no stack trace.
- **CPU:** the page reads `workflow_queries` by `WorkflowRef`, joins those rows to the workflow list in memory, and shows query CPU time per day. The caption gives average cores and bytes read.
- **Firing:** counts the instances per `WorkflowRef` whose last `noemata.alert.level` point in the selected range is above 0. The stat links to `+/detections` under the host frame.
- **Row link:** `<OwnerFrameId>/+/detections/workflows/<Name>`. Workflows owned by the workspace root link to `+/detections/workflows/<Name>`.
- **Cost:** each `workflow_runs` query reads every `otel_logs` row in the selected window. Run records occur in almost every granule. Live measurements show 3.0 million rows read in 2.6 seconds over four hours on `@opentelemetry`, and 16 million rows in about 10 seconds over 24 hours.

## The workflow page

`+/detections/workflows/{WorkflowName}` displays one workflow in the owning frame. Its frame imports `@core/views/detections`, `workflow_runs`, `workflow_health_alerts`, and `workflow_queries`.

- **Workflow panel:** the `workflow_states` row with the description as the title's tooltip, the state badge, owning frame, defining file, schedule, latest run, and run lag. Schedule labels are `every <interval>` for duration schedules, `calendar schedule` for calendar cadences, and `not scheduled` when `schedule` is `false`.
- **Runs:** finished runs by `Outcome` in the selected range. The caption reports failed and aborted runs plus yielded slices.
- **Firing at range end:** instances whose last `noemata.alert.level` point in the selected range is above 0. The chart counts non-resolved records in the selected range.
- **Run duration p95 and worst lag:** finished runs in the selected range. Lag is the difference between the record time and `Occurrence`.
- **Rows evaluated:** `EvaluatedRows` of the latest completed run in the selected range, with the per-bucket maximum as a line and the maximum per completed run as the caption. Zero means the rule found no data to evaluate.
- **Query cost:** daily CPU time from `workflow_queries` rows with this workflow's `WorkflowRef`. The stat shows its no-data state when the workflow has no run in the range.
- **Guide:** `@core/workflows.templates.json#/block/guide_panel` renders the route workflow's `GuideBlock` with `@block/from_block_json`, beside the workflow panel and six stats. `content_overflow: "fade"` clips longer guides. The "Open guide" button opens the full guide in an extra-large drawer. The panel shows "No guide for this workflow." when the workflow has no guide. The drawer passes the sole **Instances** row's `TargetKey` as `instance_key` and renders the guide in the frame observed by that instance's records. The clipped panel renders prose only.
- **Detections:** the workflow's detection records in a timeline rail. Captions use `InstanceKey`, or the observed frame when the workflow has one instance. Markers link to the instance page. Captions open matching events in a drawer; modified clicks open the instance page.
- **Instances:** instances that fire at the end of the selected range or have a record in it. The table joins the gauge points with the records by `WorkflowRef` and `Instance`. An instance is flapping after three fired or escalated records in the range. Select a row to open `+/detections/workflows/{WorkflowName}/instances/{InstanceKey}` under the owning frame.
- **Runs table:** run records, newest first, with outcome, duration, lag, evaluated rows, and `ErrorCause`. The `runs` URL state filters the table to failed runs. Select a row to open the run page.
- `@expr/from_workflows` omits the workflow description, detector kind, calendar cadence, and definition.

## The run page

`+/detections/workflows/{WorkflowName}/runs/{WorkflowRunId}` displays one workflow run. Its frame imports `@core/views/detections`, `workflow_runs`, `workflow_run_spans`, and the OpenTelemetry `traces` table. `run_trace` reads `traces` with `disable_auto_scope`. Spans below a `workflow.run` span carry no frame or run attributes.

- **Run and Work panels:** the run record supplies outcome, occurrence, lag, duration, schedule phase, trigger, completed steps, failed step, and evaluated rows. Lag is record time minus occurrence. Admission wait comes from the `workflow.run` span. Record counts include yielded slices.
- **Error:** the `run.error` attribute for a failed run. Run records contain no stack trace. The panel is absent when the run has no record or no error.
- **Trace:** a waterfall rooted at the `workflow.run` span named by the latest record's `SpanId`. It shows five levels of child spans and reads at most 2,000 spans. Select a span to open the `span_detail` block from `@opentelemetry/spans.templates.json`. The panel is absent when the run has no spans.
- In one measured run, the waterfall showed 219 spans across its first five levels; levels six and seven contained 5,441 spans. The Trace panel title links to `@opentelemetry/traces/{TraceId}` for the full trace.
- Each yielded slice has its own `workflow.run` span. The waterfall shows the slice for the latest record.
- **Detection records:** `detections` rows with this `RunId`, newest first. Select a row to open its instance page.
- The page uses the selected time range. Empty panels appear when the run has no record in that range.

## Scoping on the routes

- `+/detections/workflows` includes rows whose `WorkflowFrameId` is the host frame or a frame below it: `_host_frame_id = '' OR WorkflowFrameId = _host_frame_id OR startsWith(WorkflowFrameId, concat(_host_frame_id, '/'))`. At the workspace root, the route includes every row, even rows without a frame.
- The workflow definition uses `@expr/from_workflows` with `owner: "subtree"` on the list route and `owner: "self"` plus `where: "Name = {WorkflowName:String}"` on the workflow route. The expression does not apply the page time range, ambient filters, or route scope.
- The core pack page at `+/detections` shows detections and workflows from every frame. Pack-specific inherited pages set their own detection and alert-reading frame filters.
- `+/detections/workflows/{WorkflowName}` includes run rows where `OwnerFrameId = _host_frame_id` and `WorkflowName = {WorkflowName:String}`. A workflow in a `+` layer, such as `@clickhouse/+/detections/x.workflows.json`, therefore appears under `@clickhouse/+/detections/workflows/x`.
- `+/detections/workflows/{WorkflowName}/runs/{WorkflowRunId}` filters by `RunId = {WorkflowRunId:String}`.
- The workflow and instance routes import `frame_workflow_readings` as `workflow_readings`. Firing state follows route scope: the owning frame and workflow name on the workflow route, plus `InstanceKey` on the instance route.
- `workflow_health_alerts` sets `disable_auto_scope`; its rows always come from the `@noemata` frame.
- `workflow_queries` has no frame id and sets `disable_auto_scope`. The routes do not apply frame filters to it. To scope rows on a page, filter by workflow refs from `workflow_runs`: `WHERE WorkflowRef IN (SELECT WorkflowRef FROM workflow_runs)`. The `workflow_runs` subquery applies the route scope. The query excludes workflows without a run record in the selected period.

## Limits

- Noemata deployments that export to the same collector or ClickHouse write to the same tables. Workflow refs can repeat across deployments. Separate run records and spans by `ServiceInstanceId` or `DeploymentEnvironment`. Separate `workflow_queries` by `EmitterInstance` or `DeploymentEnvironment`. Detection events with an `entity` use the subject's `service.*` attributes and do not identify the emitting instance.
- Workflows without a run have no run record. Use `@expr/from_workflows` to list definitions, then join in the run history.
