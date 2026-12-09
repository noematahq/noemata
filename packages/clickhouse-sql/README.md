# @noemata/clickhouse-sql

`@noemata/clickhouse-sql` parses ClickHouse `SELECT` statements into a typed
syntax tree and prints the tree as SQL. It converts between that tree and
`@noemata/sql`'s `QueryNode` representation, a structured SQL model shared by
dialects. It also provides the ClickHouse query dialect.
The parser handles syntax; it does not resolve names or infer types.

Developer guide: `packages/dev-docs/content/clickhouse-sql.md`.

## What it does

- **Tokenize** — `lexer.ts` is a port of ClickHouse's `Lexer.cpp` and reports
  ClickHouse's own token kinds. `tokens.ts` is the same stream as named
  objects; `placeholders.ts` finds `{name:Type}` parameters in it.
- **Parse** — `parser.ts` reads one `SELECT` statement. Supported syntax
  includes unions, joins, CTEs, windows, `PREWHERE`, `ARRAY JOIN`, `LIMIT … BY`,
  `LIMIT … AFTER … UNTIL`, `SETTINGS`, `FINAL`, `SAMPLE`, lambdas, `COLUMNS(…)`,
  star transformers and parametric aggregates. The parser consumes every
  significant token. It rejects `SELECT * FRO t` and `WHERE` without a
  predicate. Parse errors include the source offset.
- **AST** — `ast.ts`. Plain objects in external-variant style (`{ call: … }`),
  every node with a `span`. Operators are calls with `operator: true`, the way
  ClickHouse itself models them.
- **Fragments** — `ast_encode.ts` writes a tree into a region as an AST
  fragment (`@noemata/sql/ast/`) and decodes a fragment to a tree without
  spans. `artifacts/ast_tags.ts` holds the tag and the field indexes of every
  shape. A `raw` record holds the placeholders that a scan of its text finds,
  so the printer does not tokenize text.
- **Print** — `print_ast.ts` is the printer. It prints a fragment in place,
  compact or laid out for reading, derives parentheses from ClickHouse's
  operator priorities, and returns the parameter values and placeholder
  offsets of the statement. `print.ts` renders a tree back to SQL: it encodes
  the tree as a fragment in a scratch region (`scratch_region.ts`) and prints
  that.
- **Traverse and rewrite** — `traverse.ts`: `walk`, `forEachChild`,
  `transform`. A rewrite spreads the payload it changes; `transform` rebuilds
  only the path to it and shares the rest.
- **Facts** — `facts.ts` lists the tables, columns, functions and parameters a
  statement refers to, with the names it binds itself kept apart.
- **QueryNode bridges** — `to_query_node.ts` reduces a tree to the IR and
  reports every ClickHouse construct the IR cannot carry; `render_query_node.ts`
  renders the IR as ClickHouse SQL: it composes the statement AST of the node
  as a fragment (`compose_statement.ts`, `ast_compose*.ts`), with textual
  fragments read from their parse in the position they occupy and each bound
  value at a position of the statement's parameter list, and prints that
  fragment with `print_ast.ts`. `ClickHouseDialect.render` calls it.
- **Text leaves** — `syntax_trees.ts` parses the text of a `QuerySyntax` once
  and keeps no tree. It keeps the fragment of that parse in the region of the
  syntax's interning table, or, for a syntax that no table stores or whose
  table released or disposed it, on the syntax instance in a detached region.
  `readSyntaxFragment` returns the kept fragment to `column_selection.ts` and
  the composer. `readSyntaxTree` decodes a tree without spans for a reader
  that needs one, such as a reduction with bound values.

## Using it

Import paths are `@noemata/clickhouse-sql/<file>.ts`.

```ts
import { parse, parseExpression } from '@noemata/clickhouse-sql/parser.ts';
import { print } from '@noemata/clickhouse-sql/print.ts';
import { transform } from '@noemata/clickhouse-sql/traverse.ts';
import { facts } from '@noemata/clickhouse-sql/facts.ts';
import { toQueryNode } from '@noemata/clickhouse-sql/to_query_node.ts';
import { renderQueryNode } from '@noemata/clickhouse-sql/render_query_node.ts';

const ast = parse('SELECT a FROM t WHERE ts >= {from:DateTime}');
facts(ast); // tables [{ name: 't' }], columns [a, ts], parameters [{ from, DateTime }]

// Fuse a predicate into every select's WHERE.
const fused = transform(ast, (node) =>
  'select' in node && node.select.where !== undefined
    ? {
        select: {
          ...node.select,
          where: { call: { name: 'and', args: [predicate, node.select.where], operator: true } },
        },
      }
    : node,
);
print(fused); // SELECT a FROM t WHERE tenant = 'x' AND ts >= {from:DateTime}
print(fused, { pretty: true }); // one clause per line

const { node, gaps } = toQueryNode(ast); // gaps: [] — everything here has an IR shape
const { sql, parameters } = renderQueryNode(node, undefined);
```

