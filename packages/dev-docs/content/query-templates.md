# Query templates

Use `q.template` from `@noemata/sql/query_node.ts` to share portable SQL syntax.
A definition owns fixed syntax and slot declarations. Each `prepare()` creates
an instance with independent slot identities. Each `bind()` supplies execution
values and returns an invocation node, which query readers read through to
the prepared body.

## Expressions and composition

```ts
const absolute = q.template({ value: ['number', 'identifier'] }, ({ value }, tq) =>
  tq.call('abs', [value]),
);
const sum = q.template({ left: 'number', right: 'identifier' }, ({ left, right }, tq) =>
  tq.call('plus', [absolute.compose({ value: left }), absolute.compose({ value: right })]),
);
const expression = sum.bind({ left: q.uncached.number(-1), right: q.uncached.ident('amount') });
```

- Name the builder's second argument `tq` and use it for constructors that accept
  slots. Ordinary `q` constructors accept closed nodes. A slot is a
  `QuerySlotNode` of kind
  `slot`. It belongs to the `QueryNode` union but to no position union such as
  `QueryExpressionNode`. Templates are outside the `QueryNode` union.
- Use `child.compose(values)` in a builder to use a child with parent slots
  or fixed nodes as its values. The parent's body holds an invocation of the
  child, so a dialect writes the child's body once and composes the parent's
  body over it. A child whose body holds a level with a context is
  substituted into the parent's body instead, because the parent's levels are
  found in its own body. Capturing another instance's slots directly throws
  `QueryTemplateError`.
- Use `child.nest(values)` in a builder to keep the child as an invocation in
  the parent's body in every case. Its arguments may be parent slots; readers
  resolve them through the parent's invocation. `bind` rejects slot values.
- Build a macro expansion that the in-memory planner recognizes by its shape
  in one body, without child templates: the planner reads the calls and the
  literals of a shape in one fragment.
- Declare node kinds such as `identifier`, `param`, or `literal`. `number`,
  `string`, `bool`, and `null` restrict literal kinds. `expression` accepts any
  expression. An array of kinds denotes a union.
- TypeScript checks exact slot names, node kinds, and forwarded slot
  compatibility. Runtime binding checks names and top-level kinds. Builder
  syntax remains subject to the compiler and dialect's validity checks.

## Statements, relations and lists

```ts
const filtered = q.template(
  'relation',
  { source: 'relation', predicate: 'expression' },
  ({ source, predicate }, tq) =>
    tq.select({ items: [tq.selectStar()], from: source, where: predicate }),
);
const projection = q.template(
  'statement',
  { source: 'relation', predicate: 'expression', columns: { list: 'select_item' } },
  ({ source, predicate, columns }, tq) =>
    tq.select({ items: columns, from: filtered.compose({ source, predicate }) }),
);
const page = projection.prepare();
const query = page.bind({
  source: q.uncached.ident('events'),
  predicate: q.uncached.bool(true),
  columns: [q.uncached.selectItem(q.uncached.ident('Count'))],
});
const compiled = compileQuery(query, spec, dialect);
```

- `statement` accepts SELECT, VALUES, and set-operation nodes. `relation` accepts
  tables, derived queries, aliases, and joins. Concrete node kinds are also valid
  output positions.
- `{ list: 'select_item' }` accepts a variable-length SELECT list. List slots
  also support expressions, sorting items, grouping elements, and unions of
  kinds. A list slot can replace an array or splice into one, as in
  `items: [q.uncached.selectItem(q.uncached.number(0)), columns]` or
  `group_by: [tq.ident('service'), dimensions]`. The resulting SQL grammar
  determines whether an empty list is valid.
- `{ optional: 'expression' }` fills an optional field, such as a select's
  `where`, `having`, or `offset`; `{ optional: 'group_by_clause' }` fills its
  `group_by`, and `{ optional: { list: 'sort' } }` its `order_by`. A slot in
  `fetch: { count }` leaves out `fetch` when bound to `undefined`, because
  substitution leaves out an object whose fields are all left out. Binding
  `undefined` leaves the field out, so one template covers every combination
  of clauses. An optional slot accepts a forwarded required slot; a required
  slot rejects an optional one. An optional slot in a list throws
  `QueryTemplateError` when the template is defined.
- Supply every slot before compilation or rendering. There is no separate
  execution-binding option. Independent instances can bind their trees before
  passing those trees as arguments to another template.
- Grouping shorthand helpers (`groupingSets`, `rollup`, `cube`) and native-spelling
  wrappers require closed inputs in both builders. Bind prepared grouping nodes
  through grouping-element slots, or a list through `select.group_by`.

## Level contexts

```ts
const level = q.template(
  'statement',
  { source: 'relation', window: 'context' },
  ({ source, window }, tq) =>
    tq.select({ items: [tq.selectStar()], from: source, context: window }),
);
const shifted = level.bind({
  source: q.uncached.ident('logs'),
  window: { timerange, transform: { shift: 'previous_period' } },
});
```

