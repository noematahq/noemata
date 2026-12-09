# View tables

The view object model, import and derivation rules, and parameter handling.
Templates and their ownership are in [`templated-queries.md`](templated-queries.md).

## Goal

Each fact about a definition belongs to the object that owns that
definition. A module-level `WeakMap` or a symbol-keyed property that caches a
fact about a node, binding, or scalar map usually means that owner is missing.
Fix the owner instead of adding such a cache.

The rules let tables built from another table share its structures: two
frames that import the same view table share one table, and a derived or
imported table shares its base's parsed trees, classifications and lowered
measures. Validation can check each rule from the authored files alone.

## Terminology

| Term               | Meaning                                                                                                                                                                                                                                                                                                 |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| View               | The named view tables a frame exposes: its own `tables` and the tables its imports include. Class `ViewNode`, with the concrete tables in `relations` and the abstract tables in `parameterizedRelations`. One per frame document.                                                                      |
| View table         | One named relation in a view. Class `ViewRelationNode`; a relation whose `timeseries` is defined holds samples of series. Its `origin` is a declaration, a derivation, or an import; its `entry` holds what its own entry states or adds; its `document` is the frame document that authored the entry. |
| Name               | The key of a view table in its view. The CTE alias is how a name renders in SQL.                                                                                                                                                                                                                        |
| Declaration        | A view table authored in a frame document's `tables` that reads a physical relation or a `query` / `unbound_query` level. A `parameterized_table` is a declaration with parameters.                                                                                                                     |
| Derivation         | A view table authored in `tables` whose `from` names another table of the same view. It references that table as its base and adds predicates, scalars, or parameter bindings. Its name is new.                                                                                                         |
| Import             | A view table included from another frame's view. It references the imported table as its base and may add predicates and scalars. Its name is the imported table's name. Every table an import takes is an import table of the importing frame, even when it adds nothing.                              |
| Base               | The table a derivation or import references. A table's chain is the table, its base, the base's base, and so on up to a declaration.                                                                                                                                                                    |
| Parameter          | A name a `parameterized_table` lists in `parameters` and reads without defining. The table is abstract. A derivation binds every parameter to a constant, and the bound table is concrete.                                                                                                              |
| Scalar definition  | A `with` entry or bound parameter represented by `ViewScalarDefinition`: its query node or measure node, title, and optional format. The declaring document materializes the definition, which tables in the chain share.                                                                               |
| Table scalar       | A scalar definition in the table that declares it: its resolved references and its row-or-aggregate classification. Shared by every table below the declaring table in a chain.                                                                                                                         |
| Series shape       | A `timeseries` table's `timestamp`, `identity`, `accumulation_start`, and `descriptive`. Stated by a declaration or merged field-wise by `{ extend }`.                                                                                                                                                  |
| Route scope        | The route params and `scope.where` of one use of a view.                                                                                                                                                                                                                                                |
| Parameterized view | A view under the scope of a route pattern. Class `ParameterizedViewNode`, which holds one `ParameterizedViewRelationNode` per table.                                                                                                                                                                    |
| Invocation         | A parameterized view and the values of one route: the params, the frame ID and the host frame ID. Class `ViewInvocationNode`.                                                                                                                                                                           |
| View instance      | A view invocation and what an engine keeps for it. Class `ViewInstanceNode`. A compile takes the view instance and one query context: time range, bucket interval, filters, and extra bindings.                                                                                                         |

Authored TypeScript types end in `Definition` (`ViewTableDefinition`,
`ViewImportDefinition`). The nodes a document builds from them end in
`DefinitionNode`. The other node classes follow the tier names that
[`query-vocabulary.md`](query-vocabulary.md) lists. `ViewSpec` and
`ViewTableSpec` in `@noemata/sql` remain the dialect-level structures the query
compiler reads; a compile builds them.

## Definition nodes

A frame document builds the definition tree of its view when it parses
(`materializeViewDefinition`). The tree is built from the one document and
reads no other file.

```
ViewDefinitionNode | ParameterizedViewDefinitionNode
  tables   name → ViewTableDefinitionNode              scalars, params → ViewScalarsDefinitionNode
                  ViewTimeseriesDefinitionNode         scalars → ViewScalarsDefinitionNode
                  ViewParameterizedTableDefinitionNode parameters, table → one of the two above
  imports  name → ViewImportDefinitionNode             scalars → ViewScalarsDefinitionNode
```

- `ViewRelationDefinitionNode` is the base class of the four entry classes. An
  entry's class follows its authored key: `table`, `timeseries`,
  `parameterized_table`, or an `imports` entry. `resolveViewNode` decides whether a
  `tables` entry is a declaration or a derivation, because the answer depends
  on the other names of the view.
