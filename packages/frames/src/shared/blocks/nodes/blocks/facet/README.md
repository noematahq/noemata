# `@block/facet`

A labeled, single-field value filter for sidebars and filter panels. Renders the
field's values as an inline checkbox list; with `searchable`, a search input
sits above the list and narrows the values as the reader types. The selection
contributes a `<field> IN (…)` predicate to the surrounding
[`@block/filter_context`](../filter_context/README.md).

## Schema

```ts
type BlockFacetInput = {
  /** Column to facet on. */
  field: string;
  /** Header label. Defaults to `field`. */
  title?: ExpressibleString | false; // `false` omits the header (e.g. inside an accordion)
  /** Selected-values binding. Omitted → in-memory `@expr/state` seeded `[]`. */
  selected?: Expression;
  /** Max values shown in list mode (selected values beyond the cap stay visible). Default 5. */
  limit?: ExpressibleNumber;
  /**
   * Add a search input above the list that narrows the values. `true` uses
   * `Search <field>…`; the object form names its own placeholder.
   */
  searchable?: boolean | { placeholder: ExpressibleString };
};
```

```json
{
  "@block/facet": { "field": "Model" }
}
```

## How it works

`@block/facet` resolves the field's values via
[`@expr/autocomplete`](../../expressions/autocomplete/README.md), caps them to
`limit`, and emits `@element/facet` (a checkbox group). It contributes the
`<field> IN (…)` predicate via the
shared `useFieldInFilter` hook.

With `searchable`, the list renders a search input on top: the typed text
becomes the autocomplete prefix, so the values narrow as the reader types — the
right fit for high-cardinality fields. Without it, the autocomplete runs with an
empty prefix (the field's top values).

In both modes a **currently-selected value is always shown**, appended after the
capped/filtered values when it falls outside them, so a selection is never hidden.

Values are **not** ranked by frequency and carry no counts — they reuse the
editor autocomplete path. Frequency-ranked facets with counts may come later.

## Example — a filter sidebar

```json
{
  "@block/filter_context": {
    "@block/sidebar": {
      "title": "Filters",
      "open": { "@expr/state": { "defaults": true } },
      "@block/stack": {
        "direction": "column",
        "gap": "lg",
        "items": [
          { "@block/facet": { "field": "Model" } },
          { "@block/facet": { "field": "User", "searchable": true } }
        ]
      }
    }
  }
}
```