- A `'context'` slot fills the `context` of a select or set operation. Bind a
  `QueryRenderContext` for that level, or `undefined` to leave the level without
  its own context so it uses the surrounding render context.
- A context slot anywhere else, or a syntax slot in a `context` position, throws
  `QueryTemplateError` when the template is defined. A fixed `context` stays as
  written.
- `compose` forwards a parent's context slot into a child template, whose body
  it substitutes into the parent's body. This lets a template wrap a relation
  and bind different contexts to its nested levels.

## Execution and reuse

- Keep definitions with their source owner or at module scope for fixed compiler
  syntax. Keep prepared instances with the consumer that repeats work. Instances
  and definitions do not retain execution values.
- A template keeps no per-slot state besides its prepared body and what a
  dialect keeps for composing its invocations: the AST fragment of the body
  with a hole for each slot, or the state that the body composes inline
  (`keptBody`, `composesInline`). Building a
  bound tree (`substituteSlots` in `@noemata/sql/substitute_slots.ts`) copies
  the nodes on paths to slots and shares fixed subtrees and supplied argument
  nodes. It skips subtrees whose `holdsSlot` is `false`, such as fixed
  subqueries. Variable-length slots copy containing lists when needed. Node
  accounting counts each substitution by reader.
- Treat supplied and returned nodes, bodies, and arrays as immutable; the
  library does not apply `Object.freeze`. `q` constructs instances of
  kind-specific subclasses of `QueryNodeBase<Kind, Body>`, with readonly
  `kind` and `body` properties. Structured clone preserves those properties.
- Bind the resolved interval and timezone as explicit nodes in
  `q.uncached.timeBucket(source, interval, timezone)`. Rendering a bucket does
  not read an enclosing context. Correlated names can be identifier slots;
  compilation resolves those names in the enclosing SQL scope.
- Fixed SQL text shares the reading kept on its interned `QuerySyntax`. Build
  text leaves through `q.cached.syntax.<position>(text)`, one per position and
  text. Text the dialect cannot parse stays a leaf, renders as written, and is
  not parsed again. Parameter payloads remain data during substitution.
- `q.*.syntax.relation` text is one table reference: a name, a table function
  call, or a parenthesised query, with `FINAL` or `SAMPLE`. Text with an alias
  or a join stays a leaf; build aliases and joins as nodes. Aliasing such a
  leaf selects from it: `(SELECT * FROM numbers(10) AS n) AS m`. A dialect
  keeps a `FROM` clause it has no node form for, such as an `ARRAY JOIN`, in a
  `from_clause` leaf (`fromClauseLeaf`), which `q` has no builder for.
- A slot accepts the text leaves of the positions its kind fills: `expression`
  takes `expression` and `name` leaves; `relation` takes `relation`,
  `statement`, and `name` leaves; `select_item` takes `select_item` leaves;
  `sort` takes `sort_item` leaves; `grouping_element` takes `expression`,
  `grouping_element`, and `name` leaves. A `syntax` slot takes a leaf of any
  position.
- When a template produces a node other than a measure, `bind` returns a
  `QueryInvocationNode` (`@noemata/sql/query_invocation_node.ts`) of kind
  `invocation`. Its body is the prepared body, which every invocation of the
  template shares and which contains one `slot` node for each slot. Its
  `template`, `prepared`, and `arguments` fields hold the template, the
  prepared body, and the slot values in declaration order. Readers resolve
  the slots through the arguments, so no bound tree is built. Each `bind`
  creates one invocation node; the caller keeps the node when later work
  should reuse it.
- An invocation's `children()`, `someChild()` and `mapChildren()` throw,
  because a list of child nodes has no environment to read the slots in.
  `invocationRootKind` and `invocationRootShape` return the kind and a value
  of the class of the bound root without building it, and `levelContext`
  reads a level's context through invocations. An invocation hashes its
  `structuralKey` from the prepared body and its arguments without building
  the root (`structuralKeyIn`). `valueKey` combines the template key with the
  keys of slot values in declaration order. Templates return measure nodes
  unchanged because operand readers identify measures by class. Measure
  nodes cannot contain slots.
- A `QueryObjectNode` (`@noemata/sql/query_object_node.ts`) is a node that
  code outside the query grammar creates once for a value it owns, such as a
  view, a view instance, or a view invocation. Query walks do not reach it,
  `isQueryNode` excludes it, and its exact key hashes its kind and the
  `valueKey` of its key content.
- Read a prepared body with a `NodeContext`
  (`@noemata/sql/node_context.ts`). `enter(invocation)` returns the
  environment for an invocation's body. `resolve(slot)` returns the slot's
  value from the innermost entered invocation whose template declares the
  slot, with the environment outside that invocation. `read(node)` returns the
  node to read in place of a slot, an invocation, or a parsed text leaf.
  `enterLevel(level, part)` enters a level frame, in which `lookup` answers
  names. `NodeRead` (`@noemata/sql/node_read.ts`) pairs a node with the
  environment its field reads resolve slots in.
