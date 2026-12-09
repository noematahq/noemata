# @noemata/db

Shared database utilities used across Noemata's databases.

## `sql_completion/`

- `completion_types.ts` — the completion contract a dialect adapter (e.g.
  `@noemata/clickhouse`) implements: the classified cursor context and the
  suggestions it resolves to.
- `cursor_marker.ts` — the in-string cursor marker used to express a caret
  position in test fixtures and prompts.

## `resources/`

- `installed_resources.ts` — resources discovered on a physical table and
  columns excluded from scan predicates.
