# @block/tooltip

Shows a plain-text `content` when the reader hovers or focuses the trigger. The
trigger is the wrapped child block, or an info icon when there is no child. A
panel's `description` renders as the childless form beside the title.

## Usage

```ts
// Info icon trigger
{ '@block/tooltip': { content: 'What this counts' } }

// Wrapped child trigger
{ '@block/tooltip': { content: 'What this counts', '@block/badge': 'ok' } }

// Explicit block property
{ '@block/tooltip': { content: { '@expr/handlebars': '{{n}} rules' }, block: { '@block/text': 'rules' } } }
```

## Props

`{ content, size? } | WithBlock<{ content, size? }, Block>`:

| Prop      | Type                | Description                                                                     |
| --------- | ------------------- | ------------------------------------------------------------------------------- |
| `content` | `ExpressibleString` | Tooltip text. An empty string renders the child alone, or nothing               |
| `size`    | `ExpressibleSize`   | Info-icon size when there is no child, on the text size scale. Defaults to `md` |

## Element Output

`@element/tooltip` with:

- `content?: string` — resolved tooltip text; omitted while unresolved or when empty, and no tooltip renders
- `size: Size` — resolved info-icon size, defaulted to `md`
- `children?: Block` — the child block that triggers the tooltip; omitted for the info-icon form
