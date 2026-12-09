# `@expr/autocomplete`

Autocomplete expression that queries a `DBRuntime` for column
name or value suggestions. Typically used as a prop to interactive
blocks (e.g. `@block/option`) rather than in a standalone context.

## Behavior

| Input             | Database Method                                   | Output             |
| ----------------- | ------------------------------------------------- | ------------------ |
| `field` only      | `dbRuntime.autocomplete.columns({ field })`       | Column suggestions |
| `field` + `value` | `dbRuntime.autocomplete.values({ field, value })` | Value suggestions  |

## Schema

```ts
type ExprAutocompleteInput = {
  /** Column name (or prefix) to autocomplete. */
  field: ExpressibleString;
  /** Optional value search prefix. When present, fetches matching values. */
  value?: ExpressibleString;
  /** Optional view table to draw suggestions from. */
  table?: ExpressibleString;
};

type ExprAutocomplete = {
  '@expr/autocomplete': ExprAutocompleteInput;
};
```

## Output

```ts
interface AutocompleteItem {
  value: string;
  title: string;
}
```

The compiler emits `Observable<AutocompleteItem[]>`.

## Context Dependencies

| Key                | Type                            | Required | Description                                    |
| ------------------ | ------------------------------- | -------- | ---------------------------------------------- |
| `DBRuntimeContext` | `ContextKey<DBRuntime>`         | Yes      | Injected by the Engine                         |
| `TimerangeContext` | `ContextKey<AbsoluteTimerange>` | No       | Passed to `values()` for time-scoped filtering |

## Usage

The primary use case is as a prop to an interactive block like
`@block/option`, which renders a selection UI populated by
autocomplete:

```json
{
  "@block/option": {
    "options": {
      "@expr/autocomplete": { "field": "StatusCode", "value": { "@expr/get_context": "input" } }
    },
    "single": { "selected": { "@expr/context_state": "selectedStatus" } }
  }
}
```

The `options` prop accepts an `Expressible<OptionItem[]>` — the
autocomplete expression maps its results to that type.

## Notes

- Without `table`, the `tables` parameter on `DBAutocomplete.columns()`
  and `DBAutocomplete.values()` is omitted: `columns()` unions every
  table of the resolved view, `values()` queries only those whose schema
  carries the field — a combined view's `system.parts` table cannot
  answer a `ServiceName` lookup.
- Each request carries an `AbortSignal` that is aborted when the
  Observable is unsubscribed (e.g. on new emission from `switchMap`).
- Timerange is read from context via `TimerangeContext` as a soft
  dependency — if not declared, `undefined` is passed.
