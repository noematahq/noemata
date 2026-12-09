# `@expr/from_expression_json`

Runs the expression that another expression returns, given as a value or as
JSON text, and emits its values. A changed source value replaces the running
expression; an equal one keeps it. `null` emits `null`. Any other value fails
with `InvalidExpressionJSONError`.

```json
{ "@expr/from_expression_json": { "@expr/get": "row.Definition" } }
```

The expression runs as if a workspace file had written it, so it runs untrusted
content: it can read context values, query the database with the viewer's
access, and write state. Give it only values that come from workspace files.
Relative refs in the expression are not resolved against a file.
