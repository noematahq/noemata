# `@block/accordion`

A layout block that renders a set of titled, collapsible panels. Unlike
`@block/tabs`, several panels can be expanded at once (the default), and every
panel starts expanded.

## Usage

### Record form (recommended)

Item keys come from the record keys:

```json
{
  "@block/accordion": {
    "items": {
      "overview": { "title": "Overview", "@block/text": "Overview content" },
      "details": { "title": "Details", "@block/text": "Details content" }
    }
  }
}
```

### Array form

Keys are optional and default to the array index:

```json
{
  "@block/accordion": {
    "items": [
      { "title": "Panel A", "@block/text": "Content A" },
      { "key": "b", "title": "Panel B", "@block/text": "Content B" }
    ]
  }
}
```

### Single-open mode

Set `multiple: false` so opening one panel collapses the others. The first
panel starts open.

```json
{
  "@block/accordion": {
    "multiple": false,
    "items": { ... }
  }
}
```

## Props

| Prop       | Type                                                              | Description                                         |
| ---------- | ----------------------------------------------------------------- | --------------------------------------------------- |
| `items`    | `BlockAccordionItem[] \| Record<string, BlockAccordionItemEntry>` | Panel definitions                                   |
| `multiple` | `boolean?`                                                        | Allow multiple panels open at once (default `true`) |

### Item props

| Prop             | Type             | Description                               |
| ---------------- | ---------------- | ----------------------------------------- |
| `key`            | `string?`        | (array form) Unique id; defaults to index |
| `title`          | `BlockTextInput` | Trigger label, as `@block/text` input     |
| `block` / inline | `Block`          | Panel content block                       |

## Element output

Produces `@element/accordion` with:

- `value: string[]` — expanded item keys (all items open initially)
- `setValue: (keys) => void` — expansion setter (non-serializable function)
- `multiple: boolean` — forwarded behavior flag
- `items: { key, title }[]` — plain data for triggers
- `children: Record<string, Block>` — every item's content, keyed by id
