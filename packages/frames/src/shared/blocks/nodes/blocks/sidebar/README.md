# `@block/sidebar`

A collapsible container, like a nav rail. Open, it shows a header (`title`) and
its body block; collapsed, it shrinks to a slim rail with a single button to
reopen. The body is supplied via `WithBlock` (inline or `block`) and stays
mounted while collapsed (hidden with CSS), so its interactive state survives a
toggle.

## Props

Inherits [`BoxStyleProps`](../layout_options.ts) (`width`, `height`, `padding`).

| Prop      | Type                  | Default              | Description                                                                                                      |
| --------- | --------------------- | -------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `title`   | `ExpressibleString`   | —                    | Header label shown while open.                                                                                   |
| `open`    | `ExpressibleBoolean`  | `@expr/state`(false) | Open/closed binding. A writable binding (the default) drives the toggle; read-only pins it and hides the toggle. |
| `icon`    | `ExpressibleIconType` | `square-arrow-right` | Lucide icon for the reopen affordance while collapsed. (Open always uses `square-arrow-left`.)                   |
| `width`   | `Width`               | `64c`                | Open width.                                                                                                      |
| `height`  | `Height`              | fills vertically     | Height; defaults to stretching to the parent's height.                                                           |
| `padding` | `ExpressibleSpacing`  | `md`                 | Inner inset.                                                                                                     |
| body      | `WithBlock<Block>`    | —                    | Content block (inline or via `block`).                                                                           |

A sidebar starts collapsed. Seed it open by binding `open` to a writable state,
e.g. `{ "@expr/state": { "defaults": true } }`, or share that state across
blocks via a named `@expr/state`.

## Example

```json
{
  "@block/sidebar": {
    "title": "Navigation",
    "open": { "@expr/state": { "defaults": true } },
    "@block/stack": {
      "direction": "column",
      "items": [{ "@block/text": "Overview" }, { "@block/text": "Services" }]
    }
  }
}
```
