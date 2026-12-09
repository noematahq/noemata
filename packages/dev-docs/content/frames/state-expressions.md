# State expressions

Writable, reactive values in a frame are produced by a small family of
expressions (successors to the older `@expr/subject`). The three **creators**
(`@expr/state` / `@expr/url_state` / `@expr/local_state`) compile to a writable
`BehaviorSubject<T>`; `@expr/context_state` **references** one by context key.
They plug into the existing context / binding / control machinery
(`@block/context` extend, `@expr/get_context`, `setBindingValue`, controls such
as `@block/switch`) unchanged.

The family differs only in **where the value lives** — and that single
difference explains every behavioural divergence between them.

| Expression            | Source of truth                      | Sharing scope                 | On unmount                     |
| --------------------- | ------------------------------------ | ----------------------------- | ------------------------------ |
| `@expr/state`         | the subject itself (in-memory)       | none — local only             | **forget** (subject completed) |
| `@expr/context_state` | a state slot declared in an ancestor | the declaring context subtree | n/a — references, does not own |
| `@expr/url_state`     | the URL query string (per document)  | per browser tab               | **detach**; URL untouched      |
| `@expr/local_state`   | `localStorage` (per origin)          | per origin, live cross-tab    | **detach**; storage untouched  |

`@expr/state`, `@expr/url_state`, and `@expr/local_state` **create** state (in a
medium); `@expr/context_state` **references** state created by one of the others
in a surrounding `@block/context`. See the dedicated section below.

## The two axes: context vs. medium

Two independent mechanisms decide how a value is seen and shared. Keeping them
separate is what makes the model simple.

- **Context = visibility / propagation.** Lexical and tree-scoped. A value
  declared in `@block/context` `extend` flows down to descendants, who read it
  via `@expr/get_context` and write it via controls / `setBindingValue`.
  Shadowing and walk-up work as they do for any context key.
- **Medium = identity / persistence** (only for `url_state` / `local_state`).
  The external medium (URL, `localStorage`) is global and independent of the
  block tree. The `BehaviorSubject` is a **two-way projection** over it.

Everything is **attached to context** — i.e. declared once in an `extend` map
and consumed by key. There is intentionally **no** separate global registry of
named in-memory state: pure in-memory sharing is expressed by hoisting the
`@block/context` to a common ancestor, exactly as one would lift React state.

## `@expr/state` — in-memory

The subject _is_ the source of truth, owned by the `@block/context` that
declares it. It is the direct successor of `@expr/subject`.

```jsonc
// primitive shorthand — the value is the default
{ "@expr/state": "light" }
{ "@expr/state": 42 }

// object form — `defaults` may itself be an expression, resolved once on init
{ "@expr/state": { "defaults": { "@expr/timerange": { "from": { "value": -15, "unit": "minutes" } } } } }
```

When the declaring node unmounts, the subject is completed and the value is
forgotten. A re-read definition with unchanged `defaults` and `schema` keeps
the current value. A changed `defaults` or `schema` resets the value to the
new default. Inside `@block/foreach`, every iteration has its own child context,
so each row gets an independent value automatically.

Sharing / "naming" is the context key: declare once high in the tree, then read
it **read-only** from descendants via `@expr/get_context`, or **read/write** via
`@expr/context_state` (below). Disconnected subtrees do **not** share in-memory
state — hoist the context if they must.

## `@expr/context_state` — a writable reference to declared state

`@expr/context_state` does not create state — it **references** a state slot
declared in a surrounding `@block/context` (one of `@expr/state` /
`@expr/url_state` / `@expr/local_state`), resolving the backing `Subject` so a
control bound to it can read **and** write. This is how a control points at
_shared_ writable state by key.

```jsonc
// declare once at a chosen ancestor (picks the medium)…
{ "@block/context": { "extend": { "dark_mode": { "@expr/state": false } }, "block": { /* … */ } } }

// …reference it (read/write) from any descendant control — string shorthand:
{ "@block/checkbox": { "title": "Dark mode", "checked": { "@expr/context_state": "dark_mode" } } }

// …or the equivalent object form:
{ "@block/checkbox": { "title": "Dark mode", "checked": { "@expr/context_state": { "key": "dark_mode" } } } }
```

- The input is the context key — a **string shorthand** (`{ "@expr/context_state":
"theme" }`) or the object form (`{ "@expr/context_state": { "key": "theme" } }`).
- An **undeclared** key throws `ContextKeyNotFoundError` (sharing is explicit, so
  a missing slot is a bug, not a silent local fallback).
- A key bound to a **computed** (non-`Subject`) value resolves **read-only** —
  the control disables its write affordance.
- Unlike `@expr/get_context` (which reads context _values_ read-only),
  `@expr/context_state` preserves the `Subject`'s identity, so writes flow back
  to the shared slot. Switch a shared value between in-memory / URL / storage by
  changing only the **declaration**'s expression; references are unchanged.

The medium-agnostic split — create-at-ancestor, reference-by-key — is the
foundation of the [state-binding convergence](./state-binding-convergence.md)
(control props take an `Expressible`, resolved by `useBindableState`).

