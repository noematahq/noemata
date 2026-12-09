# Manage — page reference

`+/manage` links to workflow, resource, connector, and secret reports scoped to
a route and its descendants. The resource reports also include the
declarations of the frames whose views those routes import. Query and page
reports show activity on those routes.
Users can enable or disable workflows, resources, and connectors. The secrets
page shows each declaration's credential availability on the host. The
workflows page shows each workflow's last run. The resource, query, page, and
workflow reports show which stored columns and rollups answer recorded plans,
or would answer if enabled, and which pages and workflows ran those plans.

## `+/manage`

- **Scope:** the page reads `@expr/from_workflows`, `@expr/from_connectors`,
  and `@expr/from_secrets` with `owner: "subtree"`, and `@expr/from_resources`
  with `owner: "imports"`, the filter of the resources page. The workflow,
  connector, and secret cards count entries hosted by the route and its
  descendants. The Resources card also counts declarations hosted by the
  frames that those routes' views import, so its count matches the All count
  of `+/manage/resources`. At the workspace root, the cards count every entry.
- **Cards:** Workflows, Resources, and Connectors show Enabled, Shared, Local,
  Pending, and Errors counts. Secrets shows Declared, Missing, Pending, and
  Errors counts. Pending counts entries whose definition key differs from the
  served revision. Errors counts rows whose `Error` is set.
  Queries and Pages show descriptions without counts. Each card links to its
  page under the same host: `+/manage/workflows`, `+/manage/resources`,
  `+/manage/connectors`, `+/manage/secrets`, `+/manage/queries`, or
  `+/manage/pages`.
- Packs ship resources with `enabled: false`. A workspace without overlays
  therefore shows no enabled resources.

## Shared structure

Each kind page links to its documentation in `@frames/@noemata/docs/`.
Workflows, connectors, and secrets have separate paginated tables for shared
files and local directories. The resources page has one table for both.
Workflow, connector, and secret tables sort rows with an `Error` first, then by
`Path` and `Name`.

The first column shows each entry's title and `Ref`. Rows with `Error` appear
first; their first column shows the row's name and error, and their Status
badge shows `error`. Rows without an `Enabled` value have an empty Enabled
cell. A row with a publication preview error can still have an Enabled switch.
Each page lists its catalog with `plan: true`. Shared workflow, connector, and
secret tables show a Status badge after the title, and the resources table shows
it as Publication. Row drawers show the same badge. The badge shows `added` or `modified` from
`Change`, `local` for a local entry, and `published` for an unchanged shared
entry. On workflow, resource, and connector rows, `published` is green when
`Enabled` is true and muted otherwise. On secret rows, `published` is green.
Those tables have a Status filter for `added`, `modified`, or `published`.
Workflow and connector tables have an Enabled switch, and the resource detail
page has one. Selecting a workflow, connector, or secret row opens a details
drawer. The drawer looks up the row in the
listing by `Ref`, so its Status badge and Enabled switch follow the table after
a toggle. The Enabled switch runs the same commands as the table's switch.
The File row links to the entry for workflows, resources, and connectors. The
link opens the `.overrides.json` overlay when the overlay defines the entry.
For secrets, the File row links to the declaration file.

## Query costs

Pages that show query costs or run resource analysis bind grouped statement
costs as `query_costs`. `@core/manage.templates.json#/expr/query_costs` reads
the deployment's `statement_costs` rows (`@noemata/views/db_statements`) for
the selected range. The table includes executed engine statements with a plan
key, no error or cancellation, and read statistics. Rows are grouped by
`Plan`, `FrameId`, `QueryFrameId`, `WorkflowRef`, `Route`, `PageId`,
`BucketSeconds`, `WindowSeconds`, and `ResourceRefs`. The measures are
`QueryCount`, `ReadRows`, `ReadBytes`, `ServerMs`, `MemoryBytes` (summed peak
memory), `PeakMemory` (maximum peak memory), and `LastAt`.

