# `@expr/raw`

A programmatic-only expression that passes an existing `Observable`
through without transformation.

## Purpose

Block-to-block reducers sometimes need to inject a pre-constructed
`Observable` (typically a `BehaviorSubject`) into the context. The
standard `@expr/literal` wraps the value in `of(value)`, which
destroys `BehaviorSubject` identity and makes it unwritable via
`useContextBinding$()`.

`@expr/raw` solves this by returning the input Observable as-is,
preserving its type and identity.

## Usage

```ts
import { BehaviorSubject } from 'rxjs';
import { useMemo } from '../../../runtime/hooks/use_memo.ts';

const selected$ = useMemo(() => new BehaviorSubject<string[]>([]), []);

const block = {
  '@block/context': {
    extend: {
      selected: { '@expr/raw': selected$ },
    },
    // ... children can now use useContextBinding$('selected')
  },
};
```

## Behaviour

- **`BehaviorSubject` input**: passed through as-is. The context
  stores it as a binding — `useContextBinding$()` can read and write it.
- **Plain `Observable` input**: passed through as-is. The context
  stores it as a computed value.

## Serialization

`@expr/raw` is **not serializable** — it cannot appear in JSON
payloads. It is intended exclusively for programmatic use within
block-to-block reducers.
