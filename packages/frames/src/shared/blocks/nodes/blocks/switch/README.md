# `@block/switch`

Interactive segmented control (Chakra `SegmentGroup`). Writes a value to a
bound context slot when the reader picks a segment — the interactive mirror of
[`@block/case`](../case/README.md).

## Block Input

```ts
type BlockSwitchInput = Record<string, Record<string, ExpressibleString>>;
```

The input has exactly one top-level key — the context state slot to bind
(read/write, resolved via `@expr/context_state`). Its value is a case map:
each key is a value the control writes, mapped to its segment label. Segments
render in authored order.

Declare the slot in a surrounding `@block/context` and seed it to pre-select a
segment. When the slot resolves read-only (a non-`Subject` value) the control
disables.

## Example

```json
{
  "@block/context": {
    "extend": { "traces_mode": { "@expr/state": "Recent" } },
    "@block/switch": {
      "traces_mode": {
        "Recent": "Recent",
        "Slowest": "Slowest",
        "Errors": "Errors"
      }
    }
  }
}
```

Pair it with a [`@block/case`](../case/README.md) reading the same slot to swap
a view by selection:

```json
{
  "@block/case": {
    "lookup": {
      "from": { "@expr/get": "traces_mode" },
      "cases": {
        "Recent": { "@block/use": { "ref": "…" } },
        "Slowest": { "@block/use": { "ref": "…" } }
      }
    }
  }
}
```

## Element Output

```ts
type ElementSwitchInput = {
  selected: string;
  setSelected?: StateSetter<string>;
  cases: Array<{ value: string; label: string }>;
};
```