The other expression templates aggregate `query_costs` without reading the
spans again. Each frame imports `statement_costs` with `disable_auto_scope`.
Detail pages bind deployment rows as `all_query_costs`, then filter the rows
for the current route or plan as `query_costs`. The detail pages read
`statement_costs` again for the Cost panel's p50 and p95 server time.
`+/manage/queries/{PlanId}` also reads `statement_costs` for bytes read per
time bucket.

- **Server time:** ClickHouse's wall time for a statement, reported as
  `elapsed_ns` in `X-ClickHouse-Summary` and recorded on the span as
  `noemata.db.server_elapsed_s`. It includes time spent waiting for CPU. For a
  streamed `SELECT`, the header arrives before the body, so its server time and
  read counters describe progress at that point.
- **Telemetry:** the pages read Noemata's own traces and logs from the
  deployment's ClickHouse. Without them, the pages show no costs and the
  analysis has no inputs.
- **Sampling:** under a ratio trace sampler, counts and sums are lower by the
  sampling ratio.
- **CPU time:** spans carry no CPU time. `+/manage/queries` and
  `+/manage/pages` read it from `noemata_queries`
  (`@noemata/views/clickhouse_cost`, which reads `system.query_log`) in a
  deferred CPU time column. The column's query reads only the rows on the
  displayed table page, after the rest of the table renders. The Load CPU time
  checkbox, on by default, controls the lookup. The browser stores its value
  under the `@expr/local_state` id `manage_load_cpu`, so both pages share it.
  When unchecked, the column stays empty and no lookup runs. The lookup reads
  the `ProfileEvents` map of every query log row in the range, so it costs
  seconds of ClickHouse CPU over a day of a busy deployment. It needs
  `SELECT` on `system.query_log`; a failed lookup fails the table, so a
  deployment without that grant needs the checkbox unchecked.
- **Spans without attribution:** spans recorded by an earlier Noemata version
  carry no `noemata.workflow.ref`, `noemata.db.bucket_seconds`, or
  `noemata.db.window_seconds`. The pages count their workflow statements as
  page executions of the statement's `FrameId`, and the analysis treats them
  as executions without a window.

## Resource analysis

The resources, queries, pages, and workflows pages run `@expr/command` with
`resource/analyze`. The command analyzes the user's draft at the workspace's
pinned revision and resolves to a table with one row per reported declaration,
answered plan, and consumer of the plan's executions. Executions without a
page or workflow have a null consumer. A declaration that answers no plan has
one row with null plan, consumer, and answered-cost fields; its total-cost
fields still contain the costs of all input executions (see the
`resource/analyze` columns in
`@frames/@noemata/docs/pages/expressions/queries.md`). `@expr/command` runs the
command once with its first resolved options, so a changed time range shows
the analysis of the range the page first resolved until the page reloads.

- **Inputs:** `@core/manage.templates.json#/expr/analysis_demands` reads the
  latest demand record for each plan from `plan_demands`
  (`@noemata/views/db_statements`) in the selected range. The execution
  inputs are the `query_costs` rows that have a plan, grouped by `Plan`,
  `BucketSeconds`, `WindowSeconds`, `FrameId`, and `WorkflowRef`:
  `analysis_executions` takes every row,
  `host_analysis_executions` the rows whose `FrameId` or `QueryFrameId` is the
  host route or a route below it, and `workflow_analysis_executions` the rows
  of workflows whose file lies under the host route's folder. Each frame that
  runs the analysis imports `plan_demands` with `disable_auto_scope`, except
  `+/manage/queries/{PlanId}`, which scopes it by `Plan`.
- **Declarations:** the command analyzes every rollup and column declaration
  of the workspace, disabled ones included. The pages pass no
  `resource_refs`. The resources pages keep the rows of the declarations they
  list by joining on `Ref`. The other pages bind every resources entry
  (`@expr/from_resources` with `paths: ["@frames/**"]`) as `all_resources`,
  and `#/expr/analysis_answers` joins it to the answered rows to add
  `OwnerFrameId` and `KindLabel`; the pages bind the result as `answers`.
