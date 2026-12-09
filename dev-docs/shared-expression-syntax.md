# Shared expression syntax

SQL text enters a query tree as a `QuerySyntaxNode` leaf over a `QuerySyntax`
(`@noemata/sql/query_syntax.ts`): the text and the grammar position it is
written for (`expression`, `relation`, `statement`, `select_item`,
`sort_item`, `grouping_element`, or `name`). A syntax is not a query node.

`cached.syntax.<position>(text)` of an interning table's cached builders interns
one syntax per position and text in the table, or returns the syntax of an
ancestor table, and returns the syntax's one leaf without placeholder values.
A store's documents intern their text in the store's table when they load, so
recreated documents and the pages and runs of the store share syntaxes for
identical text. `q.cached.syntax` interns the text of a module constant in the
process table. `q.cached.syntax.<position>({ sql, parameters })` returns a new leaf with
the values over the interned syntax. `q.uncached.syntax` builds a new syntax
on every call.

Each dialect reads a syntax once and keeps the reading on it, keyed by dialect
name: the node the text reduces to without bound values, or the fields of the
parse failure. The reading is built with the cached constructors for an
interned syntax and the uncached ones for any other. The dialect does not keep
its parse tree after the reduction. A leaf without values or a level context
parses to the reading; a leaf with values keeps its own parse. A text whose
reading failed is never parsed again under that dialect: the leaf stays itself
and renders as written, and strict callers receive a new parse error from the
kept fields. Unexpected exceptions, such as a statement with a trailing
`FORMAT`, are not kept.

Text facts (`QueryParser.textFacts`: names, free names, aggregate calls, and
tables) are kept on the syntax. A leaf whose `Identifier` values change its
text keeps its own facts. A reader that needs the dialect's tree rather than
the node, such as the ClickHouse printer for text with no node form, keeps
the tree on the syntax (`syntaxTree` in `@noemata/clickhouse-sql/syntax_trees.ts`).

The expression cache retains at most 32,768 texts and 8,388,608 UTF-16
characters; each other position retains at most 4,096 texts under the same
character limit. These limits bound the lookup indexes, not total node memory.
Leaves retain their syntaxes after eviction; a later lookup of an evicted text
creates a new syntax. These capacities
are configuration choices, not measured pack counts. Opt-in query-preparation
metrics report `expression`, `statement`, and `syntax` (every other position)
cache hits and misses, entries, retained key characters, and SQL parse
attempts.
