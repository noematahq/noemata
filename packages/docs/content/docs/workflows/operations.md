---
title: 'Operating workflows'
description: 'Scheduler reads, current workflow state, best-effort run history, and deployment requirements.'
---

## Upgrade compatibility

Run `noemata upgrade --dry-run` with the operator's database credentials before
upgrading an initialized workspace. `noemata upgrade` displays the full workspace publication and asks for approval
before applying storage DDL, enabled resources, and file changes. Existing
unpublished edits and repairs are included. Deploy
compatible builds to connected instances; the command does not restart services.
Run it separately in each workspace. Use the CLI when the browser cannot serve
an older revision.

The command preserves workflow state paths. A migration that moves a workflow
between files must account for its schedule, payload, continuation, and alert
state. Such moves need a dedicated migration; validation does not establish
that moving state is safe while schedulers run.

## What the scheduler reads

The scheduler starts only when `workflows.enabled: true` is set in the deployment
config (`noemata.json` for CLI-managed instances). The default is `false`.
Setup offers `true`, or `false` for a checkout that drafts on disk against a
deployment in the store. Setup keeps a previous decline, and under `fs: local`
it asks which workflows to run. Changing either setting requires a server
restart. Individual workflow enablement still applies.

The server process selects HTTP serving and scheduling independently:

| Server configuration                                   | Components                         |
| ------------------------------------------------------ | ---------------------------------- |
| `api.server.enabled: true`, `workflows.enabled: false` | API and browser UI                 |
| `api.server.enabled: false`, `workflows.enabled: true` | Scheduler                          |
| Both enabled                                           | API, browser UI, and scheduler     |
| Both disabled                                          | No serving or scheduling component |

For a scheduler process, set `NOEMATA_API_SERVER_ENABLED=false` and
`NOEMATA_WORKFLOWS_ENABLED=true` in the server's environment. These override the
server configuration loaded at startup. API TLS, session storage checks, and UI
assets are used only when HTTP serving is enabled. Scheduling still requires a
supported coordination backend. Scheduled workflows run as the database instance identity. A scheduler startup
failure stops the process and closes any API that already started.

A scheduler process runs until it receives `SIGTERM` or `SIGINT`. The scheduler
does not open an HTTP port, so HTTP liveness and readiness probes fail. If the
configuration does not support scheduling, such as when no coordination backend
is available, a scheduler-only process logs the reason and exits with a
non-zero code. A process that also serves the API logs the reason and keeps
serving.

`workflows.selection` decides which workflows the scheduler runs:

- `non_local` — the shared workflows of the published revision. An edit takes effect once `noemata publish` makes it part of a revision.
- `local` — workflows defined in local folders (`.local/`, `ben.local/`). `fs: local` reads the workspace directory. `fs: remote` reads the database instance identity's draft, or the project directory when `disk: true`. Saved edits take effect at the next occurrence. Each workflow has an instance-scoped ref. A local file does not create a second variant of a shared workflow.
- `all` — both.

The default is `all` under `fs: local`, `local` under `fs: remote` with `disk: true`, and `non_local` under other `fs: remote` configurations. Under `fs: remote`, scheduling rejects `all` and rejects `local` without `disk: true`. The scheduler reads workflow definitions again before each tick.

With `fs: remote` and `disk: true`, `local` reads local definitions from the project directory and shared definitions from the published revision. Workflow state files stay in the project directory. SQLite stores claims and leases under `.data/coordination/`. The scheduler reads the deployment head and published revision from the deployment.

Remote schedulers retain file contents by path and hash in an instance-identity
cache, with a 32 MiB content budget and a 4 MiB per-file limit. Unchanged
definitions reuse their listing within a tick and their contents across ticks.
Current-state reads refresh metadata before reusing contents. Conditional
writes and workflow-data durability checks consult storage. Cache budgets exclude
metadata, in-flight responses, and parsed frame objects. API and browser reads do
not use this scheduler cache.

**A disk draft can run local workflows with `selection: local`.** `non_local` schedules shared workflows and claims their occurrences. Use `noemata compose up --edit` to disable scheduling for one run.

`enabled: false` is configuration and stops scheduling. The scheduler
doesn't run a workflow with `schedule: false`.