- **Costs:** the analysis reports whole-statement costs for executions a
  declaration answers. These costs are an upper bound on the savings from the
  declaration. An execution answered by several declarations contributes to
  each declaration's costs.

## `+/manage/workflows`

- **Listing:** the local table has no Status column. Local workflows are not
  published.
- **Last run:** a `defer` entry joins `workflow_runs`, grouped by `WorkflowRef`,
  on `Ref`. The join supplies `LastRunAt` and `LastOutcome`. The frame imports
  `workflow_runs` from `@core/views/workflows` and scopes it to the host frame
  and its descendants. The column reflects runs in the selected time range.
- **Status column:** `Change` comes from a publication plan of the route's
  subtree, which compares each resolved draft definition with the served
  revision. A template or overrides change affects workflows that use it;
  unchanged workflows remain `published`. The plan skips validation and
  database resource planning.
- **Enabled switch:** the `Enabled` column is a `@block/checkbox` switch whose
  `checked` reads the row's `Enabled`. Its `change` runs `@expr/command` with
  `workflow/enable` when the toggled value is true and `workflow/disable`
  otherwise, with `ref` set to the row's `Ref`. The switch is disabled while
  the command runs and remains at the catalog value until the file write
  updates the catalog. A failed command shows a toast.
- **Drawer:** links to `<owner>/+/detections/workflows/<name>`. Enable and
  disable commands update `enabled` in the workflow file. For files managed by
  an installed pack, commands update the sibling `.overrides.json` file,
  following the rules of `noemata workflow enable`.
- **Resources for workflow queries:** below the workflow tables, the
  `@core/manage.templates.json#/block/workflow_resources` panel runs the
  analysis over `workflow_analysis_executions`. It lists one row per workflow
  and stored column or rollup that answers one of the workflow's plans:
  Workflow, Resource (with its kind), Status, Plans, Runs, Server time, and
  Share of workflow server time, ordered by server time, 10 rows per page.
  Share of workflow server time divides answered server time by the server
  time of all executions of that workflow in the range. Each row links to
  `<owner>/+/manage/resources/<name>`. The panel's aside holds the time range
  picker.

## `+/manage/resources`

- **Scope:** the page reads `@expr/from_resources` with `owner: "imports"` and
  `plan: true`: the declarations in resources files hosted by the host route,
  the routes below it, and the frames whose views those routes' frames import,
  directly or through other imports, disabled ones included. A declaration
  beside a base view is therefore listed on every route whose view imports the
  base view. At the workspace root the page lists every declaration. The
  publication preview compares the same files.
- **Frame scope:** the frame imports `rollup_targets`, `stored_columns`,
  `plan_demands`, and `statement_costs` with `disable_auto_scope`. Storage and
  reads therefore cover every declaration in the deployment's database, and the list template's joins on `Ref` keep the
  listed declarations. The frame's `scope.where` keeps rows whose
  `ResourceRef` path lies under the host route's folder (`@frames/<host>/`, or
  every row at the workspace root). The filter applies to the auto-scoped
  tables of `+/manage/resources/{ResourceName}` and to the instance lookup of
  its navigation.
- **Storage:** `@core/manage.templates.json#/expr/stored_resources` sums
  `StoredBytes` and `StoredRows` from `rollup_targets` and `CompressedBytes`
  from `stored_columns` in the current database, by `ResourceRef`. The
  `@noemata/resources` list template joins the declarations with these sizes on
  `Ref`. Rollup sizes come from this deployment's database. A rollup's size
  includes the targets of an older definition that still wait for retention
  before the installer drops them. Stored columns are
  shared across deployments on the same ClickHouse server, so their sizes can
  include columns installed by another deployment.
