# `@block/tabs`

A layout block that renders a tab bar and the content of the currently selected tab.

Input is an external variant with three arms:

- **`tabs`** — an in-page toggle that owns both its selection and the content
  behind every tab.
- **`links`** — a strip that navigates, over the slot its targets render into.
  It owns neither half: the route settles which trigger is current, and the
  child block says where the target's document lands.
- **`children`** — a strip over the sections of the page it is in, naming
  `routes.children` keys. Each key supplies its own title and URL, and the
  strip's child is the `@block/outlet` those sections render into.

## `tabs`

```json
{
  "@block/tabs": {
    "tabs": {
      "items": {
        "overview": { "title": "Overview", "@block/text": "Overview content" },
        "details": { "title": "Details", "@block/text": "Details content" }
      }
    }
  }
}
```

A tab's key in `items` is its identity, and what `selected` reads and writes.
Content is a `WithBlock` child: an inline `@block/*` key, or an explicit `block`
property.

```json
{
  "@block/tabs": {
    "tabs": {
      "items": { "main": { "title": "Main", "block": { "@block/text": "Content" } } }
    }
  }
}
```

### Binding the selection

`selected` is a bindable value (literal or expression). When it resolves to a
writable `Subject` the tabs read and write it; when omitted the selection falls
back to local in-memory state and defaults to the first tab. To bind shared state
declared in a `@block/context` so it can be read/written externally, reference it
with `@expr/context_state`; to put the selection in the URL, use `@expr/url_state`.

```json
{
  "@block/tabs": {
    "tabs": {
      "selected": { "@expr/context_state": "myTabSelection" },
      "items": { "overview": { "title": "Overview", "@block/text": "Overview" } }
    }
  }
}
```

A literal `selected` pins the tab and leaves the triggers inert, since there is
nothing to write back to.

## `links`

```json
{
  "@block/tabs": {
    "links": {
      "items": [
        { "route": { "route": "@opentelemetry/hosts/{HostName}", "title": "Overview" } },
        { "route": { "route": "@opentelemetry/hosts/{HostName}/cpu", "title": "CPU" } }
      ],
      "@block/use": "@frames/@opentelemetry/hosts/{HostName}/tabs/cpu.templates.json#/block/body"
    }
  }
}
```

Every frame in the set carries the same strip and its own body underneath, so
the strip marks whichever one the reader is on. Once a route can continue into a
slot, the child becomes that slot instead and the body stops being repeated.

Each item is a frame target in `@block/link`'s grammar — `route` or
`frame_id`, carrying the tab's `title`, and each also taking the bare route or
frame ID with `title` falling back to it. The URL arm is deliberately absent: a strip
picks its current trigger by comparing targets against the frame being rendered,
and a URL names no route to compare, so it would be permanently unmarkable.

`noemata validate` reports a target that names no frame, or a `{Name}`
placeholder with no `params` key, against the item that carries it. A target
whose placeholder resolves _empty_ is a data condition, not an authoring error:
it leaves that trigger inert rather than rendering a dead anchor.

The `WithBlock` child is **required** and is any block — the arm does not know
or care which. Writing it out rather than defaulting to one keeps every point a
route continues at greppable, and leaves room to wrap the slot (padding, a
panel) without a second prop.

There is no `selected`. The reducer reads `RouteInstanceIdContext` — the
frame id of the route being rendered — and marks the deepest target
that contains it, so an entry stays marked while the reader is on a route nested
below it and only the most specific one marks. That comparison is between two
outputs of one encoder rather than against the URL bar, so it also holds in a
notebook or a story, where `RootFrameContext` stands as the fallback.

A render host publishes the route from its router before that path's own
resolution lands, so the mark moves on the click rather than when the route
resolves. At a page's own URL the resolution then moves it onto the section
`routes.default` names.

## `children`

```json
{ "@block/tabs": { "children": ["overview", "cpu"] } }
```

Each entry names a key in the `routes.children` of the page this block is
rendered in. The section supplies the trigger's title, and its URL is the page's
frame ID plus the key — so a page declares a section once instead of once in
`routes.children` and again as a trigger. Order is the array's, and naming a
subset leaves the rest reachable only by URL. Inherited pages keep the host
prefix in section links and mark the section shown under that host, including
the default section at the page's own URL.

The strip's child is the page's `@block/outlet`, so the whole page is this one
block. A page that wants the outlet somewhere else — below other content, or
inside a panel — uses the `links` arm and writes both.

`noemata validate` reports a key the page does not declare against the entry
that names it (`tab_section_not_found`); at render that trigger is titled by its
key and left inert.

## Props

### `tabs` arm — `BlockTabsSelection`

| Prop       | Type                            | Description                                     |
| ---------- | ------------------------------- | ----------------------------------------------- |
| `items`    | `Record<string, BlockTabsItem>` | Tabs by id, in bar order                        |
| `selected` | `Expressible<string>?`          | Bindable selected tab id; omitted → local state |

### `BlockTabsItem`

The record key is the tab's id — what `selected` holds.

| Prop             | Type                | Description                             |
| ---------------- | ------------------- | --------------------------------------- |
| `title`          | `ExpressibleString` | Tab trigger label, supports expressions |
| `block` / inline | `Block`             | Tab content block                       |

### `links` arm — `BlockTabsLinks`

| Prop             | Type                  | Description                             |
| ---------------- | --------------------- | --------------------------------------- |
| `items`          | `BlockTabsLinkItem[]` | Triggers, in strip order                |
| `block` / inline | `Block`               | **Required** — the slot targets land in |

### `BlockTabsLinkItem`

An external variant with one arm per target kind; each also takes the bare id
as a string, with `title` then falling back to it.

| Arm        | Type                                     | Description                                        |
| ---------- | ---------------------------------------- | -------------------------------------------------- |
| `route`    | `string \| { route, params?, title? }`   | Route, with `params` binding its `{Name}` segments |
| `frame_id` | `string \| { frame_id, query?, title? }` | Frame ID and optional query params                 |

### `children` arm — `BlockTabsChildren`

| Type       | Description                                                         |
| ---------- | ------------------------------------------------------------------- |
| `string[]` | `routes.children` keys of the page this block is in, in strip order |

## Element output

Every arm produces `@element/tabs` — a row of triggers over the content under
them. They differ in what makes a trigger current, not in what is rendered:

- `tabs: { key, title, to? }[]` — the triggers. A `to` makes the trigger
  navigate, and the live route then decides which one is current; it is absent
  on an in-page strip, and on a navigating trigger whose target resolved empty,
  which renders inert.
- `selectedTab: string?` — the current trigger, when the strip owns the
  selection. Absent on a navigating strip.
- `setSelectedTab?` — the setter; absent when the binding is read-only or the
  strip navigates, and the triggers then disable.
- `children: Record<string, Block>` — the content, as at most one entry keyed
  by whatever produced it (the selected tab's id, or a navigating arm's
  slot). Keying rather than passing the block at a fixed positional slot gives
  each tab's subtree a stable, distinct node id, so per-node persisted state
  (notably reserved heights) doesn't bleed from one tab into the next.