## `@expr/url_state` — URL-backed

A context binding whose value is projected onto the URL query string.

- **Read:** the projection subscribes to URL changes; on a change it decodes
  the relevant params and `.next()`s the subject.
- **Write:** a change encodes the value and updates the URL (`history.pushState`
  by default, so the back button reverts it; `history: "replace"` to opt out).
  **Loading the page is read-only** — mount reads the URL but never writes, so a
  deep-link is left intact (no normalization, no history entry).
- **`defaults`:** only a fallback used when the param is absent. The URL is
  canonical.

```jsonc
{ "@expr/url_state": { "key": "theme", "schema": { "type": "string" }, "defaults": "light" } }
{ "@expr/url_state": { "codec": "timerange", "defaults": {…} } }       // ?from=now-15m&to=now
```

### Serialization & codecs

By default a state occupies a **single** slot named by `key` (the query param).
The store owns serialization: scalars stay readable (`?theme=dark`, `?count=5`)
and objects are JSON-encoded, with strings that would otherwise parse as JSON
quoted so values keep their type across a round-trip.

Because the URL is **attacker-controllable** (via a crafted link), the opaque
value form (no codec, or `codec: "json"`) **requires a `schema`** — a JSON
Schema the decoded value must match. A value that fails validation is rejected
and the default is used. Self-validating codecs (`timerange`) supply their own
validation and need no `schema`.

A **codec** handles _multi-slot_ readable encodings. The `timerange` codec maps
a `RelativeTimerange` onto `from` / `to` params in the `now-15m` / `now` grammar
(`?from=now-15m&to=now`), re-resolving the absolute `start` / `end` against the
reader's current time on decode (so a shared link stays "relative to now");
absolute ranges fall back to ISO timestamps. `key` is a prefix joined to the
codec's relative param names — an omitted `key` designates the single
**primary** instance that emits **bare** params (`from` / `to`), and additional
instances carry a prefix (`bg.from` / `bg.to`).

`key` is a static string today. Making it expressible (so a `@block/foreach` row can
parameterize its own param, e.g. `@expr/handlebars "open_${row.id}"`, instead of
every row writing the same param) is out of scope for now.

### History

`history` selects `push` (default) or `replace`. `push` lets the back button
revert a change (good for navigational state — an open drawer, the timerange);
`replace` keeps the back stack clean for high-frequency state (a search box,
incidental toggles). Loading the page never writes either way (see below).

## `@expr/local_state` — localStorage-backed

Same projection model as `url_state`, JSON-encoded into `localStorage`, synced
across tabs via the `storage` event.

```jsonc
{ "@expr/local_state": { "key": "sidebar_open", "defaults": true } }
```

An input has exactly one of `key` and `id`. A `key` is stored per frame under
`frame/<frameId>:<key>`. An `id` is stored under `id/<id>` and shares one value
across frames.

## Policy: load and unmount never mutate the medium

The medium (URL / `localStorage`) is canonical; the binding only writes in
response to an actual change:

- **On load**, mount reads the medium (falling back to `defaults`) but never
  writes — a deep-link is left intact (default-equal params aren't stripped, no
  history entry is added).
- **On unmount**, the projection only **detaches** — it never clears the param
  / key. Clearing is always an **explicit write** (e.g. a close button writes
  the default / `null`).

This makes deep-link restore work: navigate to a URL, the matching viewer mounts
and reads its state back.

## Lifecycle / runtime shape

- In-memory state is owned and completed by its `@block/context` — today's
  behaviour, no reference counting.
- `url_state` and `local_state` are **two separate compilers**, each talking to
  its backend directly (no shared store interface or injection):
  - `url_state` reads/writes the query string via the **Navigation API**
    (`currententrychange`, falling back to `popstate`) and `history.pushState`
    — no router dependency. A multi-param value (a timerange's `from` / `to`)
    is written in a single `pushState`, so it is one history entry.
  - `local_state` uses the `LocalStorageStore` (cache + same-window / cross-tab
    notifications), which lives in `frames` so the compiler can use it directly.
  - Both use `ProjectedState` (`runtime/state/use_projected_state.ts`) to
    resolve defaults, validate values, seed a `BehaviorSubject`, and mirror
    writes to the medium. The instance releases its subscriptions in
    `dispose()`. A changed key, `defaults`, or `schema` rebinds the same
    subject and seeds it from the medium, falling back to the new default.
    Browser access checks `typeof window`; in Node, both use defaults.
- Frame scoping: `key` values use `FrameRuntime.frame.stateKey` as the frame
  identifier, so frames can use the same key independently. An `id` has no
  frame prefix.
- Echo: `ProjectedState` suppresses the change notification a write triggers
  on itself (an `applying` guard); each backend's write is also idempotent
  (no-op when the medium already holds the value), so mirroring an external
  change doesn't echo back.

## Out of scope (for now)

- Derived / mapped **writable** state (e.g. deriving a drawer's boolean `open`
  from a selection value) — and the drawer integration that motivates it.
- Auto-keying `local_state` by block/node position (a foot-gun: `localStorage`
  outlives frame-definition edits, so positional ids drift).
