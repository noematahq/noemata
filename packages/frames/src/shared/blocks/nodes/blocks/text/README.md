# `@block/text`

Displays text in a box. Produces one `@element/text` element, which takes the
box props of `@block/box` without a wrapping `@element/box`. Its width and
height default to content sizing; text wraps at its parent's width.

## Progressive Input

`BlockTextInput = string | number | Expression | BlockTextProps`

| Form             | Example                                                                |
| ---------------- | ---------------------------------------------------------------------- |
| String shorthand | `{ "@block/text": "Hello" }`                                           |
| Number shorthand | `{ "@block/text": 42 }`                                                |
| Expression       | `{ "@block/text": { "@expr/state": "greeting" } }`                     |
| Full object      | `{ "@block/text": { "text": "Title", "size": "xl", "color": "red" } }` |

### `BlockTextProps` (structured)

```ts
interface TextSpanStyle {
  color?: ExpressibleTextColor;
  weight?: ExpressibleFontWeight;
  format?: ExpressibleFormat;
}

type TextSpanInput = ExpressibleText | (TextSpanStyle & { text: ExpressibleText });

type BlockTextProps = BoxProps &
  TextSpanStyle & {
    text: ExpressibleText | TextSpanInput[];
    size?: ExpressibleSize;
    white_space?: ExpressibleWhiteSpace;
    text_overflow?: ExpressibleTextOverflow;
    description?: ExpressibleString;
    icon?: PositionedIconInput;
  };
```

`description` adds an info icon after the text with the description in its
tooltip, like a panel's `description`. The reducer emits it as an
`@block/tooltip` child of `@element/text`.

`white_space` and `text_overflow` take the CSS values. `text_overflow` applies
when `white_space` is `nowrap` or `pre`, and defaults to `ellipsis`.

`icon` is an icon name, an expression, or `{ icon_type, size, color, position }`
with `position` `before` (the default) or `after`. The gap and the default icon
size come from `iconTextStyle` in `@noemata/ui`, as they do for `@block/button`
at the same `size`.

`text` accepts a raw string or number (or an expression resolving to one);
`size`/`color` accept a raw string or an expression (`Expressible<string>`).

`format` reuses the shared `Format` union (`"number"`, `"bytes"`, `"duration"`,
`"percent"`, `"rate"`, `"date"`, `{ currency: ... }`, …) — the same options
available on `@block/stat` and `@block/table` columns. It applies only when the
resolved `text` value is a number; string values pass through untouched.

### Spans

An array `text` is a list of spans rendered inline, in order, on one line. A
span takes its `color`, `weight`, and `format` from the block unless it sets its
own, and the reducer resolves that inheritance, so each `ElementTextSpan`
carries the tone and weight it renders with. Span text is never parsed, so
markup in a resolved value renders as literal text. A span list is written under
`text` rather than at the root of the block, where the grammar reads an array as
a list of child blocks.

```json
{
  "@block/text": {
    "color": "muted",
    "text": [{ "text": 1694, "weight": "bold", "color": "default" }, " runs / hour"]
  }
}
```

## Reducer

- Normalizes progressive input → `BlockTextProps`.
- Resolves each span in its own keyed scope, unwrapping every channel together
  so one pending span does not delay the others' subscriptions.
- Compiles each expressible prop via `useCompiler()` + `useMemo()`.
- Subscribes to compiled Observables via `useEffect` + `useRef`.
- Returns `@element/text` element with resolved values.