- **Reads:** the frame's default range is the last 24 hours.
  `@core/manage.templates.json#/expr/resource_plan_reads` takes the
  `query_costs` rows with a nonempty `ResourceRefs` and expands each row into
  one row per `ResourceRef`. `ResourceRefs` holds the distinct declaration
  refs of the `rollup` and `stored_column` entries of the span's
  `noemata.db.resources`, so each statement counts once per declaration. The
  output columns are `ResourceRef`, `Plan`, `FrameId`, `WorkflowRef`,
  `ReadCount` (statements), `ReadRowCount`, `ReadByteCount`, `ReadServerMs`,
  and `LastReadAt`. The page binds these rows as `plan_reads`, and
  `@core/manage.templates.json#/expr/resource_reads` sums them by
  `ResourceRef`. The row, byte, and server-time totals include the whole
  statement's cost. A statement that reads two resources contributes its cost
  to both.
- **Unattributed reads:** a statement whose span has no
  `noemata.db.resources` counts for no resource. Spans recorded under the
  statement capture mode `none` have no `noemata.db.resources`, and a value
  over 16 KB is omitted. A
  `stored_column` entry without an owner in the ledger adds no ref. A
  resource that only such statements read shows no reads and can appear as
  `unused`.
- **Analysis:** the page runs the analysis over `analysis_executions`, the
  executions of every page and workflow in the deployment, because a
  declaration can answer plans of pages outside the host route.
- **Summary:** a switch filters by Status (`enabled` or `disabled`) or by
  `unused`. A Kind option filters by kind. `unused` selects installed
  stored columns and rollups without a read in the selected range. A card shows
  the stored bytes of enabled resources and how many of them are installed.
  Two cards show server time for executions answered by listed enabled
  declarations and executions that listed disabled declarations would answer.
  Each card shows its total as a share of all analyzed execution server time.
  Each execution counts once per card, even when several declarations answer
  it. The second card includes disabled declarations that would answer a plan.
- **Listing:** the table lists every kind with Resource (and the bound view
  table or the error), Kind, Status, Publication, Stored, Reads, Read server
  time, Last read, Answered runs, and Answered server time, sorted by `Path`
  and `Name`, 10 rows per page. Answered runs and server time sum the analysis
  rows for the declaration; a projection or inline view shows neither. Stored
  shows the installed size of a stored column or rollup, or `not installed`;
  projections and inline views show no size and no reads. The panel's aside holds the time
  range picker. Each row links to `<owner>/+/manage/resources/<name>`. The
  row of an imported declaration links to the detail page under the route that
  owns its resources file.

## `+/manage/resources/{ResourceName}`

- **Scope:** the page reads `@expr/from_resources` with `owner: "self"`,
  `where: "Name = {ResourceName:String}"`, and `plan: true`. When the host
  route has no resource with that name, the page shows a message instead of the
  details. `scope.params` maps `ResourceName` to `DeclarationName`, so the navigation
  lists the names of the host's resources with installed objects. The frame
  inherits the list frame's scope and declares no `inherit` cut: a
  `scope.where` on a frame with an unbound param does not apply to the
  navigation's instance lookup.
- **Header:** the kind badge, the name, and an Enabled switch that runs
  `resource/enable` and `resource/disable` with the row's `Ref`. Resource
  changes take effect when the draft is published, which installs or removes
  the database objects.
- **Definition:** a `@block/kv` shows Name, Kind, File, Owning frame, Table
  (the bound view table, `<frame>#<name>`), and the Publication badge. A
  `@block/link` with a `ref` target opens the resources file at the entry.
  Below these rows, a second `@block/kv` shows what the resource computes,
  read from the row's `Definition`:
  - A stored column shows its Expression as SQL and its Index, or `none`.
  - A rollup shows its Dimensions and Measures as comma-separated names, with
    `name = expression` for a field defined under `as`. Rows shows the
    rollup's `where` condition, or `all rows`. Variants lists the grain and
    retention of each variant.
  - A projection shows its Order by expressions and its Columns, or
    `table columns` when it declares none.
  - An inline view whose query is SQL text shows the Query as SQL. An inline
    view with a structured query shows no second list.
- **Storage:** an installed rollup shows Stored and Rows, and an installed
  stored column shows Stored, from `stored_resources`. A stored column or rollup
  without installed objects shows a message; a projection or inline view shows
  that sizes are measured for stored columns and rollups only.
