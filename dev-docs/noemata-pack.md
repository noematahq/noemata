# Noemata pack

The `@noemata` pack monitors Noemata through eight pages and an instance detail page in `packages/integrations/noemata/frames/`. The integration install writes them to `@frames/@noemata/`. This document describes page contents and data sources. The table and signal reference is [`packages/integrations/noemata/frames/README.md`](../packages/integrations/noemata/frames/README.md).

## Principles

- Define reusable entities, tables, timeseries and measures in `views/`. Pages query those view definitions.
- Use entity pages for drilldowns. Use tabs for different views of one page, such as latency, errors and traffic.
- Keep each page within one screen. Use drilldowns for detail.
- Link each metric to the page that explains it.
- Window statistics use the selected time range. Fleet statistics use the latest reading from each instance seen in the last two minutes.
- Detection rules determine verdicts. A card badge counts firing alerts and open recommendations in its domain.
- Use a 24-hour default range. Measure each panel query and keep first render under five seconds against the shared ClickHouse instance.

## Traces

Use `@block/waterfall` to show the spans for one unit of work. Scope the query to that unit because a trace can contain several runs, renders or requests:

- **A workflow run** shares its trace with the other runs of the same scheduler pass (about 1,500 spans per trace). The run record's `SpanId` identifies its `workflow.run` span. Only that span carries the run ID. The run drawer follows `ParentSpanId` through four nested `IN` subqueries, bounded by `_time_start` and `_time_end` widened by an hour. A run has about 50 such spans.
- **A page load** shares its trace with the browser session that follows it; its waterfall keeps the `documentLoad`, `documentFetch` and `resourceFetch` spans of the trace.
- **A frame render** shares its trace with the whole browser session (about 800 spans on average, 13,855 at most). Every span of a render carries `noemata.render.session_id` and `noemata.render.index`. The frame drawer matches on `RenderSessionId` and `RenderIndex`.

The scheduler and UX templates provide reusable run and render waterfalls. Each drawer supplies the template's context keys: `RunTrace` and `RunSpan` for a run, or `RenderSession` and `RenderIdx` for a render. The server templates provide a request waterfall for endpoint drawers. The run waterfall appears in run, cause and workflow drawers. The render waterfall appears in frame, error and failed-query drawers.

These templates query Noemata's `traces` table. Each drawer links to `@opentelemetry/traces/{TraceId}` for ClickHouse server spans.

## Page map

| Page      | Route                | Sections                                | Detail pages                 |
| --------- | -------------------- | --------------------------------------- | ---------------------------- |
| Overview  | `@noemata`           | —                                       | Six detail pages             |
| UX        | `@noemata/ux`        | Overview · Frames · Errors · Loads      | Frames                       |
| Server    | `@noemata/server`    | Overview · Endpoints · Queries · Errors | Endpoints, instances, traces |
| Scheduler | `@noemata/scheduler` | Overview · Runs · Workflows             | Workflows, instances         |
| Queries   | `@noemata/queries`   | —                                       | Traces                       |
| Instances | `@noemata/instances` | —                                       | `instances/{InstanceId}`     |
| Storage   | `@noemata/storage`   | —                                       | —                            |
| Resources | `@noemata/resources` | —                                       | —                            |

The UX page reports browser page loads, frame renders and the queries frames issue. The client reports `session.id`, browser and OS, but no user ID. Session counts therefore represent page sessions rather than people.

## Scheduler

The Scheduler page has Overview, Runs and Workflows routes. Its frame imports `workflow_runs`, `scheduler`, `metrics_gauge`, `spans`, `workers`, `clickhouse_cost` and `detections`. The Overview reports fleet admission wait, slot use, pending runs and dispatcher tick p95. The Runs page reports wait per run. The Workflows page reports wait per workflow.

### Overview tab

**What changed?** The rail of scheduler-domain records is the first panel (196 px): episodes of persistent alerts as windows from the `fired` transition to its `resolved` transition, captions grouped per rule, and a marker or caption opens a drawer with that rule's scheduler records. Below it, four questions in three rows (320, 300 and 270 px), each one picture with its reading in the caption; no stat tiles.

**Which workflows need attention?** The waffle shows one cell per configured workflow and groups cells by defining file. The page combines workflow definitions from `@expr/from_workflows`, run records grouped by `WorkflowRef`, and state from four scheduler rules in `alerts`. The cell shows the workflow state and failed-run share. Selecting it opens the definition and run records for the selected range. The adjacent verdict panel shows alert counts, enabled and disabled workflow counts, workflow counts by state, and the on-time SLO budget.

**Is the scheduler keeping up?** One panel of four columns, two chrome-less plots: runs per bucket stacked by `Outcome`, with the scheduler's alert episodes as `annotations.range` (grouped by `(DetectionName, InstanceKey, FiredAt)`, open-ended while firing, coloured by the episode's peak level, labelled with the rule and the workflow name so the crosshair readout names the span), and admission wait p95 below. The plots do not share an axis: `fy` rows take one mark. The caption reads runs per hour over the range and in flight, slots and pending at `now-2m`.

**Who is running them?** The third row, one panel. A table of every instance that reported scheduler gauges in the last two minutes (`scheduler_state`, window 2 m, left-joined to the latest heap share per `InstanceId` from `metrics_gauge`): slots in use of capacity and heap of limit as `@block/progress` cells, the heap bar toned warning from 80% and error from 90%. A row links to the instance page. Beside it three fleet series over the range: slots in use against capacity, runner process cores (`thread_cpu` where `Role = 'runner'`), and heap used of the combined limit. The series are summed across runners: one line per runner process gave 14 series over 24 h (every pod restart starts a new `InstanceId`) and a crosshair readout of mostly `N/A` rows.

