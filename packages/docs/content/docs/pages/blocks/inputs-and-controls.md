---
title: 'Inputs & controls'
description: 'Blocks that let the reader steer — time ranges, search, filters, switches, buttons.'
---

Controls make frames interactive. Filter controls add predicates to a filter context. State controls read and write shared state:

- **Filter controls** — `@block/filter_bar`, `@block/search`, `@block/field_filter`, `@block/facet`, `@block/query_bar` — push a filter into the surrounding [`@block/filter_context`](composition-and-reuse.md), which descendant queries automatically respect. You wire nothing; drop a filter context around a table and a filter bar above it, and adding a filter filters the table.
- **State controls** — `@block/switch`, `@block/checkbox`, `@block/option`, `@block/timerange` — read and write a shared [state](../expressions/state-and-context.md) key. Bind the control and a query to the same key (`@expr/context_state` / `@expr/state`) and the page reacts as the reader changes it.

`@block/button` triggers an action, `@block/pagination` / `@block/cycle` step through data, and `@block/crosshair` coordinates chart interaction. Full options are in the [block reference](../../reference/block-reference.md).

## `@block/timerange` and `@block/query_bar`

The time picker. On its own, `@block/timerange` drives the page's shared `_timerange`, which every context-bound query already follows — so adding it makes the whole page time-aware. `@block/query_bar` is the common header combo: a filter bar and a time picker in one row — the default page header. It forwards `filters` and `placeholder` to the filter bar.

