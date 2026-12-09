# Noemata core

The CLI installs this pack in every project. The integration install restores managed files from the CLI distribution. Store custom changes in `.overrides.json` overlays.

The core pack installs two directories:

- `@frames/@core/` contains Noemata's views and templates.
- `@frames/+/` is the root layer of inherited routes. A route such as `+/detections` can render as `services/checkout/+/detections`. User-added files remain tracked.

## Templates

`detections.templates.json#/block/caption_feed` renders a drawer’s matching detection events as a latest-first feed. Pass the normalized event table as `events`; its rows link to detection instance pages. Name each use with its own `id`.

`detections.templates.json#/block/frame_rail` renders the **Alerts and changes** rail on the landing page of every pack and on the OpenTelemetry entity pages. The host frame imports `detections` and `alert_readings` from `@core/views/detections`. `frame` names the frame whose `+/detections/alerts` section the title links to. `where` is an optional SQL predicate over the rows, such as a condition on `subject_frame_id`. `compact` draws alerts and changes on one untitled row and makes the rail 14r shorter; the Claude Code, Codex, Vitest, and OTel Collector pages use it. The block binds `caption_events` to at most 500 rows of `#/expr/rail_events`, firing alerts first, and renders `#/block/detections_rail`.

`detections.templates.json#/expr/rail_events` returns the rail rows of the host frame: every `detections` record that is not a recommendation and does not open an alert window, plus one window per episode of `#/expr/alert_episodes`. It adds `subject_frame_id`, `is_firing`, and an empty `lane` to the columns `#/block/detections_rail` reads.

`detections.templates.json#/block/detections_rail` renders the rail from rows it reads as `caption_events` from context. Pages whose rows need another source, such as the Kubernetes pages and the ClickHouse table and query pages, bind `caption_events` themselves. Each row contains `at`, `resolved_at`, `is_window`, `row`, `rule`, `event`, `kind`, `rank`, `severity`, `detail`, `before_value`, `after_value`, `owner`, `target_workflow`, `target_key`, and `shown_at`. Reading rows by name lets the rail show its full-height loading skeleton while the query runs. A query passed as a template parameter delays rendering until it resolves. The title links to `entity_frame/+/detections/alerts`. Selecting a rule label opens `detections.templates.json#/block/rule_drawer`. A badge beside the title counts new and firing alerts among the rows: a new alert has `is_window` set and an `at` inside the range, and a firing alert has `is_window` set and a null `resolved_at`. The badge reads `none firing` when no alert is firing and takes the color of the highest firing severity. `compact` draws the `lane` column as the only row.

`detections.templates.json#/block/rule_drawer` shows events for one rule label. It reads `caption_events` and the label row's `rule`, `rule_name`, `owner_frame_id`, and `has_workflow` values from context. The **Instances** rail shows instances on one 30r track, with one caption per instance. Captions use `target_key`, the event label when the key is null, and the rule name when the key is `~`. Captions and markers link to the instance page. When `has_workflow` is true, the drawer shows workflow facts above the rail and the workflow guide below it. The guide receives `instance_key` only when all matching events have the same non-null `target_key`; it then renders inside the frame those instance records observe. Otherwise, `instance_key` is null. The **What changed?** rails on the `@noemata` scheduler, server, and UX pages use this drawer.

## Views

| View                     | Tables                                                                                                                                                                             | Imported by                                                                                                 |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `@core/views/workflows`  | `workflow_runs`, `workflow_run_spans`, `workflow_queries`, `workflow_alerts`, `workflow_health_alerts`, `workflow_health_readings`, `workflow_readings`, `frame_workflow_readings` | `+/detections/workflows`, `+/detections/workflows/{WorkflowName}`, the `@noemata` pages, `@block/workflows` |
| `@core/views/database`   | `rollup_targets`, `stored_columns`, `rollup_inserts`                                                                                                                               | `+/manage/resources`, `@noemata/resources`                                                                  |
| `@core/views/detections` | `frame_detections`, `detections`, `detection_alerts`, `detection_changes`, `detection_recommendations`, `all_frame_alert_readings`, `alert_readings`                               | `+/detections`, `@opentelemetry/views/combined`, the `@clickhouse` pages                                    |

`workflow_run_spans` defines `ScheduledRunCount`, which counts initial scheduled runs. The view declares no start-timeliness SLI because the lateness bound depends on the deployment and view scalars cannot use SQL placeholders. To add one, declare a good counter and SLI with a literal bound in a `@core/views/workflows.frame.overrides.json` overlay. The `@noemata` pack README shows an equivalent page-load SLI.

