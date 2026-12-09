# `@expr/local_state`

A writable value JSON-encoded into **`localStorage`**. Storage is the source of
truth; `defaults` is only the fallback used when the key is absent. Writes are
mirrored back to storage; the default value is never written.

See [`packages/dev-docs/content/frames/state-expressions.md`](../../../../../../../../packages/dev-docs/content/frames/state-expressions.md)
for the full family and the context-vs-medium model.

## Input

```jsonc
{ "@expr/local_state": { "key": "sidebar_open", "defaults": true } }
```

- `key` — stores a separate value per frame as `frame/<frameId>:sidebar_open`.
  Without a frame in scope, the key is unscoped.
- `id` — stores one value shared by every frame as `id/<id>`. An input has
  exactly one of `key` and `id`.
- `defaults` — value or expression, used when the key is absent.

## Behavior

- Reads (and JSON-parses) the key on init, falling back to `defaults`.
- Writing the binding JSON-encodes into storage; a value equal to `defaults`
  removes the key.
- Cross-tab writes (the `storage` event) flow back into the binding.

The host provides the `localStorage` store (`LocalStorageStore`, see
`apps/noemata-app`); tests use an in-memory store.
