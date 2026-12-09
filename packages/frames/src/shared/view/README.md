# View

The View module defines the semantic layer on top of raw database tables. A View produces a set of **bindings** — table bindings and scalar bindings — that can be referenced in blocks and queries.

## Concepts

### ViewDefinition

The input: two keyed records — `tables` (direct DB tables) and `imports` (the
tables taken from other frames' views).

```ts
const view: ViewDefinition = {
  tables: {
    // key = CTE alias; `table` (the physical source) defaults to the alias.
    spans: {
      timestamp: 'Timestamp',
      where: "ServiceName != ''",
      with: {
        avg_duration: {
          expression: 'avg(Duration)',
          title: 'Avg Duration',
          format: { duration: 'milliseconds' },
        },
      },
    },
    // `spans` is a sibling alias, so this DERIVES from it: same physical table,
    // inheriting its timestamp/where/scalars and narrowing them further.
    errors: { table: 'spans', where: 'StatusCode = 2' },
  },
};
```

Tables can also be taken from another frame's view via `imports` (keyed by
frame name). `tables` is required and lists the names the import takes, or
maps the importer's names to the imported tables:

```ts
imports: { traces: { tables: ['spans'], where: "ServiceName = 'web'" } };
```

`table` resolves **alias-first**: a name matching another alias in the merged
view _derives_ from it, inheriting that alias's `where`, `timestamp`, and
scalars and refining them. This is how one physical stream is split into
event-typed sub-views without restating the base vocabulary:

```ts
const view: ViewDefinition = {
  imports: { '@opentelemetry/views/logs': { tables: ['logs'] } },
  tables: {
    events: { table: 'logs', where: "ScopeName = 'events'", with: { EventName: '…' } },
    api_requests: { table: 'events', where: "EventName = 'api_request'" },
  },
};
```

A frame document builds a tree of definition nodes from its `view` when it
parses: a `ViewDefinitionNode` with one node per `tables` and `imports` entry
(`document/view_definition_node.ts`, `document/view_relation_definition_node.ts`).
`resolveViewNode` reads those nodes. See the "Definition nodes" section of
[`dev-docs/view-tables.md`](../../../../../dev-docs/view-tables.md).

### ViewNode, ViewRelationNode, and ParameterizedViewRelationNode

`resolveViewNode()` returns the frame's `ViewNode`, with concrete tables keyed by
**alias** in `relations` and abstract tables in `parameterizedRelations`.

- **`ViewNode.relations`**: `Map<string, ViewRelationNode>`. Each table carries its physical `table`, chain predicates (`where` and the combined `predicate` node), `timestamp`, series shape `timeseries`, and `scalars: Map<string, ViewScalarNode>`. Each alias becomes a CTE named by the alias and selecting from its physical `table`.
- **`view.parameterize(scope)`** returns the parameterized view of a route pattern: a `ParameterizedViewNode` with a `ParameterizedViewRelationNode` per table. Each parameterized relation reads its source and shape through its `ViewRelationNode` (`viewRelation`) and holds the route predicates the scope adds, which compare each param's column with a placeholder of the param's name. The view node keeps one parameterized view per scope key, shared by every route whose scope has the same exact key, and a `ViewInvocationNode` binds one route's values into it; each plan binds those values as parameters. `view.unscopedInvocation()` is the invocation of the view under an empty scope chain. The `ParameterizedViewNode` also has `bindings: Map<string, ViewBinding>`: `{ scalar }` for CSEs in the `WITH` clause, `{ placeholder }` for a scalar each plan binds as a parameter (the parameterized view's `_host_frame_id`), `{ external }` for in-memory tables supplied at request time, or `{ param }` for a placeholder value. A query context can add bindings.

Table scalars are `ViewScalarNode`s: a `ViewExpressionScalarNode` or, before a
driver lowers the measure, a `ViewMeasureScalarNode`. Per-table
scalars become `SELECT` items in the table's CTE; top-level scalar bindings
become CSEs.

## Resolution logic

`resolveViewNode(document, imports, dialect, hosted, settings)` builds the view
node of a frame document from its definition nodes and the resolved view nodes
of its imports. The frame store resolves each imported frame first
(`FrameStore.getViewNode`), and each imported table gets an import table
authored by the importing document. See
[`dev-docs/view-tables.md`](../../../../../dev-docs/view-tables.md) for the
object model. Resolution applies these rules:

1. **`imports`** (keyed by frame name) → resolves the document of each imported frame, builds its view, and takes each table the import's `tables` names, with the import's predicates and scalars added. A `tables` map entry derives a table under the importer's name and may bind parameters and set `disable_auto_scope`.
2. **Unique names** → each name comes from one import or one local table. Two imports that expose one name, or a local table whose name an import exposes, are a `duplicate_table` error, even when both reach the same declaration.
3. **`tables`** (keyed by alias) → creates a local table declaration. Its source defaults to the alias, and its `with` expressions become scalar bindings.
4. **Derivations** → a local table whose source names a sibling or an imported table is flattened onto that table. The derived table inherits the base's timestamp and scalars, and adds its own predicates and scalars. Imported tables are resolved in the frame that defines them, so a local alias cannot capture an imported table by matching its physical source name. The compiler checks each table's ancestors against the view before using them to reduce completion and catalog fan-out.

Different aliases may read the same physical table with different filters.

### Conflicts and errors

`resolveViewNode` throws `ViewResolutionError` for unresolvable cases. Notable kinds:

| Kind                     | Cause                                                                       |
| ------------------------ | --------------------------------------------------------------------------- |
| `cyclic_frame`           | Frame imports form a cycle.                                                 |
| `unknown_imported_table` | An import's `tables` names an alias the frame does not export.              |
| `duplicate_table`        | Two imports, or an import and a local table, give the view one name.        |
| `redefined_scalar`       | A derivation or import defines a scalar its base already defines.           |
| `abstract_table`         | A list names an abstract table, or a map entry leaves a parameter unbound.  |
| `cyclic_derived_table`   | Table derivations form a cycle.                                             |
| `malformed_definition`   | A value of the view matches no authored form, or an import lists no tables. |
