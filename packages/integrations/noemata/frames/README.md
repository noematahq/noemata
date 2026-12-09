# Noemata self-monitoring — data reference

This pack monitors the Noemata server, workflow runner and browser client through OpenTelemetry. It installs at `@frames/@noemata/` in every project. The data reference describes its signals and view tables. The claims below were checked against production `otel_*` tables and a development instance on 2026-09-13. Frame-authoring guides are under [`docs/`](docs/).

Workflow rules run only when the deployment sets `workflows.enabled: true` in `noemata.json`. The default is `false`; setup enables it. Sync instances do not schedule workflows. User overlays can disable rules or set deployment-specific options.

Recommendation workflows can set `recommend: { title, body, name?, where?, attributes? }` with optional alert lifecycle settings. The event name is `noemata.detection.<kind>`. `emit.log.body` sets a custom event body; `recommend.body` sets the recommendation text. Detector `emit` and `alert.emit` each replace or disable their default output. Identity-change records use `change: { name, of, from, to }`.

## Where the data comes from

Every Noemata process exports OTLP to the workspace collector, which writes
the standard `otel_*` tables. The server has no OTLP receiver. These tables
contain telemetry emitted by Noemata processes.

Noemata services use the `noemata-` prefix. Most rows also carry
`service.namespace = 'noemata'`. `service.name` identifies the process:

| `service.name`    | What it is                                                        | Signals it emits                       |
| ----------------- | ----------------------------------------------------------------- | -------------------------------------- |
| `noemata-server`  | every server process: the app server, a workflow runner, a viewer | traces, logs, gauges, sums, histograms |
| `noemata-client`  | the browser client                                                | traces, logs, gauges, sums, histograms |
| `noemata-cli`     | a `noemata` command, including the `compose` service supervisor   | traces, logs, gauges, sums, histograms |
| `noemata-dev-cli` | a dev-cli script in the Noemata repository                        | traces, logs, gauges, sums, histograms |

`noemata.role` (`Role`) distinguishes the server, runner and viewer processes
within a deployment.
`IsServerService` matches every service except the client, `noemata-cli`, and
`noemata-dev-cli`. `IsApiServerService` also excludes them.
Each `noemata` command runs in a `noemata` span parented to the W3C context in
`TRACEPARENT` and `TRACESTATE`. Child processes inherit that span's context.
`IsClientService` matches the client. The pack's rules match server processes
with `ServiceName = 'noemata-server'`. Runner and viewer processes with other
service names are excluded until their deployment config uses `noemata-server`.

The span and metric views filter on `service.namespace = 'noemata'` and the
`noemata-` service-name prefix. The logs view filters by service name alone.
In a seven-day sample, the namespace was empty on 481,730 viewer rows and
14,473 runner rows. A resource-map predicate also disables `proj_service_time`
on `otel_logs`: a 24-hour query read 3.55 million rows instead of 805 thousand.
Keep map lookups in the `SELECT` list and filter on plain columns. When a query
must filter on a map, set
`settings.clickhouse.query_plan_direct_read_from_text_index` to `0` for that
statement to restore the projection.

The pack's counters declare `nullable: false` and `monotonic: true`. They read
non-nullable `Value` or the sum of non-negative GC durations. SDK counts,
byte totals, and cumulative CPU time increase within the full OTel identity
and `StartTimeUnix` epoch. Thread CPU totals retain retired threads' usage;
process restarts create a new `service.instance.id`.

Identity on every row:

- **`service.instance.id` identifies a process.** A development-server restart
  creates a new ID. A 24-hour development sample had 103 server IDs and 46
  client IDs. Do not sum per-instance levels across a time window keyed by this
  field (see Known limits).
- `InstanceId` — metric views read `ResourceAttributes['service.instance.id']`.
  Every Noemata resource carries this attribute. The
  `@noemata/instances/{InstanceId}` route filters only by `InstanceId = …`. The
  `metrics_gauge_service_instance_id` and `metrics_sum_service_instance_id`
  columns declared by `@opentelemetry` store that subscript, which the metric
  views read where their scalars contain it. The `instance_traffic` rollup
  stores the measures of the API, query and render panels. The
  OpenTelemetry pack defines `InstanceId` for `logs` and `spans`, with fallbacks
  to `k8s.pod.name` and `host.name`. No skip index can evaluate those fallbacks.
- `WorkspaceName` — the worktree name parsed out of `process.command` (`main` in
  the main checkout). Set only on rows whose `DeploymentEnvironment` is
  `development` and whose process is the source server entry
  (`apps/noemata-app/src/server/start.ts`); CLI commands, the browser client and
  deployed instances leave it empty. `ServerLabel` prefers it and falls back to
  `InstanceId`.
- `service.version` is `0.0.1` on every row for both services. It does not
  distinguish deployments. The pack has no deployment-change rule.
- `DeploymentEnvironment` (`deployment.environment.name`) is the environment
  discriminator. Processes run from TypeScript source (dev servers, CLI
  commands, and the browser clients those servers serve) report
  `development`; built bundles report `production` unless
  `telemetry.environment` in the project config or
  `NOEMATA_TELEMETRY_ENVIRONMENT` sets another value. The browser client uses
  the environment reported by its server. In measurements from 2026-09-28,
  development server and client rows reported `development`; server and browser
  rows from a Kubernetes deployment that sets
  `NOEMATA_TELEMETRY_ENVIRONMENT=demo` reported `demo`. Built bundles
  outside a deployment, including e2e runs and local `noemata server` runs,
  report `production`: 7 server and 71
  client instances in a 2026-09-23 sample. This field identifies an environment
  tier. Use `WorkspaceName` to distinguish worktrees.
- `host.name` — resource detection, as everywhere.
- **`noemata.role`** — `server`, `runner` or `viewer`, from the server's
  `telemetry.role` config (`NOEMATA_TELEMETRY_ROLE`). The app server defaults
  it to `server`. Server processes only; empty on client rows, on CLI commands,
  and on rows from builds that predate the attribute. Verified 2026-09-28 on
  every signal from a deployment's runner (`runner`) and viewer (`viewer`)
  pods. Available
  as `Role` on all five views; group by it to separate the server processes of
  a deployment.
- **`noemata.deployment.name`** — the server's `deployment.name`, set on the
  server resource at startup and passed to the browser resource by the page
  bootstrap. Empty on CLI commands and on rows from builds that predate the
  attribute. Verified 2026-10-21 in `dev-ws` on server and client spans, server
  metrics, and `deployment` in the `log_comment`.
- **`noemata.build.id`** — the git commit SHA, stamped at build time via
  `build_cli.ts` and resolved from `git rev-parse HEAD` when running from
  source. Available as `BuildId` on all five views.
- **`session.id`** — per-tab UUID, persisted in `sessionStorage`. Browser only.
  Available as `SessionId` on `spans`, `logs` and `metrics_histogram`.
- **`noemata.user.id`** — SHA-256 hash of the authenticated username, set via
  the bootstrap payload (browser) and the authentication plugin (server spans,
  covering Basic auth, session credentials, and instance-identity fallbacks).
  Available as `UserId` on `spans`, `logs` and `metrics_histogram`.
- **`browser.name`** / `browser.version` / `os.name` — parsed from the user
  agent. Browser resource only. `BrowserName` is on `spans`, `logs` and
  `metrics_histogram`.
- **`noemata.headless`** — `true` on the browser resource of a page under
  automation: a `noemata screenshot` render, or a browser reporting
  `navigator.webdriver` (Playwright, WebDriver). Absent on a page a person
  opened, and on every server row. `IsHeadless` is on `spans`, `logs` and
  `metrics_histogram`. Rows emitted before the attribute shipped carry none;
  over the 7 days before it, 99 of 351 client `documentLoad` spans came from a
  `HeadlessChrome` user agent and 20 of those were `/render` captures.
- **`noemata.run.id`** — the id a `noemata run` or `noemata screenshot`
  invocation prints. A span or log attribute, not a resource attribute: `run`
  stamps it on its in-process server spans and logs, and a screenshot page
  stamps it on its own spans and logs, re-read per record because a kept
  browser reuses one document across runs. Metrics never carry it. `RunId` is
  on `spans` and `logs`. Verified 2026-09-16: one screenshot of `@noemata`
  produced 450 client spans with the run id, including its `documentLoad` and
  `frame.render`.
- **Kubernetes and cloud identity** — `K8sClusterName`, `K8sNamespaceName`,
  `K8sPodName`, `K8sDeploymentName`, `K8sNodeName`, `CloudRegion`,
  `CloudAvailabilityZone`, `HostType` and the rest of the `@opentelemetry` base
  views' Kubernetes and cloud scalars, inherited through the imports. Set on
  rows from server pods in Kubernetes and empty everywhere else. The server
  reads `K8S_POD_NAME`, `K8S_NAMESPACE_NAME` and `K8S_NODE_NAME` from the
  environment. A central collector with a `k8sattributes` processor can match
  the record to its pod by those attributes and add the namespace, node,
  owning workload, and
  the node's `host.type` (machine type), `cloud.region` and
  `cloud.availability_zone` labels. It adds `k8s.cluster.name`,
  `cloud.provider`, `cloud.platform` and `cloud.account.id` to every record
  with a namespace, node or persistent volume. Measurements from 2026-09-28
  found these attributes on every signal from runner and viewer pods. Browser
  resources (`telemetry.sdk.language = webjs`) and detection records about a
  subject outside Kubernetes keep the resource their sender set. A collector
  that matches records to pods by source IP instead gives browser rows the
  viewer's pod and detection records the runner's pod.
- **Join an instance to its pod's resources on `K8sPodName`.** It equals the
  `K8sPodName` of the `@opentelemetry/views/metrics_gauge` series
  `k8s.pod.cpu.usage`, `k8s.pod.memory.working_set` and
  `k8s.pod.memory_limit_utilization`. Container restarts also create a new
  server instance. The runner pods of one deployment reported 11 server
  instances in six days. Group by `K8sPodName` for per-pod measurements.
- `container.id` is set only for single-container pods. The viewer pod runs a
  The viewer pod has two containers. Its rows do not carry `container.id`.

## Components

`noemata.component` says on whose behalf a span, log record or database
statement ran. It is set as ambient context at each entry point and stamped on
everything beneath it; a span with no ambient component inherits its parent
span's.

| Value       | Work                                                                                                |
| ----------- | --------------------------------------------------------------------------------------------------- |
| `api`       | an HTTP request the server handles: proxied queries, working-directory reads and writes, OTLP relay |
| `scheduler` | the scheduler's own passes and every journal, cursor and lease I/O they cause                       |
| `workflow`  | a workflow run: its step queries, in-memory queries, worker tasks and record delivery               |
| `bootstrap` | start-up work: the file-store schema upgrade                                                        |

`Component` appears on `spans`, `logs`, `metrics_sum`, `metrics_gauge` and
`metrics_histogram`. The `clickhouse_cost` view reads it from the statement's
`log_comment`. An empty value means the call has no component attribution. For
example, the frame store's first listing runs outside the schema upgrade.

`noemata.db.query_kind` identifies the query subsystem. This pack adds
`file_store` and `coordination` for file-store and KeeperMap operations. The
query engine and relay also use `panel`, `schema`, `autocomplete`, `workflow`,
`action` and `admin`. `QueryKind` and `WorkClass` (`interactive`, `foreground`
or `background`) appear on `spans`, `metrics_sum` and `metrics_histogram`.

## The views

Five base views scope `@opentelemetry/views/*` to Noemata and name every
Noemata-specific field once; six component views derive their tables from
them. The `@noemata` frame imports the tables its pages, workflows, and
resources read from these views. Queries can address those tables.

| View                               | Table(s)                                                                                                                                              | From                                                                                       |
| ---------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `@noemata/views/spans`             | `traces`                                                                                                                                              | `otel_traces`, `ServiceNamespace = 'noemata' AND ServiceName LIKE 'noemata-%'`             |
| `@noemata/views/logs`              | `logs`                                                                                                                                                | `otel_logs`, `ServiceName LIKE 'noemata-%'`                                                |
| `@noemata/views/metrics_gauge`     | `metrics_gauge`                                                                                                                                       | `otel_metrics_gauge`, `ServiceNamespace = 'noemata' AND ServiceName LIKE 'noemata-%'`      |
| `@noemata/views/metrics_sum`       | `metrics_sum`                                                                                                                                         | `otel_metrics_sum`, `ServiceNamespace = 'noemata' AND ServiceName LIKE 'noemata-%'`        |
| `@noemata/views/metrics_histogram` | `metrics_histogram`                                                                                                                                   | `otel_metrics_histogram`, `ServiceNamespace = 'noemata' AND ServiceName LIKE 'noemata-%'`  |
| `@noemata/views/db_statements`     | `db_statements`, `statement_costs`, `db_query_plans`, `plan_demands`                                                                                  | `traces` database spans with `db.query.text` or `noemata.db.format`, `metrics_sum`, `logs` |
| `@noemata/views/file_store`        | `file_store_calls`, `file_store_bytes`, `file_store_durations`                                                                                        | `traces` (`fs.*`), `metrics_sum`, `metrics_histogram`                                      |
| `@noemata/views/scheduler`         | `scheduler_passes`, `journal_calls`, `coordination_calls`, `scheduler_state`, `scheduler_ticks`, `scheduler_tick_durations`, `workflow_run_durations` | `traces` (`scheduler.*`, `journal.*`, `coordination.*`), the metric views                  |
| `@noemata/views/workers`           | `worker_tasks`, `worker_pools`, `thread_cpu`, `thread_heap`, `thread_memory`, `process_memory`, `worker_task_durations`                               | `traces` (`worker.task`), the metric views                                                 |
| `@noemata/views/clickhouse_cost`   | `noemata_queries`, `resource_hosts`                                                                                                                   | `queries` of `@clickhouse/views/queries` where `log_comment` names the app                 |

