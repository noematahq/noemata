# @block/page

A top-level page layout block: a padded container with an optional title above
its body. Intended as the root block of a frame's `page`.

## Padding

The `padding` prop is an `ExpressibleSize` (`xs`–`xl`) applied as outer padding
around the page. It defaults to `lg`.

## Title

The `title` prop is an `ExpressibleString`. When it resolves to a **non-empty
string**, it is rendered as the page title (`fontSize` `xl`) above the body.
The title stays on one line. Long titles end in an ellipsis and show their full
text on hover.
When `title` is absent or resolves to an empty string, no title is rendered and
only the body shows.

## Body

Provide the body as an inline `@block/...` key or with the `block` property.

## Timerange

The enclosing `@block/frame` supplies the route's default timerange from
`settings.default_timerange`. The page inherits that timerange. Set
`settings.default_timerange` on the frame or page definition to change the
route's default; it is not a `@block/page` prop.

The optional `timerange` prop sets a different timerange for the page's subtree.
Writable expressions such as `@expr/state` and `@expr/url_state` keep the
timerange editable. A literal timerange is read-only.

Without a frame or an explicit `timerange`, the page has no timerange. A nested
`@block/timerange` then needs a surrounding `@block/context` to provide one.

## Usage

```ts
// Title + body, default lg padding
{ '@block/page': { title: 'Dashboard', '@block/stack': { direction: 'column', items: [...] } } }

// Custom padding
{ '@block/page': { padding: 'xl', title: 'Hosts', block: { '@block/table': {...} } } }

// No title — just a padded body
{ '@block/page': { '@block/text': 'Body only' } }

// Dynamic title via expression (empty result => no title)
{ '@block/page': { title: { '@expr/binding': 'serviceName' }, block: {...} } }
```

## In `PageDefinition.page`

`PageDefinition.page` accepts either a full `Block` or a bare `BlockPageInput`
(this block's input without the `@block/page` wrapper). Use
`normalizePageContent` to resolve it to a concrete block before rendering:

```ts
// Both are valid page contents:
page: { '@block/page': { title: 'Dashboard', block: {...} } }
page: { title: 'Dashboard', block: {...} } // wrapped into @block/page on render
```

## Background

The page renders on a `bg.muted` surface, distinguishing the page chrome from
the panels and content placed inside it.

## Rendering

The page body includes a default `@block/crosshair`. An explicit `timerange` prop
also provides `_timerange` to the body. The page fills its parent container's
height, so the parent must have a defined height.
