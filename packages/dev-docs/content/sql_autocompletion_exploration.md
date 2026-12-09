# SQL autocompletion — exploration

Status: exploration from September 2026. The implemented completion is in
`packages/clickhouse/src/shared/sql_completion/` (see its README); this document
records the options considered before it.

Scope: cursor-position-aware completion inside a SQL editor (Monaco today, possibly
other surfaces later). The DB-side data layer (column/value/table lookups) is
already covered by `DBAutocomplete` in
`packages/frames/src/shared/db/frame_runtime.ts`, implemented in
`packages/frames/src/shared/db/create_view_metadata.ts` (over `packages/clickhouse/src/shared/db/clickhouse_lookups.ts`). What is missing
is the **grammar-aware layer** that decides _what kind_ of suggestion is valid
at a given caret position (keyword? function? column? value? table?) and feeds
the right query into `DBAutocomplete`.

This document evaluates the design space.

## 1. Current state

- `@noemata/clickhouse-sql` — the ClickHouse parser port. Exposes `parse`,
  `tokens`, `print`, and a typed AST with `walk`. Used throughout
  `packages/clickhouse/src/shared/db/` for reference extraction, parameter
  detection, and expression classification.
- `create_view_metadata.ts` — DESCRIBE-based column lookup and
  `SELECT DISTINCT … LIMIT … max_execution_time` value lookup. Driven from the
  `@expr/autocomplete` block, currently used by `field_filter` blocks (filter
  pickers), not yet by any code editor.
- `@noemata/editor` — Monaco wrapper. Only JSON/Markdown today; no SQL
  registration, no `registerCompletionItemProvider`.
- `clickhouse_functions/26.ts` — function catalog snapshot derived from
  `system.functions` via `scripts/sync_functions.mts`. Already used by the
  expression classifier.

What we have: schema (DESCRIBE), a per-version function list, a complete SQL
parser, a tokenizer with spans, and a Monaco host. What we don't have:
caret-aware "what's valid next?" logic.

## 2. Libraries and their fit

### 2.1 `@noemata/clickhouse-sql` (already in tree)

Verdict: **keep as foundation; do not expect completion from it.**

- `parse` requires a fully valid statement — no error recovery. Partial input
  (`SELECT foo FROM t WHERE x =`) returns `success: false` with a position. We
  cannot drive completion off `parse` alone.
- `tokenize` _does_ tolerate trailing partial input and returns spans
  (`{start, end, line, column}`) plus a token type for each token. This is
  enough for a **heuristic** completion layer (see §4).
- AST helpers (`walk`, `facts()` for tables and columns) work on a successful parse
  and are useful for "explain this query" / "what columns does this CTE
  expose?" — adjacent to completion but not the same.
- The parser has no completion API. It passes ClickHouse's own parser corpus,
  which is a strong reason to build completion on top of it rather than on a
  second grammar.

### 2.2 DTStack stack: dt-sql-parser + monaco-sql-languages