- An entry's body holds the fields the entry states: `where`, `timestamp`, and
  the series fields as authored nodes, `from` as authored, and the `with` and
  `params` maps as scalars nodes. A field the entry does not state is
  `undefined`.
- A `ViewScalarsDefinitionNode` holds one `with` or `params` map: a
  `ViewScalarDefinition` for each well-formed entry and the names of the
  malformed entries. A measure entry holds a `ViewMeasureNode`.
- A frame that declares `scope.params` has a `ParameterizedViewDefinitionNode`,
  a subclass of `ViewDefinitionNode` that also holds the declared params.
- A stated value that matches no authored form has no node. The
  `ViewDefinitionNode` records its JSON pointer in `malformed`, and
  `resolveViewNode` raises `malformed_definition` at the first pointer. Schema
  validation reports the value from the authored document. A malformed `with`
  or `params` entry is recorded by name on its scalars node instead, so an
  overlay entry of that name can replace it; `resolveViewNode` raises
  `untagged_scalar` for it.
- SQL text stays unparsed. Each authored node wraps the interned leaf of its
  text, and a dialect reads the leaf on the first visit.
- A frame overlay document builds no view nodes. A merge applies
  `mergeViewDefinition` to the authored JSON, and `materializeViewDefinition`
  builds the definition tree of the merged value with the base document's
  view as its base. The merged tree holds the base document's node of each
  entry, `with` definition and field whose merged value is the base's value.
  An overlay keeps the base's route params. A merged import entry must state
  `tables`.

## Rules

Validation checks each rule against the authored files and each scalar node's
references (its analysis). The checks need no database access.

**R1. Scalars are add-only.** Along a chain, a name is defined once. A
derivation, an import's `with`, and any other construct that would define a
name a base already defines is an error. A scalar's node is therefore the same
object in every table of its chain.

**R2. Scalars bind in the table that declares them.** A base scalar that
references a name the base does not define reads a column. A derivation or
import may not define a scalar with that name: the rendered CTE would bind the
base scalar to the new `WITH` entry, because ClickHouse prefers an alias over a
column. The check uses the scalar node's references. R1 and R2 together
make each table scalar's classification valid in every table below the
declaring table.

**R3. Parameters replace scalar-driven filters.** A `parameterized_table`
entry lists `parameters`: names its `where` and scalars read without defining.
It has no defaults. The entry is abstract: the view keeps it in
`parameterized`, apart from `tables`, so no block, resource, validation
sweep, or completion reads it. A derivation binds every parameter in
`params`, and the bound table is concrete. Binding a parameter defines a scalar of the derived table,
so a bound value is selectable like any scalar, and R1 keeps a bound table
from being bound again. A concrete table is therefore a named binding of the
abstract table: `frame_detections` binds `frames` to `['']`, and `detections`
binds it to `[_host_frame_id]`. A value is a `literal`, an `identifier` of a
view-wide binding such as `_host_frame_id`, or an `array` of those. A
parameter is a row-level constant, so binding it changes rendering and
nothing in the table graph: every scalar that reads the parameter keeps its
classification across bindings. An abstract table never enters an importer's view unbound: an
import binds it in a `tables` entry, `"tables": { "my_detections": { "from":
"all_frame_detections", "params": { … } } }`, which is a derivation written
inside the import and the same object in the model as a local one.

**R4. Predicates are add-only.** A derivation or import appends predicates to
the base's AND chain. No construct replaces a base predicate.

**R5. An import only adds to tables.** An import names the tables it
includes in `tables`, which is required: a list of their names, or a map from
the importer's name to the imported table and its parameter bindings. It may
add predicates and scalars to each table. Adding to an imported table is the
same operation as deriving a table under the import's name. An import cannot
change a table's series shape, parameters, or any field of its entry; a map
entry names a new table, so it may set `disable_auto_scope` (R6). A list may
not name an abstract table. Each table an import takes is an import table of
the importer, whether or not the import adds to it.

**R6. Route scope is a branch of the parameterized relation, and the entry that names a
table decides whether it applies.** `disable_auto_scope` is a field of the
`tables` entry that names a table, a declaration or a derivation, set by the
view that authors the entry. A `ParameterizedViewRelationNode` of an auto-scoped table
appends a `column = value` predicate for each route param and applicable
`scope.where`; the node of an opted-out table appends nothing. A frame that
needs a scoped variant of an opted-out table derives one whose `where` reads
the route params as `{Name:String}` placeholders.

