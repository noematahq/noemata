# ClickHouse SQL package

`@noemata/clickhouse-sql` parses ClickHouse `SELECT` statements into a typed
syntax tree, prints trees as SQL, and converts between the tree and
`@noemata/sql`'s `QueryNode` representation, a structured SQL model shared by
dialects. It also provides the ClickHouse query dialect. The parser handles
syntax; it does not resolve names or infer types.

## Pipeline

```text
SQL text ──tokenize──▶ tokens ──parse──▶ AST ──print──▶ SQL text
                                          │                ▲
                              toQueryNode │                │ renderQueryNode
                                          ▼                │
                                        QueryNode ─────────┘
```

| Module                   | Exports                                                |
| ------------------------ | ------------------------------------------------------ |
| `lexer.ts`               | `tokenize`                                             |
| `tokens.ts`              | `tokens`                                               |
| `placeholders.ts`        | `scanPlaceholders`                                     |
| `parser.ts`              | `parse`, `parseExpression`, `parseRelation`            |
| `parse_error.ts`         | `SQLParseError` with `offset` and `position()`         |
| `ast.ts`                 | Syntax tree types and `kindOf`                         |
| `print.ts`               | `print(node, { pretty? })`, `printSort`                |
| `print_ast.ts`           | `printAST`, `printASTLevels`, `printASTFragment`       |
| `traverse.ts`            | `forEachChild`, `walk`, `transform`                    |
| `facts.ts`               | `facts` for tables, columns, functions, and parameters |
| `text.ts`                | `stringValue` and identifier quoting and decoding      |
| `aggregate_functions.ts` | `isAggregateFunction`, `peelCombinator`                |
| `catalog.ts`             | `isScalarFunction`, `isNondeterministicFunction`       |
| `to_query_node.ts`       | `toQueryNode`, `toQueryExpressionNode`                 |
| `render_query_node.ts`   | `renderQueryNode`, `renderQueryExpressionNode`         |

## Syntax tree

Each node is a plain object with one key for its kind and a payload. For
example, `{ call: { name, args } }` represents a function call. Parsed nodes
include a `span` with their source offsets in UTF-16 code units; constructed
nodes have no span.

Operators use call nodes with `operator: true`. For example, `a = b` is
`equals(a, b)`. The printer uses the flag to restore the operator spelling.
Syntax that ClickHouse preserves as a distinct node includes `BETWEEN`,
`CASE`, casts, lambdas, intervals, arrays, and tuples.

String and number nodes preserve their source text. `stringValue` decodes a
string literal. Identifier nodes contain decoded name parts and retain JSON
subcolumn markers such as `[]`, `^`, and `:`.

The AST follows ClickHouse's syntax. A `UNION` chain is one flat
`ClickHouseSetOperationNode`, and `ARRAY JOIN` stays in the relation chain.
`ClickHouseRawNode` stores text the parser cannot represent as syntax, including unsupported
statement kinds inside subqueries.

## Prepared expressions

Author reusable expressions, statements and relations with the dialect-agnostic [`q.template` API](query-templates.md).
The ClickHouse dialect owns the route-segment template and shares it with its
settings variants. Each macro expansion is a module-level template whose slots
are the macro's operands (`expand_macro.ts`); the composer reads its prepared
body with the macro's operands bound. The in-memory planner reads the composed
records and recognizes an expansion by its shape (`clickhouse_macro_shapes.ts`).

The composer (`ast_compose*.ts`) writes an invocation, in an expression, a
select item or a statement position, and a macro as a composition record over
the fragment of the template's prepared body (`ASTComposer.composition`):

- The body fragment holds a hole for each slot that the body reads, in the
  position the kept body records (`KeptBodyAST.kinds`): an expression, a
  select item, the elements of a list (spliced into the list), a relation, a
  statement, a name, the `rows` record of a `LIMIT`, or a `GROUP BY` clause.
  It is written once and kept on the template (`QueryTemplate.keptBody`). The
  process table keeps the body of a macro expansion and of an expression
  template whose body holds no node of a store; the table of the statements
  keeps a statement template's body; the table that stores the nodes of a
  body keeps a body that holds them. A body that no table keeps is written
  into the region of the statement for each use, so the text of a statement
  does not depend on which bodies are kept.
- Each use writes one argument for each hole, composed in the context outside
  the invocation, in slot order. The argument of an optional slot without a
  value, and of an empty list, is absent, so the field that holds the hole
  reads as absent. A value that the body fixes, such as a value of a text
  leaf, is a hole whose argument takes a position of the use's statement.
- A literal in a slot of kind `number`, `string` or `bool` is a parameter
  record: it takes the next position of the statement's parameter list and
  prints as the literal. A number binds as its text. A `NULL`, a negative
  number, a literal in a slot of another type, and a literal that a body
  passes to a sub-template compose as literals.
