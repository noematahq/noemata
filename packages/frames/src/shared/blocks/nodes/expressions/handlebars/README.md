# `@expr/handlebars`

Renders Handlebars templates against context values or rows from a table. The context form returns a string; the rows form returns a string column.

## Input forms

`ExprHandlebarsTemplate | ExprHandlebarsRowsInput`

| Form             | Example                                                                                      |
| ---------------- | -------------------------------------------------------------------------------------------- |
| String shorthand | `{ "@expr/handlebars": "Hello, {{name}}!" }`                                                 |
| Object           | `{ "@expr/handlebars": { "template": "{{method}} {{path}}" } }`                              |
| Rows tuple       | `{ "@expr/handlebars": [{ "@expr/get": "alerts" }, "{{AlertName}}"] }`                       |
| Rows object      | `{ "@expr/handlebars": { "from": { "@expr/get": "alerts" }, "template": "{{AlertName}}" } }` |

## Rows form

`[from, template]` or `{ from, template }` renders the template once per row of
the `from` table and returns a string column. The template reads only the row.
As an operator (a pipeline step or an `@expr/derive` column) the bare template
renders over the incoming table.

## Helpers

`{{format value "name" option=…}}` formats a value with the block format
vocabulary: `{{format Value "number" decimals=2}}`, `{{format FiredAt "date"}}`,
`{{format BudgetRemaining "percent"}}`. Hash arguments are the format's
options. A null value renders empty.

`{{key_of value}}` lowercases a string and replaces each run of characters other
than ASCII letters and digits with `_`, trimming `_` at both ends:
`{{key_of title}}` turns `API error burst!` into `api_error_burst`.

## Instance

- Compiles the template once, with HTML escaping off (`noEscape`): the output is text, never HTML.
- Context form: subscribes to the context value of each referenced name and renders again when one changes.
- Rows form: decodes only the columns the template names and renders each row. A template that reads the row as a whole (`{{this}}`, `{{.}}`, `{{@root}}`) decodes every column.
- Input/output types: `ExpressionInstance<ExprHandlebarsTemplate | ExprHandlebarsRowsInput, string | Column>`.