Frame queries bind the page's time range automatically and `{Name:Type}`
placeholders resolve from context. The tables derived from a metric view are
`timeseries` extending the source view. Their measures (`counter`, `level`,
`distribution`) read correctly at every grain; the tables derived from
`traces` inherit its `DurationP50`…`DurationMax` and `IsError`.

## Spans (`otel_traces`)

Verified span names, by emitter:

| Span                                                                                                                                       | Service        | Represents                                                                                                   |
| ------------------------------------------------------------------------------------------------------------------------------------------ | -------------- | ------------------------------------------------------------------------------------------------------------ |
| `METHOD /t/:tenantId/n/:namespaceId/internal/…`                                                                                            | server         | One API request; `ApiRoute` strips the prefix                                                                |
| `GET *`                                                                                                                                    | server         | Static asset serving — `IsStaticRequest`, the busiest span name by far                                       |
| `clickhouse.proxy`                                                                                                                         | server         | The browser's query relayed to ClickHouse                                                                    |
| `SELECT` / `DESCRIBE` / `INSERT` / `ALTER` / `CREATE`                                                                                      | all            | One ClickHouse statement — the engine's, the file store's, the coordinator's                                 |
| `noemata.in_memory_query`                                                                                                                  | all            | The in-memory engine deciding whether it can serve a query                                                   |
| `noemata.db.queue`                                                                                                                         | server         | A statement waiting for the channel's concurrency permit                                                     |
| `autocomplete.column_names` / `autocomplete.values`                                                                                        | both           | View-column and value resolution behind filters and the editor                                               |
| `fs.read` / `fs.write` / `fs.delete` / `fs.entry` / `fs.exists` / `fs.version` / `fs.find` / `fs.search` / `fs.bulk` / `fs.read_revisions` | server, runner | One file-store call; `fs.bulk` mixes operation kinds                                                         |
| `coordination.claim_many` / `.unclaim_many` / `.lease_many` / `.release_many` / `.sweep`                                                   | server, runner | One KeeperMap coordinator call, over its retry rounds                                                        |
| `scheduler.tick` / `scheduler.pull` / `scheduler.renew` / `scheduler.resume_scan` / `scheduler.housekeeping`                               | server, runner | One scheduler pass                                                                                           |
| `journal.read` / `.load` / `.admit` / `.commit`                                                                                            | server, runner | One journal or cursor-store call                                                                             |
| `workflow.run`                                                                                                                             | server, runner | One workflow run in its own trace, linked to its `scheduler.pull`; queries and worker tasks are its children |
| `worker.task`                                                                                                                              | all            | One worker-pool task (`sql`, `telemetry`), inline or on a thread                                             |
| `frame.render`                                                                                                                             | client         | One frame render                                                                                             |
| `router.navigate`                                                                                                                          | client         | A route change                                                                                               |
| `documentLoad` / `documentFetch` / `resourceFetch`                                                                                         | client         | Browser navigation timings (OTel web SDK)                                                                    |
| `click`                                                                                                                                    | client         | A user interaction                                                                                           |

**There is no HTTP client `POST` span per ClickHouse statement.** The
channel suppresses the auto-instrumented span for its address, and the
statement span carries the socket-phase attributes
(`noemata.http.socket_wait_s`, `.socket_reused`, `.transport`) instead. A
`POST` span carries the full request URL, with file paths, hashes and filter
values in `http.url`: 217,678 such spans in 6 hours on the runner held 745 MB
of `http.url` text. `otel_traces` still holds `POST` spans written by
instances without the suppression.

**`frame.render.settled` is a dead name.** The engine renamed the span to
`frame.render`. Older rows named `frame.render.settled` remain through 2026-07-25.
An existence check can therefore match the old name even when current panels
return no rows. Check span-name recency.

Span attributes the base view lifts: `noemata.component`,
`noemata.db.query_kind`, `noemata.db.work_class`, `noemata.cancelled`,
`noemata.tenant.id`, `noemata.namespace.id`, `noemata.db.cache`,
`noemata.db.response.bytes`, `db.response.returned_rows`,
`noemata.db.in_memory.outcome`, `noemata.route.from` / `.to`, `http.route`, and
the inherited `db.query.text` (`DbStatement`).

Engine work — `SELECT`, `DESCRIBE`, `noemata.in_memory_query` and
`worker.task` — additionally carries the node and frame it belongs to.
`frame.render` carries the frame attributes but no node ones: it covers a
whole settle burst, not one block.

- **`noemata.node.id`** is a POSITION (`$/0/0/items/3`), which moves whenever
  the page is edited. **`noemata.node.path`** is the readable path — the
  nearest declared-id alias plus the positional remainder
  (`token_cost/body/0`) — and is what a stored query groups blocks by. It is
  always present, and equals the position for a block under no declared id and
  for a span started inside the cycle that registers the alias.
- **`noemata.node.type`** is the block or expression type (`@block/table`,
  `@expr/timeseries_query`). It is absent from query spans when no node
  context exists at subscription time and the query uses its compiling scope.
- **`noemata.frame_id`** is the frame ID a render or statement
  belongs to (`@opentelemetry/services/cart`), and **`noemata.route`** is its
  route (`@opentelemetry/services/{ServiceName}`). Group by `Route` to combine
  the frames of one route; group by `FrameId` to separate them. Statement spans
  also carry `noemata.page_id` (the page the render shows) and
  `noemata.query.route`, `noemata.query.frame_id`, and
  `noemata.query.frame_document_id` for the query frame, the frame whose view
  compiled the statement: the embedded frame under `@block/frame`, otherwise
  the rendered frame. The `spans` view exposes them as `FrameId`, `Route`,
  `PageId`, `QueryRoute`, `QueryFrameId`, and `QueryFrameDocumentId`.
- **`noemata.workflow.ref`** is the ref of the workflow that the work runs
  for (`<workflows file>#<name>`), the `workflow` field of `log_comment`.
  **`noemata.db.bucket_seconds`** and **`noemata.db.window_seconds`** are the
  bucket width and the time range length of a statement's query context in
  whole seconds, the `bucket_seconds` and `window_seconds` fields of
  `log_comment`. A statement without a workflow omits `WorkflowRef`; a
  statement without a bucket width or time range omits the corresponding
  attribute. `db_statements` exposes them as `WorkflowRef`,
  `BucketSeconds`, and `WindowSeconds`.
- **`noemata.db.query_id`** is on every engine statement span, cancelled ones
  included: it is chosen client-side at dispatch, not read off a response. It
  joins to `noemata_queries.QueryId` (`clickhouse_cost`), which is where a
  cancelled statement's CPU and scanned bytes are.
- **`noemata.source.path`** names the document a node was authored in, which is
  a `*.templates.json` for a node pulled in via `@block/use`. For the route,
  read `noemata.route`.

A `frame.render` span that settled with errored nodes is ERROR, carries
`noemata.render.error = true`, and holds an `exception` event for the
first error (`exception.type`, `exception.message`, capped at 300 characters
with the source snippet stripped). `StatusCode = 'Error'` counts failed
renders. `StatusMessage` matches the event message. Group by status message to
read failures by cause without reading `Events`. Per-node error logs carry the
source location.

Enumerated attribute values (live):

- **`noemata.db.cache`** — `miss` · `bypass` · `shared` · `hit` · `memory`, all
  five in the `cache` palette. Only `miss` and `bypass` ran a query; `shared`
  joined one already in flight and `hit` replayed a completed one. **Exported
  spans carry no `hit` or `shared`, and `memory` only on an in-memory query
  that took at least 25 ms or failed**: the exporter drops the rest, with the
  `worker.task` spans under them. Count cache outcomes from
  `db.client.operation.count` and in-memory executions from
  `noemata.db.query_plan.count`. **The other
  three carry no server summary** (`noemata.db.server_elapsed_s`,
  `.memory_usage`, the `read_*` / `written_*` / `result_*` attributes) — those
  describe one execution. Summing them across spans counts the same execution
  more than once. A file-store or coordinator statement carries no cache
  attribute at all and always has its summary; `IsExecuted` on
  `db_statements` covers both.
- **`noemata.db.resources`** — JSON array on a database-client span for a
  statement planned from a compile that read or skipped a resource. It
  contains `rollup` records with the rollup target table, name, grain in
  milliseconds (`grainMs`), owner (`declaration`, `frame_id`) and raw-row
  window `edges`, `skipped_rollup` records with the rollup name, refusal code
  and reason, and `stored_column` records with the table, column and owner
  (`null` for a column the ledger does not record). A prepared statement span
  records the value from the compile that created its shape. Capture mode
  `none` omits `noemata.db.resources`; values over 16 KB are omitted whole.
- **Query reconstruction attributes** on engine statement spans planned from
  a frame's view include `noemata.db.semantic_sql` (SQL with values substituted),
  `noemata.db.semantic_sql.parameterized` (SQL with `{Name:Type}` placeholders),
  `noemata.db.semantic_sql.parameters` (JSON bound values), and
  `noemata.db.filters` (a JSON array of `{ sql, parameters?, tables? }`). The
  span also records `noemata.db.timerange.start` / `.end`,
  `noemata.db.selected_end`, `noemata.db.resolution`, `noemata.db.timezone`,
  `noemata.db.transform` (JSON of `timerange.transform`), and
  `noemata.db.interval`. When a nested query level has its own context,
  `noemata.db.semantic_sql.levels` records its start offset in the parameterized
  SQL (UTF-16 code units), whether it is a `select` or a `set_operation` (which
  starts at the same offset as its first select), and its context in the fields
  above. Replanning uses
  each level's recorded context to reproduce the statement identified by
  `noemata.db.plan_key`. The `db_statements` view exposes these attributes as
  `SemanticSql`, `SemanticStatement`, `SemanticParameters`, `SemanticLevels`, `Filters`,
  `FilterCount`, `TimerangeStart`, `TimerangeEnd`, `SelectedEnd`,
  `Resolution`, `Timezone`, `Transform`, `Interval`, and `PlanKey`. Capture mode
  `none` omits the SQL and JSON query attributes. Parameter JSON over 8 KB and
  filter and level JSON over 16 KB are omitted whole. Statements over inline tables
  cannot be replanned because the span does not record the inline tables.
- **`noemata.db.in_memory.outcome`** — `accepted` · `refused`.
- **`noemata.db.in_memory.skip_reason`** — on a refused `noemata.in_memory_query`
  span, the in-memory planner's `snake_case` keyword, for example
  `unsupported_function`, `where_expression`, or `query_settings`.
  **`noemata.db.in_memory.refusal_reason`** — the dialect's comma-separated
  keywords for an unsupported setting or expression constraint, for example
  `cast_keep_nullable`; absent when the dialect refused nothing. Neither
  attribute contains a column, function, or setting value. The base view does
  not lift either attribute; read them from `SpanAttributes`.
- **`noemata.db.plan`** — `in_memory` (ran over inline tables) · `database`
  (reads a ClickHouse table) · `unsupported` (reads only inline tables, but the
  in-memory engine cannot run part of it). On `noemata.in_memory_query` spans
  and `noemata.db.query_plan.count`.
- **`noemata.worker.mode`** — `inline` (the pool is disabled or the kind has no
  thread yet) · `worker`; **`noemata.worker.outcome`** — `completed` ·
  `cancelled` · `failed` · `rejected`.

`IsDbQuery` is `IsDbCall AND DbStatement != ''`, which correctly excludes the
transport hop. No `clickhouse.proxy` spans carry `db.query.text`. "Slowest queries"
therefore counts statements without counting the proxy span.

Key derived scalars: `ApiRoute`, `IsApiCall` / `IsApiRequest` /
`IsStaticRequest` / `IsChangesFeed`, `IsDbQuery` / `IsDbProxy` /
`IsInMemoryQuery`, `IsFrameRender` / `IsNavigation` / `IsDocumentLoad`,
`IsFailedRender` (`noemata.render.error`, a `true` flag with no
message), `BrowserVersion`,
`Route` (`noemata.route`, or `noemata.frame_id` with UUID, long-hex and
integer path segments replaced by `{id}` when a span has no route), `RenderSessionId` and `RenderIndex` (together they name one render and
every span it caused; `0` is a session's first render of the frame), `NodeId` (the position in the page tree of the block that ran a query; no
span carries `noemata.node.path`, the readable path that resolves a position
to the nearest declared block `id`), `ProxyQueueWaitS`,
`DbCacheStatus`, `DbResponseBytes`, `DbReturnedRows`, `InMemoryOutcome`,
`NavigationRoute`, `RouteFrom` / `RouteTo`, `TenantId`, `NamespaceId`; and the
aggregates `ApiRequestCount`, `ApiErrorCount`, `ApiErrorRate`, `ApiThroughput`,
`ApiDurationAvg/P50/P95/P99`, `StaticThroughput`, `ChangesFeedCount`,
`DbQueryCount`, `DbQueryDurationP50/P95`, `ProxyDurationP50/P95`,
`FrameRenderCount`, `FrameRenderP50/P95`, `NavigationCount`,
`NavigationDurationP95`, `DocumentLoadCount`, `DocumentLoadP75/P95`.

