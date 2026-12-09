# Nodes

Block and expression type definitions for the block runtime.

## Blocks (`nodes/blocks/`)

Blocks produce visual elements or delegate to other blocks. Each block has a reducer that transforms props into a `NodeResolution`.

| Type             | Description                                     |
| ---------------- | ----------------------------------------------- |
| `@block/context` | Context scoping + binding extension             |
| `@block/text`    | Leaf text display                               |
| `@block/row`     | Horizontal layout (delegates to `@block/stack`) |

## Expressions (`nodes/expressions/`)

Expressions produce `Observable` values. Each expression type is a class extending `ExpressionInstance`.

| Type               | Description                                    |
| ------------------ | ---------------------------------------------- |
| `@expr/literal`    | Constant value                                 |
| `@expr/state`      | Creates a writable binding (`BehaviorSubject`) |
| `@expr/handlebars` | Handlebars template renderer                   |

## Elements

Elements are the output of block reducers — the visual primitives that blocks resolve to. Each block can define its own element type (e.g. `ElementText`) or use others. The `Element` union in `blocks/index.ts` collects all element types.

| Type            | Description          |
| --------------- | -------------------- |
| `@element/text` | Text display element |

## Expressible Props (`expressible.ts`)

`Expressible<T> = T | Expression` — a value that can be a raw `T` or an expression that resolves to `T` at runtime. Use `asExpressibleSchema()` to create schemas.

See [CONTRIBUTING.md](../CONTRIBUTING.md) for guidelines on adding new types.
