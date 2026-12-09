# ClickHouse SQL completion

Tokenizer-driven, cursor-aware completion classifier for ClickHouse SQL
editors. Returned from `DBEngine.getAutocompletionProvider()` on the
ClickHouse engine.

Generic interface types (`CompletionKind`, `SQLSection`,
`SQLAutocompletionProvider`, `CompletionScope`, …) live in
`@noemata/db/sql_completion/completion_types.ts` so other dialect packages
can implement the same contract. This module is the ClickHouse
implementation.

This is Phase 1 of the SQL autocompletion work — see
`packages/dev-docs/content/sql_autocompletion_exploration.md` for the broader exploration and the
roadmap to a Phase 2 grammar-aware classifier.

## What this module does

Given a SQL string and a cursor offset, return:

- `suggest` — a ranked list of _kinds_ of completion that are valid here
  (`column`, `function`, `aggregate`, `table`, `cte`, `value`, `keyword`, …)
- `prefix` — text the user has already typed at the cursor (for filtering)
- `range` — the source range to replace when applying a suggestion
- `scope` — tables, CTEs, aliases, and the qualifier / comparison-field
  visible from this position
- `debug` — the section, paren depth, and previous token type (for tests
  and for diagnosing misclassifications)

No DB roundtrip. The classifier is pure: the editor adapter combines its
output with `DBViewMetadata` lookups and a static keyword/function catalog
to produce the actual suggestion list.

## How it works

1. **Slice to the current statement.** Scan `sql[0..cursor]` once for the
   most recent `;` outside any string/comment, plus whether the cursor
   sits inside a string/comment. Multi-statement scripts only tokenize
   from the last boundary forward — bounded work, and it side-steps stale
   state from prior unbalanced parens that the SEMICOLON-reset can't
   fully unwind from the frame stack. The reported `range`/`prefix` are
   in original-source coordinates regardless.

2. **Tokenize.** The tokenizer is permissive — it returns useful
   tokens for `SELECT id F` even though parsing would reject it. The
   tokens have byte spans we use to locate the cursor. The provider
   memoizes the last `(sql, tokens)` pair so cursor-only events on an
   unchanged buffer are free.

3. **Walk the token stream.** A small state machine tracks:
   - The current _section_ (SELECT list, FROM, WHERE, GROUP BY, …) per
     frame.
   - A _stack of frames_ — one per open `(`. Different frame kinds
     (`root`, `cte_body`, `from_subquery`, `expr_subquery`, `paren`)
     encode the scoping rules.
   - Tables / CTEs declared in each frame, plus the LHS column of the
     most recent comparison (for value completion).

4. **Snapshot at the cursor.** When the walk crosses the cursor position,
   the inner-most frame's section and the LHS comparison field are
   captured by value. Walks past the cursor continue mutating tables /
   CTEs on the in-stack frames, so post-cursor `FROM users` still shows
   up in scope — but the section reading is frozen.

5. **Decide.** Section + previous token + paren depth → a ranked list of
   `CompletionKind`. The decision table is intentionally permissive — when
   a position is ambiguous we list every plausible kind and rely on
   prefix filtering to narrow it.

## Cursor marker for tests

Tests use a single `‸` (U+2038, CARET) character to mark the cursor inside
a SQL literal:

```ts
{
  sql: 'SELECT id, na‸me FROM users',
  suggest: ['column', 'function', 'aggregate', 'keyword'],
  prefix: 'na',
  section: 'select_list',
  scope: { tables: ['users'] },
}
```

`‸` never appears in real SQL, so there's no escape ambiguity. See
`cursor_marker.ts`.

## Known limitations

The classifier is heuristic. It's permissive on purpose — better to suggest
too much and rely on prefix filtering than to suggest nothing — but a
grammar-aware classifier (Phase 2) would be more precise in these cases:

- **Multi-token keywords are loose.** `GROUP BY` is detected on the
  `GROUP`; the `BY` is a no-op transition. `PARTITION BY` inside a window
  function is treated as ordinary expression context — the resulting
  suggestion is still useful (columns + functions + keywords) but the
  section is reported as `expr` rather than a dedicated section.
- **JOIN variants in compound form.** `LEFT ANY ASOF JOIN` works because
  every kind opens a `from` source position, but `from_alias` for an
  intermediate identifier may misclassify rare patterns.
- **CTE-name visibility inside its own body.** Phase 1 says the CTE is
  not visible inside its own definition (which is right for non-recursive
  CTEs in ClickHouse). For `RECURSIVE` CTEs (rare, recent feature) the
  classifier misses the self-reference.
- **Quoted identifiers and string literals.** The tokenizer
  refuses or partially-tokenizes broken quoted spans; the classifier
  falls back to a permissive default (`['value', 'column', 'function',
'keyword']`) so the editor still shows something.
- **No grammar enforcement.** We don't reject impossible positions
  (e.g. `SELECT FROM`); we just hand back whatever the section + prev-
  token combination implies.

## Scope inheritance rules

| frame kind      | sees outer tables? | sees outer CTEs? |
| --------------- | ------------------ | ---------------- |
| `root`          | n/a                | n/a              |
| `cte_body`      | no                 | yes              |
| `from_subquery` | no                 | yes              |
| `expr_subquery` | yes                | yes              |
| `paren`         | yes                | yes              |

`cte_body` and `from_subquery` are sealed: a `SELECT FROM ‸` inside a CTE
definition doesn't see the outer query's FROM tables. Other subqueries
(scalar, IN, EXISTS) and plain parens inherit the outer scope so
correlated references resolve.

## Tests

Four layers, in increasing coverage:

- `complete.test.ts` — 80+ hand-written cases, each one a single readable
  SQL string with a `‸` marker and the expected `suggest` / `section` /
  `scope`. Grouped by category — SELECT, qualified columns, FROM/JOIN,
  WHERE/HAVING, CTEs, subqueries, SETTINGS, DDL, multi-statement,
  comments, UNION, CASE, CAST/BETWEEN/DISTINCT, window functions,
  lambdas, string literals, parameter placeholders. This is where to add
  new cases and where regressions show up with the clearest diff.
- `complete_fuzz.test.ts` — generates every prefix and every cursor
  position of a small set of representative seeds, then asserts
  invariants: never throws, `suggest` non-empty, range contains the
  cursor, prefix matches the range slice.
- `complete_corpus.test.ts` — same invariants applied to a curated slice
  of real ClickHouse queries from
  `tests/queries/0_stateless/` (see `test_corpus/clickhouse_corpus.ts`).
  New ClickHouse-specific patterns can be added there as opaque seeds.

DB-side behaviour (DESCRIBE, value-lookup) is covered by the existing
`packages/clickhouse/.../clickhouse_lookups.integration.test.ts`
against a real ClickHouse server — the classifier output composes with
that path through `DBViewMetadata`, so a separate integration test for
this module would just duplicate setup without adding signal.
