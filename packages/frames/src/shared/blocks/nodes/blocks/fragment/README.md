# `@block/fragment`

A transparent block that passes children through without producing a visible UI element. Where the surrounding position holds several nodes, the snapshot replaces the fragment with its children.

## Usage

### Passthrough

```json
{ "@block/fragment": { "@block/text": "Hello" } }
```

### Array children

```json
{
  "@block/fragment": [{ "@block/text": "First" }, { "@block/text": "Second" }]
}
```

### Record children

```json
{
  "@block/fragment": {
    "header": { "@block/text": "Title" },
    "body": { "@block/text": "Content" }
  }
}
```

### Keyed child

Inserts a child under a specific key in the parent's record:

```json
{ "@block/fragment": { "key": "mySlot", "value": { "@block/text": "Named child" } } }
```

### Named child

An `id` alongside a single child (inline, or under `block`) names that subtree
with a declared node `id`, so the runtime can address it via
`engine.getNodeById`. Because a fragment adds no chrome, context, or layout,
this names a child block that has no `id` prop of its own (`@block/use` takes
its own `id`, so it needs no wrapper):

```json
{
  "@block/fragment": {
    "id": "recent_activity",
    "@block/column": [{ "@block/text": "Recent" }, { "@block/table": { "from": "activity" } }]
  }
}
```

A fragment does not take an expression. Use `@block/case` to choose among
blocks written in the file, and `@block/from_block_json` to render blocks that
an expression returns.

## Element output

The fragment renders its children without adding a visible element or layout.