- A template composes inline, in the context that binds its slots, when its
  body has no fragment with holes: a record of the body depends on the value
  of a slot (the first operand of `and` or `or`, the argument of `exists`, a
  list of list slots alone, a join operand or an aliased relation), or the
  body holds a placeholder named `qpN` or text that the lexer cannot read
  with values. The template records that state
  (`QueryTemplate.composesInline`), and the composer does not write the body
  again. A use composes inline when its statement marks levels and the body
  holds a level with a context or stands outside an expression position, when
  a context slot's value renames names, and when a value composes into another
  record of the body, such as a sole `ALL` sort or a sole rollup.
- `QueryTemplate.compose` writes an invocation of the sub-template into the
  parent's body, so the parent's body composes over the sub-template's body.
  A sub-template whose body holds a level with a context is substituted.

The printer selects function-call syntax from the arguments of a call record,
including `EXISTS` with a subquery.

## Parser

`parse` reads one ClickHouse `SELECT` statement and rejects significant tokens
after the statement. `parseExpression` accepts an expression, and
`parseRelation` accepts a table expression or join chain. Each function throws
`SQLParseError` when it cannot consume the input. The default nesting limit is 256.

The parser models ClickHouse grammar, including its operator precedence,
operator associativity, aliases, lambdas, and clause-specific forms such as
`ORDER BY ALL` and `LIMIT n BY ALL`. `parse` does not accept other statement
kinds at the top level. Unsupported statement kinds inside a subquery remain
opaque text.

At the start of a parenthesized group, `FROM` starts a FROM-first query when a
table can follow it. The parser reads `(from + 1)`, `(from.1)` and `(from)` as
expressions on a column named `from`. When a keyword operator follows `from`,
the parser reads the group as a column expression if the expression ends at
the closing parenthesis. ClickHouse 26.9 reads `(from IN (1))` and
`(from IS NULL)` as column expressions; 26.8 reads them as queries. `(from AND)`
still selects from a table named `AND`.

### LIMIT boundary ranges

`Select.limit` has two variants:

- `{ rows }` represents `LIMIT n [WITH TIES]`.
- `{ after }` and `{ until }` represent `LIMIT [n] AFTER start [ALL] [UNTIL end]`
  and `LIMIT [n] UNTIL end`.

The range's `bound` contains its optional row count and offset. ClickHouse puts
the offset before the count, as in `LIMIT 2, 5 AFTER c`. Both values stay in
`bound`; `Select.offset` remains unset for a range. `bound.with_ties` records
`WITH TIES` before a boundary keyword, as in `LIMIT 3 WITH TIES AFTER c`.
ClickHouse 26.9 parses this form and rejects the query when it runs.

`AFTER` and `UNTIL` are boundary keywords when followed by a boundary
expression. Otherwise, the parser reads them as row-count identifiers. For
example, `LIMIT after` and `LIMIT after AS x` use `after` as the count;
`LIMIT after(2)` starts a range. The printer parenthesizes row counts whose
printed text starts with an `after(...)` or `until(...)` call to preserve the
row count's meaning.

Row counts, offsets, `FETCH` counts and boundary expressions accept an explicit
`AS` alias, as in `LIMIT 2 AS o, 3 AS n` and `LIMIT AFTER c AS s`. ClickHouse
binds the alias for the whole statement. The parser rejects an implicit alias
such as `LIMIT 3 n`, as ClickHouse does.

`QueryNode` has no range representation. `toQueryNode` reports `LIMIT AFTER`
or `LIMIT UNTIL` as unsupported syntax.

Keyword matching is case-insensitive. `tokens()` returns `null` when lexing
fails; the parse functions throw `SQLParseError`.

## Printer

`print_ast.ts` is the one printer. It prints an AST fragment
(`@noemata/sql/ast/`) in place and builds no object tree. Parentheses follow
ClickHouse operator precedence and associativity. Literal text and nested
mergeable operators retain their original form where the AST records it.
A `raw` record holds the placeholders of its text, which its writer scanned
(`writeRaw` in `ast_encode.ts`), so the printer loads no lexer.

`print(node)` returns one-line SQL. `print(node, { pretty: true })` puts clauses
on separate lines and indents subqueries. It encodes the tree as a fragment
(`ast_encode.ts`) in a scratch region and prints the fragment. A scratch region
(`scratch_region.ts`) serves one print or render at a time and is reset when
the print returns; a print that starts inside another takes the region of the
next nesting depth.

## Tree traversal

`forEachChild` visits a node's direct children in source order. `walk` visits
parents before children; a visitor can return `false` to skip a subtree.
`transform` rewrites children before their parent, reuses unchanged nodes, and
drops a node's `span` when its contents change.

## QueryNode conversion

