# @block/banner

Displays a notice with one body block, such as `@block/text` or `@block/md`.
An optional title appears above the body. An optional icon appears before the
title and body, centered on the title's line, or at the top of the body when
there is no title. Optional actions appear beside or below the body. Buttons in
the actions and code in a Markdown body take their fills from the banner's
palette.

## Usage

```ts
// Warning with an icon and a Markdown body
{ '@block/banner': { color: 'warning', icon: 'triangle-alert', '@block/md': 'Two workflows are **paused**.' } }

// Title above the body
{ '@block/banner': { color: 'error', icon: 'circle-x', title: 'Collector stopped reporting', '@block/text': 'No data in 14 minutes.' } }

// Neutral notice, body under `block`
{ '@block/banner': { block: { '@block/text': 'Nothing is firing.' } } }

// Actions beside the body (default), or below it
{ '@block/banner': { actions: { '@block/button': { title: 'Resume', click } }, '@block/text': 'Paused.' } }
{ '@block/banner': { actions: { block: { '@block/button': { title: 'Resume', click } }, align: 'bottom' }, '@block/md': '…' } }
```

## Props

Uses `WithBlock<{ color?, title?, icon?, actions? }, Block>`:

| Prop      | Type                         | Default     | Description                                                                                                                  |
| --------- | ---------------------------- | ----------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `color`   | `ExpressibleBackgroundColor` | `'default'` | Surface and icon tone                                                                                                        |
| `title`   | `BlockTextInput`             | —           | Heading above the body, in semibold `md` text unless it sets its own style                                                   |
| `icon`    | `ExpressibleIconType`        | —           | Lucide icon rendered before the title and body                                                                               |
| `actions` | `BannerActions`              | —           | A block, an expression resolving to one, or `{ block, align }`; `align` is `center` (beside the body) or `bottom` (below it) |

## Element Output

`@element/box` with `role: 'note'`, `padding: 'md'`, `border: true`, and the
`color` as `backgroundColor` (`default` becomes `muted`; `muted` adds
`color: 'muted'`). Its child is a `@block/row` of:

- a `@block/row` of the `@block/icon` (when `icon` is authored, size `md`)
  and a `@block/column` of the title, the body, and bottom-aligned actions. When
  a title is present, the icon sits in a `6r` row with `align_items: 'center'`;
  `6r` is the line height of `md` text
- the centered actions, when `actions` is authored with `align: 'center'`

A string `title` becomes `md` semibold `@block/text`; a title block is wrapped in
a `@block/row` so it keeps its own width.
