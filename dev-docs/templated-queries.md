# Templated queries

Runtime queries share template bodies across invocations, and the values that vary between
renders and runs enter as slot values, level contexts or parameters. The template API is in
[`query-templates.md`](../packages/dev-docs/content/query-templates.md); the compile is in
[`query-node-compilation.md`](query-node-compilation.md), and view tables and their nodes are in
[`view-tables.md`](view-tables.md).

## 1. Expectations

- A query template without slots is parsed and analysed once.
- Changing the time range is cheap for compilation, planning and rendering: the window values are
  parameters, and an instance statement executes its prepared plan when its compile reads repeat.
- Only the resources that are enabled and reachable for the current view and table are evaluated.

## 2. Representation

- `bind` returns a `QueryInvocationNode` (kind `invocation`) that holds the template, the prepared
  body every invocation shares, and the slot values in declaration order. Each slot in the
  prepared body is a node of kind `slot`, identified by index and type. Readers resolve slots
  through the invocation's arguments (`NodeContext`, `NodeRead`), so no bound tree is built.
- A slot resolves against the innermost entered invocation whose template declares it. Because
  `compose` flattens during preparation, an inner invocation may hold an outer slot as a value;
  the lookup follows the chain of entered invocations.
- Slot values are nodes. A caller that binds a number or string constructs and owns the literal
  node, such as `q.uncached.number(ms)` for an occurrence end. A compile reads a literal slot that
  holds a literal as an open slot, so invocations that differ only in literals share a compiled
  tree and SQL text.
- Binding a template to another template's invocation creates one node. A join chain over N
  readings uses one two-relation template, bound N − 1 times over one shared body. Use `compose`
  to define templates from other templates.
- A level's `context` slot holds its `QueryRenderContext`. A level reads its context as a
  `LevelShape`: the window mode and placeholder suffix, whether the level has a time range, the
  bucket unit, the filters and the bindings. The window values (computed from the bounds after
  `selectedEnd` and `transform` apply), the filter values, the `{ param }` values,
  `_time_interval` and `_time_bucket_count` are plan parameters named under the level's suffix, so
  one level spec serves every window of a shape.
- A filter reads as its skeleton, with each scalar `param` value and each string literal that a
  comparison, `IN` or `LIKE` reads as a placeholder that the plan binds. Number literals and
  function arguments stay in the skeleton, because their position may need a constant of the
  literal's own type. `LevelFilters` builds the skeletons of a filter list once, at the first
  filtered level of a compile.
- Nested levels of a template's prepared body compile through the template's level template
  (`TemplateLevels`), and ClickHouse macro expansions print and plan through module-level templates
  of their operands; see [`query-node-compilation.md`](query-node-compilation.md).

## 3. Ownership

Construct each node once at the owner whose lifetime matches the node. Reuse comes from these
owners only; there is no string-keyed cache and no map keyed by objects the map does not own.

- **Module level.** Fixed compiler syntax, the statement templates of the detections and the alert
  machine, and the macro expansion templates are module constants built with `q.cached` and
  `q.template`.
- **Documents.** `q.cached.syntax.<position>(text)` returns one leaf per position and SQL text for
  the process, over one `QuerySyntax` that keeps each dialect's reading of the text. A document
  wraps each occurrence of authored text in an `AuthoredExpressionNode` with the document pointer,
  so a walk locates an error at a shared leaf through the enclosing authored node. A frame document
  builds the definition tree of its view when it parses: a `ViewDefinitionNode` with a node for each
  `tables` and `imports` entry, which hold the authored nodes (see
  [`view-tables.md`](view-tables.md)). Every
  `SourceDocument` builds a query definition node for each fragment whose compiler runs a query
  when the document parses, and holds the nodes on its `DocumentDefinitionNode`
  (`PageDefinitionNode` for a page). The classes are `QueryDefinitionNode`
  (`query_definition_node.ts`) for the query expressions, `@expr/grouping_set` and the expressions
  that list a table, and `PairedQueryDefinitionNode` for `@expr/paired_query`;
  `query_definitions.ts` lists the expression types and their families. A `QueryDefinitionNode`
  stores its expression type and the fragment object the document holds, and the node modules
  import no walking, lowering or planning code. A `QueryDefinitionNode` keeps
  the query expression it runs, that expression's walk, the lowerings of the walk's skeleton and
  the `AuthoredStructuredQueryNode` that a pipeline runs. Each is computed on the first evaluation
  by the function the reader passes (`query_definition_lowering.ts`,
  `authored_structured_query_node.ts`); a level with SQL text lowers to the parse of its interned
  statement. An expression whose `select`, `where`, `group_by`, `order_by` or `limit` holds an
  `@expr/*` value is lowered from each reconstruction. A merged document holds the node of the
  base or overlay document for each query fragment that survives the merge. An evaluation whose
  input is not a fragment of a document of its runtime, such as a template body with substituted
  parameters or an operator step that receives its relation, builds a query node without a
  definition node (`authoredQueryNode`) and keeps it with the expression instance. That node
  keeps its own walk and lowerings. A resources, connectors or workflows document builds one
  definition node per entry and one node per template of its own kind. A templates document
  builds one node per template under `templates.resources`, `templates.connectors` and
  `templates.workflows` (`ResourceDefinitionNode`, `ConnectorDefinitionNode`,
  `WorkflowDefinitionNode` and their `Parameterized…` classes). The definition node of the
  file kind holds these nodes beside the query definition nodes (`ResourcesFileDefinitionNode`,
  `ConnectorsFileDefinitionNode`, `WorkflowsFileDefinitionNode`, `TemplatesFileDefinitionNode`;
  `defineEntries`). Frame and page documents build none of these nodes. A definition node keeps what its document alone establishes, such as the
  parsed `use` of an entry, the parts of a resource without expressions, the lowered detection of
  a workflow, the validity of a template, and the checked parameter schema of a `partial`
  template with its compiled validator. The node modules import no schema, validator or lowering
  code: a reader passes the function that computes a fact. `usedTemplate`
  (`templates/used_template.ts`) finds and validates the template node that an entry's `use`
  names, for every kind, and `boundUseParameters` binds the params of the use. An overlay merge
  keeps the base document's node of each entry and template that the overlay leaves unchanged.