`toQueryNode` converts supported AST nodes into structural `QueryNode` nodes.
It keeps unsupported ClickHouse syntax as SQL text in the smallest enclosing
node that accepts raw SQL. The returned `gaps` list names each unsupported
construct. Bound values from `options.parameters` are attached to their nodes.

`renderQueryNode` renders structural nodes as ClickHouse SQL. It composes the
statement AST of the node as a fragment (`compose_statement.ts`) and prints the
fragment with `print_ast.ts`, without building AST objects. A raw SQL fragment
is composed from its parse in its query position, and unparseable text prints as
written. Each bound value takes a position of the statement's parameter list
and prints as `{qpN:Type}`; the returned `parameters` map holds the values by
those names. A literal slot value of an invocation that composes over its body
fragment also takes a position and prints as its literal: it has no placeholder
and no entry in `parameters`, so the `qpN` names of a statement can skip
numbers. A placeholder without a value in the tree keeps its name. A macro
renders its ClickHouse expansion. Code that needs a ClickHouse tree of a node,
such as the rollup planners, parses the rendered SQL (`renderedExpression` in
`rendered_expression.ts`).

A raw SQL fragment of an interning table is parsed once (`parseSyntax` in
`syntax_trees.ts`). Its `QuerySyntax` keeps the fragment of that parse in the
table's region, its reduction to query nodes, its token facts and its
placeholders, and keeps no AST objects. The composer, `column_selection.ts` and
the spelling of `canonical_rules.ts` read the kept fragment. A reader that needs
AST objects decodes them from the fragment with `readSyntaxTree`, and a decoded
tree has no spans: the reduction or the facts when another reader did the one
parse, and each reduction with bound values. A fragment that no table stores
keeps nothing and is parsed at each read. Node accounting
(`@noemata/sql/node_accounting.ts`) counts the parses and the decodes by query
position.

`QueryNode` does not preserve all ClickHouse spellings. `FROM a, b` converts to
`CROSS JOIN`; `a % b` converts to `modulo(a, b)`; and `t.1` converts to
`tupleElement(t, 1)`. ClickHouse accepts each pair as equivalent.

## Generated metadata

`scripts/generate_artifacts.ts` writes `artifacts/` using ClickHouse source
files and a server at the pinned version. The generated files contain token
kinds, keywords, operator precedence, type names, and function and type
catalogues. `scripts/pin.ts` sets the ClickHouse tag and version.

To update the pin, edit `scripts/pin.ts`, run
`pnpm --filter @noemata/clickhouse-sql generate` and
`pnpm --filter @noemata/clickhouse-sql corpus`, then rerun the corpus gates.
Review the generated artifacts and fixture changes.

## Verification

Run the unit tests with:

```bash
pnpm test:run packages/clickhouse-sql
```

The unit suite parses SQL generated by Noemata's frame packs, checks printing
to a fixed point, and tests both QueryNode conversions. It also replays
server-confirmed round-trip fixtures without a server.

The corpus gates compare the lexer, parser, and printer with a local ClickHouse
server matching the pinned version. Start a local server with:

```bash
docker run -d --name noemata-clickhouse-sql-oracle -p 127.0.0.1:18123:8123 \
  -e CLICKHOUSE_SKIP_USER_SETUP=1 clickhouse/clickhouse-server:26.10.2.103-alpine
```

The scripts read `--url` or `CLICKHOUSE_URL` and default to
`http://localhost:18123`. Set `CLICKHOUSE_SKIP_USER_SETUP=1` so the container's
`default` user can accept network requests.

Run these gates before a release or a ClickHouse version change:

```bash
pnpm --filter @noemata/clickhouse-sql corpus
pnpm --filter @noemata/clickhouse-sql verify:lexer
pnpm --filter @noemata/clickhouse-sql audit:gaps
pnpm --filter @noemata/clickhouse-sql verify:roundtrip
pnpm --filter @noemata/clickhouse-sql measure
```

`corpus` downloads ClickHouse's stateless query tests into the gitignored
`corpus/` directory. The committed fixtures under `corpus/fixtures/` are the
only corpus files in version control. Use
`verify:roundtrip --freeze <path> --freeze-stride <n>` to regenerate a fixture
after verifying its pairs against ClickHouse.

## Parser limits

- The parser does not support `STREAM` table modifiers, `AT LOCAL`, aliases
  inside `CASE` branches, parameters as aliases, or `expr.*` on a
  non-identifier.
- ClickHouse rejects `(SELECT …)` followed by its own `ORDER BY`.
- ClickHouse casts constant collection literals from their source text. The
  printer formats each literal again. Round-trip text can differ from the input
  even when the value stays the same.
- ClickHouse folds `trim(BOTH '' FROM s)` to `s`; this parser represents it as
  `trimBoth(s, '')`.
