# Inherited routes

Inherited routes expose the same route path under multiple host routes. A directory named `+` defines an inherited route. The first use is a detections page for each frame: `<frame>/+/detections` lists detections observed under that frame. A user can override the page for every frame, for a subtree, or for one workflow.

An inherited route resolves as if its files were on disk at that path. Matching, scope, `scope.inherit`, static and online validation, and dependency tracking are implemented. Remaining work is listed in §6.

## 1. Matching model

- The **host** is the route path before `+`. At the workspace root, the host path is empty.
- Each matching host route contributes its `+` directory as a **layer**, ordered deepest first. A concrete host such as `services/checkout` also includes the layer from the `{ServiceName}` route it matches.
- The path after `+` is matched across the host's layers. Static segments take precedence over `{Param}` segments. The deepest layer with a matching file serves the route.
- Frames and pages are resolved independently. A page in a deeper layer can use a frame and its `{Param}` declarations from a shallower layer.
- The shipped root layer is `@frames/+/`, installed by the core pack. A frame pack can add layers at `<route>/+/…`; `.overrides` overlays also apply to layer files.

The separator is `+`, a reserved URL character: `encodeURIComponent` writes a param value `+` as `%2B`, and RFC 3986 treats `%2B` and `+` as different, so a value never reads as the separator. The matcher finds the separator before decoding (`parseFrameId` → `INHERITED_ROUTE_MARK` in `packages/frames/src/shared/store/frame_id.ts`). An unreserved character such as `-` cannot work: `%2D` and `-` are equivalent, and any URI processor may decode one into the other.

Routes use parameter names, such as `services/{ServiceName}/+/detections`. Frame IDs use concrete values, such as `services/checkout/+/detections`. Frame IDs and page IDs identify the files that serve the route and keep their layer's prefix: `+/detections` in the root layer and `@clickhouse/+/detections` in the `@clickhouse` pack layer. `RouteMatch.inherited` contains the host, candidate layer routes, and the path below `+`. The Identity section of `packages/dev-docs/content/frames/param-resolution.md` defines route, host, and document IDs for every route.

## 2. Rendering and scope

- The route's chain is the host's frames followed by the frames below `+`, as for files at that path. The host's scope, settings, and breadcrumbs apply through the existing rules, and a page with no frame below `+` renders over the host's view.
- A frame with `scope.inherit: false` drops the scope of the frames above it for itself and its descendants: their param comparisons and `scope.where`. Their params become placeholder-only params: `ViewScope.bindings` names them and `ViewInvocationValues.params` holds their values, so its own `where` can read `{ServiceName:String}`. The flag also works on ordinary routes.
- `ViewInvocationValues.hostFrameId` holds the host frame ID: the frame's own on ordinary routes and the frame above `+` on inherited routes. A shared scope with unbound host params uses the host frame ID up to its first unbound segment. The workspace root and an unscoped view use `''`. A parameterized view declares `_host_frame_id` as a top-level `WITH` scalar that reads a placeholder, and each plan binds the route's host frame ID as its value.
- Statements on an inherited frame record the inherited frame as their frame; its host is the frame above `+`. The core layer's instance page `+/detections/workflows/{WorkflowName}/instances/{InstanceKey}` renders a detection's guide inside `@block/frame { frame_id: subject }`, where `subject` is the frame the detection describes. The `@clickhouse` rule `failed_part_operations` observes `@opentelemetry/services/clickhouse`. Its guide has two cells. The first cell renders a `@block/frame` over `@clickhouse` that looks up the `Database` and `Table` groups and wraps a `@block/frame` over `@clickhouse/tables/{Database}/{Table}`. The second cell renders a `@block/frame` over `@clickhouse/tables/{Database}/{Table}` directly. On `@clickhouse/+/detections/workflows/failed_part_operations/instances/default%2Cotel_traces`, every statement records these frame and page fields:

  | Field      | Value                                                                                       |
  | ---------- | ------------------------------------------------------------------------------------------- |
  | `route`    | `@clickhouse/+/detections/workflows/{WorkflowName}/instances/{InstanceKey}`                 |
  | `frame_id` | `@clickhouse/+/detections/workflows/failed_part_operations/instances/default%2Cotel_traces` |
  | `page_id`  | `+/detections/workflows/{WorkflowName}/instances/{InstanceKey}`                             |

  The host frame ID, `@clickhouse`, is the part of `frame_id` before `/+/`.

  The query frame fields depend on the block around the statement:

  | Statement                                                     | `query_route`                           | `query_frame_id`                         | `query_frame_document_id`                                       |
  | ------------------------------------------------------------- | --------------------------------------- | ---------------------------------------- | --------------------------------------------------------------- |
  | The instance page, outside the guide                          | The `route` above                       | The `frame_id` above                     | `+/detections/workflows/{WorkflowName}/instances/{InstanceKey}` |
  | The guide, outside a nested `@block/frame`                    | `@opentelemetry/services/{ServiceName}` | `@opentelemetry/services/clickhouse`     | `@opentelemetry/services/{ServiceName}`                         |
  | The `Database` and `Table` lookups in the `@clickhouse` block | `@clickhouse`                           | `@clickhouse`                            | `@clickhouse`                                                   |
  | The table panels                                              | `@clickhouse/tables/{Database}/{Table}` | `@clickhouse/tables/default/otel_traces` | `@clickhouse/tables/{Database}/{Table}`                         |

  The instance page's view source is the core layer frame with the page's id. The route's chain is `@clickhouse`, `@clickhouse/+/detections`, `+/detections/workflows/{WorkflowName}`, and `+/detections/workflows/{WorkflowName}/instances/{InstanceKey}`.