`parse`, `parseExpression` and `parseRelation` throw `SQLParseError`
(`parse_error.ts`), which has `offset` and `position()`. `tokens()` returns
`null` on lexer errors.

## ClickHouse metadata

`scripts/generate_artifacts.ts` writes `artifacts/` from ClickHouse source files
at the pinned tag and from a server running that version. The generated files
contain token kinds, keywords, operator precedence, type names, and function
and type catalogues. The aggregate function names are in
`artifacts/aggregate_functions.ts`, apart from the other catalogues in
`artifacts/catalog.ts`, so that `aggregate_functions.ts` classifies a call
without loading them. `scripts/pin.ts` sets the version.

```bash
docker run -d --name noemata-clickhouse-sql-oracle -p 127.0.0.1:18123:8123 \
  -e CLICKHOUSE_SKIP_USER_SETUP=1 clickhouse/clickhouse-server:26.10.2.103-alpine
pnpm --filter @noemata/clickhouse-sql generate
```

Use a local container. The scripts read `--url` or `CLICKHOUSE_URL`, default
`http://localhost:18123`, and refuse a server on another version than the
pin. Without `CLICKHOUSE_SKIP_USER_SETUP=1` the container's `default` user has
no network access and every query hangs.

`scripts/generate_ast_tags.ts` writes `artifacts/ast_tags.ts` from the types
in `src/shared/ast.ts` and needs no server. Run it after changing `ast.ts`;
`ast_tags.test.ts` fails while the two disagree.

```bash
pnpm --filter @noemata/clickhouse-sql generate:ast-tags
```

## Gates

The unit suite (`pnpm test:run packages/clickhouse-sql`) needs no server. It
covers the grammar, prints every statement Noemata's frame packs generate
(`corpus/fixtures/noemata.json`) to a fixed point, sends each through the
QueryNode bridges and back, and replays 683 pairs ClickHouse confirmed
(`corpus/fixtures/roundtrip.json`).

The corpus gates compare the parser and printer with ClickHouse. Run them before
a release or after changing the pin:

```bash
pnpm --filter @noemata/clickhouse-sql corpus            # sparse clone of tests/queries/0_stateless, then split
pnpm --filter @noemata/clickhouse-sql verify:lexer      # every token, against tokenizeQuery()
pnpm --filter @noemata/clickhouse-sql audit:gaps        # statements rejected here that the server accepts
pnpm --filter @noemata/clickhouse-sql verify:roundtrip  # parseQueryToJSON(formatQuery(printASTFragment(encodeAST(parse(x))))) = the same of x
pnpm --filter @noemata/clickhouse-sql measure           # coverage, throughput, memory, bundle
```

`corpus/` is gitignored apart from `corpus/fixtures/`; `pnpm corpus` clones
about 300 MB once. `verify:roundtrip --freeze <path> --freeze-stride <n>`
refreezes the fixture after a parser or printer change moves it; only pairs the
server confirmed are frozen.

## Measured

Against ClickHouse 26.8.1.2041 and its test suite at the same tag.

| gate                                                   | result                                  |
| ------------------------------------------------------ | --------------------------------------- |
| lexer, token for token against `tokenizeQuery()`       | 162,166 / 162,166 statements            |
| parser coverage of the pure-`SELECT` corpus (91,695)   | 99.9%; 70 real gaps the server accepts  |
| round trip, same ClickHouse AST after print            | 99.91% of the 91,522 compared           |
| parse                                                  | 3.5 µs per statement (95 chars average) |
| print                                                  | 1.9 µs per statement                    |
| a held tree                                            | 3.1 KB per statement, 250 B per node    |
| retained after 100,000 parses whose trees were dropped | none                                    |
| bundle: parse, print, tokenize and facts               | 19 KB gzipped                           |

## Known limits

- **Constant collection casts.** ClickHouse includes source spacing when it
  casts `[1,2]::Array(UInt8)`. The printer formats the literal again, so the
  round trip reports different text for the same value.
- **`trim(BOTH '' FROM s)`** with an empty character set is folded by
  ClickHouse's parser to `s`; the parser here desugars it to `trimBoth(s, '')`.
- **IR round trips.** `QueryNode` does not retain every ClickHouse spelling.
  `FROM a, b` lowers to `CROSS JOIN`; `a % b` lowers to `modulo(a, b)`; and
  `t.1` lowers to `tupleElement(t, 1)`. ClickHouse treats each pair as
  equivalent.
- **Not parsed:** `STREAM` table modifiers, `AT LOCAL`, an alias inside a
  `CASE` branch, a parameter as an alias, `expr.*` on a non-identifier, and a
  `(SELECT …)` followed by its own `ORDER BY` — ClickHouse rejects the last.