- **Usage:** for a stored column or rollup with reads in the selected range,
  the panel shows Reads, Read, and Server time from `resource_reads`, and a
  table of `@core/manage.templates.json#/expr/resource_plan_reads` rows for the
  resource: Plan, Consumer (the workflow ref, or the frame ID of a page),
  Kind, Reads, Server time, Read, and Last read, ordered by server time, 10
  rows per page.
  Each row links to `+/manage/queries/{PlanId}`. The panel's aside holds the
  time range picker.
  Without reads the panel shows a message. A
  projection or inline view shows that reads are attributed to stored columns
  and rollups only.
- **Answered plans:** the page runs the analysis over `analysis_executions`
  and keeps the rows of the resource's `Ref`. The panel shows Runs it answers
  (or would answer, for a disabled resource) with the counts of plans, pages,
  and workflows, the bytes read by those runs and their server time with
  their shares of all analyzed executions, and a table of the answered plans:
  Plan, Consumers, Runs, Read, and Server time, ordered by server time, 10
  rows per page. Each row
  links to `+/manage/queries/{PlanId}`. Without answered plans the panel shows
  a message; a projection or inline view shows that the analysis covers stored
  columns and rollups only.
- **Pages and workflows:** a table of the pages and workflows whose executions
  of the answered plans the resource answers: Consumer (the frame ID of a page
  or the workflow ref), Kind, Plans, Runs, Read, Server time, and Share of
  consumer server time, ordered by server time. Executions that no page or workflow ran appear as
  `no page or workflow` without a share.

## `+/manage/queries`

- **Scope:** the frame imports `db_statements` without inheriting the parent
  `scope.where`. It lists plans run by pages and
  workflows on the host route and its descendants. At the workspace root, it
  lists plans across the workspace.
- **Executions:** `@core/manage.templates.json#/expr/plan_executions` groups
  the `query_costs` rows with a plan by plan, frame, and workflow. It joins
  `db_statements` on `Plan`; the statement is from the 6 hours before the
  selected range ends. The `@noemata/resources/usage.templates.json` query
  list template renders the
  rows.
- **Analysis:** the page runs the analysis over `host_analysis_executions` and
  binds `answers`.
- **Summary:** cards show the plan count, total runs, bytes read and server
  time with their per-run averages, and the bytes read by plans that a disabled
  declaration would answer. A switch filters the table to plans run by pages
  or by workflows; a plan run by both appears under each.
- **Listing:** one row per plan, sorted by Read, with 10 rows per page. Columns
  show Query, Consumer, Kind, Runs, Read, Server time, CPU time, and
  Suggestions. Query shows the
  latest semantic statement recorded in the 6 hours before the range ends, or
  the plan ID if no statement was recorded. Consumer shows the page or workflow
  that ran the plan, or the number of consumers. Suggestions counts the
  disabled declarations that would answer the plan if enabled. Each row links
  to `+/manage/queries/{PlanId}`.

## `+/manage/queries/{PlanId}`

- **Scope:** `scope.params` maps `PlanId` to the `Plan` column of
  `db_statements`. The page filters `statement_costs` and `query_costs` with
  `Plan = {PlanId:String}`.
- **Overview:** the Cost panel shows runs, bytes read, server time, per-run
  averages, p50 and p95 server time, and peak memory. Bars compare the plan's
  bytes read and server time with all `statement_costs` rows of the
  deployment in the selected range. The Resources panel runs the analysis over the plan's
  executions and lists the stored columns and rollups that answer them, or
  would answer them if enabled, disabled ones first, then by server time:
  Resource, Kind, Status, and Answered server time with its runs and a bar of
  its share of the plan's server time. Each row links to `<owner>/+/manage/resources/<name>`, where
  users can enable the resource.
- **Content:** below the overview, bytes read per bucket, the pages and
  workflows that ran the plan, and the latest recorded statement.

## `+/manage/pages`

- **Scope:** the page covers the same host and descendant routes as
  `+/manage/queries`, excluding workflow executions. It groups pages by the
  `Route` column, which contains the statement's route pattern, such as
  `@opentelemetry/hosts/+/manage/resources/{ResourceName}`. Instances are
  frame IDs served by that route.
