# `@expr/get_context`

Reads a context value by key, returning its raw Observable.

## Schema

```ts
type ExprGet = {
  '@expr/get_context': string; // context key
};
```

## Output

`Observable<T>` — the value type depends on what was stored at the key.

## Behavior

Equivalent to `useContext$()` — subscribes to the named context key
and emits whenever the value changes. This is the most basic way to
read a previously-declared binding or literal from a parent context.

## Usage

```json
{
  "@block/context": {
    "extend": {
      "greeting": { "@expr/literal": "Hello!" }
    },
    "block": {
      "@block/context": {
        "extend": {
          "value": { "@expr/get_context": "greeting" }
        },
        "block": { "@block/text": { "text": { "@expr/handlebars": "{{value}}" } } }
      }
    }
  }
}
```

## Notes

- The key must exist in an ancestor context; otherwise a
  `ContextKeyNotFoundError` is thrown.
- Returns the raw Observable without unwrapping — wrap with
  `useObservable()` if needed inside a reducer.