Further row scalars: `RequestBodyBytes`,
`IsDbProxyRequest` (an API call of `db/clickhouse/_proxy`), `StatusMessageLine`
(the first line of `StatusMessage`, cut at 160 characters), `IsFirstRender`
(`RenderIndex = 0`). The method (`SpanAttributes['http.request.method']`) and the
latency bands (`roundDown(DurationMs, [...])`) are written inline and stored in the
rollups as `as` dimensions. Further aggregates: `RequestBodyBytesTotal`,
`DbQueueWaitP95`, `DbQueueDepthMax`,
`DbQueuedCount` (statements that waited over 50 ms), `ProxySocketWaitP95`,
`FirstPaintP75`, `DomInteractiveP75`, `DomContentLoadedP75`, `FirstPaintLoadCount`
and `ResourceBytesTotal`. No rollup stores the four first-paint and DOM
aggregates: their scalars (`FirstPaintMs`, `DomInteractiveMs`,
`DomContentLoadedMs`) call `dateDiff` without a time zone, which a rollup
refuses. `RequestCount` comes
from `@opentelemetry/views/traces`.

**The frame-render, navigation and page-load aggregates exclude `IsHeadless`
rows**. The Overview, UX page and `frame_render_latency` use page views from
non-headless browsers. The predicates `IsFrameRender`, `IsNavigation` and
`IsDocumentLoad` still match headless spans; filter on `IsHeadless` or `RunId`
to read a capture's own renders.

**An aborted request is not an API error.** When the browser cancels a query,
the server span of `db/clickhouse/_proxy` ends with status `Error`,
`connection closed before response completed` and no HTTP status code: 4,982 of
13,088 API requests in 24 h, against 15 with a 5xx status. `IsAbortedRequest`
marks them, `ApiErrorCount` and `ApiErrorRate` leave them out, and
`ApiAbortedCount` counts aborted requests. `server_api_errors` uses
`ApiErrorRate` and does not fire on cancelled queries. The `instance_traffic`
rollup's `ApiFailureCount` includes aborted API calls.

`ApiThroughput` divides by `_time_grain`, which is context-adaptive — a correct
window-mean rate in a grouped table and a correct bucket rate in a series.

## Database statements (`db_statements`)

One row per ClickHouse statement span, whatever issued it. The view selects
database spans that have `db.query.text` or `noemata.db.format`. The query
engine sets `noemata.db.format` on every statement span, so its statements
stay in the view under statement capture mode `none`, with an empty
`QueryText`. Group by
`Component` and `QueryKind` to answer "how many statements, how much data, how
much server time did each component cause". Per statement: `DbOperation`,
`QueryId` (the id the client chose; the same value is `system.query_log
.query_id`), `QueryText`, `ExecutedSql`, `ReadRows`, `ReadBytes`,
`TotalRowsToRead`, `WrittenRows`, `WrittenBytes`, `ResultRows`,
`ResultBytes`, `RequestBytes` (statement text plus any external-table upload),
`DbResponseBytes` (decoded body, from the base view), `ServerElapsedS`,
`MemoryUsage`, `SocketWaitS`, `SocketReused`, and the flags
`IsFileStoreStatement`, `IsCoordinationStatement`, `IsEngineStatement`,
`IsExecuted`, `Plan` (the `noemata_queries` plan ID of the statement: the first
32 hexadecimal characters of the SHA-256 of `noemata.db.plan_key`),
`IsReplannable` (whether the span has
`noemata.db.semantic_sql.parameterized`), and `DeploymentName` (the
`noemata.deployment.name` resource attribute). The query filters on parameterized-statement presence and deployment. In ClickHouse
data with the exporter's default schema, the `otel_traces` bloom filters on `SpanAttributes` keys and
`ResourceAttributes` values skipped granules for these predicates. Comparing
an attribute value with `''` did not use either filter. Attribution and cost
scalars: `WorkflowRef`, `BucketSeconds` and `WindowSeconds` (`0` when the
span lacks the attribute), `ServerMs` (`ServerElapsedS * 1000`), and
`ResourceRefs` (the distinct declaration refs of the `rollup` and
`stored_column` entries of `noemata.db.resources`, with a rollup's variant
suffix such as `/1h` removed so the ref names the resources entry; `skipped_rollup` entries
and stored columns without a ledger owner add none). Aggregates: `StatementCount`, `FailedStatementCount`,
`CancelledStatementCount`, `ReadRowsTotal`, `ReadBytesTotal`, `WrittenBytesTotal`,
`ResultBytesTotal`, `RequestBytesTotal`, `ResponseBytesTotal`,
`ServerTimeTotal`, `ServerMsTotal` (in milliseconds), `MemoryTotal` (summed
peak memory), `LastAt` (`max(Timestamp)`), `ClientTimeTotal`, `PeakMemory`,
`StatementP50/P95`,
`CancelledTimeTotal`, `ServerElapsedTotal` (`ServerTimeTotal` with a missing
server time counted as 0), `ProxyQueueWaitTotal` and `ReadBytesOrZeroTotal`
(`ReadBytesTotal` with a missing value counted as 0).

`ServerElapsedS` and the byte counters come from the `X-ClickHouse-Summary`
header. For a streamed `SELECT`, the header arrives before the body and its
counters show progress at that point. For an `INSERT` or small result, the
counters are final. **CPU time is not in the header** — read it from
`clickhouse_cost`. `ServerElapsedS` is wall time on the server (`elapsed_ns`).
It includes time spent waiting for CPU and rises when the server is busy.

`statement_costs` contains executed engine statements (`IsEngineStatement AND
IsExecuted`) that have a `PlanKey`, finished without an error or cancellation,
and carry `ReadBytes`. Group rows by
`Plan`, `FrameId`, `WorkflowRef`, `BucketSeconds`, `WindowSeconds`, and
`ResourceRefs` for per-plan costs by page and workflow. The `+/manage` pages
and `noemata resource analyze` read statement costs from `statement_costs`.
Under a ratio trace sampler, its counts and sums are lower by the sampling
ratio.

`db_query_plans` is a `timeseries` over `noemata.db.query_plan.count`: one
count per planned statement execution, from a frame's `@expr/*query`
expressions, by `DbPlan`, `QueryKind` and `Component`. Measures: `QueryPlanCount`,
`InMemoryPlanCount`, `UnsupportedPlanCount`, and `InMemoryCoverage` (`InMemoryPlanCount`
over `InMemoryPlanCount + UnsupportedPlanCount`: the share of statements that could run
in memory and did). Statements issued outside a frame query (autocomplete,
schema reads, the file store) are not planned and are not counted.