- Settings fold host first, so `services/checkout/+/detections` opens at the host's `default_timerange` unless a frame below `+` declares one.
- A `{Param}` in an inherited layer cannot use a name bound by any host route for that layer. Validation reports `param_shadows_host`.

## 3. Validation and navigation

- Static validation checks each layer with its shallower layers under the same host. A page in a layer borrows its host's frame when no layer frame sits above it.
- A `+` directory cannot contain another `+` directory. Validation reports `route_nested_inherited`.
- Search omits inherited routes. Navigation lists a route's inherited routes below that route. When an inherited route is open, navigation lists its host's inherited routes below the host. Navigation sorts inherited routes with the host's child routes. Other routes do not list inherited routes. A root inherited route (`+/detections`) appears at the top level only while it is open. Navigation also lists layer pages without a frame below `+`; those pages render over their host's view. The workspace root has no frame, so at the root navigation lists only the layer pages below a frame in their layer.
- Route dependencies include candidate frame and page files from each layer. Adding a deeper override therefore reloads an open inherited route.
- Online validation expands an inherited file to every host route that serves it. A file whose inherited frame sets `scope.inherit: false` runs once at its declared route. Validation samples host params from the host route, then samples the inherited route's params under that host. A run reuses each host's sample across inherited routes.

## 4. Core pack

The CLI installs the core pack into every project, independent of enabled integrations. The source is `packages/integrations/core/`; the CLI reads the pack from its shipped distribution.

- It installs `core` at `@frames/@core/` for Noemata views and templates, and `+` at `@frames/+/` for root inherited routes. Each pack has a manifest under `.data/packs/`.
- Core pack files may target only `@frames/@core/` and `@frames/+/`. Integration packs stay under `@frames/@<id>/`; an integration's `frames/+/` directory adds inherited routes to that pack.
- The ID `core` is reserved. Integration IDs cannot use `+`.
- Each generated `.gitignore` lists files installed by the core pack. User files under `@frames/+/` remain tracked. The integration install lists the root layer as a pack only after it records the manifest.

## 5. Decisions

- An inherited route resolves as if its files were at that path. A frame over a different view opts out with `scope.inherit: false`.
- Match static segments before dynamic segments across all layers. Use the deepest matching layer's file.
- `/+/…` is the root-layer route. A root-layer file that refers to a host param cannot render at the workspace root, where no host param is bound.
- Settings fold host first.

## 6. Remaining work

### 6.1 Detections pages

The core pack provides these routes:

- `<frame>/+/detections` — detections observed under a frame and its descendants.
- `+/detections/workflows` — workflows, their runs, and their state.
- `+/detections/workflows/{WorkflowName}` — one workflow's definition and run history.
- `+/detections/workflows/{WorkflowName}/instances/{InstanceKey}` — one detection instance for a workflow.

The `@noemata/views/detections` pack needs:

- A URL-safe workflow ID. `noemata.workflow.ref` contains a file path.
- A residual key built from `noemata.detection.group.*` values that the observed frame does not bind.
- `FrameId` values encoded with `encodeFrameIdSegments`. ClickHouse also encodes `!'()*`. Match exact frame IDs and descendants with `FrameId = _host_frame_id OR startsWith(FrameId, concat(_host_frame_id, '/'))`.

`@core/views/detections` supplies the detection tables used by these pages. Inherited routes expose detections from workflows in every pack.

### 6.2 Editor

The editor should open the file that serves an inherited route; `resolveRenderedRoute` returns that path. Add a “customize for this frame” action that copies the file to `<route>/+/…`.