`comparison: true` adds a dropdown that selects the [comparison window](../expressions/queries.md#comparison-windows): off, or an offset of 1 hour, 1 day, 1 week, or 1 month earlier. The dropdown offers only offsets at least as long as the window, so the two windows don't overlap. When a new window is longer than the selected offset, the comparison changes to the shortest offset that is available, or turns off when none is. `@block/query_bar` forwards `comparison` to its time picker.

```json
{ "@block/query_bar": { "comparison": true } }
```

## `@block/filter_bar`

The filter surface. It displays the active filters from the surrounding filter context as pills — each with a funnel toggle (temporarily excludes the filter from queries without removing it), a clickable label that reopens the predicate editor to edit the filter in place, and a remove button — plus a plus button that expands an in-place predicate input with autocomplete.

Edits commit via the Done button or Enter. Each predicate is first validated with a cheap database round-trip; one that fails (bad syntax, unknown column, type error) can't be committed, and the database's error is shown inline. Filters are combined with AND.

Predefine filters with `filters`; each takes an `expression` (a boolean SQL predicate), an optional `label`, and an optional `disabled` to start paused. `size` picks the control tier: `sm` (default, matches the time picker) or `xs` (dense). On a multi-table view, set `table` to scope every filter the bar owns (and its autocomplete and validation) to one table; omit it to operate across all view tables — autocomplete unions their columns, and committed filters apply to every table.

```json
{
  "@block/filter_bar": {
    "filters": [{ "expression": "StatusCode = 'Error'", "label": "Errors only" }]
  }
}
```

Filters can also be added straight from the data, without touching the bar. Hovering a `@block/table` cell reveals a menu button beside its value that filters to or excludes that cell's value; applying the same action again takes it back off (the menu reads "Remove filter"). When the column is a view column (a `with:` scalar or a physical column of the view tables), this pushes a frame-wide filter — an ordinary filter-context pill that surfaces in a `@block/filter_bar` if one is present and re-queries the whole frame. Any other filterable column — most usefully a grouped table's aggregate alias, which can't fold frame-wide — filters _that table_ locally instead, shown as a removable chip above its body. A categorical `@block/plot` legend item opens the same quick menu on click, alongside its "only show this" / "hide this series" toggles, when its coloured series resolves to a view column.

By default a `@block/table` column is filterable when it's string-typed. A column's `filter` prop overrides that: `false` opts out, `true` opts in regardless of type, and a string is a table-local predicate the cell value is injected into. A bare column name (`"WorkspaceName"`) is shorthand for `"WorkspaceName = ?"`; `?` binds the clicked cell's value (positional) and `{Column}` binds that row's value for another column (named), so `"lower(name) = lower(?)"` and `"Region = {Region} AND Cost > ?"` both work. Exclude negates the whole predicate.

## `@block/search`, `@block/field_filter`, and `@block/facet`

Filtering controls. `@block/search` commits free text as a filter; `@block/field_filter` autocompletes a column's values in a combobox and filters on the selection; `@block/facet` is the labeled sidebar variant — it lists a column's values inline as a checkbox group, with a display `limit` and `searchable: true` to add a search input above the list for high-cardinality fields. That input's placeholder belongs to the input, so it is authored inside `searchable`: `"searchable": { "placeholder": "Find a service…" }`. All write into the nearest `@block/filter_context`, so the recipe is: a filter context wrapping the data, with these controls inside it. A bar without a `table` suggests only the columns EVERY view table has, since its predicate folds into all of them — if that comes up empty, the view combines tables with nothing in common and the odd one out belongs behind its own [`@block/frame`](composition-and-reuse.md).

Scope a control to the view table that defines the column with `table`, so a multi-table view doesn't inject the column into a query whose table lacks it. Omit `table` and the control spans every view table — `@block/search` then autocompletes the union of their columns (ones present in every table bubble to the top) and validates a committed predicate against each, since the filter folds into all of them.

`@block/field_filter` and `@block/facet` resolve table scope when their selection is non-empty. The frame stays loading until the scope resolves and the filter is applied. Clearing the selection cancels the pending lookup. An explicit `table` skips scope discovery.

```json
{ "@block/field_filter": { "field": "StatusCode", "placeholder": "Filter by status…" } }
```

```json
{ "@block/facet": { "field": "Model", "table": "metrics_sum" } }
```

## `@block/switch`, `@block/checkbox`, `@block/option`

The bound-state controls — a segmented control, a checkbox, and a single/multi select. Reach for these when the reader's choice should change a query or another block: bind the control's value and the query to the same key.

`@block/switch` is a segmented control with one segment per case — the interactive mirror of [`@block/case`](control-flow.md). Its single top-level key is a shared state slot (declared in a surrounding `@block/context`); the case map turns each value into a labelled segment, and selecting one writes that value to the slot. A `@block/case` or a query bound to the same slot then reacts.

```json
{
  "@block/switch": {
    "status": { "active": "Active", "inactive": "Inactive" }
  }
}
```

Prefer `@block/switch` whenever the choice is a handful of peer values — roughly three or fewer — so every option stays visible and one click away.

`@block/checkbox` binds a boolean to `checked`. Its default `checkbox` display shows a box with a check mark. Set `display: "switch"` to show a two-state toggle for a setting. Use `@block/switch` above to choose among several values. `variant` sets the emphasis: `secondary` (the default) uses a neutral fill, and `primary` uses the brand color when checked.

```json
{
  "@block/checkbox": {
    "title": "Show resolved",
    "display": "switch",
    "checked": { "@expr/context_state": "show_resolved" }
  }
}
```

`change` runs when the user toggles the control, with the new value bound as `checked`. A `@block/drawer` opens with that value in context. An expression runs once, and the control stays disabled until it settles. When `checked` is read-only, the control remains interactive so the expression can run a command to update the value. Writable `checked` bindings are updated on toggle, and the control reflects values emitted by the binding's source.

```json
{
  "@block/checkbox": {
    "title": "",
    "display": "switch",
    "checked": { "@expr/get": "Enabled" },
    "change": {
      "@expr/case": {
        "lookup": {
          "from": { "@expr/get": "checked" },
          "cases": {
            "true": { "@expr/command": { "workflow/enable": { "ref": { "@expr/get": "Ref" } } } },
            "false": { "@expr/command": { "workflow/disable": { "ref": { "@expr/get": "Ref" } } } }
          }
        }
      }
    }
  }
}
```

`@block/option` is the single/multi select; reach for its dropdown when a segmented control is the wrong shape: many options, options resolved from data, multi-select, or a choice where one entry is an _absence_ rather than a peer value. A placeholder plus a "None" entry expresses "not set" in a way a segmented control can't. The top-level key picks the cardinality — `single` or `multiple` — and carries all the props; `selected` is a string binding under `single` and a string-list binding under `multiple`.

```json
{
  "@block/option": {
    "single": {
      "placeholder": "Break down by",
      "options": [{ "value": "None" }, { "value": "By host" }, { "value": "By region" }],
      "selected": { "@expr/context_state": "breakdown" }
    }
  }
}
```

Each item requires `value`, which `selected` stores. The optional `title` and `icon` fields control display; `icon` uses a Lucide name in kebab case, and the label falls back to `value`. An `@expr/query` result can also provide a table of items. The resolver reads the `value`, `title`, and `icon` columns and ignores other columns. It skips rows with a NULL or empty `value`.

```json
{ "value": "p95", "title": "95th percentile", "icon": "chart-line" }
```

`options` resolves eagerly by default, so the closed trigger always shows the selection's title and icon. Set `lazy: true` for a query-backed source that should only run while the dropdown is open — the block passes the typed search text into the expression's scope as `_search` (read it with `{ "@expr/get_context": "_search" }`), and the last resolved list is kept after the dropdown closes.

Behaviour props, all off by default: `searchable` turns the trigger into a filter input (`true`, or `{ "placeholder": … }` to also set the search field's own placeholder; an eager list filters as you type, a lazy one re-queries through `_search`), `clearable` makes the empty selection a legal state with a clear affordance (`lazy` forces it on; the object form `{ "empty_label": "All services" }` names what emptiness means, shown as a value while nothing is selected), and `display: "icon_only"` collapses the trigger to the selected item's icon — or a `chevrons-up-down` fallback — with `placeholder` as its accessible label.

## `@block/form`

`@block/form` collects field values and passes them to a `submit` triggerable. Its `form` prop accepts a [form configuration](../templates.md#defining-a-template), authored inline, in a template's `configure`, or in the `Configure` column of `@expr/from_templates`. A configuration defines one form or a wizard with steps. Fields support `text`, `number`, `date`, `duration`, `select`, `multiselect`, `confirm`, and `secret` inputs. A `secret` field returns a reference such as `{ "@expr/secret": "<path>" }` and offers a choice between **Existing secret** and **New secret**. Existing secret lists the secrets declared in the workspace. New secret shows a panel that writes a declaration with `secret/create`, stores a value with `secret/set` when one is entered, selects the path, and switches the field back to Existing secret.

```json
{
  "@block/form": {
    "form": {
      "form": {
        "fields": [
          {
            "key": "objective",
            "title": "Objective (%)",
            "required": true,
            "number": { "default": 99.5, "minimum": 0, "maximum": 100 }
          }
        ]
      }
    },
    "values": { "objective": 99.9 },
    "submit_title": "Create",
    "submit": {
      "@expr/command": {
        "workflow/create": {
          "path": "@frames/mine/alerts.workflows.json",
          "name": "service_error_budget",
          "template": "@frames/@opentelemetry/workflows.templates.json#service_error_budget",
          "params": { "@expr/get_context": "values" }
        }
      }
    }
  }
}
```

The form publishes a writable state slot for each field key. The `values` prop seeds fields. A field without a seed follows its `default` in the form context, where defaults can read other fields. The field follows each new default value until it is edited. A changed field definition or seed resets the field to its seed and resumes its default.

A field key `params.<name>` names a template parameter. The form seeds these fields from `values.params` and submits them under `values.params`. In the form context, `@expr/get_context` and `@expr/context_state` read a field's `params.<name>` slot. `{{params.<name>}}` and `@expr/get` paths read the `params` object published by the form. Other field keys are form-local and appear at the top level of submitted `values`. Fields must have unique keys. A form cannot use the key `params` alongside `params.*` fields.

Submit validates every field. Required fields need values. Numbers must meet their bounds, dates must be ISO dates or date-times with a zone, durations need a unit such as `5m`, and selections must match offered options. Validation messages appear after submit. A valid submit binds field values as `values` in the triggerable's context. Empty optional fields, including cleared selections, are omitted. A `@block/drawer` opens with the values, and an expression such as `@expr/command` runs once. The form stays disabled until the expression settles. Wizard steps appear vertically. Next validates the current step before advancing. Finished steps show a summary and a pencil button that reopens the step.

`completed_steps` lists steps finished before the form, such as a choice made on an earlier page. They appear as done above the form's steps. Each step uses the same fields as [`@block/steps`](layout-and-containers.md#blocksteps): its child block is the summary, and `edit` sets the pencil button's link target:

```json
{
  "completed_steps": [
    {
      "title": "Template",
      "edit": { "frame_id": "+/manage/workflows/new" },
      "@block/text": "Error-rate alert"
    }
  ]
}
```

Setting `submit` to `{ "step": … }` adds a final wizard step, such as a review, before running the submit triggerable. The form's button defaults to **Next** and opens the step after every field is valid. The step's child block renders with the field values bound as `values`. The step's `submit` runs with the same `values`, and `submit_title` sets its button label beside **Back**. A single form with a `step` submit shows as a wizard whose first step is titled `Configure`.

The optional `check` expression is evaluated with the same `values` when the step opens. For example, `check` can dry-run the command that `submit` runs. The child block reads the result as `check`. The step's button stays disabled while `check` is pending or failed.

When `submit` is an expression, the form runs it with `values` bound. The button shows as busy, and the fields and step navigation stay disabled until the run settles. After success, the form renders the optional `success` block below the buttons with the output bound as `run`, and keeps the button disabled. Use [`@block/redirect`](control-flow.md#blockredirect) in `success` to leave the form. Without `success`, the form becomes available again. A `@block/drawer` submit opens a drawer instead.

When `check` or the run fails with an `@expr/command` error whose option matches a field key, such as `name` or `params.owner`, the form returns to that field's step. The field shows the error until its value changes. Create commands identify the option for an existing entry name, a file of the wrong kind or owned by a pack, and a parameter that fails validation. Other failures appear in the submit step with an **Edit** button for each field step. Returning to the submit step evaluates `check` again:

```json
{
  "submit": {
    "step": {
      "title": "Review",
      "description": "Preview the entry before it is written.",
      "submit_title": "Create",
      "submit": {
        "@expr/command": {
          "workflow/create": {
            "path": "@frames/mine/alerts.workflows.json",
            "name": "service_error_budget",
            "template": "@frames/@opentelemetry/workflows.templates.json#service_error_budget",
            "params": { "@expr/get_context": "values" }
          }
        }
      },
      "check": {
        "@expr/command": {
          "workflow/create": {
            "path": "@frames/mine/alerts.workflows.json",
            "name": "service_error_budget",
            "template": "@frames/@opentelemetry/workflows.templates.json#service_error_budget",
            "params": { "@expr/get_context": "values" },
            "dry_run": true
          }
        }
      },
      "success": {
        "@block/redirect": {
          "target": { "frame_id": "+/manage/workflows" },
          "notify": { "success": { "message": "Created the workflow service_error_budget." } }
        }
      },
      "@block/text": {
        "@expr/handlebars": "Creates an error budget alert at {{values.objective}}%."
      }
    }
  }
}
```

## `@block/button`

Clicking runs the `click` triggerable. A `@block/drawer` opens without navigating away. An expression runs once. While it runs, the button shows a spinner and ignores clicks. Commands settle at their outcome, and queries settle at their first result. Failed expressions appear in a toast.

```json
{
  "@block/button": {
    "title": "Open",
    "click": { "@block/drawer": { "title": "Details", "@block/text": "Drawer body" } }
  }
}
```

`variant` sets the button emphasis. `secondary` (omitted) uses a neutral fill. `primary` uses the brand fill for the view's main action; use it for the main call to action. `link` looks like an inline `@block/link`: underlined text in the first chart color, as tall as its text.

```json
{
  "@block/button": {
    "title": "Create workflow",
    "variant": "primary",
    "icon": "plus",
    "click": { "@block/drawer": { "title": "New workflow", "@block/text": "Form" } }
  }
}
```

`size` sets the text size and the button height, so a button's text matches a `@block/text` of the same size. `icon` takes an icon name, an expression, or an object with `icon_type`, `size`, `color`, and `position` (`before`, the default, or `after`). `background` fills the button with a badge palette color instead of the variant's fill, and `color` sets the label color.

## `@block/pagination` and `@block/cycle`

Step through a dataset a slice at a time. `@block/pagination` writes the current page into a binding (drive a list or a `@block/foreach` from it); `@block/cycle` is the headless version that advances through items — useful for a rotating view. Both write the current slice/item into a state key you then read elsewhere.

The control shows previous and next buttons around the range of displayed rows, such as `21–30`. When `data` is a [tagged query](../expressions/queries.md) (`{ "query": … }`), each page is one `LIMIT`/`OFFSET` query to the database and the control shows no total. Any other `data`, such as an `@expr/query`, is loaded whole and sliced in memory, and the control adds the total (`21–30 of 523`). A page past the end of a tagged query returns to the first page, unless `page` is read-only; a page past the end of in-memory data shows the last page. `@block/cycle` disables next on the last item.

```json
{
  "@block/pagination": {
    "data": { "query": "SELECT * FROM events ORDER BY Timestamp DESC" },
    "displayed": { "@expr/context_state": "displayed" },
    "page_size": 25
  }
}
```

## `@block/crosshair`

Wraps a group of charts so they share a hover crosshair and tooltip, and lets the reader brush a time axis to set the page's time range. Its `enabled` and `top_n` govern every chart's hover readout in scope, [categorical bars](visualization.md#reading-a-chart-on-hover) included — those need no shared cursor, so they read out on their own, but `"enabled": false` silences them too. Wrap your plots in one to make a row of charts feel like a single coordinated view. A drag commits every brushable axis at once, so a chart whose value axis declares a [filter brush](visualization.md#brushing-a-distribution) picks a range on both.

```json
{ "@block/crosshair": { "top_n": 5, "block": { "@block/text": "Charts" } } }
```