**R7. A name in a view comes from one entry.** Two imports that expose the
same name, or a local `tables` entry whose name an import exposes, are a
`duplicate_table` error at the later import or the local entry, even when both
reach the same declaration. A frame that needs the same table from two sources
takes one of them under another name with a `tables` map entry.

**R8. A series shape is stated by a declaration or merged by `{ extend }`.** An
extension takes `timestamp`, `identity`, `accumulation_start`, and
`descriptive` from its base field-wise and restates only what it changes. No
other construct changes a shape.

## Levels

A view table exists at three levels. Each level references the level above it
and adds to it.

- **Specification.** `ViewNode` and `ViewRelationNode`, one per frame document and one
  per table the document exposes. A table owns its scalar nodes, its table
  scalars, its predicate nodes, its series shape, its parameters and bindings,
  and the driver's lowering of its measures. Everything here is independent of
  any route and any query.
- **Parameterized view.** `ParameterizedViewNode` and `ParameterizedViewRelationNode`, a view
  under the scope of a route pattern. `ViewNode.parameterize(scope)` builds one
  parameterized relation per view relation, and the view node keeps one
  parameterized view per scope key. Each parameterized relation references its
  `ViewRelationNode` and holds its route predicates. The `ViewScope` builds one
  predicate template per scope. Each template compares a param's column with a
  slot, then adds the `scope.where` filters. The parameterized view binds each
  slot to a placeholder named for the param, once per dialect, and declares
  `_host_frame_id` as a placeholder scalar. A `ViewInvocationNode` binds route
  params and the host frame id into the parameterized view; each plan binds
  those values as parameters. A resource reads its relation with one route's
  values (`ParameterizedViewRelationNode.bound`), which replaces the template
  slots and matching placeholders with literals.
- **Level shape and spec.** `LevelShape` (`level_shape.ts`) records the
  context values that determine a level's spec: window mode, time-range
  presence, bucket interval, filter skeletons (`FilterSkeleton`), and
  bindings. The compile records the shape as a decision. `levelSpec`
  (`level_spec.ts`) builds the view spec for that shape, including its
  time-range predicate and window scalars (`_time_start`, `_time_end`,
  `_time_range`, `_time_grain`, `_time_interval`). Each table's `TableSpecs`
  (`table_specs.ts`) stores dialect-specific data shared by levels: the
  parsed timestamp, base spec, window predicates by placeholder suffix, and
  classifications with `_ts` and `_time_bucket` by bucket interval.

## Kept values and invalidation

Derived values are private members of their owner and are shared along the
chain:

- **Node members**: the reading its `QuerySyntax` keeps and its structural
  key. The analysis functions (references, aggregate calls, the tables a node
  reads) compute on each call. A node member survives each branch because
  every table in the chain shares the same node object. A template invocation
  is read through its prepared body, with each slot value read at the slot's
  position.
- **Table scalars**: a scalar's resolved references and classification in its
  declaring table. R1 and R2 make the chain's namespace monotone, so a branch
  adds table scalars and shares the base's by reference. Importing, deriving,
  and binding a parameter never recompute an existing table scalar.
- **Driver lowerings**: the lowered expression scalars of a table's measures,
  computed by the driver against the table's series shape and kept by the
  relation node (`ViewRelationNode.lower`), with their classification
  (`ViewRelationNode.preparation`). A table with its base's shape lowers only
  the measures its entry adds and adds them to the base's lowered scalars. A
  table that
  restates `timestamp`, `identity`, or `accumulation_start` lowers every
  measure of its chain again.
- **Members of parameterized nodes**: the route predicates of a scope
  (`ViewScope.predicates`), a parameterized relation's specs per dialect name
  (`ParameterizedViewRelationNode.specs`), a parameterized view's level scalars and table schemas
  (`ParameterizedViewNode.levelScalars`, `ParameterizedViewNode.tableSchema`), a relation's
  `from` template, `from` relation, and source analysis
  (`ViewRelationNode.fromTemplate`, `fromRelation`, `resourceSource`), a
  scalar's classification input (`ViewExpressionScalarNode.input`), and a
  view's unscoped invocation (`ViewNode.unscopedInvocation`). A relation keeps its
  resources and the resources reachable through its chain
  (`relationResources`, `reachableBindings`). The ClickHouse driver keeps a
  resource's declared entry on the `ResourceNode` and the declared keys of a
  relation on its `ParameterizedViewRelationNode` (`driverFacts` on each). `ViewCompiler` compiles each
  statement against the view instance of a route and reads the installed
  resources discovered for its tables in that compile.

A series shape change recomputes the driver's lowerings for the extension and
the tables below it. Other changes leave existing kept values valid.

## Authored format