`@core/views/database` reads Noemata resource metadata from the ClickHouse
system tables. `ResourceRef` on `rollup_targets` and `stored_columns` removes
the rollup variant suffix from a declaration, producing the resource catalog's
`Ref` (`<path>#<key>`). `DeclarationName` on the same tables is the `<key>`
part; `+/manage/resources/{ResourceName}` maps its route param to it, so the
navigation lists the host's resources with installed objects.

`_deployment_name` filters rollup targets to the current deployment's
database. Stored columns remain unfiltered because their shared source tables
record no deployment. `rollup_inserts` covers the rollup views of every
database, because another deployment's rollup on a shared source table adds
its time to the same inserts; `InDeployment` selects this deployment's.

- `rollup_targets` (`system.tables`) lists rollup tables whose comments name a
  declaration. It includes `Declaration`, `ResourceFrameId`, `RollupName` (the stable
  name), `StoredBytes`, and `StoredRows`.
- `stored_columns` (`system.columns`) lists `__nm_*` columns whose comments
  name a declaration. It includes `StoredExpression` and `CompressedBytes`.
- `stored_columns` carries `InCurrentDatabase`: whether the column's table is
  in the connection's current database, where an unqualified view table name
  resolves.
- `rollup_inserts` (`system.query_views_log`) lists the executions of rollup
  materialized views, one row per view and insert. It drops a row only when
  `ProfileEvents` is empty and duration, read rows, written rows, and peak
  memory are zero. Async inserts over the native protocol also log a placeholder
  row per view under the client insert; counting the placeholder would count
  the execution twice. Each row includes `RollupDatabase`, `InDeployment`,
  `InsertQueryId` (the flush or sync insert, empty for a ClickHouse log
  flush), `InsertMs`, `InsertReadRows`, `InsertWrittenRows`,
  `InsertPeakMemory`, and `InsertFailed`. Aggregates include `InsertSeconds`,
  `InsertCount`, `InsertMsAvg` (time per execution), `FailedInsertCount`, and
  `SourceRows`.

- `RollupTarget` in `rollup_targets` and
  `concat(Database, '.', TableName, '.', ColumnName)` in `stored_columns` match
  the `RollupTargetsRead` and `StoredColumnsRead` on `noemata_queries`
  (`@noemata/views/clickhouse_cost`). ClickHouse does not attach comments to
  projections, so projection reads cannot be matched to a declaration.
- `@core/manage.templates.json#/expr/resource_plan_reads` attributes reads to
  declarations from `ResourceRefs` on `statement_costs`
  (`@noemata/views/db_statements`). `ResourceRefs` contains declaration refs
  from the statement span's `noemata.db.resources` attribute.
  `#/expr/resource_reads` sums the result by declaration.
  `#/expr/stored_resources` reads storage sizes from
  `rollup_targets` and `stored_columns`. See `+/manage/README.md` for the
  output columns.

`resource/analyze` uses plan demand records to identify declarations that
answer plans and attribute their executions to pages or workflows. In
`@core/manage.templates.json`, `#/expr/analysis_demands` reads the latest
`plan_demands` record for each plan. `#/expr/query_costs` groups the
deployment's `statement_costs` rows once, and a page binds the rows as
`query_costs`.
`#/expr/analysis_executions` returns the deployment's executions from that
binding. `#/expr/host_analysis_executions` returns executions of pages under
the host route. `#/expr/workflow_analysis_executions` returns executions of
workflows under the host route. Each expression returns fields accepted by
the command's `executions` option.
`#/expr/analysis_answers` joins the command result in `analysis` with the
resource catalog in `all_resources`, adding `OwnerFrameId` and `KindLabel`.
`#/block/workflow_resources` lists the stored columns and rollups that answer
workflow plans. See `+/manage/README.md` for page behavior.

Queries against the system tables require `SELECT` on `system.tables`,
`system.columns`, and `system.query_views_log`.

See `@frames/+/detections/workflows/README.md` and `@frames/+/detections/README.md` for the source data behind these tables.

## Templates

