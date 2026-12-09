# Node-owned compilation

How a query becomes compiled SQL, which values a node or an invocation keeps, and which work every
compile repeats. It builds on [`query-pipeline.md`](query-pipeline.md) (one representation),
[`query-compile-phases.md`](query-compile-phases.md) (phases and what each may read) and
[`templated-queries.md`](templated-queries.md) (templates, slots and ownership).

## 1. Principles

- **A node computes about itself.** A derived value is produced by a method of the node whose
  inputs determine it, or by a plain function that reads the node on each call. There is no open
  fact map on nodes. A value a node keeps is a private field of its class, declared next to the
  method that fills it.
- **A node keeps only values constant for its lifetime**, such as the parse of a text leaf or the
  walk of an authored query. A value that depends on anything other than the node is computed per
  call or held by the invocation whose slot values determine it.
- **Varying inputs are slot values, level contexts or parameters.** The window, the clock,
  parameter values, filters, the route and the discovered resources enter as slot values, as
  fields of a level's context, or as values a plan binds. They are never part of a node's identity.
- **Reuse comes from templates, `q.cached` and prepared statements.** Module-level templates and
  `q.cached` constructors build nodes once for the process. A document builds its nodes once per
  parse. An instance statement keeps one prepared form of its query (§5). No other cache, map or
  memo keyed by nodes exists.
- **The dialect is syntax and data, with analysis helpers.** It parses text into nodes, prints
  nodes into text, and supplies catalogs. It implements no compile, matching or planning.

## 2. Node operations

| Operation                                                             | On                                                  | Input             | Kept on the node                                    |
| --------------------------------------------------------------------- | --------------------------------------------------- | ----------------- | --------------------------------------------------- |
| `parse(context)`                                                      | every node; text leaves (`QuerySyntaxNode`) do work | `ParseContext`    | the reading on the leaf's `QuerySyntax`             |
| `referencedTables`, `levelReferences`, `freeNames`, `expressionFacts` | every grammar node (plain functions)                | `AnalysisContext` | nothing; computed on each call                      |
| `lower(context)`                                                      | macros (for the view and rollup readers)            | `LoweringContext` | nothing; built from the macro template on each call |
| `visit` (`node_visit.ts`)                                             | every node                                          | a `VisitPass`     | nothing                                             |
| `freePlaceholders(dialect)`                                           | every node                                          | the dialect       | nothing                                             |
| `compileQuery(query, spec, dialect, options)`                         | a statement (function in `@noemata/sql/compile`)    | a `ViewSpec`      | nothing; `ViewCompiler` keeps compiles (§5)         |
| `renderQueryNode(node, options)`                                      | every node (ClickHouse renderer)                    | render options    | AST fragments ([node ASTs](node-asts.md))           |

- `parse` adds parses to text leaves in place: every node stays the same object in the same
  position, and walks, visitors and reads see a parsed leaf as the node its text reduces to. A
  failed text is never parsed again under the same dialect.
- Every node has a constant `kinds` bitset (`node_kinds.ts`), set at construction: the groups of
  the node and of every node below it. The kind-targeted `visit` skips a subtree whose bitset has
  none of the groups its handlers take. Text leaves and slots are always entered, because a leaf's
  parse and a slot's value are not in their parents' bits.
- Every node has `closed`, set at construction: the node and the nodes below it hold no value a
  compile binds (a slot, a parameter, text with parameters, or a level context with compile
  inputs).
- A node read under a second dialect throws `KeptByOtherDialectError` where the node keeps a value
  per dialect, such as the lowerings of a `QueryDefinitionNode`.

## 3. Contexts

