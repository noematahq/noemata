# `@block/filter_bar`

The frame's filter surface: displays the active filters from the surrounding
`FilterContext` as pills and lets the reader add, edit, temporarily disable,
or remove them in place. Filters are combined with AND.

## Schema

```ts
type BlockFilterBarInput = {
  /** Placeholder for the expanded add-filter input. */
  placeholder?: string;
  /** Filters seeded into the surrounding context when the bar mounts. */
  filters?: FilterBarFilter[];
  /**
   * View table the bar's filters, autocomplete, and validation scope to.
   * Omit to operate across every view table. Matches `@block/field_filter`.
   */
  table?: string;
  /**
   * Control size: `sm` (36px, default — matches the timerange picker) or
   * `xs` (32px, dense). Other `Size` values clamp to the nearest tier.
   * One token drives pills, the plus button, the editor input, and its
   * Done/close buttons.
   */
  size?: Size;
};

type FilterBarFilter = {
  /** Boolean SQL predicate, contributed as an extra AND conjunct. */
  expression: string;
  /** Pill label. Defaults to the expression text. */
  label?: string;
  /** Start disabled: displayed subdued and excluded from queries. */
  disabled?: boolean;
};
```

```json
{
  "@block/filter_bar": {
    "placeholder": "Add filter…",
    "filters": [{ "expression": "StatusCode = 'Error'", "label": "Errors only" }]
  }
}
```

## Interaction model

- **Collapsed (default):** the bar is an end-aligned, background-less row —
  active filter pills followed by a plus button. An empty bar shows only the
  plus button.
- **Expanded:** clicking plus overlays a full-width search input (the same
  SQL predicate input as `@block/search`, with autocomplete) on top of the
  pills, with attached Done and close buttons. Clicking a pill's label
  opens the same input seeded with that filter's SQL. Nothing is committed
  until Done is clicked or Enter is pressed: plus-opened commits append,
  label-opened commits replace the filter in place (position and disabled
  flag survive). Committing first validates the predicate with a cheap
  database round-trip (a `LIMIT 0` probe compiled exactly like the
  committed filter would be — syntax, unknown columns, and type errors all
  surface); a failed attempt stays uncommitted with the database's error
  shown inline. The close button and Escape discard the draft; Escape with
  the autocomplete popover open dismisses the popover first.
- **Pills:** each pill leads with a funnel toggle (temporarily excludes the
  filter from queries without removing it; a paused pill renders subdued
  with a funnel-x), carries its clickable label in the middle, and ends with
  a remove button. The three segments render attached, as one control.

## How it works

Unlike `@block/search` (write-only), the bar both reads and writes the
surrounding `FilterContext`:

- **Display** subscribes to the context's `ownEntries$` — every filter in the
  scope, including ones a sibling block registered (a `@block/facet`
  selection, a `@block/table` cell menu).
- **Edits** (add / edit / toggle `disabled` / remove) go back as the single
  operation each one is — `onFilterAdd` / `onFilterUpdate` / `onFilterRemove`
  — addressed by the entry's `FilterHandle` (carried on each displayed entry,
  and captured at editor-open for an edit), never by position. The bar never
  writes the list wholesale, so an edit here can't disturb a filter it isn't
  naming — and can't hit the wrong row when a sibling reorders the list.
- **Predefined `filters`** are seeded with `FilterAPI.add` once per FilterAPI
  instance, and only while the owned list is still empty — a bar remount
  against a surviving context won't duplicate seeds on top of the reader's
  edits.

The bar is the reader's direct-manipulation surface over the whole scope, so
it can disable or rewrite a filter another block registered. That's
deliberate — and because `update` keeps the entry's identity, the block that
registered it can still retire its own filter afterwards. Removing such a
pill only lasts until that block next re-registers (a `@block/field_filter`
re-emits its selection); clear the source control to remove it for good.

Disabled filters stay in the context (so the bar keeps displaying them) and
are dropped at the query boundary (`queryFilters$`), so every descendant
query ignores them until re-enabled.

The suggestion + validation callbacks for the expanded input come from
`useSearchSuggestions`, shared with `@block/search`.

Without a surrounding `@block/filter_context` (or frame-root filter scope)
the bar renders empty and additions silently no-op.

## Element output

Renders as `@element/filter_bar` with:

| Prop             | Type                                             | Description                                       |
| ---------------- | ------------------------------------------------ | ------------------------------------------------- |
| `entries`        | `ReadonlyArray<FilterEntry>`                     | Owned filters, each with the handle that names it |
| `onFilterAdd`    | `(filter: Filter) => void`                       | Registers a new filter, appended                  |
| `onFilterUpdate` | `(handle: FilterHandle, filter: Filter) => void` | Replaces the filter named by `handle` in place    |
| `onFilterRemove` | `(handle: FilterHandle) => void`                 | Drops the filter named by `handle`                |
| `getSuggestions` | `(request, { signal }) => Promise<...>`          | WHERE-scope autocomplete for the input            |
| `validate`       | `(input, { signal }) => Promise<...>`            | Commit-time DB validation round-trip              |
| `placeholder`    | `string \| undefined`                            | Input placeholder                                 |
| `size`           | `Size \| undefined`                              | Narrowed to `xs`/`sm` (default `sm`)              |

Edits address the **handle**, not a position: a sibling on the same context
(`@block/field_filter` re-registering on a selection change) reorders the entry
list, so a positional index captured at render — or while the editor input is
open — would name the wrong row by commit time. The handle names the row through
any reorder, and a handle whose row was concurrently removed no-ops.

## Composition

`@block/query_bar` renders a filter bar next to a `@block/timerange` — the
standard frame header. Use `@block/filter_bar` directly when you need the
filter surface without the time picker.
