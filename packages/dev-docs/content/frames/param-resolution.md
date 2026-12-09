# Frame param resolution

A frame's params (`ServiceName`, `TraceId`, …) come from two places at render
time: the URL **path** (`services/{ServiceName}` → `services/checkout`) and the
URL **query string** (`?env=prod`). This document describes how a URL resolves
to a frame, how its params are validated, and how they reach both the
view's SQL and the page's blocks.

## Identity

Code, telemetry, view columns, authored fields, and docs use one vocabulary
for frames. Each term names what a value is. A role prefix names what the
value is for, such as the frame a workflow belongs to or the frame whose view
compiled a query. No field, attribute, or column is called `frame` alone,
except a reference object whose fields are `route` and `params` or `frame_id`
(`@block/frame`, `@block/context { frame }`, the agent API's `frame`).

### Vocabulary

- **Route** — the path pattern of a frame, with a `{Name}` segment for each
  segment that binds a param: `@opentelemetry/services/{ServiceName}`. Every
  other segment keeps its text (`services`, `+`, `manage`). A static folder
  beside a `{Name}` folder binds that param
  ([Routing rules](#routing-rules-route_triets)), so `services/checkout` has
  route `services/{ServiceName}` whether or not the concrete override
  `services/checkout/index.frame.json` exists, and `+/manage/resources/new`
  binds `ResourceName: 'new'` and has route
  `+/manage/resources/{ResourceName}`. A flat file beside a `{Name}` folder
  binds no param: `services/overview.page.json` has route
  `services/overview`. The rule holds across `+` layers: the root layer's
  `+/detections/errors/` folder beside a host layer's `{Workflow}` folder binds
  `Workflow: 'errors'`. A `{Name}` segment is a whole-segment brace group,
  which keeps the path shell-safe. TypeScript names the string `routeId`.
- **Frame id** — the concrete path of a frame:
  `@opentelemetry/services/checkout`. It is the route with each `{Name}`
  replaced by its param value, and each segment percent-encoded once
  (`encodeFrameIdSegments`). The value `default,otel_traces` appears as
  `default%2Cotel_traces`, and `%25` appears only for a `%` in the value. URLs,
  hrefs, `@block/frame { frame_id }`, and the `frame_id` link arm use this
  form. `splitFrameId` and `parseFrameId` decode each segment once. A frame id
  contains a `{Name}` segment only where a param is unbound: a shared scope,
  or a file in `services/{ServiceName}/`.
- **Matched path** — the path through the matched trie nodes. It keeps a
  static folder's text: `services/checkout` with the concrete override, and
  `services/{ServiceName}` without it. The store keys a route's revision and
  dependency set by its matched path. The matched path differs from the route
  only where a static folder binds a param. The trie walk computes both
  (`RouteMatch.routeId`, `RouteMatch.matchedPath`).
- **Host frame id** and **host route** — the frame whose scope an inherited
  frame uses: the part of the frame id and route before the `/+/` segment.
  `services/checkout/+/detections` has host frame id `services/checkout` and
  host route `services/{ServiceName}`. A frame at the workspace root
  (`+/detections`) has host `''`. Every frame that is not under `+` is its own
  host. The host frame id is the view scalar `_host_frame_id`,
  `ViewScope.hostFrameId`, and the `hostFrameId` that
  `FrameRuntime.frame.route` holds. A shared scope with unbound host params
  cuts the host frame id at its first unbound segment
  (`dev-docs/inherited-routes.md` §2). Telemetry does not record the host,
  because it follows from the frame id.
- **Frame document id**, **page id**, and **file id** — document ids, derived
  from a path by `pathToFrameDocumentId`, `pathToPageId`, and `pathToFileId`.
  The flat and index forms of a frame or page share an id. A Markdown file id
  keeps its extension (`services/{ServiceName}/runbook.md`). A document id uses
  folder names as stored, without percent-encoding:
  `@frames/services/web,api/index.frame.json` has frame document id
  `services/web,api` and serves frame id `services/web%2Capi`. A layer file
  keeps its `+`: `@frames/+/manage/resources/index.page.json` has page id
  `+/manage/resources`, and `@frames/@clickhouse/+/detections/index.frame.json`
  has frame document id `@clickhouse/+/detections`. The store loads documents
  and compiles views by document id.
- **Frame of a file** (`FileFrame`, `FrameStore.getFileFrame`) — the deepest
  frame at or above a workflows, resources, connectors, secrets, templates, or
  Markdown file. `+/report/latency.workflows.json` belongs to frame
  `+/report`. Catalog rows report it as `FrameId` and `Route`.
- **Owner** — the host of the frame of a file (`ownerFrameId`). A file in a `+`
  layer is owned by the frame above the layer: a file at
  `@clickhouse/+/detections/` is owned by `@clickhouse`, and a file at
  `+/manage/resources/` by the workspace root `''`. Catalog rows report
  `OwnerFrameId`, and catalog `owner` filters compare it with
  `_host_frame_id`. Detections and workflow pages place a workflow's output
  under `OwnerFrameId`.
- **Contains** — a frame id contains another when the two are equal or the
  other extends it by whole segments (`isFrameIdWithin`). `services/checkout`
  contains `services/checkout/+/manage/resources` and
  `services/checkout/trace/abc`, and does not contain
  `services/checkout-staging`. The workspace root `''` contains every frame
  id.
- **Concrete override** — a frame or page in a folder named after a param
  value, such as `services/checkout/index.frame.json`. It serves that frame
  in place of the `services/{ServiceName}/` document of the same kind. A
  concrete override frame without a page beside it renders nothing, because the
  page in `services/{ServiceName}/` does not serve the concrete folder.
- **Overlay** — a `*.overrides.json` file beside a frame, page, templates,
  workflows, resources, or connectors file. The store merges the overlay into
  its base file when it loads the base, and an overlay without a base is an
  error. An overlay has no id, and statements record the ids of the base
  documents. A page overlay that adds a `@block/frame` changes the query frame
  fields of the statements inside that block. A workflows overlay can change a
  rule's `observed_route`, and a resources overlay can enable or disable
  declarations. Telemetry does not record whether an overlay applied. The plan
  id changes when an overlay changes the planned statement.
- **Page of a frame** — the `*.page.json` that renders the frame: the page at
  the matched path, which is the concrete override's page when one exists. For
  an inherited frame, layer matching selects the page: static segments come
  before `{Param}` segments across all layers, and then the deepest layer wins
  (`dev-docs/inherited-routes.md` §1). A frame that only a `*.frame.json`
  serves renders nothing and has no page.
- **View source** — the frame document id of the deepest frame on
  `RouteMatch.chain` (`ResolvedRoute.viewSourceId`). The frame's queries
  compile against the view source's view. The concrete override
  `services/checkout/index.frame.json` is the view source of
  `services/checkout`. An inherited frame with no `*.frame.json` below `+`
  uses its host's view source.

### Roles

A record names the frame it is about with the unqualified fields. A prefix
names any other frame the record relates to.

| Role       | Holds                                                                                                       | Attributes                                                                         | Columns                                              |
| ---------- | ----------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- | ---------------------------------------------------- |
| (none)     | The frame a record is about: the rendered frame of a render or statement, the observed frame of a detection | `noemata.frame_id`, `noemata.route`, `noemata.page_id`                             | `FrameId`, `Route`, `PageId`                         |
| `query`    | The frame whose view compiled a statement                                                                   | `noemata.query.frame_id`, `noemata.query.route`, `noemata.query.frame_document_id` | `QueryFrameId`, `QueryRoute`, `QueryFrameDocumentId` |
| `workflow` | The frame of the workflows file that defines a workflow                                                     | `noemata.workflow.frame_id`, `noemata.workflow.route`                              | `WorkflowFrameId`, `WorkflowRoute`                   |
| `resource` | The frame of the resources file that declares a resource                                                    | —                                                                                  | `ResourceFrameId`                                    |
| owner      | The host of a file's frame                                                                                  | —                                                                                  | `OwnerFrameId`                                       |
| subject    | `FrameId` of a detection record, or `WorkflowFrameId` when the record observes no frame                     | —                                                                                  | `SubjectFrameId`                                     |

### Targets

Code that resolves a frame passes the store a typed `RouteViewTarget`
([Resolving a route](#resolving-a-route)): `{ frame }` with a frame id, or
`{ route }` with a route and decoded param values. Authored references use the
same two forms:

- `@block/frame { route, params }` and the `route` arm of `@block/link`, a
  row link, or a tab take a route. A bare string in `@block/context { frame }`
  is a route.
- `@block/frame { frame_id }` and the `frame_id` arm take a frame id, which
  may come from an expression.
- `resolveFrameLinkTarget` treats static segments as raw text and accepts only
  routes and frame document ids. `resolveLinkTargetText` decodes static
  segments first, for text that may be a frame id.
- `runFrame` and render URLs take a route with params. A CLI target can be a
  route, a frame id, or a document path: `resolveRunTarget` matches it once and
  returns the matched route with the params it binds
  (`RunTarget.renderRouteId`, `RunTarget.params`).

A `{ route }` target and the `{ frame }` target it encodes to resolve to the
same route, matched path, frame id, host, page, view source, and params. This
holds for `services/{ServiceName}` with `ServiceName: 'checkout'` and
`services/checkout`, with or without a concrete override, and for
`+/manage/resources/{ResourceName}` with `ResourceName: 'new'` and
`+/manage/resources/new`. A page section (`routes.children`) renders inside
its page's engine. The section's statements record the frame and page of the
page that declares the section.

### Runtime identity

`FrameRuntime.frame.route` holds the route, frame id, host route, and host
frame id of a runtime's frame. It is `null` for a runtime without a
frame.

- A page runtime receives its frame from `resolveView`. An inherited frame
  keeps its host prefix when its documents load from a `+` layer.
- A workflow runtime receives the frame of its workflows file. A workflow
  whose file has no frame at or above it runs on the store's view instance of
  the empty view, and its runtime has no frame.
- A notebook runs on a standalone runtime.

`@expr/local_state` stores a `key` under `FrameRuntime.frame.stateKey`: the
frame id for a page runtime, the notebook path for a notebook, or the workflow
ref for a workflow. An `id` uses the same storage key in every frame. The frame
instance node is built with its identity; document paths and view bindings do
not determine that identity.

### Entry points

Each entry point resolves to one frame and records it as below. A statement
records the frame and page of its render, plus the query frame: the frame of
the nearest `@block/frame` or `@block/context { frame }` around the query, or
the rendered frame when neither block encloses it. The render entry point
seeds the frame and page on the engine root (`RootFrame`): the app seeds frame
pages, Markdown routes, screenshot pages, and notebooks; `run_frame.ts` seeds
`noemata run`; `run_pipeline.ts` seeds workflow runs. A frame block does not
change the frame and page, and a frame reference on an engine without a seeded
root fails.

| Entry point                                                                            | Frame id                                                | Route                                                | Host frame id                      | Page id                                 | View source (query frame document id)               |
| -------------------------------------------------------------------------------------- | ------------------------------------------------------- | ---------------------------------------------------- | ---------------------------------- | --------------------------------------- | --------------------------------------------------- |
| App URL, `noemata run`, or `noemata screenshot` for `@opentelemetry/services/checkout` | `@opentelemetry/services/checkout`                      | `@opentelemetry/services/{ServiceName}`              | `@opentelemetry/services/checkout` | `@opentelemetry/services/{ServiceName}` | `@opentelemetry/services/{ServiceName}`             |
| The same, with concrete overrides in `services/checkout/`                              | `@opentelemetry/services/checkout`                      | `@opentelemetry/services/{ServiceName}`              | `@opentelemetry/services/checkout` | `@opentelemetry/services/checkout`      | `@opentelemetry/services/checkout`                  |
| Inherited `@opentelemetry/services/checkout/+/detections`, served by the root layer    | `@opentelemetry/services/checkout/+/detections`         | `@opentelemetry/services/{ServiceName}/+/detections` | `@opentelemetry/services/checkout` | `+/detections`                          | `+/detections`                                      |
| `@clickhouse/+/detections`, with a pack layer frame and the root layer page            | `@clickhouse/+/detections`                              | `@clickhouse/+/detections`                           | `@clickhouse`                      | `+/detections`                          | `@clickhouse/+/detections`                          |
| Markdown file `services/checkout/runbook.md`                                           | `services/checkout`, the nearest frame                  | `services/{ServiceName}`                             | `services/checkout`                | `services/{ServiceName}/runbook.md`     | `services/{ServiceName}`                            |
| A page section (`routes.children`)                                                     | The page's frame                                        | The page's route                                     | The page's host                    | The page that declares the section      | The section's view source                           |
| `noemata run --page`, `--sql`, or `--expr`; `noemata screenshot --page`                | The target frame                                        | The target route                                     | The target's host                  | Absent                                  | The target's view source                            |
| Workflow in `@clickhouse/detectors.workflows.json`                                     | `@clickhouse`                                           | `@clickhouse`                                        | `@clickhouse`                      | Absent                                  | `@clickhouse`                                       |
| Workflow in `@clickhouse/+/detections/x.workflows.json`                                | `@clickhouse/+/detections`                              | `@clickhouse/+/detections`                           | `@clickhouse`                      | Absent                                  | `@clickhouse/+/detections`                          |
| Workflow in `services/checkout/x.workflows.json`                                       | `services/checkout`                                     | `services/{ServiceName}`                             | `services/checkout`                | Absent                                  | `services/{ServiceName}`                            |
| Workflow in `services/{ServiceName}/x.workflows.json`                                  | Does not run: `WorkflowViewParameterizedError`          |                                                      |                                    |                                         |                                                     |
| Workflow with no frame at or above its file                                            | Absent                                                  | Absent                                               | Absent                             | Absent                                  | Absent                                              |
| Resources file `@noemata/views/clickhouse_cost/acceleration.resources.json`            | `@noemata/views/clickhouse_cost`, the frame of the file | `@noemata/views/clickhouse_cost`                     | `@noemata/views/clickhouse_cost`   | —                                       | Its declarations name tables of this frame's view   |
| Connectors, secrets, and templates files                                               | The frame of the file, in catalog rows                  | The frame's route, in catalog rows                   | Catalog `OwnerFrameId`             | —                                       | —                                                   |
| Notebook                                                                               | Absent                                                  | Absent                                               | Absent                             | The notebook's file id                  | Absent; a cell's `frame` fence sets the query frame |

A workflow run renders no page. Its statements record the frame of its
workflows file as their frame and query frame, and its records record that
frame in the `workflow` role:

| Record                                         | `noemata.frame_id`, `noemata.route`                                                | `noemata.workflow.frame_id`, `noemata.workflow.route` |
| ---------------------------------------------- | ---------------------------------------------------------------------------------- | ----------------------------------------------------- |
| `workflow.run` span and `noemata.workflow.run` | Absent                                                                             | The frame of the workflows file                       |
| Detection log record and gauge point           | The frame the row describes (`observed_route`); absent when the rule observes none | The frame of the workflows file                       |
| Retirement record                              | Absent                                                                             | The frame stored with the alert state                 |

For the `@clickhouse` rule `failed_part_operations`, which observes
`@opentelemetry/services/{ServiceName}`, a record about the `clickhouse`
service has `noemata.frame_id` `@opentelemetry/services/clickhouse`,
`noemata.route` `@opentelemetry/services/{ServiceName}`, and
`noemata.workflow.frame_id` and `noemata.workflow.route` `@clickhouse`.

A workspace page `ops` renders a `@block/frame` over
`@opentelemetry/hosts/{HostName}` for one host. For a host named
`dev-laptop`, a statement inside that `@block/frame` records:

| Field                                    | Value                             |
| ---------------------------------------- | --------------------------------- |
| `frame_id`, `route`, `page_id`           | `ops`                             |
| `query_route`, `query_frame_document_id` | `@opentelemetry/hosts/{HostName}` |
| `query_frame_id`                         | `@opentelemetry/hosts/dev-laptop` |

Telemetry omits an empty or absent value, so a statement has a frame exactly
when it records `frame_id`. Telemetry records the query frame fields also when
they equal the frame fields. A workflow statement also records `workflow`. The
filter bar's autocomplete and validation lookups record the fields of their
block. Schema probes run under the engine node that first needs them and
record no identity fields. `dev-docs/inherited-routes.md` §2 shows an
inherited frame whose page embeds frames from other packs.

### Recording

The ClickHouse `log_comment` uses these field names as keys, alongside `plan`,
`node`, `workflow`, `bucket_seconds`, and `window_seconds`. It carries no
other attribution keys. Spans under a node context (`NodeContextSpanProcessor`),
the `spans` view, and the `noemata_queries` view use these names:

| `log_comment` key         | Span attribute                    | `spans` and `noemata_queries` column |
| ------------------------- | --------------------------------- | ------------------------------------ |
| `route`                   | `noemata.route`                   | `Route`                              |
| `frame_id`                | `noemata.frame_id`                | `FrameId`                            |
| `page_id`                 | `noemata.page_id`                 | `PageId`                             |
| `query_route`             | `noemata.query.route`             | `QueryRoute`                         |
| `query_frame_id`          | `noemata.query.frame_id`          | `QueryFrameId`                       |
| `query_frame_document_id` | `noemata.query.frame_document_id` | `QueryFrameDocumentId`               |

- `frame.render` spans write `noemata.route`, `noemata.frame_id`, and
  `noemata.page_id` with the values that a statement of the same render
  records. A failed render also writes `noemata.render.error`.
- The server copies the fields of a relayed browser statement from its
  `log_comment` (`relayedAttribution`, `ATTRIBUTION_FIELDS`) and drops a value
  longer than 512 characters. It copies `bucket_seconds` and `window_seconds`
  (`NUMERIC_ATTRIBUTION_FIELDS`) when they are non-negative integers.
- A span without `noemata.route` gets a `Route` derived from
  `noemata.frame_id`, with numeric and hexadecimal segments replaced by
  `{id}`.
- The `plan_executions` query (`@core/manage.templates.json`) names the
  fields as the `log_comment` does.
- An installed resource records its declaration and the frame id of its
  resources file in the resource ledger and in its ClickHouse table or column
  comment as `{ "noemata": { "declaration", "frame_id" } }`.

### Resolving a route

`FrameStore.resolveRouteView` resolves a route and its scoped view for pages,
workflows, and database resources. Pass one of these targets:

- `{ frame: { id, query } }` — a frame id from a URL, with the URL's
  query params. Pages use this form through `FrameStore.resolveView`.
- `{ route: { id, params } }` — a route with a value for each `{Name}`
  segment. Values are used as supplied; `{Name}` is also a valid literal value.
  A missing value throws `UnboundRouteParamsError`.

Workflows use the frame of their workflows file as a `frame` target. When
`services/{ServiceName}/` leaves the param unbound, `FrameStore.resolveHostRoute` raises
`WorkflowViewParameterizedError` for scheduled and unscheduled workflows.
Validation reports a `workflow_parameterized_view` issue. A file in
`services/redis/` binds `ServiceName = "redis"`. A conflicting file layout
raises `RouteLayoutError`.
Database resources resolve the frame of their resources file through
`FrameStore.resolveResourceInvocation`; missing routes and unbound params are errors.

The target matches against a **route trie** built from the frame tree. The
resulting `RouteMatch` contains the route, matched path, frame id,
page, bound path params, and frame chain.

### Routing rules (`route_trie.ts`)

- Static segments beat the dynamic segment at each level, but matching
  **backtracks**: a concrete override (`services/checkout`) can shadow the leaf
  while the dynamic subtree (`services/{ServiceName}/trace/{TraceId}`) still
  serves paths the override doesn't define.
- `{Name}` segments and concrete values use folders. `RouteTrieNode.folder`
  records which route nodes have folders. The folder set includes paths for
  workflows and templates. `buildRouteTrie` reports `dynamic_segment_file` for
  `services/{ServiceName}.frame.json` and `flat_instance_file` for
  `services/redis.page.json` beside `services/redis/` and
  `services/{ServiceName}/`.
- A static folder beside a `{Name}` folder binds that param on both match
  branches. A flat file beside a `{Name}` folder belongs to the parent and
  binds no param.
- `RouteMatch.chain` contains one hosting frame for each matching depth: the
  concrete override's frame where one exists, and otherwise the `{Name}`
  frame. The deepest frame supplies the view. A file at the final path segment
  uses only its exact frame before falling back to its parent.
- `RouteMatch.params` adds each param a scope-chain frame binds to the leaf
  path's params. `services/redis/get/index.page.json` binds `Operation` through
  `services/{ServiceName}/{Operation}`. An inherited route's host params use
  the same rule.
- `matchScopeChain` returns all applicable frames, including the parameterized
  frame shadowed by a concrete override. At each depth it lists the `{Name}`
  frame before the concrete override's frame.
- `matchHost` finds the deepest frame hosting a route or file. `getRouteHost`
  resolves routes. `getFileFrame` maps an `index` file to its folder and
  other files to their own IDs. Workflow listing, `@block/workflows`, the
  dependency graph, and the catalog use these lookups.
- The flat (`x.frame.json`) and index (`x/index.frame.json`) forms collapse to
  the same frame id (or page id).

## Validation

- **Per render (R1)** — `validateFrameParamValues` checks that every declared
  param is present as a string, raising a user-actionable
  `FrameParamError`. Run by `resolveView` (covering the page and any future
  `@block/frame`, which also calls `resolveView`). Route resolution does **not**
  reject undeclared query keys — it **drops** them: only path params and query
  params the chain _declares_ become frame params. Undeclared query params are
  `@expr/url_state` view state (tab, timerange, …), owned by the bindings that
  read them from the URL, so they never enter the params bag. `from.frame`
  composition reuses the same validator with `rejectUnknown: true` (closed set).
- **Offline (`validateRoute`, via `validateAll`)** — cross-frame route checks:
  every `{segment}` a frame owns must be named once in its `scope.params` and vice
  versa; no param is bound twice along a chain; differently-named dynamic
  siblings and flat/index duplicates are flagged.

## View filters and page context

`resolveRouteView` returns the route, its path and declared query params, and
a `ViewInvocationNode`: the parameterized view of the route's pattern bound to the
route's values. Path params scope the view and seed page context. Declared
query params seed page context only.

1. **View (R2/R4)** — the store reads the parameterized view of a route pattern
   with `viewNode.parameterize(scope)`, from the `ViewScope` of the pattern's
   chain. The view node keeps one parameterized view per scope key, and every
   parameterized view shares the view node's relations. Each table that does not set
   `disable_auto_scope` gets a comparison for each route param. The comparison
   uses the column declared in `scope.params`; a list entry uses the param's
   own name. The table then gets each matching frame's `scope.where`, root
   first. The comparison's right side is a `{Name:String}` placeholder of the
   route-param name, which matches an authored `{Name:String}` placeholder.
   Each plan binds the route's values as parameters. A resource declared under
   a concrete route uses a table binding with the same predicates and binds
   the route's values. The route's `PageInstanceNode` holds the `ViewInstanceNode` of the
   route's invocation.
2. **Block context (R5)** — `frameParamsContextExtend(params)` adds each param
   to the page's `@block/context` as a read-only `@expr/literal`.
   `@expr/handlebars` and `{Name:Type}` page-query placeholders can then read
   the value.

Declared query-only params do not scope the view; they reach the page through
the context channel. Undeclared query params are dropped before either channel.
The `@expr/url_state` bindings that own them read the URL directly. A workflow
runs on the `ViewInstanceNode` of the frame that hosts its workflows file
(`WorkflowInstanceNode.view`). The store builds that instance from the
`ViewInvocationNode` of the host route.

## Per-table opt-out

Auto-scoping is on by default. A view table opts out with:

```jsonc
"tables": { "deployments": { "disable_auto_scope": true } }
```

`disable_auto_scope: true` skips param comparisons and `scope.where` for a
table. The route params still reach the page through the context channel. Use
the flag when a table lacks the scoped columns or defines its own filter. A
`tables` entry and an import's `tables` map entry can set the flag. An import
table takes the flag of the table it imports, and a derivation is opted out
when its entry or its base sets the flag.

A route's scope is the `ViewScope` of its pattern's chain: the compared params
and the `scope.where` of each frame in the chain, root first. An import's
`params` bind the parameters of a `parameterized_table`
(`ViewImportTableEntry.params`). Nothing validates `scope.where` placeholders: a
placeholder that names no bound param fails when the database runs the query.

Each `ViewRelationNode` holds the opt-out as `disableAutoScope`.
`ParameterizedViewRelationNode.over` reads the flag when `ViewNode.parameterize`
builds a parameterized view.

## Data flow

```
URL  /@frames/services/checkout?env=prod
      │
      ▼  resolveView(id, queryParams)
  route trie match → chain + path params ──► validate (R1) ──► FrameParamError
      │
      ▼
  routeScope: matchScopeChain → ViewScope { params: name → { column }, bindings[], where[] }
      │      one per route pattern; the route's values are ViewInvocationValues { params, frameId, hostFrameId }
      ▼
  { document, view = ViewInvocationNode(viewNode.parameterize(scope), values), routeId, routeInstanceId, params, breadcrumbs }
      │
      ├─► PageInstanceNode({ view, … })                 (channel 1: view)
      │      tables without `disable_auto_scope` carry column = {name:String}
      │      AND each scope.where
      │
      └─► frameParamsContextExtend(params) → @block/context extend  (channel 2)
             @expr/literal per param (read-only)
```

## Key files

| Concern                          | File(s)                                                                       |
| -------------------------------- | ----------------------------------------------------------------------------- |
| Dynamic-segment grammar          | `store/route_segment.ts`                                                      |
| Route trie + matching            | `store/route_trie.ts` (`matchRoute`, `matchScopeChain`)                       |
| Cross-frame route validation     | `store/validate_route.ts`                                                     |
| Resolution + two-channel split   | `store/frame_store.ts` (`resolveRouteView`, `resolveView`)                    |
| Param validation + error (R1)    | `document/frame_param_validation.ts`                                          |
| Route scope + named binding      | `view/model/view_scope.ts`, `view/model/parameterized_view_node.ts`           |
| Filter expression accepts a node | `db/frame_runtime.ts` (`DBQueryFilter`), `view/model/view_invocation_node.ts` |
| Per-table opt-out                | `frames-schema/src/view/view_definition.ts` (`disable_auto_scope`)            |
| Context seeding (R5)             | `blocks/frame_params_context.ts`                                              |