The `+/manage/workflows` page lists workflows hosted by a route and its
descendants, with each workflow's last run in the selected time range. Select
**New workflow** to choose a template, enter workflow details, review the
proposed entry, and create it. For example, open
`services/checkout/+/manage/workflows` for that route, or
`+/manage/workflows` at the workspace root. The row drawer enables or disables
a workflow using the same file and overlay rules as
[`noemata workflow enable`](../reference/cli-commands.md#workflow). Changes to
shared workflows take effect on publish. The `+/manage` page counts workflows,
resources, connectors, and secrets hosted by the route and its descendants.
Its cards link to `+/manage/resources`, `+/manage/connectors`, and
`+/manage/secrets`. The resources and connectors pages let you enable or
disable entries. Each resource has a page at
`<host>/+/manage/resources/<name>` that shows its definition, publication
status, installed size, reads, answered plans, and the pages and workflows
that ran those plans. `+/manage/queries` lists plans that ran in the
selected range, and `+/manage/pages` groups page usage by route. Both lists show
runs, bytes read, CPU, and the number of disabled stored columns and rollups
that would answer each plan or page. Detail pages show costs, the answering resources,
and consumers or instances. Below its tables, `+/manage/workflows` lists the
stored columns and rollups that answer each workflow's plans. See
[Analyzing recorded statements](../accelerators/database-resources.md#analyzing-recorded-statements).
The secrets page shows whether each declared credential is available on the
host. It does not display credential values.

## Execution deadlines

In workflow SQL, use `fromUnixTimestamp64Milli(_time_end)` for comparisons
relative to the evaluation window. `now()` reads the database clock and does
not follow the evaluation window. Current system tables still describe
current state regardless of the requested window.

The execution budget starts when the workflow pipeline begins, after pool
admission and runtime binding. It covers workflow steps, including queries,
effects, and their downstream queue waits. Coordination, loading saved state,
pool admission, runtime binding, and publishing state do not consume this budget.
Shutdown and lease loss still cancel framework work. Run-history export is
best-effort and is not awaited.

Ticks start at least five seconds apart and never overlap. A tick lasting longer
than five seconds is followed by the next tick as soon as it finishes.
`workflows.max_concurrent_runs` defaults to 32 per server instance and bounds
admitted runs through state publication and lease release.
`workflows.commit_window` defaults to `25ms`. A completed run waits up to this
long for other runs to finish before the scheduler commits their state and
releases their leases together. Waiting runs keep their capacity slots. The
scheduler leases and admits successors together when those slots are released.
A longer window keeps each run's capacity slot longer. With `none`, the
scheduler batches only runs that finish in the same event-loop turn. Database
and worker budgets govern the work within each run. Configure
`db.clickhouse.max_server_connections` to limit shared database requests; it has
no explicit cap when omitted. Workflow requests share its FIFO queue with
foreground requests, so a larger run limit can increase foreground queue waits.

## Cooperative continuation

Detectors can finish a bounded initialization batch and yield their worker slot.
The scheduler publishes that batch's progress as current workflow state before
continuing. Intermediate progress updates and completed step outputs remain in
memory; a failed batch does not replace the last committed batch.

When initialization yields, the scheduler saves the completed steps and current
step progress. The next poll offers the same occurrence, which any scheduler
instance can admit. Each slice keeps the occurrence, run ID, and initialization
horizon. If a process stops after committing a yield and before the next slice
is admitted, another instance can resume the saved continuation under the same
occurrence and run ID. Admission consumes the continuation before a slice starts.
A slice that fails or is killed after admission is not retried; the next
scheduled occurrence resumes the last saved progress under a new run ID. A
Definition or borrowed-view changes discard incompatible progress. A
`noemata upgrade` that changes workflows also discards saved initialization
progress. Yields produce an info-level run record with `run.outcome: yielded`.

`appears`, `disappears`, and `value_change` seed in batches whose duration defaults
to the source frame's inherited `settings.default_timerange`, with a fifteen-minute
fallback. Set `initialization.max_source_range` for a shorter or longer batch.
Set `initialization: { "batch": false }` when a derived source requires its whole
horizon: current inventories, cross-boundary joins, ranking, or whole-window
aggregates. The runtime does not infer batchability from SQL.
Each unfinished batch persists its seed, processed boundary, and chosen batch
width before yielding. Continuation retains that width and the original horizon.
Counters and emitted records do not advance during initialization. Sighting
seeds preserve earliest/latest timestamps; value seeds preserve the latest value.
Batch duration limits the source time range, not query CPU, row count, or memory.

Each scheduled continuation receives a fresh execution timeout when its pipeline begins.
Burn-rate component maintenance also preserves its cumulative `catch_up.max_duration`
across source-batch continuations, excluding the time waiting for admission.
The timeout bounds an execution slice, not total initialization time. Online
validation follows continuations within its original overall timeout and does
not publish their state or emitted records.

## Workflow views

A workflow runs on the frame of its workflows file, the deepest frame at or
above the file. `foo.workflows.json` uses a frame at `foo`, then the frame of
its folder. `foo/index.workflows.json` uses a frame at `foo`, then the matching
`{Param}` frame, then the frame of its parent. A file's own name does not fill
a `{Param}` segment. Workflows with `execute` or `use` share the file's frame.
Run records include the frame ID in `noemata.workflow.frame_id` and the route
in `noemata.workflow.route`.

The owner of a workflow is the frame above the `+` segment of its workflow
frame, or the workflow frame itself outside a `+` layer. Workflow pages show a
workflow at `<owner>/+/detections/workflows/<name>`, so workflow names must be
unique among the workflows of one owner. Validation reports
`workflow_name_conflict` on each duplicate, including definitions in different
files.

A workflow's source frame must have values for all route params. Validation rejects workflows in `services/{ServiceName}/` because the route leaves `ServiceName` unbound. Place a workflow beside an unparameterized frame and group evaluation by the entity column (`group_by: "ServiceName"`), or place it in a value folder such as `services/redis/` (see [concrete routes](../reference/frame-schema.md#scope)). The folder name supplies the param value. Connectors may live under a `{Param}` folder. A template workflow uses the frame of the configured workflow's file.

## Workflow state locations

Each workflow has one current record containing its last attempted occurrence,
state version, and a pointer to committed detector state. With ClickHouse Keeper
coordination, that record is stored atomically under `r:<path of schedule.json>`.
Local coordination stores the record in SQLite under its `schedule.json` path.
The database is `.data/coordination/<deployment name>/.locks/coordination.sqlite`.
Scheduler processes on one machine can share SQLite when they use the same
state payload storage and deployment name. Each scheduler has its own lease
holder identity.
Use Keeper for servers on separate machines. An `fs: remote` instance with a disk draft and `selection: local` stores local workflow state in SQLite. It reads the deployment head from Keeper.

For `@frames/payments/checks.workflows.json#errors`, state payloads are stored at:

```text
@frames/payments/.shared/workflows/checks.workflows.json/errors/
  state-<timestamp>-<hash>.bin   # immutable current-state payloads
```

State payloads use the existing `workflow_state` area and
`schedule_state_retention_days` TTL. Each successful publication writes a new
payload. Expired state starts empty; an expired idle cursor discards catch-up
debt. Current records remain small, one per workflow, and are logically
expired on read. Payload files are excluded from version control, publication, and
full-text indexing. File-store access policies still apply to their owning folder.

Renaming or moving a definition changes its workflow reference and starts a
separate state chain. Moving a referenced template does not move that state.

## Run history

Run history is server telemetry: `noemata.workflow.run` records and
`workflow.run` spans. There are no durable run directories, definition snapshots,
or completed-step journals. History export does not block execution. A killed
process may emit no terminal record; inferred crash reporting is not implemented.

Admission consumes the occurrence before execution starts. Successful completion
publishes detector state; failure preserves the last committed state. Publication
writes the immutable payload first, then conditionally replaces the current
pointer. Both SQLite and Keeper reject a stale runner's attempt to overwrite
a newer admission's state. A crash between those writes leaves an unreferenced payload that
expires under the state retention policy.

Each run uses the live resolved definition and borrowed frame view supplied at
admission. Threshold recommendations retain their counters and open instances in
current workflow state.

## Versioning a workflow's state

Most edits keep the carried state meaningful — a loosened threshold resolves its firing instances at the next run, a new `attributes` entry decorates the next event. An edit that changes what the state _means_ does not: a different `group_by` makes every stored row an orphan the pipeline can never reconcile, and a renamed `@expr/workflow_state` key leaves the old one carried forever. For those, bump the definition's `version` (an integer, default `1`):

```json
{
  "title": "Service errors",
  "version": 2,
  "enabled": true,
  "schedule": { "every": "1m" },
  "execute": { "…": "…" }
}
```

The next occurrence starts from empty state. Before it runs, the scheduler retires alert instances still firing in the old state with reason `version`. The `alerts` views then stop showing those instances as firing. State also expires under the configured retention policy. Definition edits do not bump the version for you.

Disabling a workflow (`enabled: false` or `schedule: false`) removes its alert state and retires firing instances with reason `disabled` when retirement context is available. Other state keys remain. After the workflow is enabled again, its alerts start from empty state. Retired transitions run no `then` branches. Each run of a detection with an `alert` block stores the context needed to retire its alerts. If that context is missing, the scheduler logs a warning and leaves the instances open.

Deleting a workflow retires its firing instances with reason `deleted`. For a shared workflow, `noemata publish` and the publish page record the deletion on the workflow's schedule state after the revision is published. For a local workflow, the deletion is the workflow missing from the listing while its file loads without errors. The scheduler checks stored schedule state for deleted workflows at startup and about once a minute, and then removes the deleted workflow's state. `noemata publish --dry-run` and the publish page list the open alerts each change retires.

## Delivery semantics

- **Failed and crashed occurrences are not retried.** Admission advances the cursor before execution. A subsequent occurrence starts from the last committed detector state. Watch run telemetry and server logs for repeated failures.
- **Emission is best-effort and non-blocking.** Queue overflow or a process crash can lose batches. State publication and emission are not atomic, so subsequent occurrences may emit an already delivered finding. Consumers should deduplicate on `noemata.event.id`. Per-row projection and delivery failures are reported asynchronously without failing the workflow. Online validation still reports invalid projections. Configure capacity and overflow through [`workflows.delivery`](../reference/project-config.md#workflow-telemetry-delivery).
- **An invalid local definition is skipped without advancing the schedule.** `noemata publish` validates published workflows; `noemata publish --force` skips that validation. The scheduler doesn't validate the published revision again, so a workflow published with `--force` that fails validation runs and fails with a run error. The scheduler validates local workflows, which are never published. A local workflow that fails validation, or a workflow whose borrowed view no longer compiles, is skipped each tick with a warning until fixed. The schedule then plans catch-up as if it had been offline.

## Upgrading a shared deployment

Each published revision records the lowest schema version, starting with its parent's version, whose authored-file schemas accept every file in the revision. A publication keeps the deployment's required version when the files remain valid under that version, regardless of which build publishes them.

- An instance older than the required version refuses to start. A running server answers `503` for file requests. Its scheduler starts no new workflow runs, and runs already in flight finish. The error names the required version: `requires noemata <version> or later; upgrade this instance`.
- A publication that raises the required version needs confirmation. `noemata publish` asks in a terminal and refuses outside a terminal unless you pass `--bump-required-version`. The publish page keeps the publish button disabled until you check the confirmation box. Upgrade every instance before confirming.
- Each revision also records a hash of the publishing build's schemas. A publication needs the same confirmation when the served revision records another hash for the same schema version. Builds of one release record the same hash, so this happens only between unreleased builds whose schemas differ. Upgrade the other instances to the publishing build first.
- `noemata publish --force` skips validation and keeps the deployment's required version. Older instances may then encounter files that their schemas do not accept.
- The required version never decreases. An instance older than the head's version cannot publish.
- A release can stop serving older schema versions. Its instances refuse a head at such a version, and the error names the command to run: `noemata publish --bump-required-version`. Roll out the release, then publish with it. The deployment is not served between the rollout and that publication.
  - The publication creates a revision even when no file changed.
  - It validates with the new schemas. Fix the files it rejects in the working directory first; run `noemata fetch` to get files that exist only in the deployment.
  - `--force` skips that validation and records the oldest version the release serves.

## Schema upgrades

ClickHouse file-version tables use a materialized area ID and are ordered by area, path, namespace, and version. Blob tables use the same area classification, are ordered by area, path, and hash, and have a primary key of area and path with a 1 MiB byte-granularity target. Blob reads constrain both area and exact path/hash identities. Every client must use area declarations matching the tables' materialized expressions.

The file store contains the tables and retention policies (`run_retention_days`, `schedule_state_retention_days`) used by workflow state and retained legacy run files. It records the installed schema at `.shared/schema/file_store.json`. `noemata init` applies the schema when creating a new deployment. Attachment to an existing revision leaves deployment schema unchanged. Use `noemata config` to apply schema and retention changes to an existing deployment. `noemata compose up` applies it only with `--yes` or after terminal confirmation. Each command claims the upgrade through the deployment coordinator: local SQLite under `.data/coordination/`, or ClickHouse Keeper when configured. The commands apply additive, idempotent DDL. Repeat the same command to resume an interrupted schema update. Concurrent attempts wait for the schema record to match. With ClickHouse Keeper, the command creates the coordination table before recording the claim.

The server applies no DDL. It refuses to start when a required table is missing or its schema record does not match the binary and retention config. The log names the command to run. A server with an older binary also refuses to start until it is upgraded.

The initialization commands run as the [current user](../reference/cli-commands.md#connecting-to-clickhouse), who is the deployment's operator. That account needs `CREATE DATABASE`, `CREATE TABLE`, and `ALTER` on the file-store database. With Keeper, it also needs those grants on the coordination-table database. If sessions are stored in ClickHouse, it needs `CREATE TABLE` on the data database. The server's [instance identity](../connect-data/connect-a-database.md#who-the-server-connects-as) needs DDL grants only for workflows that run [`resource/prune`](authoring.md#commands): `DROP VIEW` and `DROP TABLE` on the deployment database, `SELECT` on `system.processes`, and `ALTER DROP COLUMN`, `ALTER DROP INDEX` and `ALTER DROP PROJECTION` on tables with retired accelerators. Users who sign in need no grants on the sessions table because the instance identity reads and writes every session. Under `fs: local`, there is no file store to upgrade.
