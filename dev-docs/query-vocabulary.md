# Macros, inline measures, and queries as view tables

Status: **partly implemented.** The aggregate macros (§3.1) shipped (#2884,
#2898). View tables still declare the `table` and `timeseries` kind keys, and
structured queries still accept the `cse` key, so §3.3 and the deletions in §7
are not implemented. The Terms section defines vocabulary used by other
documents in `dev-docs/`. The proposal (2026-09-03) continues
`query-pipeline.md` (#1049) after its step 11 and the DB API simplification
(#1069 to #1078). It elaborates
steps 12 (macro vocabulary) and 13 (one pack migrated) of that plan and adds
two requests from the same session: measures declared inside a structured
query, and view tables defined as structured queries.

## Terms

These terms name the tiers of authored files, documents and nodes.
[`document-parsing-nodes.md`](document-parsing-nodes.md) describes each tier and its owner.

- **Definition** (`…Definition`): an authored JSON shape in `frames-schema`. `WorkflowDefinition`
  is the exception: it is the resolved workflow with pinned sources, which the definition hash,
  the publication plan and the catalog read. `AuthoredWorkflowDefinition` is the authored form.
- **Source document** (`SourceDocument`): the parse of one text, such as a base file, an overlay,
  a notebook cell or a secret. It holds the value, the source locations, the fragments, the refs
  and the definition node it built.
- **Overlay** (`OverrideDocument`): the source document of a `*.overrides.json` file.
- **Merged document** (`MergedDocument<K>`): one file and its overlays. It holds the merged
  value, the definition node of the file kind and the source documents.
- **Document kind** (`DocumentKind`): the record of a file kind. It holds the root context, the
  key of the map of named entries and the class of the definition node.
- **Route document** (`RouteDocument`): the page or frame document that a route renders.
- **Definition node** (`…DefinitionNode`): a node built at parse from one document. It holds
  query nodes of the store's interning table, and a `use` stays a ref with params.
- **Interning table** (`QueryInterningTable`): one layer of interned query nodes and syntaxes,
  with an optional parent table. A lookup reads the table and then each ancestor.
- **Process table**: the interning table without a parent. It holds the module constants and
  no content of a document, a render or a run. `q.cached` and `q.uncached` are its builders.
- **Store table** (`FrameStore.interning`): the child of the process table that holds the nodes
  of a store's documents, definition nodes and resolved nodes.
- **Mark** (`InternedMark`): one pass over the nodes and syntaxes that the live owners of an
  interning table reach. It stamps each node, syntax and template it visits with its epoch, a
  process-wide counter of 25 bits in the node's key flags, and stops at a stamped one and at a
  node of a table above. A mark deletes nothing.
- **Release** (`QueryInterningTable.release`, `FrameStore.releaseInterned`): a mark followed by
  the deletion of every entry of the table that the mark did not reach. A frame store releases
  its table in an update when an owner left since the latest release. A table releases only
  with its latest mark. A released node stays usable, and an equal body builds a new entry.
- **Interned holder** (`InternedHolder`): an object that keeps query nodes outside the body of a
  query node and passes them to a mark in `markInterned`: each tier node, and the objects that
  a tier node keeps, such as a document, a kept statement compile or a table's specs.
- **Store node host** (`StoreNodeHost`): a node host that is attached to a frame store
  (`FrameStore.attachNodeHost`). The store tells it of each update, and reads the instance nodes
  of its entries when it marks.
- **Layer** (`build.layer`): the interning table whose chain a builder reads.
- **Storage** (`build.storage`): the interning table that stores the nodes a builder creates;
  `null` for uncached builders.
- **Cached builders** (`table.cached`, type `CachedQuery`): return the node of the chain for a
  body, or store a new node in their storage.
- **Uncached builders** (`table.uncached`, type `UncachedQuery`): return the node of the chain
  for a body, or build a node that no table stores. Also called lookups.
- **Level** of an interned node: the number of tables from the process table to the node's
  table. An uncached node has level 0.
- **Parameterized definition node** (`Parameterized…DefinitionNode`): a definition node with
  unbound params. It is a view with `scope.params` or a `partial` template.
- **Parameterized table** (`ViewParameterizedTableDefinitionNode`): the definition node of an
  authored `parameterized_table` entry, a kind of view table. The name follows the authored kind
  and marks no unbound route or template params.
- **Template**: the `*.templates.json` file kind and its `reference` and `partial` entries. A
  `…TemplateNode` is the node of one entry: a definition node for a `reference` and a
  parameterized definition node for a `partial`.
- **Entry**, **resolved entry**: an entry is a named entry of a resources, connectors or
  workflows file. A resolved entry has its `use` expanded and the deployment's overrides applied
  (`ResolvedResourceEntry`, `ResolvedConnectorEntry`).
- **Resolved node** (`…Node`): a node built across documents with the dialect and the deployment
  settings. The resolved nodes are `ViewNode`, `ViewRelationNode`, `ViewScalarNode`,
  `ResourceNode` and `WorkflowNode`. The frame store keeps each `ViewNode` and the
  `WorkflowNode`s of each workflows file in a leased entry and disposes them.
- **View table**, **relation**: a view table is an authored `view.tables` entry. A relation is a
  table or import entry of a resolved view (`ViewRelationNode`).
- **Scope** (`ViewScope`): the record of a route pattern. It holds the compared params with their
  columns, the placeholder-only names, the inherited `scope.where` nodes and a key.
- **Parameterized node** (`Parameterized…Node`): a resolved node under a scope with its params
  unbound. The parameterized nodes are `ParameterizedViewNode` and
  `ParameterizedViewRelationNode`. A **bound relation** is a `ParameterizedViewRelationNode` with
  the values of one host route inlined as literals, which resources read.
- **Invocation** (`…InvocationNode`): a parameterized node and the values of its params. The
  invocation nodes are `ViewInvocationNode` (values: `ViewInvocationValues`),
  `WorkflowInvocationNode` and `QueryInvocationNode`.
- **Unscoped invocation**, **empty view**: `ViewNode.unscopedInvocation()` is the invocation of a
  view that no route addresses. The empty view has no view node and no relations
  (`emptyParameterizedView()`, `emptyViewInvocation()`, `emptyViewInstance()`). A statement
  without a frame and a workflow without a host frame read it. A `PageRenderHost` owns the
  instance that its standalone runtimes read.
- **Instance** (`…InstanceNode`): a node built at first use with one owner. The instance nodes
  are `ViewInstanceNode`, `PageInstanceNode` and `WorkflowInstanceNode`.
- **Node host** (`NodeHost`), **hosted node** (`HostedNode`): a node host is an object that owns
  nodes and caches and disposes them (`@noemata/std/node_host.ts`). A hosted node holds its node
  host, and a read that would build a kept value of a disposed hosted node throws
  `NodeHostDisposedError`. The hosted nodes are the instance nodes and the resolved nodes
  `ViewNode`, `ParameterizedViewNode`, `ResourceNode` and `WorkflowNode`. A node host is not a
  host frame: "host frame" and "host route" name the frame above a workflows or resources file.
- **Resolved node host** (`ResolvedNodeHost`): the node host of the resolved tier of one frame
  store and its `shared` member. The store holds it and disposes it in `FrameStore.dispose()`.
- **Process host** (`PROCESS_HOST`): the node host of the nodes that module constants hold,
  such as the empty view. No code disposes it.
- **View lookup host** (`ViewLookupHost`): the node host of the view instances that a lookup or
  a command builds outside a page render and a workflow run. Its lifetime is the lookup or the
  command.
- **Workflow runtime host** (`WorkflowRuntimeHost`): the node host of the view instances and
  workflow instances that workflow runs read.
- **Page render host** (`PageRenderHost`): the node host of the page renders of one frame store
  on one engine, and their `FrameResolver`. It owns the page instance and the view instance of
  each route in its route cache.
- **Entry**, **lease**, **retire** (`NodeHostEntry`): an entry is one value of a cache of a node
  host. A lease is the `Disposable` that a reader holds while it reads the value. The host
  retires an entry to take it out of service, and the value is disposed when the last lease is
  released. A lease reads whether its entry was retired (`NodeHostLease.retired`). A disposed
  entry holds no value. A
  `PageRuntimeLease` is a page runtime with the lease on its route cache entry, and
  a `WorkflowInstanceLease` is a workflow instance with the lease on its entry. The frame store
  keeps its view nodes and workflows files in entries too. A **store lease** is the lease that
  an instance entry of a node host holds on the store entry of the resolved node it was built
  from (`FrameStore.leaseView`, `FrameStore.leaseWorkflow`). A request for one has three
  outcomes (`ResolvedNodeLease`): the lease, `'retired'` for a node whose entry an update
  retired, and `'unheld'` for a node that the store holds in no entry.
- **Detection nodes**: `DetectionNode` and its subclasses are the lowered form of a detection
  definition, which a `WorkflowDefinitionNode` keeps. `DetectionStepNode` and the
  `DetectionInstanceNode` subclasses are the lowered detect step, which a `WorkflowInstanceNode`
  keeps per dialect. They are kept values of those nodes and belong to no tier.
- **Instance statement** (`InstanceStatement`): a statement that an instance node builds once and
  runs in every run, with the prepared form of its compile (`PreparedStatement`). A detection
  instance node that its detect step keeps holds one for each alert transition statement, each
  alert projection and each emit projection. A statement that a run builds is a query node, and
  no compile of it is prepared.
- **Host route**: the concrete route of a frame that hosts a workflows or resources file.
  `ViewInstanceRoute` is the host route record of a `ViewInstanceNode`.
- **Frame instance** (`FrameInstanceNode`), **root frame** (`RootFrame`): a frame instance is an
  instance node that expressions evaluate under (`PageInstanceNode`, `WorkflowInstanceNode`). The
  root frame is the interface `{ route, pageId, local }` that the root of a render or a run
  satisfies.
- **Frame runtime** (`FrameRuntime`, `PageRuntime`): the pair `{ engine, frame }` that a render
  or a run reads from its context.
- **View dialect** (`ViewDialect`), **view compiler** (`ViewCompiler`): the view dialect is the
  query dialect with the measure lowering of the database package. The view compiler is the
  engine's compiler of statements against a view instance.
- **Verbs**:
  - **Parse** a text into a source document.
  - **Merge** a base value and an overlay value.
  - **Resolve** definition nodes into a resolved node (`resolveViewNode`).
  - **Parameterize** a resolved node under a scope (`ViewNode.parameterize`).
  - **Bind** values into an invocation.
  - **Lower** measures into expressions.
  - **Compile** a statement against a view instance.
- **Run parameters**: the window, the clock, the filters and the workflow state. No node keeps
  them.

## 1. What we are building

Noemata has two authored query surfaces that compile to the same SQL shape:

- A **view table** (`view.tables.<alias>`) is a scan of one physical table
  with a `where`, a set of named scalars and measures in `with`, and the
  series vocabulary (`timestamp`, `identity`, `accumulation_start`,
  `disable_auto_scope`). The compiler emits it as
  `SELECT *, <scalars> FROM <physical> WHERE <where>` and promotes its
  aggregate scalars to top-level `WITH` entries.
- A **structured query** (`@expr/query`, `@expr/timeseries_query`, and the
  `cte` bodies and `from` positions inside them) is a select with `with`,
  `select`, `from`, one join, `where`, `group_by`, `order_by` and `limit`,
  where any value position may hold an `@expr/*` expression.

This plan makes them one surface in three steps, each shippable on its own:

1. **Aggregate macros** (`count`, `count_distinct`, `ratio`, `quantile`,
   `last`) become select values, joining the time macros in the one
   `QueryMacro` catalogue.
2. **Measures become select values and `with` entries of a structured
   query.** A query level that declares a measure, or the series vocabulary,
   contributes an anonymous view table to its own compile.
3. **A view table body may be a structured query.** `view.tables.<alias>`
   takes the structured query clauses beside the view vocabulary, and the
   `table` / `timeseries` kind keys go.

The principle behind all three: a view table is a query of a fixed shape plus
vocabulary, and a structured query level is a query plus (after step 2) the
same vocabulary. Both compile to one `ViewTableSpec`, and every scan-shaped
body keeps rendering the SQL it renders today.

## 2. Today

- `DynamicStructuredQuery<T, TValue, TNode>` (`packages/sql/src/shared/structured_query.ts`):
  `with` holds `{ cse: <value> }` or `{ cte: <query> }` entries; a select item
  is a value expression or `{ as: { <alias>: <value> | [<value>, { over }] } }`,
  and `order_by`'s name map is `{ by: { <column>: <direction> } }` — both
  behind a key, so a bare object in either position is a value expression and
  no name is reserved. `TNode` widens every value position by a pre-built
  `QueryExpressionNode`; it defaults to `never` and is in no schema, so only
  internal callers spell one. `structuredQueryToNode` lowers the whole thing to
  a `QuerySelectNode`; `@expr/timeseries_query` prepends the bucket dimension
  to `group_by` (`prependMissingGroupByDimensions`).
- `ViewTableDefinition` (`packages/frames-schema/src/view/view_definition.ts`)
  is `{ table: ViewPlainTable } | { timeseries: ViewTimeseriesTable }`. Both
  share `from` (defaults to the alias; a sibling alias is a derivation, a
  `{ extend }` inherits a sample's shape), `where`, `with`, and
  `disable_auto_scope`. A timeseries table adds `timestamp`, `identity` and
  `accumulation_start`, and only its `with` admits measures. The packs hold
  122 `table` entries, 17 `timeseries`, 7 `extend`, 2 `cte` and no `cse`.
- `ViewSpec { tables: Map<alias, ViewTableSpec { table, where?, scalars,
aggregates, unnarrowable }> }` (`packages/sql/src/shared/compile/view_spec.ts`)
  is what the compiler reads. `buildViewSpec` (frames) classifies each scalar
  from its tree. `compileQuery` compiles nested levels through
  `CompileOptions.levels(context)`, promotes the sole `FROM` table's
  aggregates, narrows its scan, and assembles a `TableProjection` per table.
- Measures (`packages/frames-schema/src/view/measure/measure.ts`) are
  `counter | level | rate | distribution | quantile | observations | mean |
minimum | maximum`. `validateViewMeasures` checks them at author time
  against the table's shape; the `measures` entry of the view's `ViewDialect` (ClickHouse:
  `lowerMeasures` in `lower_measures.ts`) emits the helper scalars and the reading per measure.
- `QueryMacro` is `time_bucket | timerange | timestamp | time_interval`;
  `QueryMacroNode.lower(context)` returns the expression it stands for.

## 3. The authored surface

### 3.1 Aggregate macros

A select value may be an aggregate macro, a bare external variant beside the
value expression and the windowed tuple:

```json
{
  "select": [
    "ServiceName",
    {
      "as": {
        "Requests": { "count": {} },
        "Errors": { "count": { "where": "StatusCode = 'STATUS_CODE_ERROR'" } },
        "ErrorRatio": { "ratio": { "of": "Errors", "to": "Requests" } },
        "Callers": { "count_distinct": { "of": "ParentServiceName" } },
        "P95": { "quantile": { "of": "Duration", "at": 0.95 } },
        "LastSeen": { "last": { "of": "Timestamp" } }
      }
    }
  ],
  "from": "spans",
  "group_by": "ServiceName"
}
```

- `count`, `count_distinct` and `quantile` take an optional `where`; the
  expansion is an `aggregate_call` with that predicate as its `filter`, so
  scan narrowing reads it exactly as it reads a measure's scope or a user's
  `countIf` today. The ClickHouse dialect prints the `-If` combinator.
- `ratio` names two siblings (`of`, `to`) by their output alias, or takes
  value expressions. Sibling names resolve at lowering, in
  `structuredQueryToNode`, because the macro needs the sibling's node. The
  expansion is `of / to` with a zero `to` yielding NULL (ClickHouse:
  `of / nullIf(to, 0)`), so a ratio over an empty group is absent rather
  than infinite.
- `last` expands to `argMax(of, by)`; `by` defaults to the level's
  `timestamp` (the `from` table's, or the level's own field from §3.2).
- A macro may appear anywhere a select value may, including inside a
  windowed tuple and in `order_by` tuples. It may not appear in `where`
  (`having` is out of scope for this plan).

The five names were checked against the 511 select aliases in the packs and
collide with none. `quantile` also names a measure kind; §5 rules on that.

### 3.2 Measures in a structured query

A select value may also be a measure, and so may a `with` entry:

```json
{
  "@expr/timeseries_query": {
    "from": "metrics_sum",
    "identity": ["HostName", "MetricName", "Attributes"],
    "with": {
      "Latency": {
        "distribution": {
          "buckets": "BucketCounts",
          "bounds": "ExplicitBounds",
          "temporality": "cumulative",
          "where": "MetricName = 'http.server.duration'"
        }
      }
    },
    "select": [
      "HostName",
      {
        "as": {
          "NetRx": {
            "counter": {
              "value": "Value",
              "temporality": "cumulative",
              "where": "MetricName = 'system.network.io' AND Attributes['direction'] = 'receive'"
            }
          },
          "NetRxRate": { "rate": { "of": "NetRx", "format": "bytes" } },
          "P95": { "quantile": { "of": "Latency", "at": 0.95 } },
          "TxRate": {
            "rate": {
              "of": {
                "counter": {
                  "value": "Value",
                  "temporality": "cumulative",
                  "where": "MetricName = 'system.network.io' AND Attributes['direction'] = 'transmit'"
                }
              },
              "format": "bytes"
            }
          }
        }
      }
    ],
    "group_by": "HostName"
  }
}
```

Rules:

- **A measure in select position is aliased**, under `as`. The alias is the
  output column, the name a sibling `rate` or `quantile` refers to, and the
  name the measure's `title` and `format` attach to. The bare one-key form
  (`{ "counter": … }` as a select item) is rejected.
- **`of` takes a name or an inline measure.** A `rate` may inline its
  counter and a distribution reading may inline its distribution. Two inline
  declarations with the same structural key share one set of helper scalars,
  which is the dedupe `lowerMeasures` applies to identical helper text
  today. A `distribution` yields no column, so on its own it lives in `with`.
- **`with` entries are scalars, measures, or CTEs.** A `with` entry that is
  a value expression is a scalar of the level, which is what `cse` expressed;
  the `cse` key goes (§7). `{ cte: … }` is unchanged.
- **`identity`, `timestamp` and `accumulation_start` are level fields.**
  They describe the series shape of the level's `from`, which a measure reads
  and never owns. When the `from` is a timeseries view table they are
  inherited and may be omitted; when it is a plain table or a nested query
  they are required by any measure whose requirements name them
  (`measureRequirements`: a cumulative counter or a latest level needs the
  series key and sample time, a rate needs its counter, a reading needs its
  distribution). Validation runs at the query level with a resolver for the
  inherited shape, so the author-time error is the same one a view table
  gets.
- **`@expr/query` may hold a measure too.** The bucket prepend is what
  `@expr/timeseries_query` adds, and a measure does not require a bucket
  (a total over the window is a valid reading of a delta counter).
- **The level's own `where` stays on the level.** A measure's `where` is its
  scope and feeds narrowing; the level's `where` filters the rows the level
  reads, as today.

### 3.3 View tables as structured queries

`view.tables.<alias>` takes the structured query clauses beside the
vocabulary, and the kind key goes:

```json
{
  "tables": {
    "spans": {
      "from": "otel_traces",
      "where": "SpanKind = 'SPAN_KIND_SERVER'",
      "timestamp": "Timestamp",
      "with": { "IsError": "StatusCode = 'STATUS_CODE_ERROR'" }
    },
    "service_calls": {
      "select": [
        "ServiceName",
        { "as": { "Callee": { "identifier": "peer.ServiceName" }, "Calls": { "count": {} } } }
      ],
      "from": "spans",
      "inner_join": { "from": "spans", "as": "peer", "on": "spans.SpanId = peer.ParentSpanId" },
      "group_by": ["ServiceName", "Callee"],
      "timestamp": "max(Timestamp)"
    },
    "net": {
      "from": "metrics_sum",
      "timestamp": "TimeUnix",
      "identity": ["HostName", "MetricName", "Attributes"],
      "with": {
        "NetRx": {
          "counter": {
            "value": "Value",
            "temporality": "cumulative",
            "where": "MetricName = 'system.network.io'"
          }
        },
        "NetRxRate": { "rate": { "of": "NetRx", "format": "bytes" } }
      }
    }
  }
}
```

- A body with no `select` and no join is **scan-shaped**: the alias-or-`from`
  scan, `where`, `with`, and the vocabulary, which is every one of the 139
  pack entries today. Its compiled SQL is byte-identical to today's.
- A body with a `select`, a join, a `group_by`, an `order_by`, a `limit`, or
  a `with.<name>.cte` is **query-shaped**. It compiles to a derived table and
  contributes its output columns as the table's columns.
- `from` still defaults to the alias and resolves alias-first. Deriving from
  a scan-shaped sibling flattens as today (`resolveDerivedContributions`);
  deriving from a query-shaped sibling nests the sibling as a subquery.
- `{ extend }` is unchanged and applies to scan-shaped bodies only, since it
  inherits a physical sample's shape field-wise.
- Bodies are static: no `@expr/*` values and no tagged nested levels. A view
  is compiled once per instance and has no block runtime to evaluate an
  expression against. The body type is the existing static `StructuredQuery`
  (`DynamicStructuredQuery<undefined>`), whose value slots hold text only.
- A measure is admitted wherever a `with` entry or select value is, on any
  body whose shape supplies the requirements, so the "measures only on
  timeseries tables" restriction goes with the kind key.
- Overrides stay partial and field-wise over the same shape.

## 4. Compilation

### 4.1 One spec for both surfaces

`ViewTableSpec` gains a source variant:

```ts
interface ViewTableSpec {
  source: { scan: { table: string; where?: QueryExpressionNode } } | { query: QuerySelectNode };
  scalars: Map<string, ViewScalarSpec>;
  aggregates: Map<string, ViewAggregateSpec>;
  unnarrowable: ReadonlySet<string> | undefined;
}
```

`TableProjection` follows it: a scan emits `SELECT *, <scalars> FROM <table>
WHERE <where>` as today, and a query emits `SELECT *, <scalars> FROM (<query>)`.
The passes that read a physical table read the `scan` arm only: narrowing,
`table_scan_facts.ts` (text indexes), `AliasCapturesPhysicalTableError`, and
the flat `compileTableSchemaQuery` probe. A query-shaped table is never
narrowed (its rows are already the query's) and never promoted into (its
aggregates are its own select items). A table CTE that reads a sibling table
CTE must come after it in the `WITH` prelude; `with_entries.ts` emits entries
in the order it is given, so the assembly sorts table projections by
dependency before handing them over.

### 4.2 A query level contributes an anonymous table

For step 2, nothing in `@noemata/sql` changes beyond the `with` entry and
select value types. The frames lowering (`lowerQueryExpression`) does the
work:

1. It walks the level's `with` entries and select items. Each measure becomes
   a scalar on an anonymous view table under its alias. The select item is
   replaced by an identifier reference to that alias. Each scalar-valued
   `with` entry becomes a scalar on the same table.
2. The table derives from the level's `from` alias: it inherits the
   alias's physical table, `where`, route scoping, `timestamp`, `identity`
   and scalars, and the level's own `identity` / `timestamp` /
   `accumulation_start` override them. A `from` that is a nested query is the
   table's `query` source (§4.1), which is the one place step 2 needs the
   source variant; until step 4 lands, a measure over a nested `from` is
   rejected at validation.
3. The table rides on the level's render context, in a `tables` field
   beside the `bindings` that `DBQueryContext` already carries, and
   `levelSpec` merges it into the level's `ViewSpec`.
   `QueryCompiler.specFor(context)` lowers the table's measures through
   `ParameterizedViewRelationNode.lower` per compile, as it
   lowers the view's own measures at construction today.
4. The level's `from` is rewritten to the anonymous alias, so the compiler's
   existing sole-`FROM` promotion and narrowing apply to it unchanged.

`validateViewMeasures` runs over the same table at lowering, with the
inherited shape resolved, and reports on the expression's path.

Two shared helpers fall out of this and replace duplicated code: one that
flattens a compiled binding's scalars into `ViewScalarSpec`s (the view path
and the level path both need it), and one that derives a binding from a
parent alias (the view derivation and the level derivation are the same
operation).

### 4.3 Macro expansion

`expandMacro` gains the five aggregate macros. `BaseQueryDialect` expands them
structurally: `count` to `aggregate_call('count', [], filter)`,
`count_distinct` to the same with the distinct quantifier, `quantile` to a
parametric call, `last` to `argMax`, and `ratio` to a division of two
sibling nodes. The ClickHouse dialect overrides nothing; the printer already
spells `-If` and `-Distinct` for a filtered or distinct `aggregate_call`.
Sibling resolution for `ratio` happens in `structuredQueryToNode`, which sees
the whole select list; the macro node it emits carries the resolved sibling
nodes rather than the names.

### 4.4 Metadata

`createViewMetadata` keys everything on the physical table today. A
query-shaped table needs three query branches:

- `columnNames(alias)` answers from the body's select list (a `*` item
  expands through the `from`'s own columns), plus the table's scalars.
- `check(alias)` sends the derived table as the statement, deduped by the
  same statement key as a scan.
- `values` and `columns` lookups run over the derived table with the
  timerange bound applied inside it, so a distinct-value lookup over a
  query-shaped table never scans full history.

Scan-shaped tables are untouched.

### 4.5 Runtime consumers of `view.tables`

`scopeToParams` (route scoping into a table's `where`),
`createViewTableColumns`, and the filters that read a table's `timestamp` read
the vocabulary fields off the unified shape. None of them reads the kind key
for anything but the vocabulary, so dropping it is a mechanical edit at each
site.

## 5. Rulings

Each of these was raised in the session that produced this document. The
recommendation is first; the alternative follows.

1. **Where the query context lands on a query-shaped view table.** Inside the
   body, on its scan (recommended): the timerange macro and the context
   filters are ANDed into the innermost physical scan, so the derived table
   reads bounded rows and the outer projection stays a plain `SELECT *`.
   Alternative: on the wrap, which is one filter site but scans the whole
   physical table before the derived table's aggregate.
2. **The `table` / `timeseries` kind key.** Dropped (recommended): the
   vocabulary fields say what the body is, and the closed schema still
   rejects a stray key. Alternative: keep the kind key as a
   discriminator for autocompletion; this costs every scan-shaped entry a
   level of nesting for a fact the fields already carry.
3. **Deriving from a query-shaped sibling.** Nest it as a subquery
   (recommended): the derivation's `where` and scalars apply to the
   sibling's output columns, which is what an author reading the alias
   expects. Alternative: flatten by merging the clauses, which changes the
   sibling's grouping semantics when the derivation adds a `where`.
4. **View-table bodies are static.** No `@expr/*` values and no tagged
   levels in a view table body (recommended, §3.3). A block that needs a
   runtime value in its relation writes a structured query with a `from`
   over the view table.
5. **Naming a timeseries.** A view table with `identity` is a timeseries
   table; a block query that buckets is `@expr/timeseries_query`. The two
   names stay as they are (recommended): the view vocabulary field says
   what the series is keyed by, and the expression tag says the result is
   bucketed. Alternative: a `timeseries` field on the query, which would
   duplicate the tag.
6. **One `quantile`.** The measure kind `quantile` (a reading off a
   distribution) and the aggregate macro `quantile` (over a column) share a
   name and a shape (`of`, `at`). Keep one variant (recommended): `of`
   resolves declared names before columns, which is the rule every scalar
   position already follows, so an `of` that names a declared distribution
   is the histogram reading and any other `of` is `quantile(at)(of)` over
   the level's rows. Alternative: rename the macro to `percentile`, which
   avoids the resolution rule at the cost of two names for one idea.
7. **`cse` folds into the scalar entry.** A `with` entry whose value is a
   value expression is a scalar of the level, and `{ cse: … }` goes
   (recommended, §3.2; no pack writes one). Alternative: keep `cse` as the
   explicit spelling and admit bare values beside it, which gives two
   spellings for one entry.
8. **Measures in select position are aliased.** Recommended, §3.2. The
   alternative (admitting `{ counter: … }` bare with a generated name) has
   no output name for a sibling `rate` to refer to.

## 6. The PR sequence

Each PR lands on `main` green on its own, gated by `pnpm all`, the affected
unit tests, the integration suites, and `validate` against
`projects/dev-ws`. The gate for any PR that touches rendered SQL is the
semantic one from `query-pipeline.md` §4.2: every scan-shaped pack entry
renders the same statement before and after.

1. **Aggregate macros** (plan step 12). `QueryMacro` gains the five variants;
   `expandMacro` in the base dialect; the select value and order-by tuple
   schemas admit a macro; `structuredQueryToNode` resolves `ratio` siblings.
   Gate: one pack frame's hand-written `countIf` / `count() / count()`
   rewritten onto macros renders the same ClickHouse AST.
2. **Measures in a structured query** (§3.2, §4.2). The block-side query
   schema gains `identity`, `timestamp` and `accumulation_start`; the `with`
   entry and select value slots widen to measures through a bound slot; the
   lowering hoists them onto an anonymous binding on the level context;
   `levelSpec` merges it; validation runs at the query level. The
   `cse` key goes. Gate: one pack measure rewritten inline, compared with its
   view-declared twin by `validate` on live data.
3. **Inline `of`.** `rate.of` and the distribution readings' `of` admit an
   inline measure with structural dedupe. Small; may fold into PR 2.
4. **`ViewTableSpec.source`** (§4.1) in `@noemata/sql`: the variant, the two
   `TableProjection` emissions, the scan-only guards, the CTE ordering.
   No frames change; every existing spec is a `scan`.
5. **View tables as structured queries** (§3.3, §4.5): the definition
   schema without kind keys, query-shaped bodies, nested derivation,
   overrides, the runtime consumers, validation, the docs
   (`frames/views.md`, `frames/measures.md`, the view README, the
   `noemata-overview` skill).
6. **Metadata for query-shaped tables** (§4.4).
7. **One pack migrated** (plan step 13): `opentelemetry` frames and measures
   rewritten onto macros and inline measures where that reads better, then
   the `toUInt32(…)` cleanup across all packs.

PRs 2 and 5 are the large ones. PRs 1, 3, 4 and 6 are contained.

## 7. What is deleted

- `ViewTableDefinition`'s `{ table }` / `{ timeseries }` kind keys, with
  `ViewPlainTable`, `ViewTimeseriesRoot` and `ViewTimeseriesExtension`
  collapsing into one table body type.
- The `ViewScalarExpression` / `ViewTimeseriesScalar` split: one `with`
  entry type admits a scalar, a measure, or a CTE everywhere.
- `QueryCSE` and the `cse` key on structured queries.
- The "measures only on timeseries tables" validation branch.
- `viewTableSource` and every consumer that switches on the kind key.

## 8. What is still open

- **`having`.** A macro in a `where` needs a `having` clause the structured
  query does not have. Out of scope here; the macro schema rejects the
  position.
- **Autocompletion inside a query-level measure.** The editor's completion
  resolves columns against the level's `from`; a measure's `value` and
  `where` are new positions for it. Known gap after PR 2, closed in PR 6
  when the metadata learns query-shaped tables.
- **A measure over a nested `from`** (a query in `from`) is rejected until
  PR 4 gives the anonymous binding a `query` source.