| Object                                    | Lifetime    | Holds                                                                                                    |
| ----------------------------------------- | ----------- | -------------------------------------------------------------------------------------------------------- |
| `ParseContext`                            | process     | the dialect's parser                                                                                     |
| `LoweringContext`                         | process     | the lowering tables (`catalogs.macros`; a view lowering adds `measures`)                                 |
| `AnalysisContext`                         | process     | both of the above, the dialect's `QueryCatalogs` and its renderer                                        |
| `NodeContext` (`node_context.ts`)         | one walk    | the entered invocations and level frames, the parser and the scoping rules (§4)                          |
| `ViewCompiler` (`view_compiler.ts`)       | one engine  | the driver, the discovered resources and the clock; a compile takes the instance                         |
| `PlanCompilation` (`plan_compilation.ts`) | one compile | the root context, the clock, each level's shape and values, the parameters, the routes and resource uses |

## 4. Reading templates and levels

- A `QueryInvocationNode` holds its template, the prepared body every invocation shares, and the
  slot values in declaration order. Readers resolve slots through the arguments, so no bound tree
  is built. `children()` and `mapChildren()` throw on an invocation; walks read it through
  `NodeContext`, `NodeRead`, the kind-targeted `visit` or `rewriteRead`.
- `NodeContext.enter(invocation)` returns the environment of the prepared body; `resolve(slot)`
  returns the value from the innermost entered invocation that declares the slot, read outside
  that invocation in the reader's level frames. `enterLevel(level, part)` enters a level frame for
  its `'sources'` (its `WITH` entries and `FROM` relations) or its `'clauses'`. `lookup` answers an
  identifier from the innermost level frame that binds it (`lookupName` in `level_frames.ts`) under
  the parser's scoping rules; `lookupParameter` names a placeholder under the parameter scope of
  the innermost level whose context declares parameters.
- A template whose prepared body holds nested levels prepares a level template with it
  (`TemplateLevels` in `compile/template_levels.ts`): its slots, a level slot per nested level, the
  body with those slots in place of the levels, and the position of each level. A compile of an
  invocation compiles each level and returns one invocation of the level template with the
  compiled levels as the level slots' values. A level in a slot value, or one the positions cannot
  stand for, compiles through the level mapper (`mapNestedLevels`).
- Each ClickHouse macro expansion is a module-level template whose slots are the macro's operands.
  For macros with a prepared-body fragment containing holes, the composer writes a composition over that fragment and supplies the operands as arguments. It does not build a substituted macro or expansion. `list`, `list_concat`, and `time_interval` have no such fragment; their expansions compose in `NodeContext.bind`. The in-memory planner reads the same templates.

## 5. Compile and plan

- `DBEngine.compileStatement(instance, query, context, options)` returns the `CompiledStatement`
  that `DBEngine.plan` reads: the compiled tree, its parameters, the view instance, the query, the
  root context, and the filters of `options` (`ViewCompileOptions`). The engine's `ViewCompiler` compiles it. `compiledPlan` renders the compiled tree
  through the driver, binds the parameters, and reads the semantic SQL from the query on request.
- A query that reads only inline tables compiles to its parsed form (`inlineStatement`), with the
  statement's own parameters (`DBQueryContext.values`), the route's values, and the deployment and
  cluster names as parameters. An invocation is inline only when its
  arguments are all literals or level contexts.
- Every other query compiles with `compileQuery` against the level spec of each level's shape. A
  level reads its context as a `LevelShape`; the window values, the filter values, the
  `_time_interval` and the `_time_bucket_count` are placeholders that the plan binds under the
  level's placeholder suffix (`LevelWindow`), so one spec serves every window of a shape. The
  bucket unit stays in the shape, because `INTERVAL` takes it as a keyword.
