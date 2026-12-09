# Expression Types

Each expression type has its own folder with:

- `*_schema.ts` — type definitions and tinyschema
- `*_compiler.ts` — default-exported `ExpressionInstance` class
- `*_compiler.test.ts` — Engine-based tests
- `README.md` — documentation

## Available Expressions

- [`@expr/literal`](./literal/) — constant value
- [`@expr/state`](./binding/) — context key lookup
- [`@expr/handlebars`](./template/) — Handlebars template
- [`@expr/combine_latest`](./combine_latest/) — parallel resolution of an expression array
- [`@expr/concat`](./concat/) — flat-concatenation of array-valued expressions
- [`@expr/_fn`](./_fn/) — JS callback applied to a resolved value (private)

See [CONTRIBUTING.md](../../CONTRIBUTING.md) for guidelines.