- A `parameterized_table` entry sits beside `table` and `timeseries`. It
  holds `parameters`, a list of names, and one `table` or `timeseries` body.
  `params` on a `table` or `timeseries` entry binds the parameters of the
  table its `from` (or `extend`) names.
- `imports[].tables` accepts a map from the importer's name to
  `{ from, params }` beside the list form. The entry binds the parameters of
  the imported table `from` names.
- An importer that needs another value of an imported table's scalar, such
  as the `frames` scalar of `@core/views/detections` and
  `@core/views/workflows`, takes the abstract table and binds it in its own
  `tables`, or takes a concrete binding the core view names.
- A derivation that defines a name its base defines is an error.

## Construction

`resolveViewNode(document, imports, dialect)` builds views bottom-up. A frame's
view is built from the definition nodes of its own document and the views of
the frames it imports, and never from the frame that imports it. `imports` returns the view of the
frame an import name means in the caller's layer. The frame store passes the
view of `getViewNode(name)`; `FrameViews` builds the views of a document
closure outside a store, for tests and benchmarks.

1. **Imports first.** For each import, `resolveViewNode` asks `imports` for the
   imported frame's view.
2. **Take imported tables.** For each listed table, `resolveViewNode` creates an
   import table whose base is the imported table and whose entry contains the
   import's predicates and scalars. It creates the import table when the import
   adds nothing. A `tables` map entry creates a derivation under the importer's
   name and binds the parameters it declares. Taking a table that remains
   abstract after binding, naming a table the imported view does not expose,
   or binding an undeclared parameter is an error.
3. **Check names.** Each name an import exposes and each local `tables` entry
   name comes from one entry (R7). The check runs before the frame's own
   tables resolve, so a derivation reads the one table the view exposes under
   the name.
4. **Declare and derive local tables.** Each entry in `tables` becomes a
   declaration, or a derivation whose base is the named table of the view. A
   derivation checks R1 and R2 against its base's chain and binds parameters.
5. **Separate abstract tables.** A table with an unbound parameter goes to
   `parameterized` instead of `tables`. A local derivation binds a local one;
   an import's `tables` entry binds an imported one; nothing else reads one.

## Identity and lifetime

- A `ViewNode` holds the document's `ViewDefinitionNode` and the views it
  imports in its body. A definition node lasts as long as its document, or as
  long as a merged document that shares it.
- The frame store keeps one view node per frame in `viewNodes`, so a
  frame has one `ViewNode` per revision however many frames import it. A store
  with local files takes a shared frame's view node from its shared store,
  so local frames reuse the shared tables they import.
- A view node depends on both candidate paths of every frame in its import
  closure and their overlays. An edit to one of those files resolves the
  frame and its importers again.
- Each import table and each derivation is built once per authored entry and
  base, and records the frame document that authored the entry. A view that
  imports a table holds its own import table, whose base is the imported
  view's table. An import table that adds nothing shares its base's
  predicates, scalars, series shape, relation, and lowered measures by
  identity.
- Resolutions in flight are shared between their importers. `ImportWaits`
  records which import each build waits for. A frame that waits for an import
  which already waits for it, directly or through other imports, is a
  `cyclic_frame` error at the import that closes the cycle.
- Building a view traverses the authored definitions eagerly. Parsing,
  classification, and lowering happen on first use.

## Dialect and driver

Each frame store resolves its views for one `ViewDialect`
(`FrameStoreOptions.dialect`): the SQL dialect (`query`) and the measure
lowering (`measures`). A driver holds its view dialect as
`DBDriver.viewDialect`; the ClickHouse package exports `clickhouseViewDialect`
with `lowerMeasures` (`lower_measures.ts`). `ViewRelationNode.lower`,
`ParameterizedViewRelationNode.lower` and `ParameterizedViewNode.lower` take no argument and lower
measures with the relation's dialect. A view node also holds the deployment
settings of its files (`ViewNode.settings`), which a parameterized view carries to
`ViewCompiler` for the cluster name.

## Decisions

- **A view scalar must parse.** A `with` entry, predicate, or series field
  whose text the dialect cannot parse is an error when the table is built,
  not an opaque node. R2 therefore always has a reference set to check.
- **A parameter binds to a constant.** A value is a `literal`, an
  `identifier` of a view-wide binding such as `_host_frame_id`, or an `array`
  of those; a route param is not a parameter value, so every table is concrete
  or abstract by its specification alone, and a resource's definition key
  needs no binding. The packs bind parameters to
  `_host_frame_id` and literals only; a table scoped by a route param derives
  one with the `{Name:String}` placeholder in its `where` (R6), as the
  `@opentelemetry` k8s frames and the `@clickhouse` table and query frames do.