`plan_demands` reads the `noemata.db.plan_demand` records of `logs` (scope
`@noemata/frames`). Each record's `Body` is the JSON demand of one query plan:
`plan` and a `levels` array. A level has `table` (the physical table as the
view declares it, possibly without a database), `view_table`, `timestamp`,
`group_by`, `where`, `aggregates`, and `rows`, or `table`, `view_table` and
`refused` (a refusal code). Scalars: `Plan` (`noemata.db.plan_id`, the
`noemata_queries` plan ID), `Demand` (the raw JSON), `DemandLevelCount`,
`RefusedLevelCount` (levels with `refused`), `DemandTables` (the distinct
`table` values), and `DemandViewTables` (the distinct `view_table` values;
a record without the field adds none). A plan's record
is emitted again every hour, and rarely more than once in an hour; read a
plan's current demand with the aggregate `LatestDemand` (`argMax(Body,
Timestamp)`) grouped by `Plan`.

Live, one hour, one instrumented instance: the scheduler's 4,761 file-store
statements moved 213 MB of reads and 12 MB of writes for 58 s of server CPU;
the 198 workflow step queries read 9.5 GB for 3.8 min of CPU.

## File store (`file_store`)

`file_store_calls` is one row per `fs.*` span — one public `FileStore` call,
however many statements it issued (the statements are its children):

- `FsOperation` — `read` · `write` · `delete` · `entry` · `exists` · `version`
  · `find` · `search` · `read_revisions`, or `bulk` for a call mixing kinds.
- `FsOperations`, `FsPaths` — how many operations and distinct paths the call
  addressed. A `find` uses patterns. Its `FsPaths` is 0 and `FsAreas` is
  empty.
- `FsAreas` — the ids of the file-store areas (retention/index policies, such
  as `workflow_runs`) the paths fall into, comma-joined and sorted. Empty for
  paths outside every area (regular workspace files).
- `FsBytesRead`, `FsFilesRead` — the blobs the call returned and their
  **stored** bytes (base64 for binary and encrypted contents).
  `FsBytesWritten`, `FsFilesWritten` — the contents it inserted, in plaintext
  bytes. A `write` reads nothing (its preflight returns version rows, not
  blobs); a `read` writes nothing.
- Aggregates: `CallCount`, `FailedCallCount`, `BytesReadTotal`,
  `BytesWrittenTotal`, `FilesReadTotal`, `FilesWrittenTotal`, `CallTimeTotal`,
  plus the inherited `DurationP50/P95/P99/Max`.

`file_store_bytes` is the `noemata.fs.bytes` counter as measures:
`FsBytesReadDelta`, `FsBytesWrittenDelta`, `FsReadRate`, `FsWriteRate`, keyed
by `Component`, `FsDirection` and `FsArea`. `file_store_durations` is the
`noemata.fs.operation.duration` histogram: `FsCallCount`, `FsCallMean`,
`FsCallP50/P95`, `FsCallMax` by `FsOperation` and `Component`.

Live, one hour, one instrumented instance running 60 scheduled detectors: 617
writes wrote 4.2 MB (3.1 MB of run journals, 1.2 MB of workflow state), 72
`read_revisions` read 1.6 MB, and 167 `find` calls (the scheduler's listing,
one per tick plus one per definition read) cost 46 s of call time between them.

## Scheduler (`scheduler`)

`scheduler_passes` — one row per `scheduler.*` span. `Pass` is the span name;
a tick carries `SchedulerWorkflows` (scheduled definitions considered) and
`SchedulerCandidates` (due occurrences offered); a pull carries
`SchedulerEligible`, `SchedulerAdmitted`, `SchedulerLaunched` and
`SchedulerInflight` (before the pull). Aggregates: `PassCount`,
`FailedPassCount`, `TickCount`, `PullCount`, `LaunchedTotal`, `TickDurationP95`,
`TickDurationMax`. A tick lists definitions, reads every cursor in one call,
plans, and offers; a pull leases, opens, starts and launches — its journal and
coordinator calls are children of the pull, and every run it launches is a
`workflow.run` span under the `workflow` component.

`journal_calls` — one row per `journal.*` span with `JournalOperation` and
`JournalSlots` (runs, steps or cursors the call carried); `coordination_calls`
the same for `coordination.*` with `CoordinationKeys`. `read_cursors` carries
one slot per scheduled definition (10,206 slots over 137 ticks live);
`record_steps`, `finish_runs` and `advance_cursors` batch whatever settled in
one turn.

`scheduler_state` — the gauges, as `latest × sum` levels: `RunsInflight`,
`RunsPending` (due occurrences and resumes queued, waiting for capacity or a
lease), `SchedulerCapacity` (`workflows.max_concurrent_runs`), `LeasesHeld`.
Recorded on each dispatcher change. The latest value remains current until
the next change.
**Pin `InstanceId` or `ServerLabel`** — see Known limits.

`scheduler_ticks` — the `noemata.scheduler.ticks` counter: `TickCount`,
`SkippedTickCount` (a tick dropped because the previous one was still running;
also logged once per overrun episode), `FailedTickCount`, `TickRate`.
`scheduler_tick_durations` and `workflow_run_durations` are histograms.
`scheduler_tick_durations` provides `TickObservationCount`, `TickMean`,
`TickP50/P95`, and `TickMax`. `workflow_run_durations` provides
`RunObservationCount`, `RunMean`, `RunP50/P95`, and `RunMax`, grouped by
`RunOutcome` (`completed` · `yielded` · `failed` · `aborted`).

Live, one hour: 123 ticks at a mean of 2 s and p95 of 8.7 s; 86 completed
runs at a mean of 17 s (p95 53 s), 33 yields, 4 failures; admission wait p95
between 1.3 s and 4.5 s per workflow.

## Workers and threads (`workers`)

`worker_tasks` — one row per `worker.task` span with `WorkerKind` (`sql`: the
in-memory query executor; `telemetry`: workflow record delivery), `WorkerMode`,
`WorkerOutcome`, and the task's time split into `QueueWaitMs` (waiting for a
thread, including starting one, from `noemata.worker.queue.wait_s`) and `RunMs`
(the handler on the thread, from `noemata.worker.run_s`); aggregates
`TaskCount`, `FailedTaskCount`, `RejectedTaskCount`, `TaskTimeTotal`, `QueueWaitP95`,
`RunP95`. A task span's duration minus both is encoding, transfer and
decoding. `worker_pools` — the pool gauges as levels: `WorkerThreadsIdle`,
`WorkerThreadsBusy`, `WorkerQueuePending` by `WorkerKind`. `worker_task_durations` — the task
histogram: `TaskObservationCount`, `TaskMean`, `TaskP50/P95`.

`thread_cpu` — the CPU counters as measures, with rates in cores:
`ThreadCpuSeconds` / `ThreadCpuRate` by `ThreadKind` (`main`, or a worker kind,
summed over that kind's threads across their lifetimes) and `CpuMode`
(`user` / `system`); `ProcessCpuSeconds` / `ProcessCpuRate` for the whole
process (`process.cpu.time`, no thread kind). `ProcessCpuRate` sums each
series' rate while it reported. A bucket with pod restarts therefore over-reads:
a 2-hour bucket with 24 pod starts read 2.48 cores where the CPU the fleet
spent in it, `ProcessCpuSeconds / (_time_grain / 1000)`, was 1.09. Read fleet
cores and cost from the counter over `_time_grain`, and keep the rate for a
per-instance reading. Main-thread CPU is what the
scheduler, the engine and request handling spend; the difference between
process and main is the workers plus V8's own threads. **There is no
per-component CPU on the main thread** — Node cannot attribute CPU to an
async context — so the scheduler's main-thread cost is read from its span
durations and the event-loop metrics, and its ClickHouse cost from
`clickhouse_cost`.

`process_memory` — `ProcessRss`, the process's resident memory from
`process.memory.usage`, an up-down counter in `metrics_sum`.

`thread_heap` — `ThreadHeapUsed` and `ThreadHeapLimit` per worker thread
(`ThreadKind`, `ThreadIndex`). The
main isolate's heap is the existing `v8js.memory.*` family. `ThreadIndex` is
the thread's position among its kind's live threads, from 0; a new thread
takes the lowest free index. One index's series can span every thread that
held it. An index appears in the export only while a live thread of its kind
holds it.

`thread_memory` — `ThreadArrayBuffers` and `ThreadExternalMemory` per thread
(`ThreadKind`, `ThreadIndex`). The main thread reports as `ThreadKind = 'main'`
with `ThreadIndex = 0` at every export. `ThreadArrayBuffers` is the live
`ArrayBuffer` and `SharedArrayBuffer` bytes the thread allocated. A buffer
counts only on the thread that allocated it, so the sum over a process's
threads counts each buffer once. `ThreadExternalMemory` is the external memory
V8 accounts to the thread's isolate. It includes `ArrayBuffer` bytes and
excludes `SharedArrayBuffer` bytes.

A worker thread reports when its first task loads the worker module and again
after every task. Its CPU includes work through the last task. An idle thread's
heap and memory readings reflect its last task. A pool with `min_threads` above
zero can hold threads that have not run a task yet; those threads report
nothing. In the live deployment, the `telemetry` kind (`min_threads: 1`)
reports from its first delivery. `sql` threads report after their first
in-memory query.

## ClickHouse cost (`clickhouse_cost`)

`noemata_queries` reads `system.query_log` rows whose `log_comment` is the
tag every Noemata statement sets:

```json
{
  "app": "noemata",
  "component": "workflow",
  "workflow": "@frames/@noemata/detectors.workflows.json#workflow_failing",
  "kind": "workflow",
  "plan": "d2039f9370cb9b4ece706d9dcecb1458",
  "route": "@opentelemetry/services/{ServiceName}",
  "frame_id": "@opentelemetry/services/checkout",
  "page_id": "@opentelemetry/services/{ServiceName}",
  "query_route": "@opentelemetry/services/{ServiceName}",
  "query_frame_id": "@opentelemetry/services/checkout",
  "query_frame_document_id": "@opentelemetry/services/{ServiceName}",
  "node": "overview/body/0",
  "bucket_seconds": 60,
  "window_seconds": 3600,
  "service": "noemata-server",
  "instance": "<service.instance.id>",
  "environment": "demo",
  "deployment": "noemata"
}
```

Workflow statements include `workflow`, the workflow ref. Frame-node
statements include `plan` (the planned statement digest, `QueryPlan.id`, which
is shared across executions with different bound values), the identity fields,
and the engine node path. Identity fields describe the rendered frame, the
page, and the query frame whose view compiled the statement. A workflow
statement records the frame of its workflows file and has no page. Empty
identity values are omitted.

A frame-node statement whose query context has a bucket interval records
`bucket_seconds`, the interval in whole seconds. A statement whose query
context has a time range records `window_seconds`, the length of that range in
whole seconds. Both describe the context the statement compiled under. The
server copies both fields from a relayed browser statement when they are
non-negative safe integers.

`noemata_queries` derives from `queries` of `@clickhouse/views/queries` and
inherits its scalars; `@frames/@clickhouse/README.md` describes them. The view
adds the scalars below and nothing that `queries` already names.

This is the only source of a statement's **CPU time**: `CpuMs`
(`OSCPUVirtualTimeMicroseconds`), `UserCpuMs` and `SystemCpuMs`, all from
`queries`. Inherited row scalars include `DurationMs`,
`ReadRows`, `ReadBytes`, `WrittenRows`, `WrittenBytes`, `ResultRows`,
`ResultBytes`, `PeakMemoryBytes`, `QueryKind` (ClickHouse's `query_kind`:
`Select`, `Insert`, `AsyncInsertFlush`, `Alter`, …), `QueryText`, `QueryHash`,
`TableList`, `ExceptionCode`, `IsFinished`, `IsException`, `IsFailed` and
`IsCancelled`. `IsFailed` excludes cancellations (exception code 394), which
`IsCancelled` covers. `Component`, `WorkflowRef`, `NoemataQueryKind` (the
tag's `kind`, the value spans carry as `QueryKind`), `EmitterService`,
`EmitterInstance`, `DeploymentEnvironment` (the resource's
`deployment.environment.name`, absent when the instance does not set one),
`DeploymentName`, `Plan`, `Route`, `FrameId`, `PageId`, `QueryRoute`,
`QueryFrameId`, `QueryFrameDocumentId`, and `NodePath` come from the tag; `QueryId` joins the row to its span (`db_statements.QueryId`)
and `EmitterInstance` to the instance's other signals. `Statement` is the
logged query text without its trailing `FORMAT` clause. This text matches the
plan key used to calculate `Plan`. `ExceptionText` is the exception
message without the server version, cut at 300 characters.

Four array scalars filter the `Tables`, `Columns`, and `Projections` arrays of
`queries` by physical name:

- `RollupTargetsRead`: tables named `<database>.noemata_rollup_<name>__<8 hex>`,
  the rollup target tables. The stable rollup views carry no hash suffix and
  are excluded.
- `StoredColumnsRead`: columns named `<database>.<table>.__nm_<8 hex>`, the
  stored columns.
- `ProjectionsRead`: projections named `<database>.<table>.__nm_<8 hex>`.
- `MapKeysRead`: Map key subcolumns, such as
  ``default.otel_traces.`SpanAttributes.key_http.route` ``.

Two scalars read numeric fields of the tag:

- `BucketSeconds`: `bucket_seconds`, the bucket interval of the statement's
  query context in seconds.
- `WindowSeconds`: `window_seconds`, the length of the time range of the
  statement's query context in seconds.

Each scalar returns `0` when the tag lacks its field: for a statement without
a bucket interval or time range, for a statement outside a frame node, and for
a row written by a build that does not write the field.

The query log records every object ClickHouse read, including stored columns
read by scalars that a statement computes in a CTE. A stored column and a
rollup target name their declaration in their comment.
`@core/views/database` reads the declaration. Projections have no comments,
so `ProjectionsRead` contains only physical names. Reading `CpuMs` costs most
of a scan: summing it by declaration over 7 days of one server's query log
(19.7 million rows) read 9.0 GB in 18.7 s.

Inherited aggregates: `QueryCount`, `FailedQueryCount`, `CancelledQueryCount`,
`FailureRate`, `CpuTimeTotal`, `DurationTotal`, `ReadBytesTotal`,
`ReadRowsTotal`, `WrittenBytesTotal`, `PeakMemoryMax` and `DurationP50/P95/P99`.
The duration quantiles are `quantileDD(0.01, q)` over finished statements and
are NULL when none finished. `ResultBytesTotal` and `PlanCount`
(`uniqExact(Plan)`) are added here.

A query above the table level resolves an aggregate name against every table
of the frame's view, so a frame that imports `clickhouse_cost` cannot read a
different aggregate of the same name (`FailureRate`, `DurationP95`,
`QueryCount`, `UserCount`) from another table in a join or an outer query.

`ClickHouseHost` is the first label of the query log's `hostname`
(`clickhouse-0` for `clickhouse-0.clickhouse.default.svc.cluster.local`).
`resource_hosts` in the same view reads `otel_metrics_gauge` rows whose
resource has a `host.type`: `HostLabel` (`k8s.pod.name`, else `host.name`),
`HostType`, `HostFamily`, `CloudRegion`. Joining the two on
`HostLabel = ClickHouseHost` gives the ClickHouse server's machine type.
`views/clickhouse_cost/tables.resources.json` declares `otel_metrics_gauge`
with `managed: false` and the columns `resource_hosts` reads (the series
identity, `TimeUnix` and `Value`); the `@opentelemetry` pack holds the entry
that creates the table. The entry takes `enabled` from that pack's template,
so it is disabled when `collect.schema` names `collector`.
Read `resource_hosts` as a row lookup (`where` on `HostLabel`, no aggregate,
`limit: 1`, a `timeout` with `on_timeout: partial`): it exits at the first
matching row, where a grouped read scans the whole range because the table's
sort key starts with `ServiceName` and `MetricName`.

The table lives in the workspace's own ClickHouse (the same server the file
store is in). It needs `SELECT` on `system.query_log` and reads only
statements executed there; a relayed browser query is tagged by the server
that relayed it. `AsyncInsertFlush` rows carry the tag of the statement that
triggered the flush. Statements from an instance that does not set the tag
are not in the table.

## Metrics

`metrics_gauge`:

- Server and runner — `v8js.memory.heap.used`, `v8js.memory.heap.limit`,
  `v8js.memory.heap.space.{physical_size,available_size}` (attribute
  `v8js.heap.space.name`, 13 V8 spaces), `nodejs.eventloop.utilization`,
  `nodejs.eventloop.delay.{min,max,mean,p50,p90,p99,stddev}`,
  `process.memory.usage` (RSS, bytes), `noemata.scheduler.{runs.inflight,
runs.pending,capacity,leases.held}`, `noemata.thread.heap.{used,limit}`
  (`noemata.thread.kind`, `noemata.thread.index`), `noemata.worker.threads`
  (`noemata.worker.state`), `noemata.worker.queue.pending`,
  `noemata.alert.level` (the runner's alert lifecycle, one series per alert
  identity).
- Client — `noemata.worker.threads`, `noemata.worker.queue.pending`.

`level` measures over the runtime gauges (series identity includes the
`v8js.heap.space.name` attribute, so one process has 13 heap series):

| Measure                   | Metric                         | `reduce` / `combine` |
| ------------------------- | ------------------------------ | -------------------- |
| `HeapUsedSum`             | `v8js.memory.heap.used`        | `latest` / `sum`     |
| `HeapLimitSum`            | `v8js.memory.heap.limit`       | `latest` / `sum`     |
| `HeapUsedPeak`            | `v8js.memory.heap.used`        | `max` / `sum`        |
| `EventLoopDelayLatest`    | `nodejs.eventloop.delay.p99`   | `latest` / `max`     |
| `EventLoopDelayMax`       | `nodejs.eventloop.delay.p99`   | `max` / `max`        |
| `EventLoopUtilizationMax` | `nodejs.eventloop.utilization` | `max` / `max`        |

The Instances and scheduler pages read `HeapUsedSum / HeapLimitSum` as the heap
share. `HeapUsedPeak` adds each heap space's own peak, so it can exceed the
peak of the simultaneous total (by 0.6% on a 1 h window).

`metrics_sum` (cumulative counters; a window's reading is the per-series
increase, which the `counter` measures compute):

- `db.client.operation.count`, `noemata.db.client.request.bytes`,
  `noemata.db.client.response.bytes`, `noemata.db.server.read.bytes`,
  `noemata.db.server.written.bytes`, `noemata.db.server.duration` (seconds of
  server time) — all by `db.system.name`, `db.operation.name`,
  `noemata.db.query_kind`, `noemata.component` and, for the engine's paths,
  `noemata.db.cache`; `error.type` when the statement failed.
- `noemata.db.query_plan.count` by `noemata.db.plan`, `db.system.name`,
  `noemata.db.query_kind` and `noemata.component`.
- `noemata.db.cache.entries` and `noemata.db.cache.bytes` — retained query
  results and their bytes, reported as levels by `db.system.name`.
  `noemata.db.cache.evictions` counts results dropped or refused, by
  `db.system.name` and `noemata.db.cache.eviction.reason`
  (`expired`, `capacity`, `replaced`, `oversized`).
- `noemata.fs.bytes` by `noemata.fs.direction` (`read` / `written`),
  `noemata.fs.area` (the area id, such as `workflow_runs`; empty outside
  every area), `noemata.component`.
- `noemata.scheduler.ticks` by `noemata.scheduler.tick.outcome`.
- `process.cpu.time` and `noemata.thread.cpu.time` by `cpu.mode`
  (`user` / `system`), the latter by `noemata.thread.kind`.
- `nodejs.eventloop.time` by `nodejs.eventloop.state`,
  `noemata.worker.tasks.pending`, `noemata.db.client.queue.pending`,
  `noemata.db.client.requests.in_flight`,
  `noemata.workflow.delivery.{dropped.batches,dropped.records,failures}`.

`metrics_histogram`:

- All services — `db.client.operation.duration` (seconds),
  `db.client.response.returned_rows`, `noemata.worker.task.duration`,
  `noemata.http.client.socket_wait.duration`, `noemata.autocomplete.duration`
  (attribute `noemata.autocomplete.operation`), `noemata.db.in_memory.duration`
  (seconds, every in-memory execution, including the ones whose span is not
  exported; `noemata.db.query_kind`, `noemata.component`, `noemata.worker.mode`).
- Server and runner — `noemata.fs.operation.duration` (`noemata.fs.operation`,
  `noemata.component`), `noemata.scheduler.tick.duration`,
  `noemata.workflow.run.duration` (`noemata.workflow.run.outcome`),
  `noemata.db.client.queue.duration`, `v8js.gc.duration` (`v8js.gc.type`).
- Client — `noemata.browser.navigation.duration` (`http.route`),
  `noemata.browser.web_vital.duration` (`noemata.web_vital`),
  `noemata.browser.web_vital.cls`, `noemata.browser.long_task.duration`,
  `noemata.browser.total_blocking_time`, `noemata.frame.render.duration` —
  **emitted but unused**; the frame-render panels read the `frame.render` span
  instead.

All histograms are cumulative (`AggregationTemporality = 2`). Read them
through a `distribution` measure (as the component views do) or as a
per-series `counter` (`GcSecondsDelta` over `v8js.gc.duration`'s `Sum`), never
`sum(Sum)/grain`. `GcSecondsRate` is its `rate`; `GcTimeShare` divides it by
the number of reporting instances.

**The second-unit histograms have explicit bucket boundaries** (5 ms … 600 s).
An instance running a build without them uses the SDK default ladder sized
for milliseconds, where every observation sits in the first bucket and a
quantile reads its ceiling (a p95 of 4.8 s on calls averaging 0.5 s). Over a
window that mixes both ladders a `quantile` reads NULL.

## Logs (`otel_logs`)

Low volume and structured. `ScopeName` carries the emitting package
(`@noemata/clickhouse`, `@noemata/frames`, `noemata-browser`,
`noemata.workflows`). **`noemata.logger.name` is never populated** (0 of 231
rows on the instrumented instance and 0 of 4,767 earlier). `LoggerName` always
resolves to `ScopeName` — the fallback is the whole story, not an edge case.

`Component` (`noemata.component`) is on every record emitted under a
component: run records carry `workflow`, scheduler warnings `scheduler`.

**The server's pino log lines are not exported over OTLP.** Scheduler warnings,
request logs and request errors go to stdout. On Kubernetes, a node agent with
a `file_log` receiver can copy container stdout into `otel_logs`. One such
agent used the pod's `app` label as `ServiceName`, left `service.namespace`
empty, set `SeverityNumber` to 0 and kept the pino JSON line in `Body`. The `logs` view includes these rows through
its `noemata-` name filter, but severity filters and the `server_log_errors`
rule skip them. From 2026-09-22 through 2026-09-28, the table held 1,516
`workflow_scheduler` warnings and four request errors. Read the level from
`JSONExtractInt(Body, 'level')` (40 is a warning, 50 an error).

Exceptions ride on `exception.type` / `.message` / `.stacktrace` (`IsException`,
`ExceptionType`, `ExceptionMessage`, `ExceptionStacktrace`). `LogCause`
is the first line of `Body`, cut at 160 characters, for grouping error records.
Aggregates: `ErrorRecordCount`, `ProblemRecordCount` (`SeverityNumber >= 13`),
`WarningRecordCount` (`ProblemRecordCount` that are not errors), `ClientErrorCount`
(`IsError AND NOT IsHeadless`).
A record logged from inside a block carries `noemata.source.path` and
`noemata.source.pointer` (`SourcePath`, `SourcePointer`): the page or template
file and the JSON pointer of the block that raised it. `NodePath`
(`noemata.node.path`) is the readable path of that block: the nearest declared
`id` and the position beneath it. `exception.type` is
a **free-form JS constructor name**, not an enum — observed: `Error`,
`AbortError`, `ExpressionError`, `TypeError`, `AggregateError`,
`HeterogeneousColumnError`.

The UX page's Errors tab additionally reads the frame-authoring context an error carries
when there is one: `noemata.source.path`, `noemata.source.pointer`,
`noemata.node.id`, `noemata.node.path`, and `RunId` (`noemata.run.id`).

## Workflow runs (`otel_logs`, `noemata.workflow.run`)

The executor emits one `noemata.workflow.run` record per finished run through
the server's logger (`@frames/@noemata/docs/reference/record-conventions.md`).
Noemata pages and workflow-health rules use the core pack's
`@core/views/workflows` tables. The root frame reads `workflow_runs`,
`workflow_run_spans`, and `workflow_alerts` for `workflow_noisy`. The Scheduler
frame reads `workflow_runs`, `workflow_run_spans`, `workflow_health_alerts`,
and `workflow_health_readings` for workflow state. See
`@frames/+/detections/workflows/README.md` for the table schemas.

Both frames filter these tables with `ServiceName LIKE 'noemata-%'`, the same
filter used by `@noemata/views/logs`. This filter lets ClickHouse use
`proj_service_time`. In the measured deployment, a 24-hour query read 171
thousand rows. The
Scheduler frame adds `WorkspaceName` and `ServerLabel` to each imported table.
`ServerLabel` uses `WorkspaceName` when it is non-empty and otherwise uses
`ServiceInstanceId`. The gauge-based `workflow_health_readings` table has no
`InstanceId`.

Detection records carry the subject's resource. `workflow_noisy` therefore
counts transitions about Noemata services. In a one-day sample,
`logging_stopped` emitted 79 transitions, 38 about Noemata services, and
`host_resized` emitted 74 transitions, none about Noemata services.
`ErrorCause` strips workflow-step and `DB::Exception` prefixes. It ends
before `in scope` and `(while …)` and is truncated to 160 characters. One 24-hour sample grouped 19 distinct errors into two
causes. A workflow without a run has no run record. The Scheduler page and
`@block/workflows` join run history to definitions read from the workspace.

`workflow_runs` selects its rows on the physical `EventName` column, which the
server's logger sets on every record. The `@opentelemetry/views/logs` scalar
`EventLabel` falls back to `LogAttributes['event.name']`; a filter on it reads
the attribute map of every row in the window.

## Plan demand records (`otel_logs`, `noemata.db.plan_demand`)

The database engine emits `noemata.db.plan_demand` records under the
`@noemata/frames` scope, at most one per plan and hour in each process.

- A workflow statement that the engine prepares is reported at its first run
  in the process. Later records are one hour apart, at an offset into the hour
  that its plan ID fixes, and the second record follows the first by one to
  two hours.
- Any other statement is reported when the engine first plans it in an hour.

- `noemata.db.plan_id` (`LogAttributes`) is the plan ID, the `plan` field of
  the statement's `log_comment` in `system.query_log`.
- `Body` is JSON: `{ plan, levels }`. `levels` has one entry for each level of
  the statement whose `FROM` reads a single view table, in compile order.
- A level holds `table` (the physical table), `view_table` (the view table
  the level read, as `<frame>#<name>`; an imported table is named by the
  frame that imports it, such as `@claude_code#metrics_sum`), `timestamp`
  (the table's timestamp expression, absent for a table without one), and the
  sorted, de-duplicated lists `group_by`, `where`, `aggregates` and `rows`.
  `where` holds the conjuncts of the table's predicate with its route
  predicates, of the page filters on the table, and of the level's `WHERE`.
  `aggregates` holds the table aggregates the level reads and the aggregate
  calls it writes itself. `rows` holds the row scalars and physical columns
  it reads outside aggregates.
- Each expression is ClickHouse SQL over the physical columns, expanded
  through the view table's declared scalars. A stored column or rollup that
  the compile read does not appear.
- Placeholders stay placeholders, such as `{_filter_0_0:String}` for a page
  filter value and `{_time_bucket_count:UInt32}` in `_time_bucket`. The bucket
  width is a value of each run, so the record holds only its unit.
- A level whose demand cannot be described holds `table`, `view_table` and
  `refused`: a `LevelDemandRefusalCode` (`window`, `subquery`,
  `qualified_name`, …), or
  `unexpandable` when a scalar it reads evaluates a window function, such as
  the rate of a time series.
- Capture mode `none` emits no record. A body over 32,768 characters is not
  emitted. A statement without such a level emits no record.

## Cross-signal joins

`spans.templates.json#/expr/subtree_spans` supplies the server and scheduler
waterfalls. It reads the caller's `traces` view and `RunTrace` / `RunSpan`
context values, includes the root span and four descendant levels, expands
the selected time range by one hour on each side, and returns at most 500 spans.

`TraceId` / `SpanId` join a log line to the span that produced it
(`IsTraceLinked`) — what the error drawer's waterfall and its ±2-minute log
context use, both bounded by `Timestamp BETWEEN ±2 MINUTE` so they prune.
`InstanceId` and `WorkspaceName` are shared by every signal and are how one
server is followed across tabs. `QueryId` joins a statement span to its
`system.query_log` row (`clickhouse_cost.QueryId`), and `EmitterInstance` there
is the span's `InstanceId`. A `workflow.run` span's children are the run's
statements, file-store calls and worker tasks; the pull that launched it is
the span's parent.

## Breakdown dimensions worth knowing

`Component` (on whose behalf) · `QueryKind` (which subsystem; `NoemataQueryKind` on `noemata_queries`) · `ServerLabel` /
`WorkspaceName` (which worktree) · `ServiceName` · `Role` (server, runner,
viewer) · `ApiRoute` · `HttpStatusClass` · `DbCacheStatus` ·
`DbOperationName` · `FsOperation` / `FsArea` · `Pass` / `JournalOperation` ·
`WorkerKind` / `WorkerMode` · `ThreadKind` / `CpuMode` · `InMemoryOutcome` ·
`NavRoute` / `NavigationRoute` · `WebVitalName` · `GcType` · `HeapSpaceName` ·
`LoggerName` · `ExceptionType` · `DeploymentEnvironment`.

## Dashboards in this pack

Dashboard queries retain declared metric names such as `RequestCount`, `HeapUsedSum`, and `HeapLimitSum`. Use those names in chart channels and row expressions; view metadata and block titles supply display labels and formats.

The pack provides eight pages at `@noemata` and its child routes. The default time range is 24 hours. Most panels use that range; the page descriptions identify panels that use another range.

| Page      | Route                | Data shown                                                                                         |
| --------- | -------------------- | -------------------------------------------------------------------------------------------------- |
| Overview  | `@noemata`           | Detection events, browser performance, workflow runs, process health, ClickHouse cost and storage. |
| UX        | `@noemata/ux`        | Browser renders, queries, errors, page loads and route changes.                                    |
| Server    | `@noemata/server`    | API requests, endpoint latency, ClickHouse proxy activity and server errors.                       |
| Scheduler | `@noemata/scheduler` | Workflow state, run history, admission wait, scheduler activity and workflow query cost.           |
| Queries   | `@noemata/queries`   | ClickHouse statements issued by Noemata, grouped by component, query kind, failure and table.      |
| Instances | `@noemata/instances` | Fleet CPU, heap, event-loop delay, processes, builds and restarts.                                 |
| Storage   | `@noemata/storage`   | Current ClickHouse disk use, table sizes, daily data growth and file-store tables.                 |
| Resources | `@noemata/resources` | Rollups and stored columns by declaration: storage, insert cost, reads, skips and reading frames.  |

The Overview links to the seven detail pages. `@noemata/instances/{InstanceId}` shows one server-side process. Entity routes use the instance ID as a scope parameter.

The core pack page serves `@noemata/+/detections`. The page lists workflows defined under `@noemata`. It shows detections and alert readings owned by or observed on `@noemata` and its descendants. The pack's `+/detections/index.frame.json` defines the page's view. It imports `@core/views/detections` and `@core/views/workflows`, and derives `workflow_readings` from `all_frame_workflow_readings` with `frames` set to the host frame (`_host_frame_id`).

### Overview

The Overview has an environment filter, the **Alerts and changes** rail, three summary cards and a live-instance table. Its cards cover scheduler health, operating cost and dependencies. The scheduler and dependency cards carry a verdict badge that counts the firing alerts and open recommendations of the rules in their domain. The dependency card shows the remaining error budget of `slo_api_success` when the rule has a budget reading.

The rail is `@core/detections.templates.json#/block/frame_rail` with `frame` set to `@noemata`. It reads the `detections` and `alert_readings` tables of `@core/views/detections`, which cover the rules defined under `@noemata` and the records observed on its pages. `Changes` contains records from the `appears`, `changes`, and `value_change` detectors without alert state. `Alerts` contains all other records and one bar per alert episode. The badge beside the title counts the alerts that fired inside the range and the alerts still firing. Selecting a rule opens `@core/detections.templates.json#/block/rule_drawer`, which shows workflow facts, an **Instances** rail, and the guide. A modified click opens the rule page. Selecting a marker opens its instance page.

The instance table shows processes seen in the last two minutes. Each row links to the instance page and shows its recent alerts.

### Scheduler

The Scheduler page has Overview, Runs and Workflows sections. Overview shows workflow states, run outcomes, admission wait, scheduler capacity, runner health, and query cost. The workflow list includes every workflow in the workspace, including definitions without a run. Its state comes from `workflow_states` in `@frames/@core/workflows.templates.json`. The template reports `invalid` when a workflow file fails to load or a workflow fails to resolve or validate, with the error under its name. It reports `failing`, `silent`, `slow`, and `noisy` from workflow-health alerts; `not in range` for scheduled workflows without a run in the selected range; `ok`; and `off` for disabled workflows.

Runs shows run counts, failures by cause, duration bands, run-time share by workflow and recent run records. A run record links to its runner instance. Workflows shows admission wait and ClickHouse CPU by workflow, plus each workflow's state and latest runs.

### UX

The UX page reads browser spans and logs. Frame-render, navigation and page-load measures exclude headless captures. The page shows render duration, query time, errors, page-load timings, resource transfers and in-app route changes. The client reports no user ID; the page counts sessions.

### Server

The Server page covers the API servers and read-only viewer. It excludes workflow runners and change-feed long polls. Overview shows request outcomes, latency, endpoint activity and server alerts. Endpoints groups requests by route, method, status and caller type. Queries shows browser requests relayed to ClickHouse and their admission waits. Errors groups server logs and failed requests. Caller-aborted requests are reported separately from API errors.

### Queries

The Queries page reads Noemata statements from `system.query_log`. It shows CPU use by component and query kind, daily CPU cost, failed statements, query shapes, tables read and query spans served from cache or the in-memory engine.

CPU cost is estimated per ClickHouse host from its latest observed machine type and region in the hour ending at the selected window’s end. The page lists each host’s bundled USD/vCPU-hour rate and labels default-price fallbacks. Statement rows and execution drawers separate components and query kinds. Daily cost normalizes CPU usage to 24 hours and excludes idle capacity, background work, storage and network charges. The effective window includes time-grid rounding and is displayed in hours.

### Instances

The Instances page shows servers, workflow runners and viewers. Fleet charts group CPU, heap and event-loop delay by role. The live process table uses readings from the last two minutes. Build and restart tables use runtime resource attributes. Selecting a build or a server opens a drawer that lists its processes in the selected range, newest first, with the first and last reading and the peak heap of each. A row of the drawer opens the instance page.

`@noemata/instances/{InstanceId}` filters by the instance ID and shows one process's identity, heap, event-loop delay, CPU, API requests, ClickHouse queries, frame renders, workflow runs and related detections. `Host` is the `HostName` scalar: the Kubernetes node of a pod, or `host.name` elsewhere. It links to `@opentelemetry/hosts/{HostName}` when `host_readings` has a `system.cpu.logical.count` point for that host in the selected range. `host_readings` is the `hostmetrics` table of `@opentelemetry/views/hosts` without the instance scope. `Pod` links to the pod page under `@opentelemetry/k8s` when the instance reports `k8s.pod.name`.

### Storage

The Storage page reads ClickHouse system tables. It shows current disk use, bytes per daily partition, table sizes and retained history. File-store tables are grouped by workspace database.

## Resources

The Resources page reads `@core/views/database` and `noemata_queries` (`@noemata/views/clickhouse_cost`). It lists the current deployment's rollups and ClickHouse columns with owner comments. Rows show the declaration (`<path>#<key>`) and the frame of its resources file when recorded. Each row links to the resource entry through `ResourceRef`. Rollup rows show stored bytes and rows, materialized-view executions, insert time, time per insert, failed inserts, and Noemata `SELECT` queries that read the target (`RollupTargetsRead`), including the last read. A retired rollup continues to run until prune drops it, so it can have insert time and no reads. The enabled, hourly `resource_prune` workflow (`resources/prune.workflows.json`) retires undeclared rollups and recorded accelerators, then drops them after seven days. Its guide lists the grants the instance identity needs. The summary shows the average time this deployment's rollups add to inserts that run at least one of them. It groups by `InsertQueryId` and excludes ClickHouse log flushes. A second table lists rollup views in other databases on the server, such as another deployment or a `dev-ws` worktree, with insert time and time per insert. Stored column rows show the stored expression, its table, and compressed size. Publish the current declarations to add owner comments to previously installed resources.

`resources/resource.templates.json` renders `+/manage/resources` and `+/manage/resources/{ResourceName}`. Pass `@expr/from_resources` rows as `declared`, `@core/manage.templates.json#/expr/stored_resources` rows as `stored`, `@core/manage.templates.json#/expr/resource_reads` rows as `reads`, and the `resource/analyze` table of `@expr/command` as `analysis`. `stored` has one row per installed declaration with `ResourceRef`, `Installed`, `StoredBytes`, and `StoredRows` (`null` for a stored column). `reads` has one row per declaration read in the range with `ResourceRef`, `ReadCount`, `ReadRowCount`, `ReadByteCount`, `ReadServerMs`, and `LastReadAt`. The templates join both to `declared` on `Ref`, and keep the `analysis` rows whose `ResourceRef` is the `Ref` of a `declared` row. Stored sizes, reads, and answered executions cover stored columns and rollups; projections, inline views, and tables show none. Both templates contain a `@block/timerange`.

`#/block/list` lists every `declared` row with a switch for `enabled`, `disabled`, or `unused` (installed with no row in `reads`) and a Kind option. A card shows the stored bytes of enabled resources and how many are installed. Two cards show the server time of the executions that enabled declarations answer and that disabled declarations would answer, each execution counted once, as shares of the server time of all analyzed executions. The table shows each resource's name with its bound view table or error, kind, status, publication badge, stored bytes or `not installed`, reads, read server time, last read, and the runs and server time of the executions it answers, sorted by path and name, 10 rows per page. Each row links to the resource's detail page under its owner. Storybook renders the template from inline rows (`Templates/Resource list`).

`#/block/detail` renders the first `declared` row and also requires `plan_reads`, the `@core/manage.templates.json#/expr/resource_plan_reads` rows. The header shows the resource kind and name and an Enabled switch, which runs `resource/enable` or `resource/disable` for the resource's `Ref`; publishing the draft applies the change. The Definition panel shows the name, kind, declaring file, owning frame, bound view table, and publication badge, followed by what the resource computes from the row's `Definition`: a stored column's expression and index, a rollup's dimensions, measures, row condition, and variants, a projection's sort order and stored columns, or an inline view's SQL query. A `table` entry shows no kind-specific fields. The Storage panel shows stored bytes, and rows for a rollup, or states that the resource is not installed or that its kind has no measured size. The Usage panel shows the resource's reads, bytes read, and server time, and its `plan_reads` rows by server time; each row links to `+/manage/queries/{PlanId}`. The Answered plans panel shows the runs, bytes read, and server time of the executions whose plans the resource answers, or would answer if enabled, with their shares of all analyzed executions, and the answered plans by server time, each linking to `+/manage/queries/{PlanId}`. The Pages and workflows panel lists the consumers of those executions with each one's share of its consumer's server time. Storybook renders the template from inline rows (`Templates/Resource detail`).

`resources/usage.templates.json` renders `+/manage/queries` and `+/manage/pages`.
Pass `@core/manage.templates.json#/expr/plan_executions` rows as `executions`:
`plan`, `frame_id`, `workflow`, `statement`, `query_count`, `read_bytes`, and
`server_ms`. The page templates also require `page_plans`, the
`@core/manage.templates.json#/expr/page_plans` rows grouped by `Route`,
`FrameId`, `PageId`, and `Plan`. These rows contain `QueryCount`, `ReadBytes`,
`ServerMs`, summed peak memory as `MemoryBytes`, and maximum peak memory as
`PeakMemory`. The inputs come from `statement_costs` through
`@core/manage.templates.json#/expr/query_costs`. Server time is the
`ServerMs` of `statement_costs`. List templates rank plans and pages by bytes
read. Detail templates require a one-row `cost` value and `cost_totals` with
`TotalRead` and `TotalServerTime`. Query cost includes `Runs`, `Read`,
`ServerTime`, `P50` and `P95` (server time quantiles), `PeakMemory`, and
`Consumers`. Page cost includes `Runs`, `Read`, `ServerTime`, `P50`,
`P95`, `PeakMemory`, `Instances`, and `Plans`. All templates also require
`answers`, the `@core/manage.templates.json#/expr/analysis_answers` rows. List
templates count disabled declarations in `answers` that would answer each plan
or page (Suggestions), then sum bytes read by plans and pages with
suggestions. `#/block/overview` renders the Cost and Resources panels. The
Resources panel lists the stored columns and rollups in `answers`, with the
server time of the executions they answer and its share of `cost.ServerTime`.
`#/block/page_detail` counts page executions. `#/block/query_detail` also
requires `qd_series`, which holds bytes read per `_time_bucket`. Storybook
renders these templates from inline rows (`Templates/Resource usage`).

### Added views

`@noemata/views/detections` groups detection records into alerts, recommendations, and changes. It assigns this pack's rules to the `users`, `scheduler`, and `risk` domains; rules from other packs have an empty domain. The `detection_records` table adds `DetectionCount`, `LatestBudgetRemaining` (from the latest record by timestamp and event ID), and `BudgetReadingCount`. `WorkflowName`, `OwnerFrameId`, and `InstanceRouteKey` hold the route parameters for an instance page at `{OwnerFrameId}/+/detections/workflows/{WorkflowName}/instances/{InstanceRouteKey}`. `Instance` contains the raw group values. `InstanceLabel` uses `noemata.detection.label`, falling back to `InstanceRouteKey` when the attribute is absent. The **What changed?** rails on the scheduler, server, and UX pages read `caption_events` from context. Selecting a rule opens `@core/detections.templates.json#/block/rule_drawer`, which shows workflow facts, an Instances rail, and the guide when the rule has a workflow. A marker opens its instance page.

`@noemata/views/storage` reports file-store table bytes and rows plus the used share of each ClickHouse disk.

The pack includes `slo_api_success`, a seven-day SLO rule. The overview and UX pages show its latest budget reading when available. Declare latency SLOs in overlays; see [SLI measures](#sli-measures).

## Detection rules (`detectors.workflows.json`)

`detectors.workflows.json` defines each rule. A rule with parameters uses a template in `workflows.templates.json`; every other rule holds its `execute` inline. The `Default` column records whether each workflow runs after installation and what it records. Rules marked with † need a deployment-specific threshold and remain disabled. A `detectors.workflows.overrides.json` overlay can change `enabled`, `schedule`, template parameters, or inline `execute` logic.

Server, API, and workflow rules set `observed_route` to `@opentelemetry/services/noemata-server`, matching the service name reported by workflow runners. `frame_render_latency` targets `@opentelemetry/services/noemata-client`. The `ingestion_stopped_*` rules describe the telemetry pipeline and omit `observed_route`. The service pages show detections from rules that target them.

`guides.templates.json` holds the `{ use }` guides for `server_log_errors` and `slo_api_success`. On a `server_log_errors` instance page, the guide shows error records over time with the firing windows and examines likely causes: recurring messages with full text and traces, ClickHouse and workflow-step errors, and error records over time per instance and build. On the workflow page, it charts error records by scope. The `slo_api_success` guide shows the budget left now and at the start of the range from the rule's `noemata.burn_rate.budget_remaining` readings, the burn rate of each window from its `noemata.burn_rate` readings against the 14.4 and 6 thresholds, the share of API calls with a 5xx status, and the 5xx rate over time of routes and instances whose rate is significantly higher than the rest's (pooled two-proportion z-test, Bonferroni-corrected at 0.01). The breakdowns are the `api_failures_by_route` and `api_failures_by_instance` templates in the same file, which take the environment as `environment`.

The other 15 rules have Markdown guides that embed evidence cells between
**Levels** and **Next steps**. The rules observe the `noemata-server` or
`noemata-client` service page, so each cell switches to the Noemata page that
holds the evidence: `@noemata/server` for the API rules (`api_errors`,
`api_latency`, `proxy_latency`, `server_versions`, and the shared
`api_failures_by_route`), `@noemata/scheduler` for the workflow rules
(`workflow_runs`, `workflow_duration`, `workflow_rows`,
`workflow_alert_records`, `environment_runs`, `runs_on_time`), `@noemata/ux`
for the client rules (`frame_renders`, `page_loads`), and the pack root for
the ingestion rules (`trace_rows`, `log_rows`, `metric_rows`). The templates
filter by the environment, server, workflow ref, or frame id the instance
names, read through `detection_group`, and shade the firing windows. The
**Next steps** paragraphs link to page sections with `frame:` links. The guides
for `workflow_failing`, `workflow_slow`, `workflow_noisy`, and
`workflow_silent_stream` also link to the monitored workflow definition after
**Next steps**.

| Rule                        | Every          | Default        | Kind           | Variant    | Behavior                                                                                          |
| --------------------------- | -------------- | -------------- | -------------- | ---------- | ------------------------------------------------------------------------------------------------- |
| `ingestion_stopped_traces`  | 1m             | on · change    | change         | disappears | no spans from Noemata services for three one-minute runs; forgotten after 7d                      |
| `ingestion_stopped_logs`    | 1m             | on · change    | change         | disappears | no log records from Noemata services for three one-minute runs                                    |
| `ingestion_stopped_metrics` | 1m             | on · change    | change         | disappears | no gauge data points from Noemata services for three one-minute runs                              |
| `server_api_errors`         | 1m · 5m window | on · fault     | fault          | threshold  | server API error rate > 5% with ≥ 50 requests; resolves under 2%. Live: 1.1% over 20k spans in 6h |
| `frame_render_latency`      | 5m             | on · fault     | fault          | threshold  | p95 > 2s with ≥ 20 attributed renders per root frame id, for two runs                             |
| `api_latency_change`        | 5m             | on · change    | change         | changes    | server API p95 stepped up — the relative twin of the fixed `server_api_errors` posture            |
| `workflow_failing`          | 5m             | on · fault     | fault          | threshold  | the latest run of a workflow failed in three consecutive passes that saw a run — critical         |
| `workflow_failure_rate`     | 5m             | on · fault     | fault          | threshold  | share of finished runs failed, ≥ 20 finished runs: warning > 25%, critical > 50%, for two runs    |
| `workflow_slow`             | 1h             | on · recommend | recommendation | threshold  | run p95 exceeded 30s over 1h; widen the schedule or narrow the query                              |
| `workflow_noisy`            | 1d             | on · recommend | recommendation | threshold  | more than 50 alert transitions from one workflow per day                                          |
| `workflow_silent_stream`    | 1d             | on · recommend | recommendation | threshold  | seven consecutive daily checks with completed scheduled evaluations, all returning zero rows      |
| `clickhouse_proxy_slow`     | 15m            | on · recommend | recommendation | threshold  | ClickHouse proxy p95 exceeded 5s over 15m                                                         |
| `server_log_errors`         | 1m             | on · fault     | fault          | threshold  | server error logs outside workflow and ClickHouse-client failure reporting; live baseline is zero |
| `server_version_changed`    | 5m             | on · change    | change         | appears    | a `noemata-server` version first seen in 30d                                                      |
| `slo_api_success`           | 15m            | on · fault     | fault          | burn_rate  | API calls without a 5xx, objective 99.5%, 7-day window                                            |

Each ingestion rule collapses its signal to one literal identity row per run,
so the identity set is fixed at one per rule and absence is the alert.

The server, latency, render, version and SLO rules group by
`DeploymentEnvironment`. One ClickHouse can receive telemetry from several
deployments, such as a hosted runner and development servers, and each
environment then alerts separately. From 2026-09-21 to 09-28, every alert
these rules raised on the shared deployment came from a development server.
The ingestion heartbeats are not grouped, because an environment that goes
quiet at night would fire a critical alert.

`workflow_failure_rate` fires once per environment when more than 25% of
finished runs fail for two five-minute checks. Records with the `yielded`
outcome don't count. A ClickHouse error that fails many
workflows at once raises this alert instead of one alert per workflow. In the
same week, single-check bursts peaked at 21%, and one incident held 67% and
then 34%.

`workflow_failing` reads the run records of its own five-minute window from
the `noemata.workflows` logger, takes each workflow's latest finished run, and
reads 1 when that run failed. The alert needs three consecutive passes that
saw a run (`for: 3`), and a pass with no run for a workflow holds its level
and counters (`no_data: hold`). Hourly and daily workflows accumulate their
three failures across passes instead of resolving between runs. A newer
completed or aborted run resolves it. Its records carry `run.error` and
`run.failed_step` from that latest run. A pass reads about 25 k rows and
0.4 MB on the shared deployment (2026-09-25).

Rule cadence follows the question. Ingestion heartbeats and server faults
(`server_api_errors`, `server_log_errors`) run every minute so an outage is
seen within three minutes; `server_api_errors` keeps a five-minute window so
its request-count guard is met. Rules whose signal needs volume or whose
answer is a marker rather than a page (`frame_render_latency`,
`api_latency_change`, `server_version_changed`, `workflow_failure_rate`) run
every five minutes. The recommendation rules and SLO burn rates keep their
hourly, daily, and fifteen-minute cadences.

`FrameId` reads `noemata.frame_id` from span attributes. The renderer
records the root frame id on `frame.render`; composed content shares
that root render. The latency rule excludes spans without this ID and applies
its sample guard independently to each frame. The recent 24-hour production
sample ending Sep 10 at 04:07 UTC contains 149 render spans, all without frame
IDs; it cannot validate positive per-frame alerts. Synthetic query tests cover
a slow frame among a busier fast frame, sparse samples, unattributed renders,
and unrelated spans. Renderer tests verify attribution through settlement and
unmount.

The Sep 7 render-latency replay completed 288/288 checks with 288 unique
persisted runs, zero failures, and an exact p95 of 4.687 s. Historical spans
without frame IDs validate the query path, not positive per-frame alerts.

`workflow_silent_stream` checks only currently enabled, scheduled declarative
detections from the resolved workspace catalog. Disabling or removing a
detection resolves its recommendation on the next check; catalog discovery
errors fail the check. The rule requires at least one scheduled evaluation in each
daily window. Every scheduled run must be completed with a known evaluated-row
count of zero. A missing day, an incomplete run, or a nonzero result interrupts
the seven-check grace; manual runs do not contribute. The daily observation
requirement does not cover workflows that run less often than daily.

The Sep 7 historical replay completed its one daily catalog-filtered
silent-stream check with one unique persisted run, zero failures, and a
19.982 s single-sample p95. A recent 24-hour source-window probe completed in
7.668 s. These runs verify query execution; opening, recovery, disabling,
removal, and schedule/type exclusions are covered by eleven stateful scenarios
over 15 daily windows each.

### SLI measures

- `ApiAvailability` counts API calls whose status class is not `5xx`. `slo_api_success` reads it.
- `PageLoadEligibleCount` on `traces` counts non-headless document loads. `ScheduledRunCount` on `workflow_run_spans` counts initial scheduled runs. The pack declares no SLI over these counters because the threshold depends on the deployment and view scalars cannot use SQL placeholders.

To add a page-load SLO, declare the good counter and the SLI with a literal threshold in `@noemata/views/spans.frame.overrides.json`:

```json no-validate
{
  "view": {
    "imports": {
      "@opentelemetry/views/traces": {
        "with": {
          "FastPageLoadCount": {
            "counter": {
              "title": "Page loads within 2 s",
              "value": "1",
              "where": "IsDocumentLoad AND NOT IsHeadless AND NOT (DurationMs > 2000)",
              "temporality": "delta",
              "nullable": false
            }
          },
          "PageLoadCompliance": {
            "sli": {
              "title": "Page load compliance",
              "good": "FastPageLoadCount",
              "total": "PageLoadEligibleCount",
              "format": "percent"
            }
          }
        }
      }
    }
  }
}
```

Then add the rule in `@noemata/detectors.workflows.overrides.json`. A new workflow in an overlay is a complete definition without `description` or `guide`:

```json no-validate
{
  "workflows": {
    "slo_page_load": {
      "title": "Page load SLO",
      "enabled": true,
      "schedule": { "every": "15m", "delay": "2m" },
      "execute": {
        "burn_rate": {
          "from": "traces",
          "where": "IsDocumentLoad AND NOT IsHeadless",
          "sli": "PageLoadCompliance",
          "objective": 75,
          "window": "7d",
          "alert": {
            "levels": {
              "critical": "burn_long_1 >= 3 AND burn_short_1 >= 3",
              "warning": "burn_long_2 >= 2 AND burn_short_2 >= 2"
            }
          },
          "group_by": "DeploymentEnvironment",
          "observed_route": "@opentelemetry/services/noemata-client"
        }
      }
    }
  }
}
```

To add a scheduled-start SLO, use the same pattern on `workflow_run_spans` in `@core/views/workflows.frame.overrides.json`. Define a good counter over `ScheduledRunCount`, such as `Trigger = 'schedule' AND NOT Resumed AND NOT coalesce(StartLatenessS > 60, false)`.

## Resources

The pack ships an `acceleration.resources.json` file in the folder of each
frame whose view tables its entries are bound to. Each entry defines one stored
column, projection or rollup, and every entry ships with `enabled: false`. A
disabled entry is validated and is not installed. The `table` and `from` fields
name aliases in the view of the frame that holds the file. The folder of
`views/<name>.frame.json` is `views/<name>/`:

- `views/spans/` — the `traces_*` stored columns and the rollups of `traces` that the Server, UX and Instances pages read.
- `views/logs/` — the `logs_*` stored columns, the `logs_by_service_time` projection and the `error_logs` rollup.
- `views/metrics_gauge/` — the `metrics_gauge_*` stored columns and the `instance_runtime` rollup.
- `views/metrics_sum/` — the `metrics_sum_*` stored columns.
- `views/db_statements/` — the `statements_by_frame` and `statement_plans` rollups of `db_statements` and the `statement_costs` rollup of `statement_costs`.
- `views/detections/` — the `detection_states` rollup of `detection_records`.

A page reads the entries bound to the tables of each view it imports, such as `@noemata/views/spans` and `@noemata/views/logs` on the Server and UX pages. Enable entries in an `acceleration.resources.overrides.json` file beside the pack file that declares them. The integration install preserves the override file. An override entry can set `enabled` alone. An override entry with the same kind key replaces the fields it names, so `rollup.variants` is replaced as a whole. Example: `@frames/@noemata/views/spans/acceleration.resources.overrides.json`:

```json
{
  "resources": {
    "traces_noemata_role": { "enabled": true },
    "frame_renders": {
      "enabled": true,
      "rollup": {
        "variants": {
          "1m": { "grain": "1m", "retention": "30d" },
          "1h": { "grain": "1h", "retention": "400d" }
        }
      }
    }
  }
}
```

The identity of a resource is `<file path>#<key>`, such as
`@frames/@noemata/views/spans/acceleration.resources.json#frame_renders`.

Stored-column entries are named `<table>_<attribute key>`. The `session.id` key in `ResourceAttributes` maps
to `<table>_resource_session_id`; `@opentelemetry/views/traces` names the span
attribute `traces_session_id`:

- `traces`, `ResourceAttributes`: `noemata_role`, `noemata_headless`, `noemata_build_id`, `process_command`, `resource_session_id`.
- `traces`, `SpanAttributes`: `noemata_component`, `noemata_db_query_kind`, `noemata_db_work_class`, `noemata_cancelled`, `noemata_db_cache`, `noemata_frame_id`, `noemata_render_session_id`, `noemata_render_index`, `noemata_node_id`, `noemata_route_from`, `noemata_route_to`, `user_agent_original`.
- `logs`, `LogAttributes`: `noemata_detection_name`, `noemata_detection_kind`, `noemata_detection_instance`, `noemata_alert_transition`, `noemata_alert_state`, `noemata_alert_level`, `noemata_event_id`, `noemata_component`, `exception_type`.
- `logs`, `ResourceAttributes`: `noemata_role`, `noemata_headless`, `noemata_build_id`, `process_command`, `resource_session_id`.
- `metrics_gauge` and `metrics_sum`, `ResourceAttributes`: `noemata_role`, `noemata_build_id`, `process_command`. The `@opentelemetry` pack declares the `service.instance.id` columns as `metrics_gauge_service_instance_id` in `@opentelemetry/views/metrics_gauge/` and `metrics_sum_service_instance_id` in `@opentelemetry/views/metrics_sum/`.

Rules for the stored columns and projection:

- View tables read an enabled, installed stored column when their scalars, aggregates or `where` use its expression. A query that writes the expression itself also reads the stored column when it reads raw rows, except inside a lambda, subquery or `WITH` entry, or in an unaliased select item. A table-qualified expression also reads the source map.
- Enable all stored columns for a table together. A query reads the whole attribute map unless every key it reads has a stored column, so a partial set can be slower. The server-error query by component used 10.8 times less CPU with all four of its stored columns.
- `logs_by_service_time` is a `projection` entry on `logs`, ordered by `ServiceName` and `Timestamp`. It stores `ScopeName`, `EventName`, `SeverityNumber`, `SeverityText` and every `logs_*` stored column of the file, 3% of the size of a `SELECT *` projection. Enable it together with every `logs_*` column entry: an enabled projection item needs an enabled `column` entry that stores its expression. A `SELECT *` projection on the table does not contain stored columns, so a query that reads one cannot use it. It is in `views/logs/acceleration.resources.json`, over the `logs` alias of `views/logs.frame.json`.
- No skip-index entries ship. On a stored column an index pruned granules without reducing CPU in every case measured on a copy of live data.

Each rollup entry ships the variants `1m` kept 7 days, `5m` kept 30 days, `15m` kept 90 days and `1h` kept 400 days, except `statement_plans` (`1h` kept 2 days) and `statement_costs` (`5m` kept 7 days and `1h` kept 90 days). A `where` limits the rows the rollup stores; a query whose view table or `WHERE` does not hold the same conditions reads raw rows. A query level reads an enabled, installed rollup when it names only the rollup's dimensions and stored measures ("How queries read resources" in `@frames/@noemata/docs/accelerators/database-resources.md`). A query can write an aggregate inline under an alias and read the rollup when the rollup stores the required states for a listed measure. If the rollup stores only the aggregate without its `If` condition, the condition must read dimensions. A whole inline `WHERE` condition or `GROUP BY` expression can read the dimension that stores its definition. A `WHERE` condition that matches a condition in the rollup's `where` is dropped. Other inline expressions read raw rows.

| Entry                   | Folder                | From                | Where                                                                                                                           | Dimensions                                                                                                                                                     | Stores measures for                                                                                                         |
| ----------------------- | --------------------- | ------------------- | ------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `api_endpoints`         | `views/spans`         | `traces`            | `IsApiServerService AND IsApiCall`                                                                                              | `Endpoint` (`ApiRoute`), `IsAbortedRequest`, `HttpStatusCode`, `HttpStatusClass`, `HttpRequestMethod`, `CallerKind`, `ApiLatencyBand`                          | Server overview, Endpoints, request failures                                                                                |
| `api_servers`           | `views/spans`         | `traces`            | `IsApiRequest`                                                                                                                  | `ServiceName`, `Role`, `DeploymentEnvironment`, `InstanceId`, `ServerLabel`, `HttpStatusClass`, `IsNotChangesFeed` (`ApiRoute != 'working_directory/changes'`) | server table, `server_api_errors`, `api_latency_change`, `slo_api_success`                                                  |
| `db_proxy`              | `views/spans`         | `traces`            | `IsDbProxy`                                                                                                                     | `ServiceName`, `Role`, `DeploymentEnvironment`, `ServerLabel`, `IsCancelled`, `StatusCode`, `QueryKind`, `WorkClass`, `StatusMessageLine`, `ProxySocketReused` | Server Queries tab, proxied failures, `clickhouse_proxy_slow`                                                               |
| `db_proxy_time`         | `views/spans`         | `traces`            | `IsDbProxyRequest OR IsDbProxy OR IsDbQueue`                                                                                    | `ServiceName`, `Role`, `IsDbProxyRequest`, `IsDbProxy`, `IsDbQueue`                                                                                            | proxy time split (queue, upstream, server)                                                                                  |
| `error_logs`            | `views/logs`          | `logs`              |                                                                                                                                 | `DeploymentEnvironment`, `ServiceName`, `Role`, `IsHeadless`, `ScopeName`, `SeverityNumber`, `IsError`, `LogCause`, `SourcePath`                               | error logs by cause, scope and file, distinct causes, sessions, files and servers, `server_log_errors`, client error counts |
| `detection_states`      | `views/detections`    | `detection_records` |                                                                                                                                 | `Domain`, `RuleName`, `DetectionName`, `InstanceKey`, `Transition`                                                                                             | domain verdicts, SLO budgets                                                                                                |
| `frame_renders`         | `views/spans`         | `traces`            | `IsClientService AND NOT IsHeadless AND IsFrameRender`                                                                          | `Route` (`FrameRoute`), `IsFirstRender`, `IsFailedRender`, `RenderLatencyBand`, `BrowserName`, `DeploymentEnvironment`                                         | render latency, sessions and failures by frame, browser and environment, render heatmap                                     |
| `document_loads`        | `views/spans`         | `traces`            | `IsClientService AND NOT IsHeadless AND IsDocumentLoad`                                                                         | `DeploymentEnvironment`                                                                                                                                        | page load percentiles                                                                                                       |
| `client_latency`        | `views/spans`         | `traces`            | `IsClientService AND NOT IsHeadless AND SpanName IN ('frame.render', 'documentLoad')`                                           | `IsFrameRender`, `IsFailedRender`                                                                                                                              | Overview totals: page load and frame render percentiles, failed share, sessions                                             |
| `navigations`           | `views/spans`         | `traces`            | `IsClientService AND NOT IsHeadless AND IsNavigation`                                                                           | `RouteFrom`, `RouteTo`                                                                                                                                         | route changes                                                                                                               |
| `resource_fetches`      | `views/spans`         | `traces`            | `IsClientService AND NOT IsHeadless AND IsResourceFetch`                                                                        | `DeploymentEnvironment`, `ResourcePath`                                                                                                                        | Loads resource tables: fetches, bytes, latency, loads per environment and resource                                          |
| `client_query_failures` | `views/spans`         | `traces`            | `IsClientService AND NOT IsHeadless AND SpanName IN ('SELECT', 'DESCRIBE') AND lower(StatusCode) = 'error' AND NOT IsCancelled` | `StatusMessageLine`                                                                                                                                            | UX errors tab: failed queries by message                                                                                    |
| `db_queries`            | `views/spans`         | `traces`            | `IsDbQuery`                                                                                                                     | `IsClientService`, `IsHeadless`, `DbCacheStatus`, `IsError`                                                                                                    | statement latency and cache reuse                                                                                           |
| `statements_by_frame`   | `views/db_statements` | `db_statements`     |                                                                                                                                 | `IsClientService`, `IsHeadless`, `SpanName`, `IsCancelled`, `FrameRoute`, `NodeId`                                                                             | statements, time and cancellations by frame and block                                                                       |
| `statement_costs`       | `views/db_statements` | `statement_costs`   |                                                                                                                                 | `DeploymentName`, `Plan`, `FrameId`, `QueryFrameId`, `Route`, `PageId`, `WorkflowRef`, `BucketSeconds`, `WindowSeconds`, `ResourceRefs`                        | `+/manage` query costs and resource reads, `resource analyze` executions                                                    |
| `instance_runtime`      | `views/metrics_gauge` | `metrics_gauge`     |                                                                                                                                 | `InstanceId`, `ServerLabel`, `BuildId`, `Role`, `IsClientService`, `ServiceName`, `ResourceAttributes`, `MetricName`, `Attributes`                             | instances table, builds, restarts, risk runtime                                                                             |
| `instance_traffic`      | `views/spans`         | `traces`            |                                                                                                                                 | `InstanceId`                                                                                                                                                   | `@noemata/instances/{InstanceId}`: API, query and render counts, API throughput and latency, query latency                  |

Rules for the rollups:

- Each rollup stores the measures its queries select. Rollups whose queries read last times store `{ "as": { "LastAt": "max(Timestamp)" } }` (`max(TimeUnix)` on `instance_runtime`). A query that writes `max(Timestamp)` under an alias reads the state stored under `as`.
- A rollup's `where` serves a level only when the level holds each of its conjuncts, and each other condition of the level reads only dimensions. The `api_endpoints`, `api_servers`, `db_proxy` and `db_proxy_time` rollups put shared conditions such as `IsApiServerService AND IsApiCall` in `where`. The `error_logs` rollup stores the `ServiceName` and `Role` columns.
- `error_logs` has only conditional measures, so it keeps only warning and error records and excludes information and debug logs.
- `api_servers` stores `IsNotChangesFeed` and keeps change-feed polls. Detection queries filter by `IsApiRequest`; `IsApiCall` queries also read the stored change-feed dimension.
- `client_latency` stores `count()` and the `IsFrameRender` and `IsFailedRender` dimensions. Its `where` matches the Overview totals filter.
- `resource_fetches` keeps one row per resource path, environment and bucket; `uniq(TraceId)` is one sketch column, and `TraceId` is not a dimension.
- `error_logs` stores `uniqIf` sketches over `LogCause`, `SessionId`, `SourcePath` and `InstanceId`. The sketch filters match the error panels (`IsError AND NOT IsHeadless` and `SeverityNumber >= 13`). `instance_traffic` uses conditional measures and keeps the rows those counts read.
- Distinct counts use `uniq`. No rollup stores these panels: the `any(ExceptionType)` and `topKIf` columns of `ux_causes` and `er_files` (an unconditional `any` would keep every log record), the first-paint, DOM-interactive and DOM-content-loaded percentiles of the Loads tab (their `dateDiff` scalars read the session time zone, so no rollup can store them).
- `instance_runtime` stores the table identity (`ServiceName`, `ResourceAttributes`, `MetricName`, `Attributes`) as dimensions for per-series heap `level` measures. The other metric measures (`ProcessCpuRate`, `RunsInflight`, `ThreadHeapUsed`, and the component views' `counter`, `level` and `rate` measures) have no rollup because their series identity is not stored in rollup dimensions.
- The system-table views (`clickhouse_cost`, `storage`, `resources`) and the `@core` workflow views have no resource entry here.
- No rollup stores per-row tables, waterfalls, the rail and change feeds (window functions over detection records). On `@noemata/instances/{InstanceId}`, no rollup stores the identity, CPU and scheduler panels (`argMax` of attributes, rates and window functions); `instance_runtime` stores the measures of the heap and event-loop delay panels, and `instance_traffic` those of the API, query and render panels.

## Known limits (read before trusting a number)

- **An HTTP/1 server emits no server spans until it handles a browser request.**
  With `app.local.tls: none`, the usual setting behind a TLS-terminating proxy,
  `@opentelemetry/instrumentation-http` patches Node's `http` module while the
  server handles its first browser requests. Earlier requests, including health
  probes, have no span or `http.server.duration`. An idle viewer emitted no
  spans for seven days. After page load began, it recorded requests starting
  with the second request. Over HTTP/1, span names are methods such as `GET` and
  `POST`; `http.route` contains the route.
- **Retention is seven days** on the `otel_*` tables. The pack's default
  comparison is one day earlier; a comparison window older than seven days reads
  no rows.
- **"Servers" counts every instance seen in the window**, not what is running
  now — 103 over 24 h in a dev tree, which is restart churn, not a fleet.
- **A `latest × sum` level adds every instance seen in the window, live or
  not.** `SchedulerCapacity` read 16 on a dev tree whose one server (capacity 4) had restarted three times inside the hour, and `ProcessRss` read 9.5 GB
  for a process using 260 MB. Group by `InstanceId` / `ServerLabel`, or pin the
  window below the restart cadence.
- **A cumulative counter resets per instance.** `ThreadCpuSeconds`,
  `ProcessCpuSeconds` and every `noemata.db.*` counter start at zero in each
  process; the `counter` measures partition on the series and its
  `accumulation_start`. Restarts inside the window receive the correct share,
  but a raw `max(Value)` over the window is not.
- **Peak heap is one server's simultaneous heap, not a fleet total.** Scrapes
  are not timestamp-aligned across instances (all 3,033 timestamps in a 24 h
  window carried exactly one instance). No instant in this window represents a fleet
  sum could be read. Summing per-instance maxima instead reported **11.5 GiB
  against an actual 350 MiB** — the id churn multiplies the over-count by the
  instance count.
- **The metric views scan the whole `ResourceAttributes` identity.** A grouped
  read of `worker_pools` over one hour took 25 s across 120k gauge rows; the
  span-derived tables are an order of magnitude cheaper for the same question
  when a span exists.
- **`WorkspaceName` is limited to development source servers**; on a deployed
  server, a CLI command or any client row it is empty and `ServerLabel` falls
  back to the instance id.
- **Instances that do not stamp the component or the tag are partially
  covered.** `Component` is empty on their rows, `clickhouse_cost` does not
  see their statements, and their statement spans have no
  `noemata.db.written_*` / `result_bytes` attributes.
- **Streamed summaries are provisional.** A `SELECT` whose result streams
  reports `X-ClickHouse-Summary` counters when it sends the header. A large
  streamed read can under-report `ReadBytes`; `clickhouse_cost` is the
  authoritative figure.
- **Self-observation is unavoidable.** The dashboards' own queries and renders
  appear in the data they render; there is no external vantage point.

## Connector templates

`@frames/@noemata/providers.templates.json` ships `slack_post_message` and
`github_create_issue` under `templates.connectors`. Configure a connector in your own `*.connectors.json` with a `use` that
binds `credential` (and `owner` and `repo` for GitHub) through
`@expr/secret`. Each call supplies `message` or `issue` as input. Slack
requires a JSON `ok: true` response. GitHub builds the issue URL from `owner`
and `repo`. Both require explicit HTTP host grants. Use `noemata connector test`
for a real send or `--dry-run` for redacted request metadata. See
`@frames/@noemata/docs/workflows/test-connectors.md`.