- A statement that an instance node builds once and runs in every run is an `InstanceStatement`
  (`db/instance_statement.ts`): the statement's invocation, the tables it reads and its free
  placeholders, and its prepared forms. A run plans it with `InstanceStatement.plan` in place of
  `DBEngine.compileStatement` and `DBEngine.plan`. The prepared forms (`PreparedStatement`) are a
  cache with one entry per route of the levels that rollups answer: what the compile read
  (`CompileReads`: the compile inputs `ViewCompileInputs`, each level's context and shape, each
  table's discovered resources node, and the route of each routed level) and the plan whose
  statement AST the kept region of the compile's interning table holds. `ViewCompiler.rereads` decides whether an occurrence reads the same; the
  occurrence then copies the entry's value vector and fills the positions of the statement's own
  parameters (`DBQueryContext.values`) and the root level's values (`rootLevelValues`). Equal
  reads include own parameters with the same names, and routes that the occurrence chooses again
  at the compiler's time (`CompileRoute.holds`). A compile whose reads other than its routes differ
  from an entry's replaces that entry. The
  compile of a statement that a run passes as a query node is not prepared.
- A compile reads each literal slot that holds a literal as an open slot
  (`QueryInvocationNode.openLiterals`). The compiled tree returns inside a template derived from the
  invocation's template that binds those literals, so the tree renders them as placeholders and its
  SQL text is the same for invocations that differ only in literals.
- A compile is not prepared when it resolved a relation level's context, read filters that a
  level's context carries instead of the compile's (`PlanCompilation.replayable`), read filters or
  a nested level with values of its own, or bound a level value other than the root level's window
  and bucket interval values that its tree reads. The compile is also not
  prepared when its interning table is the process table, as for a
  workflow without a host frame. Such a compile runs again on each call.
- Statements whose per-run values are parameters run the same prepared statement on every run. An alert transition reads the occurrence end in milliseconds and as
  ISO text, the workflow ref and the record bodies' prefix as placeholders
  (`TRANSITION_PARAMETERS` in `alert_transition_query.ts`), whose values the run passes with its
  root context (`DBQueryContext.values`).
- Each execution plans its statement in memory again on the calling thread, without the inputs'
  schemas, and the executor types, prunes and binds the plan; see
  [`in-memory-queries.md`](in-memory-queries.md). An operation node keeps its in-memory fragment
  program, shared by every statement that uses the node.

## 6. The dialect

| Interface           | Members                                                                                                          |
| ------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `QueryParser`       | parse text in a position, read a `QuerySyntax`, text facts, scan placeholders                                    |
| `QueryRenderer`     | `render`, `format`, `typeName`, `formatPlaceholder`, `placeholderLiteral`                                        |
| `QueryCatalogs`     | function classes and purity, column matchers, table functions, `canonicalExpression`, the `macros` lowerings     |
| `InMemorySemantics` | in-memory type rules and rule settings, `inMemoryStatements` (the statement AST dialect and the settings object) |

- The parser classifies calls: `count(x)` parses to a `QueryAggregateCallNode`. Analysis asks the
  catalogs only for calls constructed through `q` outside a parse.
- `QueryMacroNode.lower` reads the `macros` lowerings. A view table's measures lower through the
  driver's `ViewDialect.measures` (`view/measure/view_dialect.ts`), a function the ClickHouse package
  supplies, before the table renders.
- `canonicalExpression` holds the equivalence rules for definition keys.

## 7. Accounting

`enableNodeAccounting()` (`node_accounting.ts`) records, while enabled:

- constructions per kind and path (`cached`, `text`, `adopted`, `bypass`, `uncached`), with distinct
  keys and repeats, in total and per site (the first stack frame outside `packages/sql/src/shared/`);
- parses per position and site;
- method calls per class and method with distinct receivers, repeats and computed calls, recorded
  by `recordCall`;
- node cache lookups by source (`intern`, `text`, `probe`) and outcome (`hit`, `miss`, `bypass`).

When accounting is disabled, the hook is a module-level `null` checked once per call. The fleet
replay writes the counts with `FLEET_NODE_COUNTS=<file>`, and
`workflow_statement_reuse.integration.test.ts` pins the constructions per occurrence of a threshold
detection. A method with many repeats is a candidate for a kept value only when a CPU profile shows
that its body costs something.

## 8. Open questions

- Which `canonical_expression.ts` rules are alias data in the catalogs and which stay dialect
  analysis helpers.
