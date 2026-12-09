# `@block/field_filter`

A multi-select dropdown with database-backed suggestions for a field.

## Schema

```ts
type BlockFieldFilterInput = {
  /** Column name to autocomplete against. */
  field: string;
  /** Placeholder text for the combobox input. Accepts a string or expression. */
  placeholder: ExpressibleString;
};
```

```json
{
  "@block/field_filter": {
    "field": "StatusCode",
    "placeholder": "Filter by status…"
  }
}
```

## Behavior

The block queries for suggestions while the dropdown is open and refreshes the
list as the user types. A selection filters descendant queries inside a
`@block/filter_context`. Without a filter context, the block provides
suggestions without filtering query results.

## Example

```json
{
  "@block/stack": {
    "direction": "column",
    "gap": "md",
    "children": [
      {
        "@block/field_filter": {
          "field": "StatusCode",
          "placeholder": "Filter by status…"
        }
      },
      {
        "@block/field_filter": {
          "field": "HttpMethod",
          "placeholder": "Filter by method…"
        }
      }
    ]
  }
}
```
