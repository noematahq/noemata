# `@block/option`

A select / combobox control block. The single top-level key picks the
selection cardinality — `single` or `multiple` — and carries the whole props
bag; the two bags are identical except for `selected`'s type.

```jsonc
// Single-select
{ "@block/option": { "single": {
  "options": [{ "value": "p50", "title": "Median" }],
  "selected": { "@expr/context_state": "pct" }
} } }

// Multi-select, lazy query-backed options
{ "@block/option": { "multiple": {
  "options": { "@expr/autocomplete": { "field": "ServiceName",
    "value": { "@expr/get_context": "_search" } } },
  "lazy": true,
  "searchable": true,
  "clearable": { "empty_label": "All services" },
  "selected": { "@expr/context_state": "picked" }
} } }
```

## Options: eager vs `lazy`

`options` is a literal `BlockOptionItem[]` or an expression, and resolves
**eagerly** by default — the closed trigger always has the selected item's
title/icon. Setting `lazy: true` defers resolution until the dropdown opens
(query-backed sources don't run for a closed control); the last resolved list
is retained after close and shown while a re-open revalidates. While lazy,
the block binds its search text into the expression's scope as `_search`
(`OPTION_SEARCH_CONTEXT_KEY`) — reference it as
`{ "@expr/get_context": "_search" }`, as `@expr/autocomplete` does via its
`value`.

Each item requires `value`, which the selection stores. The optional `title`
and `icon` fields control display; `icon` uses a Lucide name in kebab case, and
the label falls back to `value`. An expression can also yield a table, such as
an `@expr/query` result. The resolver reads the `value`, `title`, and `icon`
columns and ignores other columns. It skips rows with a NULL or empty `value`.

## Behaviour props

| Prop          | Type                               | Description                                                       |
| ------------- | ---------------------------------- | ----------------------------------------------------------------- |
| `selected`    | `Expressible<string \| string[]>`  | Bindable selection (typed per variant); omitted → local state     |
| `lazy`        | `boolean` (opt)                    | Resolve `options` only while open; retains the last list          |
| `placeholder` | `ExpressibleString` (opt)          | Prompt while nothing is selected; the aria label in `icon_only`   |
| `searchable`  | `boolean \| { placeholder }` (opt) | Eager → client filter; lazy → the expression reads `_search`      |
| `clearable`   | `boolean \| { empty_label }` (opt) | The empty selection is a legal state (0-1 / 0-n); shows a clear ✕ |
| `display`     | `'full' \| 'icon_only'` (opt)      | Closed-trigger rendering                                          |

- **`clearable`** defaults to `false`. `lazy` forces it on (the schema
  rejects `clearable: false` with `lazy: true`): the full option set is never
  known, so a minimum-one-selection contract can't be upheld. The object form
  names what the empty state _means_ — `empty_label` is shown as a value (not
  a muted prompt) while nothing is selected, e.g. "All services" on a filter.
- **`searchable`**'s object form sets the search input's own placeholder,
  distinct from the control `placeholder`. Ignored in `icon_only` display.
- **`display: "icon_only"`** collapses the trigger to a square showing the
  selected item's icon (single-select) or a `chevrons-up-down` fallback.

`selected` holds item **values**. When a value resolves to a writable
`Subject` (`@expr/state` / `@expr/context_state` / `@expr/raw`) the control
reads and writes it; a literal is read-only and disables the control.

## Element Output

`@element/option` receives resolved, plain values:

| Prop                 | Type                               | Notes                                                |
| -------------------- | ---------------------------------- | ---------------------------------------------------- |
| `placeholder`        | `string \| undefined`              |                                                      |
| `searchPlaceholder`  | `string \| undefined`              | From `searchable`'s object form                      |
| `emptyLabel`         | `string \| undefined`              | From `clearable`'s object form                       |
| `multiple`           | `boolean`                          |                                                      |
| `selected`           | `string \| string[]`               | Item values                                          |
| `setSelected`        | `StateSetter<string \| string[]>`  | Absent → read-only control                           |
| `input` / `setInput` | `string` / `StateSetter<string>`   | Block-owned search text (drives `_search`)           |
| `options`            | `ElementOptionItem[]`              | `{ value, title?, icon? }`; sticky for lazy sources  |
| `search`             | `'none' \| 'client' \| 'external'` | Read-only trigger / local filter / expression filter |
| `clearable`          | `boolean`                          |                                                      |
| `display`            | `'full' \| 'icon_only'`            | `icon_only` forces `search: 'none'`                  |
| `open` / `setOpen`   | `boolean` / `StateSetter<boolean>` |                                                      |

## Design

The dropdown is a detached, square, hairline-bordered surface
(`combobox_recipe.ts`) with edge-to-edge rows: neutral hover/highlight (the
shared `optionRow` layer style) and a check indicator on the selection. The
brand-accented `optionRowAccent` variant (left bar + tint, plus the inset
list) is reserved for the timerange quick-range presets today and can later
be exposed as an authored variant here.