| Template                                                   | Output                                                                                                                                                                                                                                                                         |
| ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `@core/workflows.templates.json#/expr/workflow_states`     | One row per configured workflow with its run history and state                                                                                                                                                                                                                 |
| `@core/workflows.templates.json#/block/guide_panel`        | The guide of `workflow_ref` for `instance_key`, rendered inside the `subject` frame when given, clipped to the panel, with an "Open guide" drawer                                                                                                                              |
| `@core/workflows.templates.json#/expr/workflow_facts`      | The first row of `states`, with `File`, `FrameLabel`, `ScheduleLabel`, `LagLabel`, and `DescriptionLabel` added                                                                                                                                                                |
| `@core/workflows.templates.json#/block/state_badge`        | The status badge of the `wf` row in context                                                                                                                                                                                                                                    |
| `@core/workflows.templates.json#/block/facts_list`         | The name, owning frame, file, schedule, last run, and lag of the `wf` row in context                                                                                                                                                                                           |
| `@core/workflows.templates.json#/block/workflow_details`   | The `facts` or `guide` section for `workflow_name`, rendered on the workflow route under `owner_frame_id`                                                                                                                                                                      |
| `@core/workflows.templates.json#/expr/instance_subject`    | The frame ID observed by records for `instance_key` and `workflow_ref`, as `FrameId`; empty when the key is null, no record is in range, the records observe the owning frame, or their `ObservedRoute` differs from the workflow's current route                              |
| `@core/detections.templates.json#/expr/detection_group`    | The value of the `group_by` column named by `name` for the current `workflow_ref` and non-null `instance_key`, as `Value`; an empty `Value` when `instance_key` is null                                                                                                        |
| `@core/detections.templates.json#/expr/firing_windows`     | The firing windows of the `workflow_ref` and `instance_key` in context: `Start`, `End`, `Label`, and `Severity`                                                                                                                                                                |
| `@core/detections.templates.json#/expr/detection_changes`  | The change records of the `workflow_ref` and `instance_key` in context: `At`, `Label`, `Before`, and `After`                                                                                                                                                                   |
| `@core/detections.templates.json#/expr/detection_readings` | The readings of the metric named by `metric` for the `workflow_ref` and `instance_key` in context: `At`, `Value`, and `WindowSeconds`                                                                                                                                          |
| `@core/detections.templates.json#/expr/alert_episodes`     | One row per alert episode with `noemata.alert.level` readings in the range: `SubjectFrameId`, `Rule`, `Level`, `FiredAt`, `EndedAt`, and `Status` (`firing`, `resolved`, or `stale`)                                                                                           |
| `@core/detections.templates.json#/block/overview`          | The Overview section of `+/detections`                                                                                                                                                                                                                                         |
| `@core/detections.templates.json#/block/alerts`            | The Alerts section of `+/detections`                                                                                                                                                                                                                                           |
| `@core/detections.templates.json#/block/alerts_rail`       | Alert timeline grouped by observed frame and workflow. Alerts whose `noemata.alert.level` readings continue into the range appear as windows. A caption drawer shows the workflow guide when its alerts belong to one workflow                                                 |
| `@core/detections.templates.json#/block/open_map`          | Waffle of firing alert instances. Alerts that would form a group of one under the selected grouping appear in `Other`. Group labels link to a frame's `+/detections` page or a workflow page when the group identifies one destination. A cell drawer shows the workflow guide |
| `@core/detections.templates.json#/block/workflows`         | The Workflows section of `+/detections`                                                                                                                                                                                                                                        |
| `@core/detections.templates.json#/block/failure_causes`    | Failed runs grouped by cause, with a drawer per cause                                                                                                                                                                                                                          |
| `@core/detections.templates.json#/block/workflows_table`   | Workflow list with state, runs, and firing instances. A switch filters by All, Failing, Silent, Slow, Noisy, or Invalid; each option shows its workflow count. Rows show the frame or validation error below the workflow name                                                 |

## Inherited routes

Noemata resolves these routes beneath workspace frames. `+/detections` shows detection events and workflow status.

| Route                                                           | Page                                                                                                                                                                                                                                                                                                                                                                                                              |
| --------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `+/detections`                                                  | Shows alert and change timelines, open recommendations, firing alert instances, workflow status, the workflow list, and run failure causes for the current frame. The `alerts` section at `+/detections/alerts` lists alert transitions, firing instances, and flapping instances. The `workflows` section at `+/detections/workflows` shows workflow state, run history, ClickHouse CPU use, and failure causes. |
| `+/detections/workflows/{WorkflowName}`                         | Shows one workflow's state, schedule, run history, detection records, and instances.                                                                                                                                                                                                                                                                                                                              |
| `+/detections/workflows/{WorkflowName}/runs/{WorkflowRunId}`    | Shows one workflow run's outcome, timing, trace spans, and detection records. `WorkflowRunId` is `noemata.workflow.run_id`.                                                                                                                                                                                                                                                                                       |
| `+/detections/workflows/{WorkflowName}/instances/{InstanceKey}` | Shows one detection instance's state, gauge readings, transitions, and record history. `InstanceKey` is `noemata.detection.key`; `~` identifies an ungrouped instance.                                                                                                                                                                                                                                            |

See the `Inherited routes` section of the frame schema reference.