- **Blocks.** A block that wraps a relation in a query holds a module-level `QueryDefinitionNode`
  as the shape of that query (`unboundQueryShape`: `IDENTITY_SHAPE`, `ROWS_SHAPE`,
  `FIRST_ROW_SHAPE`). Each run over a relation expression builds an `AuthoredStructuredQueryNode`
  with the shape as its origin, which keeps its own walk and reads the shape's lowerings. A run
  over any other relation builds a node without an origin, which keeps its own lowerings.
- **The store.** `FrameStore` loads views through `viewNodes` (a `FileDependentCache` keyed by
  frame document id) with a cycle guard. Each `ViewNode` keeps one parameterized view
  (`ParameterizedViewNode`) per scope key (`ViewNode.parameterize`). A `ViewInvocationNode` binds a
  parameterized view to one route's values; it is
  the only node a route adds, so every route of one pattern compiles against the same view, tables
  and specs, and each plan binds the route's values as parameters.
- **Workflows.** A workflows document builds one `WorkflowDefinitionNode` per entry when it
  parses, and the constructor lowers nothing. The node of an entry with an `execute` keeps the
  lowered detection and the runtime settings that hold no expression from the first read
  (`workflowDetectionStep` in `workflow_detection_step.ts`). The reader passes the lowering
  function to the node, so the node modules import no detection code and a document that is only
  parsed loads none. The node of an entry with a `use` holds the template ref and the params. An
  overlay merge keeps the base document's node of each entry that the overlay leaves unchanged.
  The node of a changed entry reads the lowered detection of the base's node when the overlay
  leaves the `execute` unchanged. When the store loads a workflows file, it creates one
  `WorkflowNode` per workflow. The resolved workflow holds the definition with its template
  use expanded and its template sources, connectors and secrets pinned, the template documents,
  and the node that the workflow executes. A workflow with an `execute` executes the node of its
  entry. A use of a `reference` template executes the template's `WorkflowDefinitionNode`. A use
  of a `partial` template executes a `WorkflowInvocationNode`, which holds the template's
  `ParameterizedWorkflowDefinitionNode` and the params of the use. Every use of one template
  reads the template's execute and its one detection node. From the first read, an invocation
  keeps the detection settings that read a param and the parts those settings fix; settings that
  hold no expression are resolved once on the template's node. A
  `WorkflowRuntimeHost` keeps one `WorkflowInstanceNode` per workflow, and a run reads it through
  a lease (`WorkflowRuntimeHost.lease`). The instance node holds the resolved workflow and the
  view instance of the host frame. On the first run under a dialect it builds the instance node of the detect
  step of a detection execute (`detectStepOf`); the
  detect step's `DetectionInstanceNode` binds the detection's evaluation, alert and emit statements
  from module templates when it is constructed. A run builds its occurrence literals and one
  invocation per statement. Values a run reads as parameters, such as an alert transition's
  occurrence end, workflow ref and record prefix (`TRANSITION_PARAMETERS`), travel with the root
  context, so every run compiles the same invocation.
- **Instance statements.** An instance statement holds a statement that an instance node builds
  once and keeps one prepared form of its compile (`PreparedStatement`), keyed by what the
  compile read (`CompileReads`).
- **Node queries.** A `StructuredNodeQueryNode` holds what every run shares: its levels,
  statement, settings and fixed tables. A run passes its own tables, level options and statement
  arguments beside the node to `@expr/node_query`.
- **The engine and driver.** `ViewCompiler` binds `_deployment_name` and `_cluster_name` from the
  driver after every other value, and keeps both on the `ViewInstanceNode`. Besides resource discovery, the engine keeps three results
  outside nodes: the external table upload, the column probe and the query result cache.

## 4. Decisions

- **A slot is a node kind.** Walks, rewrites and keys treat it like any node, and a consumer that
  lacks a `slot` case fails on it.
- **A new invocation node per occurrence is acceptable** when it is the only new node. Branching a
  view instance for a scope, or an invocation for a window, keeps the structural sharing below it.
- **The window is a set of parameters.** Level contexts on select nodes carry the level's shape
  and values; the compile reads the shape and binds the values.
- **Resources are read on the compile's choice list.** A compile records the discovered resources
  node of each table it reads, and a prepared statement is executed again only while those nodes
  are the same. A rediscovery leaves the compile path unchanged for compiles that read no resource.
- **Dialect-specific operations belong to dialect methods or catalogs:** measure and macro
  lowering, printing, rewriting reads to resources, rollup matching and advice.
