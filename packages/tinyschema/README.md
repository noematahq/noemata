# @noemata/tinyschema

Provides typed schema construction, inspection, validation, and serialization for shared browser and Node.js code.

## Responsibilities

- Build schemas with `ts`, infer their TypeScript types, and group named definitions into `Document` instances.
- Resolve schema paths and union variants, including lazy and recursive definitions.
- Create validators, report validation errors, and check document satisfiability.
- Merge object layers with `mergeSchemaValues`: recursively merge plain objects, replace arrays and scalars, and replace external union variants when their selecting keys change.
- Describe OpenAPI operations and derive generic client types through `@noemata/tinyschema/oats`.

## Boundaries

Keep application and domain schemas in their owning packages. Noemata API contracts belong in [specs](../specs/README.md); telemetry schemas belong in [telemetry](../telemetry/README.md).

`mergeSchemaValues` operates on supplied objects and an optional schema. File discovery, YAML/JSON loading, environment parsing, defaults, and secret redaction belong in [app-config](../app-config/README.md). Merging does not validate the result.

Keep HTTP execution, Fastify integration, logging, SDK initialization, and repository tooling outside this package. Its runtime dependencies are generic schema and value utilities; it has no dependency on Noemata application packages.

Import schema utilities from `@noemata/tinyschema` and OpenAPI builders/types from `@noemata/tinyschema/oats`.

Validators preserve missing-field errors in composed objects without reporting unconditionally declared fields as unexpected. Genuine unknown keys and `additionalProperties` exclusions remain errors. Diagnostic cleanup follows `$ref` and `allOf`; it does not borrow declarations from other union or conditional arms.

## Generics

Use `ts.generic(name, parameters, body)` for a schema factory with lexical arguments. Each application emits ordinary `$defs` and `$ref` keywords for draft 2019-09 and draft 2020-12.

```ts
import { ts, type GenericSchemaFactory, type GenericTypeLambda } from '@noemata/tinyschema';

interface ListType extends GenericTypeLambda<{ Item: unknown }> {
  readonly type: this['slots']['Item'][];
}

const list: GenericSchemaFactory<ListType> = ts.generic('List', { Item: ts.any() }, ({ Item }) =>
  ts.array(Item),
);
const text = ts.string();
const strings = list({ Item: text });
const nested = list({ Item: strings });
```

- Supply every declared argument and no extra arguments. Parameter schemas constrain TypeScript argument types. Runtime restrictions come from the supplied schemas, such as `ts.string({ minLength: 1 })`.
- Use a `GenericTypeLambda` when callers need the result type to depend on an argument. Without one, the factory has an unconstrained result type.
- Reuse argument schema objects to reuse an application. The body runs lazily once per distinct tuple of argument identities. Nesting a generic or forwarding an argument keeps its lexical binding.
- Argument and body `oneOf` groups keep their nesting. Each group must match exactly one alternative, including when alternatives overlap.
- Recursive calls must reuse their argument schemas and occur in a child position. Expanding recursion, such as `Tree<Array<T>>` at every level, exceeds the serializer's limit of 64 nested applications.
- Define argument-independent fragments outside the callback with `ts.def` or `document.def`. An anonymous object repeated in a callback still emits a copy in each application.
- Use `ts.def` inside the callback for local helpers. Helpers from different applications may have the same source name; serialization assigns distinct names. Exported `document.def` names must be unique within their document.
- Wrap an application with `document.def('Name', application)` when other documents need a stable reference. Pass schema objects to refer to generated definitions; their suffixes depend on traversal order.
- Compose open object fragments with `ts.allOf` and close the complete object with `unevaluatedProperties: false`. A closed fragment rejects fields supplied by another fragment.
- Native `$dynamicRef` and `$dynamicAnchor` are available through `ts.raw` for draft 2020-12 output. The runtime validator targets draft 2019-09 and rejects these keywords. Keyword spellings inside literal data and annotations remain unchanged.
