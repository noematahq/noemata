# Block Types

Each block type has its own folder with:

- `*_schema.ts` — type definitions, tinyschema, and element types
- `*_reducer.ts` — default-exported `Reducer`
- `*_reducer.test.ts` — Engine-based tests
- `README.md` — documentation

## Available Blocks

- [`@block/context`](./context/) — child context + expression bindings
- [`@block/text`](./text/) — text display
- [`@block/row`](./row/) — horizontal layout (delegates to `@block/stack`)

## Elements

Each block's `*_schema.ts` also defines the element type(s) that its reducer
produces (e.g. `ElementText`). The `Element` union in [`index.ts`](./index.ts)
collects all element types, mirroring the `Block` union.

| Type            | Produced by   |
| --------------- | ------------- |
| `@element/text` | `@block/text` |

See [CONTRIBUTING.md](../../CONTRIBUTING.md) for guidelines.