[`dt-sql-parser`](https://github.com/DTStack/dt-sql-parser) wraps ANTLR4 +
[`antlr4-c3`](https://github.com/mike-lischke/antlr4-c3) to provide
`getSuggestionAtCaretPosition(sql, pos)` returning `{ keywords, syntax }`
(syntax = "table here", "column here", etc.). Tightly integrated with
[`monaco-sql-languages`](https://github.com/DTStack/monaco-sql-languages) which
gives Monaco language registration, syntax highlighting, and the completion
provider plumbing.

Coverage: **MySQL, Flink, Spark, Hive, Postgres, Trino, Impala, GenericSQL —
no ClickHouse.**

- A community fork
  [`dt-sql-parser-clickhouse`](https://www.npmjs.com/package/dt-sql-parser-clickhouse)
  exists but is **stale**: last published April 2022, built on
  `dt-sql-parser@4.0.0-beta.2.2`, single maintainer. Not a safe dependency.
- `monaco-sql-languages-clickhouse` mirrors that staleness.
- Adopting DTStack would mean (a) adding ClickHouse to upstream
  `dt-sql-parser` (large grammar contribution, no guarantee of merge), or (b)
  vendoring a ClickHouse grammar and the c3 integration ourselves.

### 2.3 antlr4-c3 + a ClickHouse grammar (build our own)

`antlr4-c3` is the standard "what tokens are valid here?" engine. It walks the
ATN of an ANTLR4 grammar and returns valid lexer tokens + parser rule indexes
at a given token index. Doesn't even require a successful parse.

To use it for ClickHouse we need a maintained ANTLR4 ClickHouse grammar:

- ClickHouse ships an ANTLR4 grammar at
  [`utils/antlr/ClickHouseLexer.g4`](https://github.com/ClickHouse/ClickHouse/blob/master/utils/antlr/ClickHouseLexer.g4)
  and
  [`utils/antlr/ClickHouseParser.g4`](https://github.com/ClickHouse/ClickHouse/blob/master/utils/antlr/ClickHouseParser.g4).
  Covers DDL, DML, CTE, window functions, GROUPING SETS, INTERPOLATE, SAMPLE,
  FINAL, PREWHERE — reasonably broad. Maintainers explicitly label it
  **unsupported / not authoritative**, and it lives in `utils/`, not `src/`.
  Real risk it drifts behind the C++ parser.
- [`hungtcs/clickhouse-sql-parser`](https://github.com/hungtcs/clickhouse-sql-parser)
  uses that grammar from Go — not reusable for us.

Cost: vendor the grammar, regenerate ANTLR4 TS parser, wire antlr4-c3, build
the rule-index-to-suggestion-type mapping, write tests. Several weeks of work
plus ongoing grammar maintenance whenever a ClickHouse feature lands.

### 2.4 Lezer / CodeMirror, tree-sitter

Both have generic SQL grammars but no ClickHouse-specific dialect support, and
adopting either would also mean swapping editor frameworks (we use Monaco).
Not worth the disruption.

## 3. ClickHouse artifacts we can leverage

ClickHouse is unusually generous with introspection — we have several live and
shipped artifacts.

### 3.1 `system.completions` (server-side, live)

Added in [PR #83833](https://github.com/ClickHouse/ClickHouse/pull/83833),
merged 2025-07-21. Documented at
<https://clickhouse.com/docs/operations/system-tables/completions>.

Schema:

| column    | type               | meaning                                            |
| --------- | ------------------ | -------------------------------------------------- |
| `word`    | `String`           | completion token                                   |
| `context` | `String`           | kind: `keyword`, `function`, `table`, `column`, …  |
| `belongs` | `Nullable(String)` | parent entity (db for a table, table for a column) |

Contents are access-aware and depend on current session state. This is
**purpose-built for us**: one SELECT gives keywords, functions, settings,
table engines, format names, and (within the current user's grants) tables and
columns — already correctly classified by the server.

Tradeoffs:

- Version gate: requires a ClickHouse build that includes #83833. We should
  feature-detect (`SELECT 1 FROM system.completions LIMIT 0`) and fall back.
- Result is large and doesn't change often — cache aggressively per
  (server-version, user, database) tuple.
- Doesn't tell us _what kind_ of token is valid at a caret position; it tells
  us _what tokens exist_. We still need the grammar-aware layer (§4) to pick
  the right subset.

### 3.2 Other live system tables

For older servers or to augment `system.completions`:

- `system.functions` — already mirrored in `clickhouse_functions/26.ts`.
- `system.aggregate_function_combinators` — `If`, `Array`, `OrNull`, …
  combinators that suffix aggregate names.
- `system.table_engines`, `system.data_type_families`, `system.formats`,
  `system.table_functions`.
- `system.settings` (+ `system.settings_changes`) — for `SET` /
  `SETTINGS …` completion.
- `system.keywords` (where available) — reserved words list.

These pair well with the existing `sync_functions.mts` pattern: snapshot per
ClickHouse major version, ship as static data, augment with `system.completions`
when present.

### 3.3 Stored artifacts in the ClickHouse repo (test corpora)

- `tests/queries/0_stateless/*.sql` — thousands of curated SQL queries.
  Excellent for parser regression testing and corpus-driven fuzzing of any
  completion engine ("for every prefix of every file, completion must not
  crash and must return _something_").
- `tests/fuzz/` — fuzzer corpus + dictionaries; same use case.
- `src/Parsers/fuzzers/lexer_fuzzer.cpp` — gives us seed inputs known to
  exercise unusual lexer paths.
- `utils/antlr/ClickHouse{Lexer,Parser}.g4` — the grammar files (see §2.3).

These are pure git artifacts we can vendor as a test fixture under
`packages/clickhouse/test_data/` (or fetch at CI time pinned to a commit).
`@noemata/clickhouse-sql` already runs ClickHouse's own parser corpus in its
gates — that benchmark approach is the model to copy.

## 4. Recommendation — phased approach

The right path is **incremental**, not a single big bet. The grammar-aware
problem is only as hard as the surface we expose; a useful editor experience
is reachable without a full parser-aware completion engine.

### Phase 1 — tokenizer-driven heuristic (1–2 weeks)

What it gives the user: keyword / function / column / value completion in 80%
of common positions, no new heavy dependency.

Mechanics, all from infrastructure we already have:

1. On every caret move, run `tokens()` (`@noemata/clickhouse-sql`) on the
   buffer. We get a token stream with spans even when the SQL is invalid.
2. Find the token containing or immediately preceding the caret. Classify
   context by a small state machine over the preceding non-whitespace tokens:
   - `SELECT` / `,` in select list → column / function suggestions.
   - `FROM` / `JOIN` / `INTO` → table suggestions (from
     `DBAutocomplete.tables`).
   - `WHERE` / `AND` / `OR` / `ON` after a comparator → values via
     `DBAutocomplete.values`; otherwise columns + functions.
   - `.` after an identifier → columns of the identifier (table-qualified).
   - inside `SETTINGS` clause → settings names.
3. Build the keyword/function pool once from
   - `system.completions` if available, else
   - the existing `clickhouse_functions/<version>.ts` snapshot plus a static
     keyword list the tokenizer wrapper (`sql_completion/tokens.ts`)
     maintains.
4. Register a Monaco `CompletionItemProvider` for a new `clickhouse-sql`
   language id in `@noemata/editor`. Hook into `DBAutocomplete` for the
   data-driven suggestions; merge with the static pool for keywords/functions.

Honest limitations: the heuristic mis-classifies in pathological positions
(deep subqueries, ambiguous keyword-or-identifier moments). For interactive
filter UIs and 90% of ad-hoc SQL editing, it's fine.

### Phase 2 — grammar-aware completion (optional, 4–8 weeks)

Only pursue if Phase 1 misclassification becomes a real complaint.

Two viable options at that point:

- **Completion on the ported parser**: `@noemata/clickhouse-sql` carries
  ClickHouse's own grammar, so a caret-aware completion pass over its parser
  states would be a feature on a path we already maintain.
- **antlr4-c3 + vendored ClickHouse ANTLR grammar**: import
  `utils/antlr/ClickHouse*.g4` to `packages/clickhouse/grammar/`, generate a
  TypeScript parser via `antlr-ng`, wire `antlr4-c3` for caret completion.
  Accept the maintenance overhead of resyncing the grammar with upstream
  every quarter. Use `tests/queries/0_stateless/` as the regression corpus.

Both options can be tested with the same corpus from §3.3, which de-risks the
decision: build the corpus and CI harness in Phase 1 even though Phase 1
doesn't strictly need it.

### What not to do

- **Don't adopt `dt-sql-parser-clickhouse` or `monaco-sql-languages-clickhouse`
  as-is.** Single-maintainer forks, four years stale, built on outdated
  upstream betas.
- **Don't write a hand-rolled SQL parser from scratch.** The C++ parser in
  ClickHouse is the only one that's actually authoritative; everything else
  is a grammar that drifts. Pick a grammar (ANTLR or the ClickHouse parser
  port) and ride it.
- **Don't block Phase 1 on `system.completions`.** It's the cleanest source
  but version-gated; treat it as an upgrade path, not a prerequisite.

## 5. Open questions for product

- Which editing surfaces need this? SQL code blocks in frames, ad-hoc query
  scratchpad, both? Surface count affects whether the Monaco glue lives in
  `@noemata/editor` or per-app.
- Should completion respect the active view's CTEs/CSEs? The existing
  `DBAutocomplete.columns({ query })` path already supports this via
  `DESCRIBE (expanded query)`; the completion layer should pass the
  enclosing query in when it's resolvable.
- Multi-dialect future (Doris, DuckDB, SQLite from the README): the Phase 1
  implementation is ClickHouse-specific (token-type set, keyword section
  table, ClickHouse-only frames like `cast` and window keywords). When a
  second dialect lands, the right move is to lift the keyword/section
  tables and the value-trigger / join-intro sets out of `classify.ts` into
  a per-dialect descriptor that the shared frame state machine reads. The
  frame stack itself, the `Snapshot`/`collectScope` plumbing, and the
  `SQLAutocompletionProvider` shape are already dialect-agnostic — only
  the token vocabulary needs splitting out. Defer until the second dialect
  exists; designing the descriptor against one example is guesswork.