- **Analysis:** the page runs the analysis over `host_analysis_executions`.
  A card shows the bytes read by pages with a plan that a disabled declaration
  would answer.
- **Listing:** one row per route with the Page, Instances, Plans, Runs, Read,
  Server time, CPU time, and Suggestions columns, sorted by Read, 10 rows per
  page. Suggestions
  counts the disabled declarations that would answer a plan that one of the
  route's instances ran. Each row links to `+/manage/pages/{PageRoute}` with
  the route URL-encoded.

## `+/manage/pages/{PageRoute}`

- **Scope:** `scope.params` names `Route` as the column of `PageRoute`. The
  page filters `statement_costs` and `query_costs` with
  `Route = {PageRoute:String}`. The frame imports `db_statements`,
  `plan_demands`, and `statement_costs` with `disable_auto_scope`.
- **Overview:** the Cost panel and the Resources panel show the page's query
  costs and the stored columns and rollups that answer the page's executions,
  as on `+/manage/queries/{PlanId}`. The Resources panel counts page
  executions only.
- **Content:** the page ID appears in the header. The plans table links to
  query detail pages and shows each plan's share of page server time, summed
  peak query memory, and Suggestions, the disabled declarations that would
  answer the plan for the page. The instances table links to the page URLs.

## `+/manage/connectors`

- **Listing:** the table shows each connector's template and description.
- **Actions:** the table and drawer switches run `connector/enable` or
  `connector/disable`. Local connector changes take effect immediately. Shared
  connector changes take effect on publish. The drawer gives the
  `noemata connector test` command. The page has no test action because no
  block collects connector input.

## `+/manage/<kind>s/new` and `+/manage/<kind>s/new/{TemplateRef}`

- **Entry point:** each kind page has a New button that opens that kind's `new`
  page under the same host. The `new_routes` expression builds both create
  routes.
- **Steps:** the flow shows Template, Basics, the template's steps, and Review.
  The `new` page uses `choose_template`, a `@block/steps` block whose current
  step is Template. The `new/{TemplateRef}` page shows Template as a completed
  form step. The template name links to its file, and the pencil button returns
  to `new`.
- **Template:** `template_list` lists templates from `@expr/from_templates`
  with `owner: "subtree"` and no `Error`. Each row shows the template's
  `Description`, or its `Path` when the template has no description. Selecting
  a row opens `new/{TemplateRef}` under the same host, with the row's `Ref` as
  `TemplateRef`.
- **Create page:** `new/{TemplateRef}` uses the `create_entry` template for
  its kind. Its breadcrumb title is the `TemplateRef`. When no template of that
  kind has the `Ref` under this host, the page shows a message instead of the
  form.
- **Form:** `@block/form` shows a wizard. The Basics step collects the file
  path, entry name, and enabled state. Workflow entries also collect a title
  and run interval. The remaining steps come from the template's `Steps`
  column.
- **Review:** the form's last step uses a `step` submit. Opening the step runs
  `<kind>/create` with `dry_run: true` and displays the proposed entry as JSON.
  Select **Create** to write the entry. A drawer shows the command's events and
  progress. Template parameter fields named `params.<name>` are submitted
  under `values.params`, separately from entry fields. Template previews read
  entry fields by key, such as `title`. The form fails when a template field's
  local key matches an entry field. Workflow run intervals set `schedule.every`.
- Create commands reject pack-managed files, files of another kind, and names
  already defined in the target file. Entries in `.local` files take effect
  immediately. Shared-file entries take effect on publish.

## `+/manage/secrets`

- **Listing:** each table has a Source filter (`managed` or `env`) and a
  Credential filter (`available`, `missing`, `deleted`, `unavailable`). The
  Credential column shows the catalog's `Status`. The Selects column shows
  the managed revision or environment variable name. The page does not display
  credential values.
- **Drawer:** shows the file, description, source, selector, scope (`local` or
  `shared`), credential availability, and publication status. It names
  `noemata secret set` and `noemata secret delete`. The page has no actions.
