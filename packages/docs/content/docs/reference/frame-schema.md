---
title: 'Frame, view & page schema'
description: 'The authored JSON shape of frames, views, and pages — the snake_case fields you write.'
---

A route is authored as two files at the same id: a [frame](../frames/index.md), `*.frame.json`, whose **view** says what the data means, and a page document, `*.page.json`, whose **page** says how to display it and whose **title** names the route. This is the schema reference for both shapes; for how to think in views and pages, see [Views](../frames/views.md) and [Pages & templates](../pages/templates.md).

Every authored field is `snake_case`. Editors autocomplete and validate frames from the generated JSON Schema at `.data/schemas/frame.json`. `noemata compose up`, `init`, and `config` add `$schema` to frame files that lack one. Publishing adds it to changed frame files that lack it. Use editor autocomplete for the complete list of nested fields.

## Frame

Here is a whole, minimal frame — a view over a table, defining a metric by name:

```json
{
  "view": {
    "tables": {
      "traces": {
        "table": {
          "from": "otel_traces",
          "timestamp": "Timestamp",
          "with": {
            "ErrorRate": "countIf(lower(StatusCode) = 'error') / nullif(count(), 0)"
          }
        }
      }
    }
  }
}
```

And the page beside it, reading that metric by name:

```json
{
  "title": "Services",
  "page": {
    "@block/stat": {
      "title": "Error rate",
      "value": {
        "@expr/query": "SELECT ErrorRate FROM traces"
      },
      "format": "percent"
    }
  }
}
```

The top-level fields of a `*.frame.json`:

| Field        | Required | Purpose                                                                                                                                    |
| ------------ | -------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `view`       | yes      | The data half — tables, imports, and named expressions. See [View](#view).                                                                 |
| `scope`      | no       | The route params this frame introduces, and a filter for its route and every route beneath it. See [Scope](#scope).                        |
| `settings`   | no       | How the route renders — today the default time window. See [Settings](#settings).                                                          |
| `$schema`    | no       | Path to the generated frame JSON Schema; auto-written into installed frames.                                                               |
| `provenance` | no       | The integration whose pack installed the frame, as `{ "integration": { "id": "<id>" } }`. A frame without the field was written by a user. |

A frame holds neither a page nor a title: the `*.page.json` beside it carries both — see [Page](#page) — and its title is what names the route. A frame with no page beside it renders nothing: it exists to be imported or borrowed by others, and doesn't appear in frame search.

## Settings

`settings` holds how a route renders, as opposed to what it means (`view`) or which entity it addresses (`scope`). Today it has one field:

| Field               | Purpose                                                                                 |
| ------------------- | --------------------------------------------------------------------------------------- |
| `default_timerange` | The route's initial time window, relative to `now`, and its optional comparison offset. |

```json
{
  "settings": { "default_timerange": { "from": "now-24h" } },
  "view": { "tables": {} }
}
```

**Settings are inherited down the route.** A frame at `@opentelemetry` covers every route beneath it — `@opentelemetry/services/checkout`, `@opentelemetry/traces/{TraceId}`, and any `*.page.json` or `*.md` file that lives under them — so a pack declares its window once at the root. A deeper frame that declares its own wins for its own subtree, and a `*.page.json` may declare `settings` too (applied over the frame chain it borrows its view from). Merging is per key, nearest-wins.

`default_timerange` takes the [`@expr/timerange`](../pages/expressions/state-and-context.md#exprtimerange) fields. `comparison` sets the initial [comparison window](../pages/expressions/queries.md#comparison-windows) (`{ "from": "now-4h", "comparison": { "value": -1, "unit": "days" } }`); without it, the comparison is off.

`default_timerange` seeds the URL-synced `from`/`to`/`compare` values when the URL has no complete range. A complete range in the URL takes precedence, and changes in the picker update the URL. Links between frames carry the range shown on the source page, including its default range and its comparison: a link from a page without a comparison carries `compare=off`. A URL with `from` and `to` but no `compare` uses the route's default comparison. If no range is declared in the route chain, the default is the last 15 minutes.

In the app, pages, notebook cells, and panels resolve `now` in relative time ranges against one shared instant. Pages with the same `default_timerange` or relative `from`/`to` URL bounds therefore use the same `start` and `end`. Applying a range in the time picker, pressing its refresh button, or reloading the page sets the instant to the current time.

## View

The `view` says where rows come from and what they mean. It has one required field, `tables`, plus optional `imports`:

```json no-validate
{
  "view": {
    "tables": {
      "traces": {/* one table definition, keyed by its alias */}
    },
    "imports": {
      "@opentelemetry/views/combined": { "tables": ["traces"] }
    }
  }
}
```

- `tables` — direct database tables, keyed by the CTE **alias** blocks reference (required; use `{}` when a frame only imports). See [Table](#table).
- `imports` — the tables taken from other frames' views, keyed by frame name. See [Import](#import).

The view has no `select`, `group_by`, `where`, or `with` of its own: a table or an import carries them, and blocks select and group data in `@expr/query`. A table's `with` entry can be a SQL string or one of these tagged forms:

- `{ "value": { "expression", "title?", "format?" } }` adds presentation metadata to SQL.
- `{ "literal": string | number }` supplies a constant; the dialect quotes strings.
- `{ "identifier": "<name>" }` references one column, scalar, or `_host_frame_id`.
- `{ "array": [ … ] }` combines `literal` and `identifier` elements, such as `{ "array": [{ "literal": "@noemata" }, { "identifier": "HostName" }] }`.
- `{ "counter" | "level" | "rate" | "sli": … }` declares a [measure](../frames/measures.md), whose SQL the engine derives. A plain `table` accepts delta counters and SLIs. An SLI's `good` and `total` reference counter measures on the same table; objectives and windows are not measure fields.

### Table

Each entry in `tables` is keyed by its **alias** — the handle blocks reference in their `from`. All fields are optional:

- The entry is tagged by **kind**: `table` for a table of rows, `timeseries` for a table whose rows are samples of series (the only kind that accepts a [measure](../frames/measures.md)), or `parameterized_table` for an abstract table (see below).
- `from` — what this alias reads, resolved **alias-first**. A name matching another alias in the view (from this frame or an import) derives from it and inherits its `where`, `timestamp`, and scalars, which the derived table can refine (`"api_requests": { "table": { "from": "events", "where": "…" } }`; see [Derived tables](../frames/views.md#derived-tables-split-one-stream-into-sub-views)). Any other name is a physical database table. If omitted, `from` defaults to the alias key. Prefer a semantic alias distinct from the physical name; shipped packs use semantic aliases, so a physical name such as `otel_traces` refers to the raw table. A query level (`{ "query": { "from": "system.part_log", "left_join": { … } } }`, tagged `query` or `unbound_query` like a nested `from` of [`@expr/query`](../pages/expressions/queries.md)) resolves its root `from` the same way and joins or nests physical tables; see [Combine tables](../frames/views.md#combine-tables-a-query-level-in-from). A table with a query level in `from` cannot host stored columns, projections, or rollups.
- `where` — a predicate for this table, combined (AND) with every ancestor's on a derived table.
- `with` — scalars scoped to this table. On a derived table these are added to the inherited ones; a name an ancestor already defines is a resolution error (`redefined_scalar`). A `where` can read the table's scalars and parameters; see [Parameterize a table](../frames/views.md#parameterize-a-table).
- `params` — on a table whose `from` (or `extend`) names a `parameterized_table`, the value of each of its parameters, keyed by parameter name: `{ "params": { "frames": { "array": [{ "literal": "" }] } } }`. A value is a `literal`, an `identifier`, or an `array` of those. Every parameter must be bound; each bound value is a scalar of this table. Binding a parameter the table does not declare, or `params` on a table whose `from` is not a sibling, is a resolution error.
- `timestamp` — the column used for time bucketing. Inherited from the parent by a derived table.
- On a `timeseries` entry only: `identity` (what makes two rows samples of the same series) and `timestamp` are **required**, plus an optional `accumulation_start` (when a series began accumulating, which also marks resets). Inherited by derived tables.
- `disable_auto_scope` — set `true` to opt this table out of the route [scope](#scope) (the param comparisons and every `scope.where`) when it doesn't carry the columns they read. A derived table inherits its base's opt-out.

A `parameterized_table` entry holds `parameters`, a list of names its body reads without defining, and one `table` or `timeseries` body: `{ "parameterized_table": { "parameters": ["frames"], "table": { "from": "logs", "where": "arrayExists(f -> …, frames)" } } }`. The table is abstract: a block cannot read it, a resource cannot target it, and an import takes it only through a `tables` entry that binds it. A derived table binds every parameter in `params` and is then an ordinary table. Parameters have no defaults; a concrete table is a binding someone gave a name, such as `frame_detections` for every frame and `detections` for the page's frame in `@core/views/detections`.

Alias keys must start with a letter or underscore and may contain letters, digits, `_`, `-`, and `.` (so `system.parts` is a legal defaulted alias).

### Relative frame ids

A route or frame document id that starts with `./` or `../` resolves against the directory of the file it is written in. In `@frames/docker/index.frame.json`, `./views/containers` names the frame `docker/views/containers`, and in `@frames/docker/containers/{ContainerName}/index.page.json`, `../../views/containers` names the same frame. Any other route or id is used as written.

Relative ids are resolved in these positions:

- The keys of `imports`, in a frame and in its override. The imports keep their authored order.
- `@block/frame` and `@block/context { frame }`, as a string or as `{ route }`.
- The `route` of `@block/link`, a `@block/tabs` link, and a panel title `link`.
- The `route` in the `link` and `peek` arms of `row_trigger` on `@block/table` and `@block/workflows`, `cell_trigger` and `group_trigger` on `@block/waffle`, and `event_trigger` and `labels.trigger` on `@block/timeline`. Routes in arms chosen by an expression are not resolved.
- A detection's `observed_route`.

An id inside a template resolves against the template file. An id in a [notebook cell](../pages/notebooks.md#paths-in-a-cell) resolves against the notebook. Relative routes are not resolved when an expression computes them. A `frame_id` is never resolved.

Validation reports a relative id that leaves `@frames/`, and an import key that resolves to a frame the view already imports. The id is then used as written.

### Import

Each entry in `imports` is keyed by the imported frame's name. An import builds on an installed semantic layer — `{ "imports": { "@opentelemetry/views/combined": { "tables": ["traces"] } }, "tables": {} }` — inheriting the scalars and scoping of the tables it takes and AND-composing your `where` onto them. An import accepts:

- `tables` (required) — which of the imported frame's tables to take. A list names them: `{ "tables": ["detections", "alert_readings"] }`. A map keys each table by the name this frame uses and gives an entry: `from` names the imported table (the key when omitted), `params` binds the parameters of a `parameterized_table`, and `disable_auto_scope` opts the table out of the route scope: `{ "tables": { "detections": { "from": "all_frame_detections", "params": { "frames": { "array": [{ "literal": "@clickhouse" }] } } } } }`. An entry with a different `from` takes the table under a new name. Naming a table the frame doesn't export is an error, and a list may not name an abstract table. Derivations resolve before the import takes a table, so taking a derived alias without its parent still carries the parent's scoping and scalars, and the parent stays out of the view. Each name in a view comes from one import or one entry of `tables`: two imports that give one name, or a table whose name an import gives, are a `duplicate_table` error.
- `where` / `with` — a predicate / scalars folded into every table taken from this import. A `with` name the imported table already defines is a resolution error.

## Page

A `*.page.json` is what makes a route render. Its `page` is a tree of [blocks](../pages/templates.md), each node a single-key object like `{ "@block/stack": { … } }`, typically rooted at `@block/page`. Any block is accepted: an `@block/page` renders as-is, and any other block is wrapped in `@block/page` automatically. A frame with no page beside it renders nothing — it exists to be imported or borrowed.

The top-level fields of a `*.page.json`:

| Field        | Required | Purpose                                                                                                                                  |
| ------------ | -------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `title`      | yes      | Route title. Supports Handlebars, e.g. `"Logs: {{ServiceName}}"`.                                                                        |
| `page`       | yes      | The block tree to render.                                                                                                                |
| `icon`       | no       | Icon beside the title in frame search and the navigation tree, named like `@block/icon`'s `icon_type` (e.g. `siren`).                    |
| `routes`     | no       | The sections this page can show inside its `@block/outlet`, and which one its own URL shows. See [Sections](#sections).                  |
| `settings`   | no       | How this route renders, applied over the frame chain it borrows its view from. See [Settings](#settings).                                |
| `templates`  | no       | Private block and expression templates referenced within this page.                                                                      |
| `$schema`    | no       | Path to the generated page JSON Schema; auto-written into installed pages.                                                               |
| `provenance` | no       | The integration whose pack installed the page, as `{ "integration": { "id": "<id>" } }`. A page without the field was written by a user. |

```json
{
  "title": "Latency",
  "page": {
    "@block/stat": {
      "title": "p95 latency",
      "value": {
        "@expr/query": "SELECT DurationP95 FROM traces"
      },
      "format": "duration"
    }
  }
}
```

A block queries the view rather than the raw table, so the frame's scope, parameters, and the page's time range fold into every query automatically:

```json
{
  "@expr/query": {
    "from": "traces",
    "select": ["RequestCount", "ErrorRate"],
    "where": "IsServerSpan"
  }
}
```

### Sections

A page's `routes` splits it into **sections**, each with its own URL under the page's. `children` maps a section key to a title and a block; `default` names the one the page shows at its own URL. The page puts an [`@block/outlet`](../pages/blocks/composition-and-reuse.md#blockoutlet) where the section renders, and everything around that slot — a header, a tab strip, a filter bar — stays on screen across sections.

```json
{
  "title": "Checkout",
  "routes": {
    "default": "overview",
    "children": {
      "overview": { "title": "Overview", "block": { "@block/use": "#/block/overview" } },
      "traces": { "title": "Traces", "block": { "@block/use": "#/block/traces" } }
    }
  },
  "page": { "@block/tabs": { "children": ["overview", "traces"] } }
}
```

`@block/tabs`' [`children` arm](../pages/blocks/layout-and-containers.md#blocktabs-and-blockaccordion) reads the titles and URLs out of `routes.children` and renders the outlet beneath itself, so the sections are declared once. A page that wants its own content above the sections, or the outlet somewhere the strip is not, writes an [`@block/outlet`](../pages/blocks/composition-and-reuse.md#blockoutlet) where it wants the section and navigates to it however it likes.

A section key is a URL segment: letters, digits, `_` and `-`, and no `/`. `checkout/traces` renders the page with the `traces` section in its outlet; `checkout` renders it with `overview`, so the two URLs show the same screen. A file-defined route wins a path a section also names, so adding `checkout/traces/index.page.json` takes that URL over.

The navigation tree lists pages and routed files. Page links provide access to `routes.children` sections, which do not appear as rows. A section appears as a row when a route folder with the same name contains further routes. While a section is open, the tree marks its page. Child routes are sorted by title, ignoring case, with Markdown files last. A page's optional `icon` appears beside its title. Without an authored icon, routes show a default icon for their kind; inherited routes show a branch icon.

A section belongs to its page:

- **One view, one runtime.** A section renders against the view its page already compiled, so every section's queries run against one runtime and a filter set in the page's header reaches the section below it.
- **One file.** A section is authored inside its page's document, so editing any part of it reloads the whole route, and `@block/use` refs in a section resolve against the page's `templates`.
- **No nesting.** A section is a block, so it declares no `routes` of its own. An `@block/outlet` inside a section renders nothing.

Every surface that resolves a route resolves sections: `noemata run checkout/traces`, `noemata screenshot checkout/traces`, and the app's URL all render the same tree, and `noemata test` renders every section a page declares rather than only the default one.

## Scope

`scope.params` names the route params a frame introduces. `scope.where` sets a
filter for the frame's route and its descendants. A frame at
`services/{ServiceName}/index.frame.json` can render any service. Its
`{ServiceName}` path segment binds the param, which `scope.params` lists by
name. Noemata compares the param value to the view scalar or column with the
same name:

```json no-validate
{
  "scope": { "params": ["ServiceName"] }
}
```

To compare a param's value to a column with a different name, map the segment name to that column. The map can be the whole `scope.params` or an entry of the list:

```json no-validate
{ "scope": { "params": { "Database": "database" } } }
```

```json no-validate
{ "scope": { "params": ["HostName", { "Namespace": "k8s_namespace", "Service": "service_name" }] } }
```

- Every param is a required string.
- `scope.params` must name each `{Segment}` introduced by the frame's path exactly once. Validation reports an extra name as `param_not_in_path`, an unnamed segment as `segment_not_declared`, and a duplicate name as `param_duplicate_name`.
- Noemata adds a comparison to every table in the rendered view for each route param, including params from ancestor frames. The comparison uses the column declared in `scope.params`.
- For a table that reads a physical table, Noemata checks the database catalog for each route param column. If the catalog lists no matching column and the table declares no scalar with that name, the table returns no rows on the route. Subcolumns of listed columns, such as `details.region`, and ClickHouse virtual columns, such as `_partition_id`, count as columns. A table that reads a `from` query, inline view, or table function keeps the comparison; the query can fail if that source lacks the column.
- The URL or a parent frame supplies each param value.
- A `where` can reference a param with a `{Name:String}` placeholder. The page context also exposes the value under the param name.
- Every view declares `_host_frame_id` as a scalar containing a frame ID. SQL can use the scalar as an identifier, for example `FrameId = _host_frame_id`. The scalar contains the route's instance ID on ordinary routes and the instance ID of the route above `+` on [inherited routes](#inherited-routes). At the workspace root, the value is an empty string. A derived table can bind an inherited scalar to it with `{ "identifier": "_host_frame_id" }` in `with`.
- Every view declares `_deployment_name` as a string scalar containing `deployment.name`. Rollup targets are stored in the ClickHouse database with that name. Use `database = _deployment_name` in a query against `system.tables` to select the deployment's rollup tables. A rollup that reads `_deployment_name` stores the deployment name as a literal.
- Every view declares `_cluster_name` as a string scalar containing the cluster recorded in the deployment's `.settings.json`. `noemata publish` resolves that value from `db.clickhouse.cluster` (default `default`). A revision without a settings file uses the connection's `db.clickhouse.cluster`. Read every replica of a system table with `clusterAllReplicas(_cluster_name, system.query_log)`.
- Frame search, the sidebar's instance list, and parameter sampling in `noemata run` read a route with unbound parameters through a scope shared by all its instances. In that scope, `_host_frame_id` contains the route up to the first unbound parameter, for example `services` for `services/{ServiceName}`. A page opened at `services/{ServiceName}` itself uses its own route.
- Set `disable_auto_scope: true` when a table should keep its rows on the route or lacks a column used by a `scope.where` filter.

`scope.where` is added to each auto-scoped table on the route and its
descendants. The filter also applies to child frames with their own views. A
`{Name:String}` placeholder binds the route param `Name`. A
frame can declare `scope.where` without `scope.params`; the filter then applies
to its descendants.

For example, the following `scope.where` on `services/` limits every service page beneath it to the `shop` namespace:

```json no-validate
{ "scope": { "where": "ServiceNamespace = 'shop'" } }
```

Entity search and `validate` param sampling apply the `scope.where` of
frames whose route binds no param. The `services/` filter above also limits the
services listed for `services/{ServiceName}`.

You can restate a param comparison in `scope.where` to help the database skip
data. The filter must match every row selected by the param comparison.
Otherwise the filter removes valid rows from the page.

A table's `where` and `scope.where` apply differently: a table's `where` filters that table in every frame that uses it, and `scope.where` filters the views of this frame and its descendants, skipping tables with `disable_auto_scope`.

`scope.inherit: false` drops the scope of the frames above this one for this frame and its descendants: their param comparisons and their `scope.where`. Their param values stay bound, so this frame's `where` can still read `{ServiceName:String}`. Use it on a child frame whose view doesn't have the parent's columns, instead of setting `disable_auto_scope` on each table:

```json no-validate
{ "scope": { "inherit": false, "where": "Service = {ServiceName:String}" } }
```

An overlay (`*.frame.overrides.json`) can replace the base frame's `scope.where` and `scope.inherit`. The base frame's `scope.params` remain unchanged because they declare its `{Name}` path segments.

**A concrete route shadows its parameterized sibling.** Put `services/redis/index.frame.json` next to `services/{ServiceName}/index.frame.json` and every route to `services/redis` — URL, `@block/link`, `@block/frame`, the CLI — renders the concrete frame instead. Static segments are matched before the `{Param}` one, with backtracking, so deeper paths the override doesn't define (`services/redis/traces/{TraceId}`) still fall through to the parameterized subtree. This is how you give one entity a hand-built page while the rest keep the generic one. Inside an [integration pack](../workspace/ownership-and-git.md#pack-ownership), git tracks the concrete route and the install leaves it alone; installed pack files are gitignored and restored from source after the install records a base.

Two rules follow from the route still being parameterized underneath:

- The override declares **no `scope.params`** — the segment is a literal, so declaring one is a `param_not_in_path` error.
- The parameterized frame still binds `ServiceName = "redis"` and applies its scope to the concrete route. The scope includes the declared column and `scope.where`. A workflow in the concrete folder uses the same scope as its page. Set `disable_auto_scope: true` when the table has no declared column.

**`{Param}` segments and concrete values use folders.** Write a parameterized frame as `services/{ServiceName}/index.frame.json` and an override as `services/redis/index.frame.json`. Validation reports two layout conflicts:

- `route_dynamic_segment_file`: a file names a `{Param}` segment, as in `services/{ServiceName}.frame.json`.
- `route_flat_instance_file`: a flat file has the same name as a value folder beside a `{Param}` folder, as in `services/redis.page.json` beside `services/redis/` and `services/{ServiceName}/`.

Move each file into its folder and name it `index.*.json`.

A folder beside a `{Param}` folder supplies that param's value. The host lookup checks the folder's frame, the matching `{Param}` frame, then the parent folder's host. Without a frame at `services/redis`, a page or workflow in that folder and a [database resource](../accelerators/database-resources.md) on `services/redis#spans` use `services/{ServiceName}` with `ServiceName = "redis"`.

A flat file beside a `{Param}` folder belongs to its parent. `services/map.page.json` uses the `services` frame at route `services/map`. It does not bind `ServiceName`. `services/alerts.workflows.json` also uses `services`.

**Give every entity page a listing above it.** A parameterized frame at `services/{ServiceName}/` leaves `services/` a bare namespace: it appears in the navigation as a folder you cannot open, and there is no URL for "all services". Add `services/index.frame.json` — an unparameterized frame whose page is the inventory table, each row linking on to `services/{ServiceName}` — and the route becomes navigable, linkable, and the natural parent of the entity page. Its `settings` are inherited by every route beneath it, and the entity page keeps its own view (the deepest frame on the route is always the view source).

## Inherited routes

A directory named `+` defines routes under every route at or below it. For example, `@frames/+/detections/index.page.json` serves `@opentelemetry/services/checkout/+/detections`, `@opentelemetry/hosts/web-01/+/detections`, and `+/detections` at the workspace root. The route before `+` is the **host**.

An inherited route resolves as if its files were at that path. The host's frames come first in its chain, followed by the frames below `+`, so the usual rules apply: the host's scope filters the route, settings such as `default_timerange` are inherited from the host, a page borrows the nearest frame's view, and breadcrumbs show the host's frames.

- Each matching host route contributes a `+` directory as a layer. Frames and pages are resolved independently; the deepest matching layer with each file supplies it. A concrete host such as `services/redis` also includes the layer from `services/{ServiceName}`.
- Static segments take precedence over `{Param}` segments across all layers. The deepest layer with a matching file serves the route.
- A frame below `+` over a different view sets `scope.inherit: false` to drop the host's scope (see [Scope](#scope)). The host's param values stay available as placeholders, and the `_host_frame_id` scalar holds the host frame ID, for example `services/checkout`. At the workspace root, `_host_frame_id` is an empty string.
- A page override can use the frame and `{Param}` declarations from a shallower layer. It does not need a frame file of its own.
- A `{Param}` in an inherited layer cannot share a name with a param bound by any host route for that layer (`param_shadows_host`).
- Inherited-route directories cannot nest (`route_nested_inherited`). When expanded, a frame lists its inherited routes above its own child routes, including frames without direct or indirect reachable pages. Pages, groups, and routed files do not list inherited routes. The root's inherited routes appear at the top level.
- Parameterized inherited children are enumerated when their branch is expanded in the nav panel. Enumeration uses bound parent parameters and honors `scope.inherit: false`. An expanded parameterized branch with no instances shows “No instances found” unless the current instance is already visible. Frame suggestions omit inherited routes.
- A param value `+` is written `%2B` in a URL, so it never reads as the separator.
- The core pack installs inherited routes in the root layer, `@frames/+/`. You own files you add there and overlays you add for core files. See [Pack ownership](../workspace/ownership-and-git.md#pack-ownership).
- `validate` checks an inherited file under each host route that serves it. A file whose inherited frame sets `scope.inherit: false` is checked once at its declared route. Host params come from the host route; inherited-route params are sampled under that host.

A listing of the records observed under the host:

```json no-validate
{
  "scope": {
    "inherit": false,
    "where": "ObservedFrame = _host_frame_id OR startsWith(ObservedFrame, concat(_host_frame_id, '/'))"
  }
}
```

## Standalone views and pages

The same building blocks exist as standalone files:

- `*.view.json` — a view with no page, referenced by other frames via `imports`.
- `*.page.json` — a page on its own; it renders on the view of the frame hosting its route (see [concrete routes](#scope)).
- `*.workflows.json` — a bundle of named workflows (`{ "workflows": { "<name>": … } }`), addressable as `<path>#<name>`. Each workflow defines `execute` or `use` (a [template reference](../workflows/authoring.md#reuse-a-workflow-template) with parameters). Inline `execute` uses `{ steps: … }` or `{ detect: … }`. Workflows are validated and shipped in packs; they are not routes. A workflow uses the frame hosting its file. `foo.workflows.json` uses a frame at `foo`, then its folder's host. `foo/index.workflows.json` uses a frame at `foo`, then the matching `{Param}` frame, then its parent's host (see [concrete routes](#scope)). The frame view supplies aliases, scalars, and the timestamp used to scope queries to the run window. The view is resolved at dispatch and resume; the executable definition is pinned when the run starts. Without a host frame, the workflow runs on an empty view, with raw SQL and no time scoping for view tables. A workflow's source frame must have values for all route params. Put the workflow in a value folder such as `services/redis/`, or beside an unparameterized frame and group evaluation by the entity column. The scheduler runs definitions at their configured cadence and catches up according to `catch_up` after downtime.

Each workflow requires `title`, `enabled`, `schedule`, and exactly one of `execute`
or `use`. Optional fields include `description`, `guide`, `timeout`, `version`, and
`then`. `then` calls connectors or runs expressions over the result; see
[Follow-up branches](../workflows/authoring.md#follow-up-branches).

A `guide` is Markdown, `{ "text", "extend" }`, or
`{ "use": { "ref", "params" } }`. In `{ text, extend }`, `extend` supplies
context bindings for the Markdown's `frame:` links and cells, as in
[`@block/md`'s `extend`](../pages/blocks/content-and-media.md#blocktext-and-blockmd).
Each `{Name}` placeholder in a `frame:` link of a `{ text, extend }` guide must
be an `extend` key, `workflow_ref`, or `instance_key`. Validation reports any
other placeholder.
The `GuideBlock` column of `@expr/from_workflows` provides the block for
`@block/from_block_json` to render.
Relative refs in Markdown `block` cells and `{ use }` resolve against the workflow
file. Workflow files declare no templates, so use a file-qualified reference such
as `./index.frame.json#/block/guide`. Markdown cells can render a neighboring file
with `{ "@block/md": { "file": "./guide.md" } }`. For `{ use }` guides, the returned
`@block/use_lazy` block loads the template. Guide cells must use `@block/use_lazy`
or `@expr/use_lazy` to load referenced templates.

### Workflow state

`@expr/workflow_state` reads the workflow's stored value for `key` as of run start,
or `defaults` when absent. `@expr/set_workflow_state` writes a value for subsequent
runs and passes that value onward. The setter is a top-level workflow step:
`{ "@expr/set_workflow_state": "key" }` writes the incoming value;
`{ "@expr/set_workflow_state": { "key": "key", "from": EXPRESSION } }` selects an
explicit value. Keys under `noemata.*` are reserved for the runtime and rejected
by validation.

```json no-validate
{
  "execute": {
    "steps": [
      {
        "@expr/query": {
          "from": "services",
          "select": { "as": { "ServiceName": "ServiceName", "value": "ErrorRate" } }
        }
      },
      {
        "@expr/query": {
          "as": "c",
          "full_join": {
            "from": {
              "@expr/workflow_state": {
                "key": "state",
                "defaults": { "@expr/empty_table": { "ServiceName": "string", "firing": "number" } }
              }
            },
            "as": "p",
            "on": "c.ServiceName = p.ServiceName"
          },
          "select": {
            "as": {
              "ServiceName": "coalesce(c.ServiceName, p.ServiceName)",
              "firing": "if(coalesce(c.value, 0) > 0.05, 1, 0)",
              "was_firing": "coalesce(p.firing, 0)"
            }
          }
        }
      },
      { "@expr/set_workflow_state": "state" },
      { "@expr/filter": { "where": "firing != was_firing" } }
    ]
  }
}
```

The semantics that make read-modify-write across runs loop-free:

- **Reads are frozen for the whole run.** Every read sees the map as it stood at run start; this run's writes never feed back into it. A run is a pure function from the stored map to the stored map.
- **Writes accumulate and merge at completion.** Last write per key wins; keys never written carry forward unchanged. Reading and writing the same key — as `state` above — is the intended idiom: the read is the previous occurrence's value, the write is this one's.
- A table-valued default is spelled `@expr/empty_table` (column name → type), so a join against a first run's empty state still sees typed columns.

State is exactly-once durable: the seed pins with the run like the definition, each write is a run checkpoint, and a resumed run replays recorded writes instead of recomputing. A completed run publishes its exported map as the workflow's carried state (`state.json` under the defining file’s folder at `.shared/workflows/<filename>/<workflow-name>/`), which the next run seeds from; it expires with [`schedule_state_retention_days`](project-config.md#workflows) once a workflow stops running. The state belongs to the definition's `version` (an integer, default `1`). A run seeds only from state published under its own version. Bumping the version starts the next occurrence from empty state and retires firing alerts when the old state contains the required retirement context. Bump the version when an edit changes what the state means, such as a new `group_by` or a renamed key. A run still in flight under the old version is abandoned on resume instead of completing into the old chain. See [Versioning a workflow's state](../workflows/operations.md#versioning-a-workflows-state). Writes are workflow-only and must be top-level steps; a read anywhere else in the pipeline (a join's `from`, an effect's `message`) is ordinary expression vocabulary. `@expr/set_context` is pure scoping in workflows exactly as in frames: nothing it publishes is persisted, and entry names may not start with `_`, which the runtime reserves for its own scope entries.

### Emitting events

`@expr/emit` in step position turns each surviving input row into an OTel record on the deployment's export pipeline — collector, the `otel_logs`/`otel_metrics_*` tables, and every consumer downstream. The kind key says what each row becomes: `log` (the default record type below), or one of the [metric kinds](#metric-kinds). Like `@expr/log` it is a tap (the flow passes through) and an effect (workflow-only, with best-effort delivery and possible duplicates across a crash-resume). The row-set properties (`where`, `order_by`, `limit`) are SQL over the input table — that is where a query is being written. A value position (an attribute, `time`, `body`, `service_name`) states its meaning: `{ "literal": "fired" }` is the word on every record, `{ "sql": "ServiceName" }` reads or computes per row, and bare numbers and booleans are literals (they have nothing to disambiguate) — a bare string is invalid there, so the quoting trap (`"'fired'"`) cannot be written. One emit is one query over the input: literals never touch it, `order_by`/`limit`, plain column reads, and supported `where` comparisons run in memory. Unsupported predicates or computed SQL values send the table to the database, once per emit per occurrence. See [query steps](../pages/expressions/queries.md) for the supported predicates.

```json no-validate
{
  "execute": {
    "steps": [
      {
        "@expr/query": {
          "from": "services",
          "select": { "as": { "ServiceName": "ServiceName", "value": "ErrorRate" } }
        }
      },
      {
        "@expr/emit": {
          "log": {
            "event_name": "acme.error_rate.breach",
            "where": "value > 0.05",
            "severity": "warn",
            "resource_attributes": { "service.name": { "sql": "ServiceName" } },
            "attributes": {
              "kind": { "literal": "fired" },
              "value_pct": { "sql": "value * 100" }
            }
          }
        }
      }
    ]
  }
}
```

The row set and values:

- `where` filters the input rows; `order_by` and `limit` cap them after it.
- `time` is the per-row record time and defaults to the run's occurrence window end. A literal is a fixed instant (an ISO `{ "literal": … }` string or bare epoch milliseconds); a SQL value reads type-aware — a temporal column as epoch milliseconds, a bare `DateTime` (`uint32` on the wire) as epoch seconds, a string as a parsed date. A time that cannot be read fails the emit.
- `severity` defaults to `info`. A bare string must be one of `debug`/`info`/`warn`/`error` (schema-checked); a per-row severity is spelled `{ "sql": "if(value > 0.1, 'error', 'warn')" }` and must evaluate to one of the four.
- `body` is a literal, `{ "sql": … }` per row (a map or list keeps its structure), or `{ "handlebars": "{{service}} exceeded {{value}}" }` — rendered per row, its variables reading the input columns by name, in memory. Values are inserted without HTML escaping.
- `id` gives each record its dedup identity, stamped as `noemata.event.id` — what a consumer deduplicates on, since replay can duplicate delivered records. It is `{ "sql": … }` only (one literal id would collapse every record into one identity) and defaults to a hash of the emitted values and time plus an ordinal among identical rows, so a crash-replay re-sends identical ids and genuine duplicates stay distinct.
- `event_name` defaults to `noemata.extract`, so a free-standing emit's records land on the shipped `extractions` view.
- Records carry the emitting server's resource; an authored `resource_attributes` map (or the `service_name` sugar for its `service.name` entry) replaces that identity per row, and rows with distinct evaluated maps group into distinct resources.

`multi` shares one evaluation across several records per row: the shared `where`/`order_by`/`limit`/`time`/`attributes`/`resource_attributes` apply first, and each child in `events` narrows the row set with its own `where` (ANDed) or overlays `time` and the maps per key — one query, one upload of the input table, however many children:

```json no-validate
{
  "@expr/emit": {
    "multi": {
      "resource_attributes": { "service.name": { "sql": "ServiceName" } },
      "events": [
        { "log": { "event_name": "acme.breach", "where": "value > 0.05" } },
        { "log": { "event_name": "acme.evaluated", "attributes": { "value": { "sql": "value" } } } }
      ]
    }
  }
}
```

The runtime adds the record identity: `noemata.event.id`, `noemata.workflow.run_id`, and `noemata.workflow.occurrence` as record attributes, with the workflow identity (`noemata.workflow.ref`, `noemata.workflow.step`, and `noemata.workflow.hash`) on the instrumentation scope — see the [record conventions](record-conventions.md). Authored attributes may not use `event.name` or `noemata.*` (validation rejects them), and authored resource attributes may not use `telemetry.sdk.*`. Records that follow the conventions land on the shipped `alerts`, `changes`, and `extractions` views.

#### Metric kinds

Three sibling kinds emit OTLP metric data points on the same pipeline: `metric_sum` (a monotonic delta sum), `metric_gauge` (an instantaneous reading), and `metric_histogram` (a pre-aggregated `count` and `sum` with no bucket boundaries — one +Inf bucket, no distribution claim). Each carries the metric identity — a required `name` plus optional `description` and `unit`; points sharing all three merge under one metric entry per batch — and its readings as bare SQL text over the input table: a metric reading is inherently per row, so there is no literal/SQL ambiguity to state (`"value": "errors"` reads the column, `"value": "1"` is the constant). The row context (`where`, `time`, `attributes`, `resource_attributes`, `service_name`) works as on `log`, and a metric kind can stand alone or sit beside `log` children in a `multi`.

```json no-validate
{
  "@expr/emit": {
    "metric_sum": {
      "name": "acme.request.errors",
      "unit": "1",
      "value": "errors",
      "attributes": { "deployment": { "literal": "prod" } }
    }
  }
}
```

- A point's `time` defaults to the occurrence window's end, and on the delta kinds (`metric_sum`, `metric_histogram`) `start_time` defaults to the window's start — the evaluation bucket. Authoring a per-row `time` on a delta kind requires `start_time` too, so backfilled points carry their own bucket bounds and no two delta intervals overlap.
- On a detection-hosted emit, a metric child gets the detection's `group_by` columns stamped as data-point attributes by column name — the identity of a recorded metric series — and only those (the log fold's every-output-column default would fork the series per reading). Authored maps overlay per key, and a numeric attribute always encodes as a double.
- Metric data points carry none of the runtime record attributes — `noemata.event.id`, `noemata.workflow.run_id`, and `noemata.workflow.occurrence` would each fork the series identity (per point, per run, per occurrence). The workflow and detection identity travels on the instrumentation scope, and metrics need no dedup id: a replayed batch lands as identical rows, which the max-per-(identity, time)-then-sum read absorbs.

### Detections

`execute: { detect: … }` is the declarative sibling of `steps`: one variant object describing what to evaluate each occurrence, which the executor evaluates as one step: query, then emission and successful state publication. Failed or crashed occurrences are not replayed; subsequent occurrences use the last committed detector state. A detection requires a schedule (the occurrence window is what it evaluates) and a configured OTLP collector (its records are its entire output — a run without one fails before evaluating anything). Every workflow record carries `noemata.workflow.hash` on its scope: a content hash of the authored `execute` definition, referenced block/expression helper definitions, literal template parameters, and evaluation schedule. Unused templates, the configured workflow reference, state version, and runtime context values resolved while executing do not enter the hash. Changing the hash does not reset carried state; `version` controls that reset.

Every variant accepts `observed_route`, the route of the frame each detection record or gauge point describes. `{Column}` placeholders read columns from the evaluation output, as in `"observed_route": "@opentelemetry/services/{ServiceName}"`. When the field is omitted, the runtime considers descendant routes whose parameters all appear in `group_by` and selects the route with the most parameters. If tied routes include a parent route and one of its subroutes, inference selects the parent. See [The described frame](record-conventions.md#the-described-frame).

### Run deadlines

A scheduled run has an execution deadline equal to its current cadence interval. A run that consumes that interval reaches its next occurrence, and a stateful workflow starts accumulating lag. Set `timeout` to a shorter duration when that runtime already indicates a pathological state:

```json
{
  "title": "Check service health",
  "enabled": true,
  "schedule": { "every": "15m" },
  "timeout": "2m",
  "execute": { "threshold": { "from": "traces", "value": "count()" } }
}
```

The effective deadline is the shorter of `timeout` and the occurrence's cadence interval. An unscheduled run uses `timeout` directly and otherwise defaults to 60 seconds. Exceeding the deadline during evaluation fails the current step with its pending node labels and cancels its in-flight work. Finalization overruns also fail the run; already-committed effects and carried state remain intact. Storage operations settle before an overrun can be recorded, so the deadline controls success rather than guaranteeing an exact return time. See [Run history](../workflows/operations.md#run-history) for failure-persistence limits. Database request and statement timeouts are separate, nested limits; a stricter database timeout can fail an individual query before the workflow deadline.

Seven variants exist: `extract` copies matching source rows out as records; `threshold` alerts while an aggregate crosses a comparator; `appears`/`disappears` track identity sightings; `value_change` records exact observed value transitions per identity; `changes` detects statistical shifts in bucketed series; and `burn_rate` alerts on SLO error-budget consumption. Each variant is also a top-level `execute` key: `execute: { extract: … }` is sugar for `execute: { detect: { extract: … } }`, and both spellings run — and hash — identically.

#### `extract`

```json no-validate
{
  "execute": {
    "extract": {
      "from": "logs",
      "where": "K8sClusterName != '' AND SeverityLevel >= 13",
      "select": ["EventName", "Body", "SeverityLevel", "ServiceName"],
      "limit": 100,
      "alert": {
        "levels": { "critical": "SeverityLevel >= 17", "warning": "SeverityLevel >= 13" }
      },
      "resource_attributes": { "service.name": { "sql": "ServiceName" } },
      "emit": { "log": {} }
    }
  }
}
```

- `from` is a view table name, a structured sub-query, or a query expression. Query expressions include reusable `@expr/use` references that produce a table. `where`, `select`, and `group_by` shape the copied rows (with `group_by`, one summarized row per group). `order_by` defaults to source time (`_ts`) descending when `limit` caps per-row copies (a summarizing `group_by` select gets no order default — `_ts` does not survive the aggregation). A view-table source names its time column, so an authored `select` that leaves it out gets `_ts` added — the example above still records each row at its source time (a summarizing `group_by` select is left alone).
- `alert.levels` is a stateless per-row classification: SQL predicates evaluated over the output row, highest level first (`critical` > `warning` > `info`), the winning level appended as the `level` column. The predicates enter the evaluation query as it stands — the one statement the detection already runs — and the level itself is computed in memory from their results. No lifecycle and no transition events: the copy is stamped, nothing resolves.
- `emit` is optional. Omitted or `true` emits source-row events named `noemata.detection.extract`; `false` disables delivery. Custom emits replace defaults. Selected attributes, source time, `Body`, and source severity classification are preserved. In extraction SQL, selected source columns take precedence over generated `severity` and `detection_kind` aliases. Source `EventName` becomes `noemata.extract.source.event_name`; OTel severity carries the classification. Matched rows also receive `noemata.alert.level` and `noemata.alert.condition`; extraction has no lifecycle transition, persistent state, recovery event, or default alert gauge.
- `attributes` and `resource_attributes` add record attributes using the emit value syntax. Their SQL values, alert bodies, and recommendation bodies can read group and output columns. `threshold`, `appears`, `disappears`, and `value_change` detections can also read aggregate scalars from the `from` view table by name. For example, `"k8s.node.name": { "sql": "any(K8sNodeName)" }` aggregates a source column, while `"estimated_impact": { "sql": "HookDurationP95 / 1000" }` reads an aggregate scalar. The evaluation projects both kinds of aggregate at the group grain. A bare read of an ungrouped source column is a configuration error. `changes` and `burn_rate` values must read group or output columns. Detection state stores `resource_attributes` for each instance. Resolve and retirement records for absent instances retain the last resource values. `attributes`, alert bodies, and recommendation bodies use current occurrence values and are omitted when the instance is absent. Each emit inherits `attributes` and `resource_attributes`; emit-level maps override matching keys, and `extract.*` stamps take precedence. Subjects without semantic-conventions resource keys, such as Noemata-native `agent`, `database`, `mcp_server`, and `pipeline`, use `subject.type` and `subject.*` attributes.

- `id` is a per-row SQL dedup identity; omitted, each record's id is a hash of its emitted values and time, so re-runs re-emit the same ids and the sink deduplicates.

#### `threshold`

```json no-validate
{
  "execute": {
    "threshold": {
      "from": "traces",
      "group_by": "ServiceName",
      "value": "EntryErrorRate",
      "require": "EntryRequestCount >= 20",
      "alert": {
        "for": { "up": 2, "down": "10m" },
        "levels": {
          "warning": { "enter": { "above": 0.05 }, "leave": { "below": 0.03 } },
          "critical": { "above": 0.2 }
        }
      },
      "resource_attributes": { "service.name": { "sql": "ServiceName" } }
    }
  }
}
```

- `value` is a SQL reading evaluated under `group_by` for each occurrence. Emit and recommendation SQL can read `value`, grouping dimensions, `detection_kind`, and generated `severity`. Alerting SQL can also read `level`, `alert_transition`, `has_data`, `fired_at` (the firing episode's start time), and internal lifecycle columns. Use `detection_kind` for detector identity and `alert_transition` for lifecycle changes. Group dimensions cannot use `detection_kind`, `alert_transition`, `severity`, or `has_data`.
- `alert.levels` are comparators as data, not SQL: `{ "above": n }`, `{ "below": n }`, `{ "between": [a, b] }` (alert while inside the band), `{ "outside": [a, b] }`. A bare comparator is the `enter` condition with `leave` defaulting to its negation; spelling both is hysteresis. A `NULL` reading satisfies no comparator: no level enters on it, the default leave treats it as the condition clearing, and an authored `leave` holds through it (its own comparator is not satisfied either). `require` is a guard ANDed into every level's `enter`, never `leave` — a volume guard a comparator cannot hold.
- The `alert` block is the stateful lifecycle: `for` gates persistence (`up` gates a quiet instance entering, `down` a firing one leaving; a count of occurrences or a duration judged against occurrence timestamps), level changes of an already-firing instance are immediate, and `critical` > `warning` > `info`. `no_data` says what a previously-seen instance absent from an evaluation means: `resolve` (default) treats absence as clear, `hold` freezes the level and every counter. `limit` caps tracked instances (admitted worst-first; rows it rejects still reach emits), and `body` overrides the generated record body.
- `alert.emit` defaults to transition events named `noemata.detection.threshold` and the `noemata.alert.level` gauge. The gauge emits held level ranks 1–3 while firing and one final zero on resolution. Quiet instances produce no further points. Grouping and detection identity remain stable across level changes. `alert.emit: false` or `[]` disables these outputs.
- An authored `alert.emit` replaces its defaults. Log children receive transitions, including missing-data resolution; metric children receive settled alert state. Authored names, body, severity, IDs, time, attributes, and resource attributes override their defaults. A shared `multi` context under `alert.emit` remains disallowed; place context on individual children.
- Detector `emit` defaults to events plus threshold-value measurements without alerting, and measurements alone with alerting. `false` disables detector output; custom emission replaces its defaults. Custom detector logs receive transition rows when alerting is configured. Overriding `event_name` with a custom name excludes events from the default detection views; query `logs` with an explicit `EventName` filter. Custom detector metrics receive present evaluation rows, including healthy and admission-rejected groups.
- `order_by` and `limit` bound the evaluation itself (deterministic top-k, a cost guard). A row trimmed here never reaches the machine: its instance reads as absent and follows `no_data`. Use `alert.limit` to cap tracked instances while preserving all groups for admission and recovery evaluation.
- A threshold with an `alert` block is stateful: occurrences run in order, each seeding the machine from the previous occurrence's carried state (readable at the `noemata.alert` state key). Bump the definition's `version` when an edit changes what that state means (a new `group_by`, a different level set).

One-shot detectors (`appears`, `changes`, and `value_change`) preserve unmatched findings without alert attributes, using detected severity for `changes` and info for `appears` and `value_change`. Matching findings receive the alert classification once. Detector `emit` controls unmatched finding delivery; `alert.emit` controls classified delivery.

All seven detectors accept `recommend: { title, body, name?, where?, attributes? }`, with or without alerting. A matching recommendation adds `noemata.recommendation.name`, `noemata.recommendation.title`, and `noemata.recommendation.body` to the event. The name defaults to the workflow reference and groups instances of the same advice. A false or NULL `where` predicate leaves the event without recommendation attributes.

`title` must be `{ "literal": … }`. Pages show the short imperative title, such as `Add a retention TTL`, as the recommendation heading. `body` holds details for one instance and accepts a literal, `{ "sql": … }`, or `{ "handlebars": … }`. Threshold SQL can use source aggregates and output columns. Source dependencies are projected before grouping, and recommendation enrichment runs after alert evaluation. Handlebars can read output columns such as `{{value}}`, `{{level}}`, and `{{alert_transition}}`. Recovery values are not filled from previous evaluations. `attributes` accepts emit literal and SQL values. Matching recommendation attributes override detector attributes, and emit attributes override recommendation attributes. Use custom attributes for estimates and units.

Identity detectors accept `change: { name, of, from, to }`. The optional `name` is a string; `of`, `from`, and `to` accept literal or SQL values. These fields decorate emitted records without changing identity or transition state.

#### `appears` and `disappears`

```json no-validate
{
  "execute": {
    "disappears": {
      "from": "hostmetrics",
      "where": "MetricName = 'system.cpu.time' AND HostName != ''",
      "group_by": "HostName",
      "forget": "7d",
      "alert": { "levels": { "warning": "misses >= 3" } },
      "resource_attributes": { "host.name": { "sql": "HostName" } }
    }
  }
}
```

The identity pair shares one mechanism: a carried seen set of every identity sighted, per `group_by` combination (required, with at least one dimension: the identity is the mechanism), with sighting times read from the source's `_ts`. Both are always stateful; the first run seeds the set with a single lookback over the horizon and registers every existing identity silently, so enabling an identity detection workflow on a live system records nothing. Neither takes `order_by`/`limit`: a truncated sighting set would read as absence.

- `appears` records a `noemata.detection.appears` event when a new identity completes its appearance, timestamped at its first sighting. `remember` (occurrences or a duration judged against occurrence timestamps; default `7d`) controls how long an absent identity stays known before its return counts as new again. It also sets the seed horizon. The optional alert is one-shot: `for` sets the consecutive-sightings debounce, and `no_data: hold` lets the count survive a missed occurrence. `levels` are SQL predicates over the group columns, `first_seen`, and `last_seen`; the time columns are millisecond `DateTime64` values regardless of the source `_ts` type. A matching appearance produces one `fired` record on `alerts`.
- `disappears` alerts when a known identity stops being sighted. Its rows expose `misses` (consecutive absent occurrences) and `last_seen_at` (a millisecond `DateTime64`) to level predicates. The alert's `for` sets the grace period, and reappearance resolves the alert. At the conclusion of absence, the detection records a `noemata.detection.disappears` event timestamped at that occurrence; `noemata.disappears.last_seen` contains the last sighting. `forget` (default `7d`) drops an absent identity from the seen set. With the default `no_data: resolve`, dropping the identity resolves a firing alert; `no_data: hold` keeps the alert firing until the identity returns. `forget` must outlast the alert's `for.up` on the occurrence grid. The schedule check rejects shorter horizons before evaluation.
- Level predicates lower to the same machine columns as threshold comparators, with the same NULL-safe default `leave`; the entered predicate lands whole under `alert.condition` on enter-kind records.
- Top-level `emit` is optional and defaults to finding events without alerting. With alerting, `alert.emit` owns transition events. Custom detector logs also receive transition rows.

Identity initialization batches `appears`, `disappears`, and `value_change` by
default. Batch duration follows the source frame's inherited
`settings.default_timerange`, resolved against the occurrence end; an absent or
non-positive duration uses the fifteen-minute built-in default.
Set `initialization: { "max_source_range": "6h" }` for a shorter or longer
duration; the duration can be an expression. Set
`initialization: { "batch": false }` for whole-horizon evaluation of derived
sources. Current inventories, cross-boundary joins, ranking, and whole-window
aggregation can require this opt-out. The runtime does not inspect SQL to choose.
The detector checkpoints the contiguous processed range, accumulated identities,
and chosen width, then yields between queries. Committed initialization progress retains the width and
the original `remember` or `forget` horizon even if frame defaults change.
Initialization emits no records and does not count slices as presence or absence
occurrences. The completed seed preserves each identity's earliest and latest
sightings. This setting bounds the query time range, not its row count or memory.

#### `value_change`

```json no-validate
{
  "execute": {
    "value_change": {
      "from": "host_configuration",
      "group_by": "Host",
      "value": "tuple(Cores, Memory)",
      "require": "Cores > 0 AND Memory > 0",
      "remember": "7d",
      "change": { "of": { "literal": "size" } }
    }
  }
}
```

The source must expose `_ts`. `group_by` identifies the entity; `value` is its
watched scalar or tuple. The latest non-null, qualifying observation in each
occurrence is compared with the retained value. `require` filters incomplete
observations before selecting the latest value. Missing observations preserve
state until `remember` expires (default `7d`). Null tuple members require an
explicit completeness predicate.

Initialization silently retains the latest observations over the `remember`
horizon. A newly observed or expired identity seeds silently. Subsequent exact
transitions, including A → B → A, emit `noemata.detection.value_change` with detector kind `value_change`,
and typed `noemata.value_change.from`/`noemata.value_change.to`. Multiple changes within
one occurrence collapse to its latest observation. The source timestamp is the
record time. Equal source timestamps use the value's string representation as a
deterministic query tie-break; a conflicting value at an already retained timestamp
fails the run. Older observations do not replace newer state.

Optional `alert.levels` classify transitions into one-shot alerts. Predicates can
read group columns and the quoted identifiers
`"noemata.internal.value_change.value_before"`,
`"noemata.internal.value_change.value_after"`, and
`"noemata.internal.value_change.last_seen"`. `change.name`
and `change.of` customize record labels. Initialization uses the shared batching
defaults and opt-out described above; each batch retains the latest value per
identity without emitting historical transitions.

#### `changes`

Use `value_change` for exact configuration transitions; use `changes` for statistically
confirmed shifts in noisy numeric series.

```json no-validate
{
  "execute": {
    "changes": {
      "from": "traces",
      "where": "IsEntrySpan AND ServiceName != ''",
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
      "resource_attributes": { "service.name": { "sql": "ServiceName" } }
    }
  }
}
```

Records when a series changes regime. Each occurrence aggregates `value` per `interval` bucket (default: the schedule's `every`) over the lookback `window` (required; at most 10,000 buckets), one series per `group_by` combination, and runs the [`@expr/changes`](../pages/expressions/transforms.md#exprchanges) detector over each series with the same knobs a chart's `changes` annotations take (`kinds`, `min_magnitude`, `min_segment_size`, `seasonality`). Buckets are calendar-aligned in UTC, so a chart over the same view and interval shows the same detections. `interval` must divide a day evenly or be a whole number of days, as for a schedule's `every`. `fill` says what a bucket with no source rows reads as: `null` (default) leaves it out of the series, `0` counts it as a zero reading — use `0` for counts and sums.

- A change is confirmed once `min_segment_size` complete buckets follow its boundary, so a step confirms `min_segment_size × interval` after it happens (plus the schedule's `delay` and [phase](../workflows/schedules-and-windows.md#phase)). Each confirmed change records one `noemata.detection.changes` event timestamped at its boundary, with `noemata.changes.of` the authored `value`, `noemata.changes.from`/`noemata.changes.to` the levels before and after, `noemata.changes.magnitude` in the series' own standard deviations, `noemata.changes.direction`, and `noemata.changes.type` (`step`, `spike`, `dip`, `trend`, `distribution`, `non_stationary`).
- The detection's output rows are the confirmed changes of the occurrence: the group columns plus the finding columns `change_boundary` (ISO), `change_type`, `change_direction`, `change_magnitude`, `change_severity`, `change_value_before`, and `change_value_after`, named after the `change.*` attributes they record as. A dimension may not use one of those names.
- A cursor per series retains its last recorded boundary: a change already recorded never records again, and a boundary the segmentation moves by a bucket or two once more points follow it (within `min_segment_size` buckets of the cursor) is the same change. Bump the definition's `version` to reset the cursors.
- The `alert` block is optional and one-shot, as for `appears`: `levels` are SQL predicates over the output row (`"change_direction = 'up' AND change_magnitude >= 3"`), and each confirmed change that matches a level fires a single `fired` record on `alerts` with `noemata.changes.magnitude`, `noemata.changes.direction`, and `noemata.changes.type`. The instance is the series plus `change_boundary`, so two changes in one series are two alerts. There is no `for` and no `no_data`; `limit`, `order_by`, and `body` are the machine's own.
- Top-level `emit` is optional when `alert` is absent (a recording variant). With `alert`, alert-lifecycle emit lives under `alert.emit` — same shorthand as threshold. A top-level `emit` alongside `alert` composes with `alert.emit`.

The bucket query reads a rollup when one answers it ([How queries read resources](../accelerators/database-resources.md#how-queries-read-resources)) and the source table otherwise. A `value` that names a measure can read a rollup, and so can a `value` that writes an aggregate whose states the rollup stores, such as `count()` beside a listed measure defined as `count()`. A rollup supplies the series when it holds the requested whole buckets. The detector keeps the requested bucket
width and aggregates before gap filling and change detection. Store aggregate
states for averages and quantiles; averaging stored averages or merging stored
percentiles does not preserve the source query.

Missing retained history does not hold evaluation. With `fill: 0`, absent
buckets become zero readings even when retention caused the absence. Choose a
lookback supported by the source table's retention, or by the retention of a rollup that answers the bucket query. Complete time buckets
can still receive late data; use the schedule's `delay` for expected ingestion
lag. Recorded findings are deduplicated by their cursors and are not retracted
when older data changes.

A rollup that answers the bucket query keeps history that the source table no
longer retains.

#### `burn_rate`

Declare an [SLI measure](../frames/measures.md#sli--service-level-indicator) on a view table, then reference it from the detector:

```json no-validate
{
  "execute": {
    "burn_rate": {
      "from": "traces",
      "sli": "EntryAvailability",
      "where": "ServiceName != ''",
      "group_by": "ServiceName",
      "objective": 99.9,
      "window": "30d",
      "alert": true,
      "resource_attributes": { "service.name": { "sql": "ServiceName" } }
    }
  }
}
```

- `from` names a view table and `sli` names an SLI measure on that table. The table may use a structured source query. Put source transformations in the view; detector-level query expressions and arbitrary ratio expressions are not accepted as SLI declarations.
- The measure owns the good and total counters. `objective` is the target percentage, strictly between 0 and 100; `window` is the SLO budget window, at least one day. One SLO instance is evaluated per `group_by` combination, or one ungrouped instance when grouping is absent.
- Each occurrence aggregates both counters over every distinct trailing window in one statement. A window that a rollup answers reads its whole buckets, with raw edge rows when needed ([How queries read resources](../accelerators/database-resources.md#how-queries-read-resources)); any other window reads the source table. Incomplete retained history does not hold evaluation, and a new service does not wait for a full SLO window.
- Burn is `(total - good) / total / (1 - objective / 100)`. Zero traffic burns zero. Negative or nonfinite counts and good counts above the total fail the run before alert state or emissions change.
- The output includes `burn_long_1`/`burn_short_1` through `burn_long_4`/`burn_short_4`, `value` (the highest long-window burn), `budget_remaining` (one minus the SLO-window burn), and `exhausts_at` (the projected budget-exhaustion timestamp, or NULL when nothing burns). Group dimensions may not use these names. Every window ends at the occurrence end.
- The default 30-day lattice pairs 1h/5m at 14.4, 6h/30m at 6, 1d/2h at 3, and 3d/6h at 1. Durations scale linearly to `window`. The first two pairs are critical and the last two warning. A pair matches when both its long and short burns reach its factor.
- `alert: true` enables the default lattice. An authored alert supplies predicates over the output columns, with `for`, `no_data`, `limit`, and `body` as on threshold. Omitted or false `alert` records measurements and evaluation events without an alert lifecycle. `alert.emit` configures lifecycle delivery; top-level `emit` adds evaluation delivery. Evaluation-level `order_by` and `limit` are unavailable because each window must consider the same population.
- Default gauges are `noemata.burn_rate` per `noemata.burn_rate.window_seconds`, `noemata.burn_rate.max`, and `noemata.burn_rate.budget_remaining`, all with unit `1`. Alert transitions retain the burn, remaining budget, and exhaustion time.
- Burn-rate detectors do not write component buckets, publish internal SLO count metrics, or maintain a separate history store. Configure rollup resources that store the SLI and their retention on the source view to retain historical counts.

### Workflow execution identity

Scheduled workflow queries use the deployment's [database instance identity](../connect-data/connect-a-database.md#who-the-server-connects-as) (`db.clickhouse.instance_identity`). A project's server reads this account from `NOEMATA_INSTANCE_IDENTITY_USERNAME` and `NOEMATA_INSTANCE_IDENTITY_PASSWORD`. The setup wizard writes the current user's account to both variables.

Workflow authors can run queries with the instance identity's grants. Review workflow changes as code when operating a shared deployment:

- Treat workspace write access as the control point — review workflow changes the way you review code, because merging one is permission to run it.
- Scope the instance identity's ClickHouse grants narrowly: read on the telemetry databases plus write on Noemata's own tables is enough. With `db.clickhouse.cluster` set, workflows that read the `@clickhouse` views also need `SELECT ON system.*` and `REMOTE ON *.*`. The instance identity does not need — and should not have — the union of your users' privileges.

## See also

- [Views](../frames/views.md) and [Pages & templates](../pages/templates.md) — how to author the two halves.
- [Authoring frames](../pages/index.md) — the authoring guide.
- [Frames](../frames/index.md) — the concept behind the schema.
