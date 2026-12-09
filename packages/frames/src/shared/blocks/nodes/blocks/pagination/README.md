# `@block/pagination`

Writes the current page of `data` to the writable `displayed` binding. The
control shows previous and next buttons around the displayed row range, with
the total when it is known.

## Schema

```ts
type BlockPaginationInput = {
  /**
   * The items to page. A tagged query (`{ "query": … }`) pages in the database
   * with prev/next and no total; any other value is evaluated whole and sliced
   * in memory.
   */
  data: ExpressibleIterable | TaggedQuery;
  /** Writable binding the current page is written into. */
  displayed: Expression;
  /** Items per page. Defaults to 10. Accepts a number or expression. */
  page_size?: ExpressibleNumber;
  /**
   * Bindable current page index (0-based). A writable binding makes the page
   * externally controllable; omitted → local in-memory state (default `0`).
   */
  page?: Expressible<number>;
  compact?: boolean;
};
```

## Paging sources

- **Tagged query `data`** pages in the database with
  `LIMIT page_size + 1 OFFSET page * page_size`. The extra row indicates
  whether another page exists and is not displayed. The query does not count
  rows, so `total` is `null`. A page past the end returns no rows; the block
  writes page 0 to a writable `page` binding, while a read-only binding keeps
  showing the empty page. The page resets to 0 when the resolved query or page
  size changes.
- **Any other `data`** is compiled, coerced to an array with `toArray()`, and
  sliced. `total` is the array length, and a page past the end shows the last
  page, which is written back into a writable `page` binding.

A `page_size` below 1 pages one item at a time.

## Element output

`@element/pagination`:

| Prop           | Type                   | Description                                        |
| -------------- | ---------------------- | -------------------------------------------------- |
| `loading`      | `boolean`              | `false` once data is resolved                      |
| `compact`      | `boolean`              | Tighter spacing                                    |
| `page`         | `number`               | Displayed page index (0-based)                     |
| `pageSize`     | `number`               | Rows per page                                      |
| `rowCount`     | `number`               | Rows on the displayed page                         |
| `hasNext`      | `boolean`              | Whether a later page has rows                      |
| `total`        | `number \| null`       | Rows across all pages; `null` without a count      |
| `onPageChange` | `StateSetter<number>?` | Change the page; absent when the page is read-only |

The control and CLI table preview show the displayed row range, such as
`21–30` or `21–30 of 523`. A one-row page shows its row number, such as `3 of
12`. An empty result shows `0` or `0 of 0`.

## Page binding

When `page` resolves to a writable `Subject` — typically
`{ "@expr/context_state": "…" }`, referencing a slot declared in a
surrounding `@block/context` — the page index is read from and written to it.
When `page` is omitted, the block uses local state starting at 0. A plain value
is read-only and disables navigation.

## Example

```json
{
  "@block/context": {
    "extend": {
      "rows": { "@expr/state": { "defaults": [] } }
    },
    "@block/stack": {
      "direction": "column",
      "children": [
        {
          "@block/foreach": {
            "fragment": {
              "from": { "@expr/get_context": "rows" },
              "@block/text": { "text": { "@expr/handlebars": "Row: {{row.Body}}" } }
            }
          }
        },
        {
          "@block/pagination": {
            "data": { "query": "SELECT Body FROM otel_logs ORDER BY Timestamp DESC" },
            "displayed": { "@expr/context_state": "rows" },
            "page_size": 10
          }
        }
      ]
    }
  }
}
```