- Walk trees that hold invocations with the kind-targeted visit
  (`@noemata/sql/node_visit.ts`), which reads through invocations and skips
  subtrees whose `kinds` bitset (`node_kinds.ts`) has none of the groups the
  pass handles, or rewrite them with `rewriteRead`
  (`@noemata/sql/template_rewrite.ts`). A rewrite that changes an
  invocation's prepared body returns an invocation of the same template and
  arguments over the rewritten body, or the body itself when it holds no slot.
- The ClickHouse renderer (`renderQueryNode` in
  `@noemata/clickhouse-sql/render_query_node.ts`) composes an invocation in an
  expression position as a composition over the fragment of the template's
  prepared body, with one argument for each slot the body reads, and prints a
  literal value of a `number`, `string` or `bool` slot as a `{qpN:Type}`
  placeholder. A template whose body has no such fragment, and an invocation
  in another position, composes as the node it reads in the context of the
  enclosing invocations. [The ClickHouse SQL page](clickhouse-sql.md) lists
  the rules. A text leaf is composed from the ClickHouse tree its syntax keeps.
- `DBEngine.plan(compiled)` plans a `CompiledStatement`
  (`packages/frames/src/shared/db/compile_statement.ts`), which
  `DBEngine.compileStatement(instance, query, context, options)` returns: the
  compiled tree with the view instance, the query, the root level's context,
  and the routing, filters and candidate resources it compiled with. A query that reads only inline
  tables compiles to its parsed form (`inlineStatement`).
- An instance statement (`packages/frames/src/shared/db/instance_statement.ts`)
  holds a statement that an instance node builds once, and keeps one prepared
  form of its compile (`PreparedStatement` in
  `packages/frames/src/shared/db/prepared_statement.ts`). The compile of a
  statement that a run passes as a query node is not prepared. The entry's key
  is what the compile read (`CompileReads`): the compile inputs
  (`ViewCompileInputs`), the shape of each level, the
  resources each table's discovery read, and the route of each level that a
  rollup answers. A statement keeps one prepared form per route. A later occurrence under a view that
  compiles alike executes the kept plan with its own values when it reads the
  same (`ViewCompiler.rereads`). A compile
  reads each literal slot that holds a literal as an open slot
  (`openLiterals`), so invocations that differ only in literals share one
  compiled tree and SQL text.
- In-memory planning reads the compiled tree on every execution; see
  [`dev-docs/in-memory-queries.md`](../../../dev-docs/in-memory-queries.md).

## Running a statement built from templates

- A `StructuredNodeQueryNode` (`packages/frames/src/shared/blocks/nodes/expressions/query/node_query.ts`)
  holds a function from level contexts and run arguments to a statement, each
  level's tag and default options, the statement settings, and the
  expressions every run binds as external tables. Build it once, at module
  level or with the definition or instance that owns it, and share it across
  runs. The workflow registries register the `@expr/node_query` compiler.
- Pass the values that differ per run beside the node, as a run:
  `nodeQueryExpression({ query, tables, options, arguments })`. `tables` are
  the run's external tables, bound before the node's own. An entry of
  `options` replaces the options of the level at its index, such as a bucket
  resolution or a lookback window; a level without an entry reads its own.
  `arguments` are the statement's per-run values, such as an occurrence end,
  and are required when the node's statement reads them.
  `nodeQueryExpression(query)` runs a node whose statement reads no arguments.
- Each run resolves every level's render context as `lowerQueryExpression`
  does for a structured query, and the statement binds the contexts into
  `'context'` slots. Build the slot values that last as long as the definition
  once, with the owner that keeps the `StructuredNodeQueryNode`. Build per-run
  slot values inside the statement function from its `arguments`.
- A pipeline step selects from `NODE_QUERY_SOURCE_RELATION`. The operator form
  `[source, query]` or `[source, run]` binds the previous value under
  `NODE_QUERY_SOURCE`, before the run's tables.
- To read an authored structured sub-query as a relation, lower it once with
  `lowerAuthoredRelation(tagged, loweringForms(dialect))` and keep the result
  with the `StructuredNodeQueryNode`. Append its `levels` after the reading level, offsetting each
  parent index, add its `tables`, and bind the nested levels' contexts with
  `bind(contexts)`. It returns `null` for a SQL text level, a tagged object at
  two positions, or an expression in a value position.
- `lowerSelectClauses(form, clauses)` lowers authored `select`, `where`,
  `group_by`, `order_by`, and `limit` clauses to node values, as
  `lowerQueryExpression` lowers them. `form` is the class of the level's
  expression type, such as `StructuredTimeseriesQueryNode`, or
  `structuredQueryForm(type)`. A level's options may be a function of
  the run's instant; an `unbound_query` level resolves relative bounds with it.

## Runtime metrics

Preparation diagnostics are opt-in. With diagnostics and a metrics exporter
enabled, server and browser report `definition`, `instance`, `bind`, and
`compose` counts through OTLP. These count work, not retained objects or allocated
bytes. See [`dev-docs/clickhouse-engine.md`](../../../dev-docs/clickhouse-engine.md)
for enabling diagnostics and interpreting cache, parsing, elapsed-time, and CPU
metrics.
