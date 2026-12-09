# @block/column

A convenience block that delegates to `@block/stack` with `direction: 'column'`.
Mirrors `@block/row` which delegates with `direction: 'row'`.

## Usage

```ts
// Array shorthand
{ '@block/column': [{ '@block/text': 'A' }, { '@block/text': 'B' }] }

// With options
{ '@block/column': { gap: 'lg', padding: 'md', items: [{ '@block/text': 'A' }, { '@block/text': 'B' }] } }
```

## Props

Shares the box options (`width`/`height`/`padding`) and flex options
(`gap`/`align_items`) with `@block/stack`, all forwarded straight through.

| Prop          | Type                 | Default | Description             |
| ------------- | -------------------- | ------- | ----------------------- |
| `gap`         | `ExpressibleSpacing` | —       | Gap between children    |
| `align_items` | `AlignItems`         | —       | Cross-axis alignment    |
| `padding`     | `ExpressibleSpacing` | —       | Inner padding           |
| `width`       | `Width`              | —       | Box width               |
| `height`      | `Height`             | —       | Box height              |
| `items`       | `Block[]`            | —       | Column items (required) |

## Element Output

No dedicated element — delegates to `@block/stack` which produces `@element/stack`.
