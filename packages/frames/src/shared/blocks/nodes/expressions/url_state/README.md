# `@expr/url_state`

A writable value projected onto the **URL query string**. The URL is the
source of truth; `defaults` is only the fallback used when the param is absent.
Writes are mirrored back to the URL; the default value is never written, so
deep-links stay clean.

See [`packages/dev-docs/content/frames/state-expressions.md`](../../../../../../../../packages/dev-docs/content/frames/state-expressions.md)
for the full family and the context-vs-medium model.

## Input

```jsonc
{ "@expr/url_state": { "key": "theme", "schema": { "type": "string" }, "defaults": "light" } }
{ "@expr/url_state": { "key": "filter", "schema": { "type": "object" }, "defaults": {} } }
{ "@expr/url_state": { "codec": "timerange", "defaults": {…} } }       // ?from=now-15m&to=now
{ "@expr/url_state": { "key": "bg", "codec": "timerange" } }           // ?bg.from=…&bg.to=…
```

- `key` — the query param name. Required for the opaque value form; optional for
  the `timerange` codec, where omitting it gives the primary instance bare param
  names (`from` / `to`).
- `schema` — **required** for the opaque value form (no codec, or `codec: "json"`).
  A JSON Schema the decoded URL value must match; a value that fails validation
  is rejected and `defaults` is used. This is a security boundary — the URL is
  attacker-controllable via a crafted link.
- `defaults` — value or expression, used when the param is absent or invalid.
- `codec` — `json` (default, opaque single slot) or `timerange` (readable
  `from` / `to` bounds, self-validating, no `schema` needed).
- `history` — how a write updates the URL: `push` (default; the back button
  reverts it) or `replace` (for high-frequency state like a search box, so the
  back stack isn't spammed).

## Behavior

- The value occupies a single query param named `key` (or `from` / `to` for the
  `timerange` codec). Serialization keeps scalars readable and JSON-encodes
  objects, so values keep their type across a round-trip; the decoded value is
  validated against `schema`.
- The `timerange` codec spreads a `RelativeTimerange` onto `from` / `to` bounds
  in the `now-15m` / `now` grammar; on read it re-resolves `start` / `end`
  against the reader's current time, so a shared link stays "relative to now".
- **Load is read-only**: on mount it reads the param(s) (falling back to
  `defaults`) but never writes — a deep-link is left intact (default-equal
  params are not stripped, no history entry is added). Only an actual change
  (a control write, or an external change reflected back in) writes; a value
  equal to `defaults` removes the param(s).
- The URL is read/written directly (no router dependency). Changes — own writes,
  back/forward, and programmatic navigations by any code — are observed via the
  Navigation API (`currententrychange`) when available, otherwise via `popstate`
  plus a small `history.pushState` / `replaceState` patch. Browser-only;
  in non-browser environments it reads as absent and never writes.
