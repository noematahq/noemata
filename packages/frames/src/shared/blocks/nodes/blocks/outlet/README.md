# `@block/outlet`

The slot a section renders into.

```json
{ "@block/outlet": {} }
```

## Props

This block has no props. The current route selects a section from the page's
`routes.children`; `routes.default` selects the page's fallback section.

## Behaviour

Renders the section selected by the current route. The page's `routes.default`
provides a fallback section. An outlet renders nothing when no section is
selected, including when it appears inside another section.

Sections share the page's view, filters, colour scales, and timerange. They can
also use templates loaded by the page.