**What does it cost?** Eight columns beside the keeping-up panel. A row `@block/kv` gives dollars per day: the total, workflow queries and scheduler queries (ClickHouse CPU of `noemata_queries` rows tagged `Component = 'workflow'` and `'scheduler'`, the second being the scheduler's leases, journal and catalog reads, priced at the ClickHouse host's price) and runner processes (`thread_cpu` where `Role = 'runner'`, at each runner host's price). A cost reads `n/a` when its host has no price, and the total then reads `n/a`. A `@block/treemap` sizes every workflow by the ClickHouse CPU time of its queries, grouped by pack, from the `workflow` key of the query log comment (`WorkflowRef`), and every kind of scheduler query under a `scheduler` group. The map leaves out workflow queries without the key; a line beneath it gives the keyed share and both components' share of all Noemata ClickHouse CPU. The workflow key was added on 2026-09-17. Earlier ranges contain unkeyed rows.

The captions are plain `@block/text` lines; emphasis for their numbers waits on inline markup in `@block/text` (task chip).

Live at 24 h on 2026-09-17: 262 configured, 242 enabled, 0 failing, 3 silent, 1 slow, 238 ok; 1,695 runs per hour; workflow queries $0.25 and scheduler queries $0.05 per day, together 90% of Noemata's ClickHouse CPU; runner processes $0.43 per day; two runners at 4 slots each.

### Runs tab

Four questions and a log; no stat tiles. Each panel's numbers sit in a row `@block/kv` above its picture.

**What happened to the runs?** Full width: runs per bucket stacked by `Outcome`, brushable to narrow the page range, over a kv of the run count and the completed, yielded, failed and aborted shares. A yielded run is one slice of a stateful workflow's initialization; the panel description says so because 19% of runs are yielded.

**Why did runs fail?** Seven columns. Failed runs grouped by `ErrorCause`, a `workflow_runs` view scalar that strips the `Workflow step N failed:` and `… DB::Exception:` prefixes and cuts the error before `in scope` (the statement text) and `(while …` (the column detail). Over 24 h 790 failed runs carry 19 distinct errors and 2 causes. Columns: cause (60 characters, with the failed step and the last workflow beneath), workflows, runs, last seen. A row opens a drawer with the cause, the last full error as code, and the workflows failing that way. A table with `content_height: auto` inside a `@block/column` is reduced to its header in a fixed-height grid item. Set `height: 250` on this table.

**How long do runs take?** Five columns. A `cell` heatmap of runs by duration band (`roundDown(DurationMs, [0, 100, 300, 1000, 3000, 10000, 30000])`) with a `quantile` colour scale, because one burst of yielded runs otherwise flattens every other cell; the y axis brush filters `DurationMs` on `workflow_runs`. Above it p50, p95 and the longest run. The first pass plotted p95 by `Trigger`; only `schedule` exists.

**Which workflows hold the slots?** The eight workflows with the most run time: runs, p95, rows evaluated, and share of all run time as a `@block/progress` cell. Run time is scheduler slot time; ClickHouse CPU per workflow is the Overview tab's cost map. Rows evaluated was its own panel in the wireframe and became a column here. `DurationP95` cannot be selected in the nested query (its definition conflicts across the tables the query references), so the query computes `quantile(0.95)(DurationMs)` under its own name.

**The runs.** A paginated log, latest first, with an outcome `@block/option` in the panel aside bound to `runs_outcome` URL state and applied through `@expr/case` in `where`. Columns: time, workflow with pack beneath, outcome, duration, admission wait (a `defer` from `workflow_run_spans` on `RunId`, bounded to the visible page), steps (`failed at N of M` for a failed run), rows, runner. The Outcome cell of a failed or aborted run is tinted. A row opens the run record as a kv with a link to the runner's instance page and, for a failed run, the error as code. The workflow link waits for the workflow entity page.

Live at 24 h on 2026-09-17: 40,674 runs, 79% completed, 19% yielded, 2% failed; p50 1.3 s, p95 4.8 s, longest 58 s; `workflow_failing` holds 8% of run time. On 2026-09-25 that rule was 80% of the pack's detector CPU (2,806 of 3,515 CPU-seconds a day) because each pass ranked 24 hours of run records; it now reads its own five-minute window with `for: 3` and `no_data: hold`, and the heartbeat and server-fault rules run every minute.

### Workflows tab

Each panel uses `templates.expressions.workflow_states`, the same expression as the Overview map. Both pages show the same state for each workflow.

- **Which workflows start late?** The five highest admission wait p95 per workflow, from `workflow_run_spans` grouped by `WorkflowRef`, as a ranked table with a `@block/progress` cell. A `bar_x` band axis sorts alphabetically and has no sort option. Use a table to preserve rank order.
- **Which workflows cost the most?** The five largest by ClickHouse CPU time scaled to a day, from `noemata_queries` with a workflow key. The tab shows CPU time and not dollars, as the Overview treemap does: pricing needs the host price chain, which costs two more source scans for the same ranking.
- **Which workflows need attention?** One row per catalog workflow, never-run ones included, sorted by state then last run. A state `@block/option` in the aside binds the `state` URL key, so another page links to `workflows?state=failing`. Wait p95 and CPU per day join as `defer` legs on `Ref` from the two context tables the panels above rank, the Phase column is the latest run's `PhaseMs`, and the activity spark is an `@expr/nest` bounded to the visible rows. A row opens the definition, the last error, the alert transitions on the workflow and its ten latest runs.

The tab reads 0.3 GB at 24 h in four source statements: run records, alert state, run spans and the query log.

**Every panel description states a time range that differs from the selected one.** Alert state reads the selected range extended by 7 days on both sides; the catalog is the workspace as configured now; fleet readings in captions and the instance tables read the last two minutes; the landing page's risk card reads the last two minutes and its ingest lag the last ten; paired stats name the previous period they compare with.

## UX

`ux/index.frame.json` imports `spans` (table `traces`), `logs` and the `detections` view. Every reading leaves out headless captures (`NOT IsHeadless`) and covers the selected range, except the two SLO budgets, which read it extended by 7 days on both sides.

### Overview tab

- **What changed?** The Scheduler page's rail over `Domain = 'users'`.
- **How long do people wait for a frame?** A `cell` heatmap of frame renders by log-spaced duration band with quantile colours; its brush filters `DurationMs` on `traces`.
- **Verdict.** Frame render p95, page load p75, the share of renders that failed (`IsFailedRender`), client error records, sessions, and the page-load and API-success budgets from one pivoted query over `alerts`.
- **Which frames are slow?** The 50 most rendered frames with p50, p95 as a progress cell and failed share. `noemata.frame_id` includes route parameter values. Each entity page appears in its own row.
- **What do renders wait on?** The browser's own query spans: p95, count, the share answered from a cache hit, a shared in-flight query or the in-memory engine, and the p95 over time by cache status.
- **Who is affected?** Renders by browser and deployment environment, in sessions.
- **What breaks for people?** Error-level client log records grouped by `LogCause`, the first line of the body. `noemata.render.error` is a boolean flag. The render span carries no error message.

Live at 24 h on 2026-09-18: 237 renders from 10 sessions, render p95 18.7 s, page load p75 0.8 s, 52 renders failed, 232 client error records; browser query p95 3.2 s with 55% reused. The tab reads 0.3 GB.

### Frames tab

A frame is identified by `Route`, which reads `noemata.route` or, for a span without it, replaces UUID, long-hex and integer path segments in `noemata.frame_id` with `{id}`. The frames of one route therefore share one row. A picker bound to the `frame` URL key filters the three panels above the table.

- **Is the first render the slow one?** Render p95 split on `RenderIndex = 0`, as figures and over time.
- **Where does query time go?** The summed duration of the browser's `SELECT` spans divided into ClickHouse execution (`ServerElapsedS`), the API server's queue (`ProxyQueueWaitS`), time spent on queries that were then cancelled, and the rest. One `fr_query_rows` table grouped by frame and block feeds this panel, the block ranking, the table's query columns and the drawers.
- **Cancelled work** opens from that panel as a drawer. Browser side: cancelled queries and the share of query time spent before a cancel, then frames and blocks ranked by that time. ClickHouse side: statements of the `api` component that ended with `QUERY_WAS_CANCELLED` (`IsCancelledQuery`), with their CPU time, bytes read, wall time and shares. The ClickHouse reading is not per frame and includes headless captures, because a cancelled browser span carries no query id to match it to its statement; the drawer says so.
- **Which blocks cost the most?** Query time and bytes read per `NodeId`, which is always the block's position in the page tree (`$/0/0/…/slot/overview/0/0/0/body/0/0/2`): all 76,588 non-empty values over 7 days are positions, also for blocks that declare an `id`. The readable path that resolves a position to the nearest declared id exists as `noemata.node.path`, but the engine sets it on error log records only (`NodePath` on `logs`, which the error drawer shows); no span carries it, because spans are stamped before a block's alias is registered. The panel names blocks once spans carry it too. Every template's `@block/context` declares an `id` so that those two tools name it.
- **Which frames do people open?** Renders, sessions, an activity spark, first and re-render p95, failed share, queries and cancelled queries per frame; a row opens the slowest renders, each linking to its trace, and the frame's blocks.

Live at 24 h on 2026-09-18: first render p95 16.6 s from 89 renders, re-render p95 21.6 s from 135; 48% of browser query time is ClickHouse execution, 5% the server queue, 18% spent before a cancel; 4,387 of 9,930 browser queries were cancelled. In ClickHouse, 1,110 API statements were cancelled mid-execution, which is 10.5% of API query CPU and 6.3% of its bytes read. The tab reads 64 MB.

### Errors tab

Error-level browser log records carry the block that raised them: `noemata.source.path` and `noemata.source.pointer` (lifted as `SourcePath`, `SourcePointer`), beside `exception.type` and the OpenTelemetry scope, which names the logging package.

- **When do errors happen?** Records per bucket stacked by scope (`frames`, `workers`, `clickhouse`, `browser`).
- **How many people hit one?** Records, distinct errors, sessions with an error against sessions that rendered a frame (two sources, joined in memory with a `cross_join` of two context rows), and failed renders.
- **What are the errors?** Grouped by `LogCause` with sessions, files, first and last seen; a row opens the message, the files and JSON pointers that raised it, and the five latest stack traces. The drawer queries filter on a `Body`-derived scalar, so they set the text-index setting.
- **Which files raise them?** Records per `SourcePath` with the file's most frequent error. Records with no source file come from outside a block: the worker pool, the query client, the app shell.
- **Which queries fail?** The browser's `SELECT` and `DESCRIBE` spans that ended in an error, cancelled ones left out, grouped by the first line of `StatusMessage`, with the frame that ran them.

Live at 24 h on 2026-09-18: 234 records of 19 distinct errors from 5 of 11 sessions; the top error (109 records) is this pack's cost cards failing `@expr/from_arrow`, the second (60) the browser worker pool's `sql` task limit. The tab reads 24 MB.

### Loads tab

Page loads are the OpenTelemetry web SDK's `documentLoad` span with its navigation-timing events, lifted as `FirstPaintMs`, `DomInteractiveMs` and `DomContentLoadedMs` (milliseconds from the navigation start, NULL when the browser reported no such event). The `resourceFetch` spans of a load share its `TraceId`, which is how requests and transferred bytes per load are counted. The Bundle tab of the page map is this tab's resource panels.

- **How fast does the app load?** First paint, DOM interactive, DOMContentLoaded and load p75, plus load p75 over time by deployment environment. The panel reports the sample count for first paint because some loads have no first-paint event (25 of 36 Chrome loads and none of 31 Claude desktop browser-pane loads in this sample).
- **What does a load download?** Per environment: loads, load p75, requests and transferred bytes per load. The environments are not comparable: a development server serves unbundled modules (250 requests and 9.4 MB per load against 28 and 2.9 MB on the demo deployment).
- **Which resources weigh the most?** and **What kinds of resource?** One `ld_resource_rows` table grouped by environment, extension and path, capped at the 2,000 heaviest pairs, feeds both.
- **The loads.** A paginated log; requests and bytes are a `defer` over the visible rows' trace ids. A row opens a waterfall of that load's `documentLoad`, `documentFetch` and `resourceFetch` spans, which is the scoping rule for a load: the trace continues with the rest of the browser session.
- **How do people move between frames?** `router.navigate` spans by route left and entered.

Live at 24 h on 2026-09-18: 68 loads, first paint p75 554 ms, load p75 645 ms; 410 MB of `js` transferred, almost all from development servers. The tab reads 23 MB.

## Server

`server/index.frame.json` imports `spans` (table `traces`), `logs` and the `detections` view. The page covers the API servers and the read-only viewer (`IsApiServerService`: every `noemata-` service except the browser client and the workflow runner, which the UX and Scheduler pages cover; runner rows are excluded by `Role = 'runner'`, and stdout lines scraped from runner pods by their `noemata-workflow-runner` service name). The change feed's long polls are left out of every reading (`IsApiCall`). The Queries tab covers the proxy path only; statements from every component are the top-level Queries page.

### Overview tab

- **What changed?** The rail over the five server rules by `RuleName`, since they span the `users` and `risk` domains.
- **Is the API answering?** Requests per bucket stacked by outcome (answered, 4xx, 5xx, aborted by the caller) over the latency p95. An aborted request is a server span that ended in `Error` with no HTTP status because the caller closed the connection, which is what a cancelled browser query looks like; `IsAbortedRequest` marks it and the error measures leave it out.
- **Verdict.** Requests, requests per minute, latency p95, 5xx and aborted shares, and the API-success budget.
- **Where does a query request's time go?** The request span contains `clickhouse.proxy`, which contains `noemata.db.queue`. The panel separates queue time, proxy time outside the queue, and request time outside the proxy. Below it, proxied queries are grouped by work class.
- **Which endpoints take the time?** Per `ApiRoute`: requests, p50, p95, total time as a progress cell, 5xx, aborted.
- **Which servers answer?** Per instance with role; a row links to the instance page.
- **What is the server logging?** Warning and error records grouped by `LogCause`.

Live at 24 h on 2026-09-18: 13,221 requests, latency p95 4.8 s, 15 5xx, 5,070 aborted; a query request spends 31% of its time waiting for a concurrency permit (p95 3.7 s) and 69% in ClickHouse and result transfer; `foreground` queries run at p95 5.7 s against 143 ms for `interactive`. The tab reads 0.2 GB.

### Endpoints tab

An endpoint picker bound to the `endpoint` URL key narrows the three panels above the table.

- **How long do requests take?** Requests, p50, p95 and p99, over a `cell` heatmap of answered requests by log-spaced latency band. Requests aborted by the caller are left out of the heatmap: their duration is when the caller gave up.
- **How do they end?** Requests by method and HTTP status, with aborted requests as their own status.
- **Who calls?** Requests by `CallerKind`, read from `user_agent.original`: a browser, a headless capture, the Claude desktop app's browser pane, another client, or no user agent (the OpenTelemetry exporters).
- **How is each endpoint doing?** Every `ApiRoute` with an activity spark, p50, p95, p99, 4xx, 5xx and aborted; a row opens its ten slowest answered requests and the span subtree of the slowest one through `#/block/request_waterfall`, the run waterfall's query with a request's trace and span id.

Live at 24 h on 2026-09-18: 13,350 requests, p50 103 ms, p95 4.6 s, p99 9.1 s; 6,760 from browsers, 5,600 from the Claude desktop app's browser pane, 802 from headless captures. The tab reads 0.2 GB.

### Queries tab

The proxy path only: `clickhouse.proxy` spans of the API servers and the viewer, which carry the query kind, the work class, `noemata.db.queue.wait_s` and `.depth` (`DbQueueWaitS`, `DbQueueDepth`), the socket attributes (`ProxySocketReused`, `ProxySocketWaitS`) and no statement text.

- **Are proxied queries keeping up?** Queries per bucket stacked by how they ended (completed, cancelled, failed), over the proxy p95 and the permit wait p95 on a log scale, because one hung batch otherwise flattens both lines. Percentiles leave cancelled queries out: the server stops them, so their duration is when the browser gave up.
- **How long is the queue?** Queries that waited more than 50 ms, wait p95, deepest queue, cancelled share, the share of proxy time cancelled queries held, connection reuse and socket wait p95.
- **What kind of query waits?** By query kind and work class.
- **The slowest proxied queries.** A paginated log, cancelled ones left out; a row opens the spans under the proxy call through `#/block/request_waterfall` and links to the full trace, which has the browser's statement.

Live at 24 h on 2026-09-18: 9,796 proxied queries, proxy p95 7.1 s; 4,133 waited for a permit (wait p95 3.8 s, deepest queue 140); 4,982 cancelled, holding 34.9 of 350 minutes of proxy time; 41% reused a connection. Eleven `panel` queries failed together at 10:01 after 16.4 minutes each. The tab reads 25 MB.

### Errors tab

- **When does the server complain?** Warning and error log records per bucket by level.
- **What failed?** 5xx and 4xx responses, proxied queries that failed without being cancelled, error and warning records, distinct messages. Aborted requests are not failures.
- **What is it logging?** Records grouped by `LogCause` with the instances that logged it; a row opens the message, the latest records, and the spans under the span the latest traced occurrence was logged in. Servers are counted by `InstanceId`: `ServerLabel` reads `DeploymentEnvironment`, whose `MATERIALIZED` column the logs projection lacks, and naming it took this query from 12 MB to 272 MB.
- **Which requests fail?** and **Which proxied queries fail?** By endpoint and status, and by the first line of the failure; a row opens the spans of the latest one.

Every drawer uses `#/block/request_waterfall` with the failing span's trace and span id. Live at 24 h on 2026-09-18: 15 5xx and 17 4xx responses, 11 failed proxied queries (`fetch failed`, 16.4 minutes each), 32 error and 144 warning records of 61 distinct messages. The tab reads 37 MB.

## Queries

The Queries page lists ClickHouse statements tagged `app = noemata` in the `noemata_queries` table, derived from `@clickhouse/views/queries`. The Server page's Queries tab lists browser requests relayed through the ClickHouse proxy. The Queries page reports CPU, bytes, query shapes, tables, and exceptions across Noemata components.

At 24 hours, a query-log read uses about 250 MB and four CPU-seconds. The `ProfileEvents` map accounts for three CPU-seconds. The page reads the log once: `q_scan` is a `GROUPING SETS` statement with a rows set (host, component, kind, `QueryHash`, `ExceptionCode`) and a series set (bucket, component); `q_rows` and `q_series` read their set through `@expr/grouping_set`, and `q_rows` feeds the verdict, the treemap, the failures, the shapes and the tables through `@expr/get`. No overall p95 is shown; p95 is reported per statement shape.

- **What is Noemata asking ClickHouse to do?** CPU cores per bucket stacked by component.
- **Verdict.** Statements, CPU time, average cores, dollars per day, bytes read, failed, and statements cancelled mid-execution with their share of CPU. Dollars price each ClickHouse host's CPU at its `compute_prices` price; CPU on hosts without a price is left out, and the label names its share.
- **Who uses the CPU?** A treemap of component, then query kind.
- **What fails?** By `ExceptionCode`, cancellations left out. Code 999 `Bad version` is the coordinator's optimistic-concurrency retry and is listed with that note: expected, and contention when it rises.
- **Which statements cost the most?** The 100 shapes with the most CPU by `QueryHash`, with runs, CPU as a progress cell, dollars per day, p95, bytes and failures. The statement text is a `defer` over the rows on screen, matched on `(QueryHash, event_time) IN (SELECT Shape, ShapeLastAt FROM visible)`: the query log sorts by time, so the pair reads 17 MB where the hash alone read 2.5 GB. A row opens the text and its ten latest executions.
- **Which tables are read?** CPU, statements and bytes by the set of tables a statement touched.
- **How many queries never reach ClickHouse?** The engine's `SELECT` spans by service and cache status, from spans, since a hit, a shared or an in-memory answer produces no statement.

Live at 24 h on 2026-09-18: about 520 K statements, 6.1 h of CPU (0.25 cores); workflows 3.3 h, browser panel queries through the API 49 min, the scheduler's file store 45 min and its coordinator 33 min; 155 failed, 90 of them `Bad version`; 1,422 cancelled mid-execution. The page reads 0.7 GB.

## Instances

The Instances page covers servers, runners and viewers (`NOT IsClientService`). It shows fleet totals, CPU, heap and event-loop delay by role, live processes, observed builds and process starts by server. The live table uses readings from the last two or five minutes, and each row links to `@noemata/instances/{InstanceId}`. Selecting a build or server row opens a drawer listing its processes in the selected range from the page's `in_rows` table. Each drawer row links to the instance page. A server row covers several instance IDs, one per process start, so it has no single instance page.

The instance page links `Host` to `@opentelemetry/hosts/{HostName}` when `host_readings` contains a `system.cpu.logical.count` reading for that host in the selected range. For a pod, `HostName` is its Kubernetes node name; otherwise it is `host.name`. The page links `Pod` to the pod page under `@opentelemetry/k8s` when the instance reports `k8s.pod.name`.

## Storage

The Storage page reads current values from ClickHouse system tables. It shows the fullest disk, on-disk bytes per daily partition, file-store tables across workspace databases and table sizes with rows, parts, compression and retained history. Tables without daily partitions have no oldest or newest day. `modification_time` is cast to `DateTime64(3)` so ClickHouse returns millisecond timestamps.

## Resources

The Resources page (titled "Database resources") lists the Noemata rollups and stored columns in the ClickHouse database, with their storage, rows, and insert cost over the selected time range.

## Overview

The Overview shows the **Alerts and changes** rail, three 396 px cards in a 3-column grid, and the instances table. At 1440×900, the rail is 212 px high. `index.page.json` places a `DeploymentEnvironment` filter scoped to `metrics_gauge` and the query bar in one `@block/row` above these panels. Selecting an environment narrows fleet readings in the instances table, heap map, cores, and processes through tables derived from `metrics_gauge`.

TODO(#1439): the filter's `table: metrics_gauge` also scopes the predicate, so the cost card (`thread_cpu` on `metrics_sum`, `noemata_queries`) and the traces- and logs-backed cards ignore the environment. When `values_from` lands, replace `table` with `values_from: metrics_gauge` in `index.page.json` and `scheduler/index.page.json`; the predicate then applies to every table that carries `DeploymentEnvironment` (`noemata_queries` has it since #1438; rows written before that deploy read empty, so ClickHouse cost under a filter starts at $0).

### Alerts and changes rail

The rail is `@core/detections.templates.json#/block/frame_rail` with `frame` set to `@noemata`, the block every pack's landing page uses. It reads the `detections` and `alert_readings` tables of `@core/views/detections` for the host frame, which cover the rules defined under `@noemata` and the records observed on its pages. `@frames/@core/README.md` describes the rows, the captions, the rule drawer, and the badge that counts new and firing alerts.

### Three question cards

Each card is a `@block/panel` titled with the question, a verdict badge in the header (`aside`, which takes a block — so the header hosts the pill), and three or four rows. Window stats use `@expr/paired_query` with `background.timerange.transform.shift: previous_period`, the idiom in the current `tabs/overview.templates.json`.

Every reading carries a one-sentence explanation of what it measures and where the number comes from. A stat takes it as `description`, drawn as an info icon sized to its compact title. The failing-workflows progress bar is wrapped in `@block/tooltip`. The heap waffle and the disk bar take a title row of a label and an `xs` `@block/tooltip`, because a title authored as a block does not size the description icon.

Every stat sets `compact: true` and `height: "auto"`, and each card's column separates its items with `gap: "sm"` and `divider: true`. Compact makes a stat's title a 10 px muted label under the 14 px card title; inside the card the stat draws no surface and no padding. A budget bar or chart stays in a nested column with the stat it belongs to, so the rules fall between readings. A stat without a sparkline carries its caption in `label`; a stat with one keeps a full-width `@block/text` caption under it, because `label` shares the row with the sparkline and truncates. A `@block/column` inside a fixed-height grid item shrinks its children when their intrinsic heights exceed the item, which clips the delta lines, so a card has to keep its content inside the 296 px body it has at 1440×900.

**Scheduler healthy?** (links to Scheduler)

| Row                | Source                                                                        | Notes                                                |
| ------------------ | ----------------------------------------------------------------------------- | ---------------------------------------------------- |
| Runs / hour        | `workflow_runs`, `RunCount / hours`                                           | headline, sparkline off, caption is the failed share |
| Failing workflows  | `workflow_runs` grouped by `WorkflowRef`, refs whose `LastOutcome = 'failed'` | `@block/progress`, "N of M"                          |
| Admission wait p95 | `workflow_run_spans`, `AdmissionWaitP95`                                      | polarity negative, bar sparkline                     |

The failed share, the failing count and the total come from one query over `workflow_runs` grouped by `WorkflowRef`. The runs-per-hour stat draws its sparkline from `sched_outcomes` (an `@expr/timeseries_query` on `workflow_runs` grouped by `Outcome`) through `series.color`, so the bars stack by outcome beside the headline. The stacked sparkline's colours are the outcome values live data carries: `completed`, `failed`, `yielded` (a run that gave its slot back), and `aborted` when one appears.

A fifth row, "Runs in flight" — the `scheduler_state.RunsInflight` level at `now-2m` with a 24 h area sparkline — does not fit the card, and is dropped. The reading it carried is in the Instances table's `Runs` column, per instance. A stat reads a level "now" without a nested `@block/context` by giving its own query `timerange.transform.window: 2m`, which keeps the sparkline's table on the page window; the nested-context form resolves the sparkline at `now-2m` too and draws nothing.

**What does it cost?** (links to Instances; no verdict)

Cost is expressed per day at a per-vCPU-hour price read from `@frames/@opentelemetry/cloud_pricing.arrow` through `@frames/@opentelemetry/cloud_pricing.templates.json#/expr/prices`, which keeps the prices valid on the last day of the window.

| Stat                    | Source                                                                                                                                                               | Notes                                                                |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| Noemata processes / day | `thread_cpu` `ProcessCpuSeconds` grouped by `CloudProvider`, `HostType`, `CloudRegion`, left-joined to the `compute_prices` lookup on those keys, over `_time_grain` | caption: mean cores and the share of CPU without a price             |
| ClickHouse CPU / day    | `noemata_queries` `CpuTimeTotal` over `_time_grain`                                                                                                                  | at the ClickHouse host's price; caption names it                     |
| Stored                  | `file_store_parts` `StoredBytes`                                                                                                                                     | caption: $/month at the ClickHouse host's storage price, store count |

- **Price per instance.** `cost_price_hosts` combines the process CPU keys and the ClickHouse host's keys with `union_all`, and `cost_compute_prices` reads `@frames/@opentelemetry/cloud_pricing.templates.json#/expr/compute_prices` for them. The lookup derives the price family from `host.type` (`e2-standard-4` is `e2-standard`, `Standard_D4s_v5` is `Dsv5`) and returns `NULL` when the table has no row for the provider, region, and family. CPU on instances without a price is left out of the process cost, and the caption names its share; local dev servers carry no `host.type`, so their CPU has no price. The stat shows no value when no instance has a price.
- **ClickHouse host price.** `system.query_log` carries no instance type, but its `hostname` names the server. `cost_clickhouse_host` takes the `ClickHouseHost` (first label of `hostname`) with the most CPU from `noemata_queries`. `cost_clickhouse_resource` reads one row of `resource_hosts` (`otel_metrics_gauge` rows with a `host.type`, keyed on `k8s.pod.name` or `host.name`) for that host: no aggregate, `limit: 1`, `timeout: { ms: 1000, on_timeout: partial }`. `cost_clickhouse_price` joins that row to the lookup in memory; the ClickHouse stat shows no value and names the reason when the host has no price. `cost_storage_price` reads the SSD storage row for the same host's provider and region for the Stored caption. The lookup exits at the first matching row: 8 K rows in 75 ms over 24 h, against 20.9 M rows in 26 s for a grouped read of the same range, because the table's sort key starts with `ServiceName` and `MetricName` and a `GROUP BY` has to finish the scan. The timeout bounds the case where no resource names the host, which would otherwise scan the whole range (1.4 M rows in the second it gets). `SAMPLE` is not an option: the OTel tables declare no sampling key. On the shared deployment the host is `clickhouse-0`, `e2-standard-4` in `europe-west4`.
- **Two statements per stat.** A whole-window `@expr/query` gives the number and a `low` `@expr/timeseries_query` the sparkline (`series.from`). `@expr/paired_query` takes only a table name as `from`, has no join, and accepts no expression in `select`, so the cost stats have no previous-period delta. The card issues five statements.
- **Cores come from the counter.** `ProcessCpuRate` sums each series' rate while it reported, so a bucket with pod restarts over-reads: the 20:00 bucket on 2026-09-15 (24 pod starts) read 2.48 cores against 1.09 from `ProcessCpuSeconds / (_time_grain / 1000)`. Buckets before 20:00 read about 0.003 cores, which is correct: only an idle local dev server reported then.
- **Scan narrowing.** The measure is selected in the inner query and divided in the outer one. A view scalar wrapping it (`ProcessCpuSeconds / _time_grain`) is an authored aggregate, which under a `group_by` forfeits the measure's `MetricName` pushdown (`reachedScopeUnion`): the same read went from 195 k rows and 80 MB to 380 k rows and 290 MB.
- **Layout.** Each stat and its caption share a `2xs` column, the rows sit at the card's `sm` gap, and both sparklines are bars. Each bucket divides its own cost by its own width, so a bar reads the level for that bucket, and the headline reads the level for the window.
- **Measured** at 24 h on a busy shared server: the process pair reads 195 k rows and 80 MB, 0.9 CPU-s each; the ClickHouse pair reads 2.4 M rows and 148 MB, 2.9 CPU-s each.

**What will break?** (links to Storage and Instances)

| Row                  | Source                                                                   | Notes                                                                                                          |
| -------------------- | ------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------- |
| Heap per instance    | `metrics_gauge` at `now-2m`, one row per server/runner/viewer instance   | `@block/waffle`, `chrome: false`, 84 px, `legend: false`, grouped by `Role`; a cell links to the instance page |
| Event-loop delay p99 | the same window, `nodejs.eventloop.delay.p99` maximum                    | caption counts the instances over 100 ms                                                                       |
| ClickHouse p95       | `traces` where `IsDbQuery`, `DbQueryDurationP95` over the last 2 minutes | compact stat beside Ingest lag; caption: error share and query count                                           |
| Ingest lag           | `metrics_gauge` over the last 10 minutes, `now() - max(TimeUnix)`        | compact stat; caption counts the instances reporting                                                           |
| Disk used            | `disks`, `UsedShare` and `UsedPct`                                       | title row over a full-width progress bar; days-to-full is a follow-up                                          |

The two compact stats are the dependency row. ClickHouse holds the data and the file store, so every page and workflow waits on it; the p95 of Noemata's own client spans (`db.system.name`, `noemata.component`) is what the servers and runners experience. Ingest lag is the age of the newest process metric in the table and covers the path through the OpenTelemetry collector and its ClickHouse exporter; processes export every few seconds, so minutes of lag mean the collector is stalled. The collector's own `otelcol_*` metrics are in the store but under the collector's service name, outside the pack's `noemata-` views. No client span reaches any other external host in 24 h of live data, so the model API and other outbound dependencies have no signal yet.

The waffle colours each cell by `HeapUsed / HeapLimit` on a `threshold` scale (`[0.7, 0.85, 0.95]`, scheme `oranges`) and fills it to the same share, square cells with a 2 px gap, and no legend strip: the card names the measure, and a threshold legend would otherwise take half the box. `v8js.memory.heap.used` and `.limit` are per V8 heap space, so a per-instance reading sums the spaces at the latest sample: `arrayMax(mapValues(sumMapIf(map(toUnixTimestamp64Milli(TimeUnix), Value), MetricName = …)))`, the idiom the v1 Runtime tab uses for peak heap. A restarted process reports under a new `InstanceId` with the same server label, and the waffle requires one row per cell, so the query reads each process first and keeps the most recently reporting one per `(Server, Role)` with `argMax(…, max(TimeUnix))`; the cell links to that process's instance page. The block's `height` includes its title row, so 84 px leaves about 56 px for the map: the 20 px header band and one row of 27 px cells. That needs the square lattice to start a section on any mesh row (`meshSteps` in `waffle_layout.ts`, shipped to main separately); before that fix a section snapped to every second row, and a header band shorter than a row pushed the cells down a whole row, so three mesh rows had to fit and the cells shrank to 12 px.

### Verdict pills

A `detections` view under `views/` derives `detection_records` from `logs` (the seven `noemata.detection.<kind>` event names), and `alerts` (records with a `noemata.alert.transition`), `recommendations` (records with a `noemata.recommendation.name`) and `changes` (the `appears`, `disappears`, `changes` and `value_change` kinds) from it, following `record-conventions.md`. The rule name comes from `noemata.detection.name`, which defaults to the workflow ref and is set on every record. `Instance` joins the `noemata.detection.group.*` values with `/`; `InstanceKey` is the `noemata.detection.instance` hash. `Domain` maps the rule name:

| Domain    | Rules                                                                                                                          |
| --------- | ------------------------------------------------------------------------------------------------------------------------------ |
| users     | `frame_render_latency`, `server_api_errors`, `api_latency_change`, `clickhouse_proxy_slow`, `slo_page_load`, `slo_api_success` |
| scheduler | `workflow_failing`, `workflow_slow`, `workflow_noisy`, `workflow_silent_stream`, `slo_runs_on_time`                            |
| risk      | `ingestion_stopped_*`, `server_log_errors`                                                                                     |
| cost      | none yet                                                                                                                       |

Every other pack's rules map to the empty domain, so one query over the transitions in `detection_records` serves the scheduler and dependency cards: it groups by `(Domain, RuleName, DetectionName, InstanceKey)` for each instance's latest state, level and budget, and whether it carries a recommendation, then pivots to a firing count, an open-recommendation count and a level rank per domain. An instance whose latest state is `firing` counts as an open recommendation when its transitions carry one, and as firing otherwise. One-shot findings have no state and count as neither. Filtering on the domain instead would cost 2.3 s more (see Performance).

The Overview has no card for the `users` domain; the User experience page reads that domain for its **What changed?** rail. Each scheduler and dependency card has a `@block/badge` in its header through `aside`. The badge reads `ok` when no alert is firing, or `N firing` with the highest firing level's tone. It appends `· N rec` when recommendations are open. The cost card has no badge. At the rendered card width, the title "Is the scheduler healthy?" shortens to "Scheduler healthy?", and "recommendations" shortens to "rec". On narrower cards, the title ellipsizes to its minimum width and the badge truncates. A `@block/tooltip` explains the badge counts.

No card links out yet, because the pages they would open have not been built. The links land with those pages.

### SLOs

An SLO is a `burn_rate` detection shipped as a template with the objective (and the threshold it measures against) as parameters, overridable in a `detectors.workflows.overrides.json` overlay. The three: page loads under 2 s at objective 75, API success above 99.5 %, and scheduled runs admitted within 60 s above 99 %. All three run every 15 minutes over a 7-day window with the SRE-workbook lattice.

The dependency card shows the budget remaining for `slo_api_success` as a thin bar, read from `noemata.burn_rate.budget_remaining` on the rule's latest transition. A `@block/case` on a `'budget'` / `'none'` flag from the pivot query renders nothing when there is no budget row.

### Instances table

**Instances** is a `@block/table` of live server-side processes: one row per `InstanceId` reporting in the last two minutes, with a shortened `ServerLabel`, the role, cores (`ProcessCpuRate` over 5 minutes), a deferred CPU sparkline, heap share, runs in flight, and the time of the last sample. Rows sort by role then label. The heap cell is tinted from a `HeapTone` the source query computes (`error` over 90 %, `warning` over 75 %): a column's `background_color` is an expressible **tone**, resolved per row against the row's fields, not a SQL expression — the block-level `background_color` is the SQL one. That also means a tone cannot be derived from a deferred column, which is why the cores cell is untinted: `ProcessCpuRate` arrives with the `cores` defer, and the context validator rejects a key it cannot see. The CPU sparkline is an `@expr/nest` over an `@expr/timeseries_query` on `thread_cpu`, joined on `InstanceId` — the spark-cell pattern the OpenTelemetry database tab uses. An `alerts` defer joins the pack's own firing alerts on `ServerLabel` (the key the per-server rules alert on) over the page window expanded by 24 h, shown as text such as `1 warning` or `2 critical`, because a tone cannot come from a deferred column either. Rules keyed on a workflow, a workspace or a logger do not attach to an instance. The row is a `link` to `@noemata/instances/{InstanceId}`.

## Drilldowns

The overview asks three questions; every drilldown answers "why?" for one number, one record, or one entity. Three mechanisms cover all of them, and the choice follows from what is under the cursor.

| Under the cursor                                                  | Mechanism                                                                                                              | Rule                                                                                                                    |
| ----------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| A number (stat, progress, bar)                                    | `@block/link` to the page and tab that explains it, carrying the page timerange and filters                            | Numbers link to the page that reports the same measure.                                                                 |
| A record (alert transition, run, trace, log line, recommendation) | trigger `click` → `@block/drawer` showing the record, with one to three `@block/link`s out                             | A drawer holds a record, never a page. Its links go to the entity the record is about and to the rule that produced it. |
| An entity (instance, workflow, endpoint, user, browser, version)  | trigger `link` on the table row, waffle cell, or timeline subject to the entity route                                  | Entities are pages. Tabs on those pages are perspectives on the entity, not other entities.                             |
| A time range (brush on a plot, a timeline event's moment)         | crosshair/brush sets the page timerange; a record's "show in time" link opens the section page at `[t − 15m, t + 15m]` | Time selection travels through the URL timerange, never through a filter.                                               |
| A categorical value (role, outcome, level, browser name)          | the existing cell/legend menu adds a filter                                                                            | Filters stay on the page; they do not navigate.                                                                         |

### Entity routes

| Entity   | Route                                         | Opened from                                                                         | Page content (one screen)                                                                                                                                   |
| -------- | --------------------------------------------- | ----------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Instance | `@noemata/instances/{InstanceId}` (shipped)   | instances table row, heap waffle cell, alert subject                                | identity (role, build, host/pod, region, uptime), runtime (heap, event loop, CPU) over the window, what it served (requests, runs, queries), its detections |
| Workflow | `@noemata/scheduler/workflows/{WorkflowHash}` | failing-workflows progress (list), scheduler runs bar, alert/recommendation subject | definition ref and schedule, run history (outcome, duration, admission wait) as a strip, last failure's error, records it emitted                           |
| Endpoint | `@noemata/server/endpoints/{Route}`           | server page tables, latency-change subjects                                         | rate, latency, errors over time; slowest traces; callers by role                                                                                            |
| Browser  | `@noemata/ux/browsers/{BrowserName}`          | UX page tables                                                                      | load and render latency vs the fleet, errors, versions seen                                                                                                 |
| Version  | `@noemata/instances/versions/{BuildId}`       | instances table, version-change records                                             | which instances run it, latency/error deltas vs the previous build, when it rolled out                                                                      |

`WorkflowHash` rather than `WorkflowRef` because a ref carries `/` and `#`; the workflow page shows the ref. Entity pages live at the pack root, not under ``, because the entity outlives the hub rebuild.

**Instance page** (`instances/{InstanceId}/index.frame.json` + `index.page.json`). The frame scopes imported tables by `InstanceId`. Its `scope.where` uses the map-value bloom index. The page contains identity fields (role, service, server label, host or pod, region, environment, build, first and last seen), four stats (latest heap share, event-loop delay p99 and window maximum, process cores, runs in flight with pending and capacity), four plots (heap, event-loop delay, API requests per second, ClickHouse query p95), four served counts (API requests and error rate, ClickHouse queries, frame renders, workflow runs and failures), and a `tall` timeline of detections about the instance. The `detections_about` table reads `detection_records` with `disable_auto_scope: true` and filters `Instance` against the instance ID and server label from the identity query. `Instance` identifies the rule-evaluating runner; the filter selects the detection subject. The latest heap share uses `sumMapIf` to combine heap spaces at the newest timestamp. `@block/grid` sets `default_rows: 1` because grid items otherwise span two rows. Endpoint `Route` values use templated paths such as `/api/frames/:id`.

### Overview targets

Cards. Each stat links to a section tab through its `aside`. Compact stats render the link as muted `xs` text in the panel header. The card's verdict badge opens a drawer.

| Card      | Element                        | Target                                                       |
| --------- | ------------------------------ | ------------------------------------------------------------ |
| Scheduler | runs / hour, outcome bars      | `scheduler` · Runs (a bar brush narrows the timerange first) |
|           | failing workflows              | `scheduler` · Workflows, filtered to `LastOutcome = failed`  |
|           | admission wait, runs in flight | `scheduler` · Overview                                       |
|           | on-time budget                 | the SLO rule's workflow page                                 |
| Cost      | process cost                   | `instances` · Fleet / CPU                                    |
|           | ClickHouse CPU                 | `queries`                                                    |
|           | stored                         | `storage` · Tables                                           |
| Risk      | heap waffle cell               | the instance page                                            |
|           | event-loop delay               | `instances` · Memory (rename the tab to Runtime)             |
|           | ClickHouse p95                 | `queries`                                                    |
|           | disk                           | `storage` · Retention                                        |

Rail and table.

- Rail caption → the rule drawer of `@core/detections.templates.json`. Rail marker → the detection instance page.
- Instances table row → instance page. Role cell → filter. Server cell → instance page for middle-click access.

### What the vocabulary lacks

- `@block/stat` and `@block/progress` have no trigger prop. Put links in each stat's `aside`. `@block/progress` has no `aside`, so the failing-workflows and disk bars cannot link.
- The verdict badge has no `click`. The drawer above needs it (or the badge becomes a `@block/link` variant).
- A "show in time" link needs the timerange in `@block/link`'s `query`; check that the target page reads `from`/`to` from the URL the same way the query bar writes them.
- Section tabs use `routes.children`. Link to a tab with its route, such as `@noemata/ux/frames`.

## Performance

Measured against the shared development ClickHouse over a 24-hour window, which several worktrees and the workflow runner hit at the same time. The frame renders in **3.9–11 s** through `noemata validate`, against 3.3–3.6 s before the rework; the spread follows the server's load, not the page — the same commit measured 11 s while other stacks were scanning `workflow_runs` and 3.9 s minutes later. The heaviest statements are unchanged (ClickHouse CPU, runs per hour, the detection feed, admission wait), and the rework adds three: the stacked outcome series over `workflow_runs` (0.44 s on its own), the per-instance heap query at `now-2m`, and the deferred per-instance CPU series. The project caps the shared server at eight connections, so the page's ~40 statements queue.

`otel_logs` carries a `proj_service_time` projection (`SELECT * ORDER BY ServiceName, Timestamp`) and a text skip index on the attribute map keys. **A predicate over `LogAttributes` or `ScopeAttributes` brings the skip index into the plan, which makes the projection unusable**, and the same read goes from 105 granules to 410. Four consequences the page is built around:

- `@noemata/views/logs` scopes on `ServiceName LIKE 'noemata-%'` alone. Adding back `ServiceNamespace = 'noemata'` costs 3.55 M rows and 3 s where the prefix alone reads 805 k rows in 0.12 s — and drops the readonly viewer's records, which carry no namespace.
- The client-error stat reads `logs`, not `app_logs`. `app_logs` filters `NOT IsContainerLog`, a `mapContains` over `LogAttributes`, which costs the projection: the same count scanned 3.7 M rows per statement there against 102 k on `logs`. The count itself is a new `ErrorRecords` scalar on the logs view, since `LogErrorCount` is defined on `app_logs` and a child table cannot reuse the name.
- The pivot query behind the verdict badges filters on plain columns only and lets `Domain` read empty for other packs' rules. The same query with `WHERE startsWith(DetectionName, '@frames/@noemata/')` measured 4.9 s against 2.6 s.
- The detection feed filters on `@frames/@noemata/` to show this pack's rules. It reads the attribute map once. `ORDER BY Timestamp DESC LIMIT 60` limits those reads to the touched granules; the statement runs in 0.76 s on its own.

### Query rules the pages follow

Measured with `noemata run <route> --window 24h` on the shared development ClickHouse. The rules took the Overview from 2.1 GB read to 0.6 GB, the Scheduler Overview tab from 2.5 GB to 0.7 GB, and the Scheduler Runs tab from 189 MB to 62 MB.

- **A query that filters `alerts` or `detection_records` sets `settings.clickhouse.query_plan_direct_read_from_text_index: 0`.** Both tables filter on `LogAttributes` (`Transition != ''`, `RuleName IN (…)`), which costs the `proj_service_time` projection. The setting restores it for the statement: the alert-window query went from 2.2 M rows and 361 MB to 146 k rows and 45 MB. No wrapped form of the predicate (`notEmpty`, `coalesce`, `identity`) keeps the projection.
- **Scan each source once, then derive tables from it.** Read `system.query_log` and `process.cpu.time` into context tables at each panel's finest grain (`ov_cost_rows`, `ov_cpu_rows`, `cost_clickhouse_rows`, `cost_cpu_rows`). The host lookup, scalar costs, sparklines and treemap aggregate those tables through `@expr/get`. CPU measures are per-row deltas; regrouped sums match a direct query. Each source read is 150–250 MB. The previous pages read each source three times.
- **The verdict ledger aggregates the waffle's rows** (`ov_workflows`) instead of repeating its join against the catalog.
- **The run log's `from` is a tagged `query`, and the table sets no row `background_color`.** The row tint wraps `from` in an expression, which the table materializes: the statement loses its `LIMIT` and the whole window ships to the browser (36,665 rows, 14.6 MB). The Outcome cell carries the tint instead.
- **`DeploymentEnvironment` on `logs` is a `MATERIALIZED` column absent from `proj_service_time`.** Queries that name it read the base table (4.0 M rows against 170 k). With `LIMIT` pushed down, the base-table read costs the same bytes and less time, so page queries leave this scalar out. The Environment filter sends every logs query through this path.
- **Pair map-derived route filters with a prunable predicate.** `InstanceId` on `spans` uses `coalesce(nullif(ResourceAttributes['service.instance.id'], ''), …)`. Equality on that scalar cannot use the map-value bloom index. The instance frame adds `has(mapValues(ResourceAttributes), {InstanceId:String})` to `scope.where`; at 24 h this reduces the scan from 8.2 M rows and 46 CPU-seconds to 1.7 M rows and 4.3 CPU-seconds. An OR across the three subscripts prunes the same granules at twice the CPU cost.
- **A page over one source scans it once at the finest grain and derives the rest in memory.** The Instances page's `in_rows` (bucket, instance, server, build, role) feeds five panels; the five scans it replaced cost 13.2 CPU-seconds against 6.0 for the page.
- **`GROUPING SETS` could combine the Runs tab queries if each set can be read without a derived query per panel.** One statement for totals, causes and per-workflow ranking used 319 ms of ClickHouse CPU and read 8.3 MB. Three statements used 699 ms and read 20 MB (median of five runs, `OSCPUVirtualTimeMicroseconds`). The combined query took 175 ms wall time; the three parallel queries took 107–127 ms each. The combined query saves server CPU, the constrained resource on the shared four-core server. Two limits remain: causes include failed runs only and need `-If` aggregates; `@expr/timeseries_query` buckets every set, which prevents the two bucketed panels from joining the statement.

`noemata test` dry-runs every installed pack's workflows one at a time, 60 s each, and prints nothing until the whole sweep finishes — roughly 250 rules on a workspace with every pack installed. Scope it with `--files '@frames/@noemata/**'`, which narrows both the static pass and the render, and finishes in under a minute. `server_version_changed` (`appears` over `traces` with `remember: 30d`) and `ingestion_stopped_logs` intermittently exceed the 60 s settle budget on this server; which one trips varies between runs, and they trip with these changes reverted too.

## Follow-ups recorded while building

- Rendering the page in a real browser against the dev server intermittently fails with `ERR_HTTP2_PROTOCOL_ERROR` on a module fetch ("Failed to fetch dynamically imported module"), after which the frame never settles and `noemata screenshot` times out. A reload usually clears it. It is the dev server's HTTP/2 module serving, not the page: the same commit renders on the next attempt.
- The `DeploymentEnvironment` suggestions in the environment filter come back empty over a 24-hour window and list `development` over 15 minutes. A value lookup runs with `max_execution_time=1` and `timeout_overflow_mode=break`, which a `DISTINCT` over a day of `otel_metrics_gauge` cannot finish, and the rows it does read carry an empty environment. Either the lookup needs a longer budget for a map-derived field, or the field needs materializing.
- The client-side SQL worker pool rejects with "Worker kind sql has reached its task limit" when the page re-runs every query at once (changing the environment filter while the first render is still in flight). The pool's `max_threads + max_queue` is the ceiling; a page of this size is close to it.
- `@block/timeline` dropped every panel prop authored inside its `rail` / `tall` variant, because its reducer took `createVizPanelReducer`'s default extractors instead of `variantPanelProps` / `variantId`. Fixed here with a test. The OpenTelemetry pack's `service_detections` panel gains its title back from the same fix.
- A `@block/stat` renders `label` only beside a background. Use `@block/text` for a caption when the stat uses a plain query. Either the prop should render without a pair, or its JSDoc should say it does not.
- `@expr/paired_query` requires `resolution`; `'none'` is how a pair opts out of bucketing. The requirement is not in the expression reference.
- Stored-bytes growth per day and disk days-to-full need `system.part_log` growth; add to the storage view later.
- Blocking time, users, browsers and versions need the instrumentation task.
- The cost stats have no previous-period delta until `@expr/paired_query` accepts a joined `from` or an expression in `select`.
- The instances table reads `ProcessCpuRate` per instance, where the rate is sound; a fleet sum of it is not.
- The three burn-rate SLO rules have not executed because `workflows.enabled` is false in the worktree project. They have no run history, and the budget bars have not rendered against live data. Validate them on a deployment that schedules.
