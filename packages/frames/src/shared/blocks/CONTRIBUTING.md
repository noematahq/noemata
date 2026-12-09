# Contributing: Block Runtime

Declare authored block and expression types and schemas in `packages/frames-schema/src/blocks/nodes/`.
Keep rendered element types, reducers, and expression instance classes in `packages/frames/src/shared/blocks/nodes/`.
Import `blocksDocument` from `@noemata/frames-schema/schema_documents.ts` for schema registration.
Import `block()` and `expr()` from `@noemata/frames-schema/blocks/block.ts` and
`@noemata/frames-schema/blocks/expression.ts` when constructing descriptors.

## Naming

| Concept           | Convention           | Example                      |
| ----------------- | -------------------- | ---------------------------- |
| Block type        | `Block{Name}`        | `BlockText`, `BlockRow`      |
| Expression type   | `Expr{Name}`         | `ExprLiteral`, `ExprBinding` |
| Element type      | `Element{Name}`      | `ElementText`                |
| Element input     | `Element{Name}Input` | `ElementTextInput`           |
| Structured props  | `Block{Name}Props`   | `BlockTextProps`             |
| Progressive input | `Block{Name}Input`   | `BlockTextInput`             |
| Expression input  | `Expr{Name}Input`    | `ExprHandlebarsInput`        |

**Input vs Props**: `Props` is the structured object form. `Input` is the progressive union
that includes shorthands. Example:

```ts
type BlockTextProps = {
  text: ExpressibleString;
  size?: ExpressibleString;
};
type BlockTextInput = string | Expression | BlockTextProps;
```

## Type Aliases, Not Interfaces

Block, Expression, and Element types **must** use `type`, not `interface`. These types
are matched against the abstract mapped types (`AbstractBlock`, `AbstractExpression`,
`AbstractElement`), which use `{ [K in \`@prefix/\${string}\`]: ... }`. Interfaces
cannot satisfy mapped type constraints.

```ts
// ✅ Correct
type BlockText = {
  '@block/text': BlockTextInput;
};

type ElementText = {
  '@element/text': ElementTextInput;
};

// ❌ Wrong — interface is not assignable to AbstractBlock / AbstractElement
interface BlockText {
  '@block/text': BlockTextInput;
}
```

## Typed Schema Declarations

Always use typed variable declarations for schemas. **Never** use `as Definition<T>` or
`as Schema<T>` casts — they mask type mismatches between the schema and the type.

```ts
// ✅ Correct — type mismatch is caught at compile time
const blockTextPropsSchema: Definition<BlockTextProps> = blocksDocument.def('BlockTextProps', ...);

// ❌ Wrong — hides schema/type mismatches
const blockTextPropsSchema = blocksDocument.def('BlockTextProps', ...) as Definition<BlockTextProps>;
```

## Union Types

Each category exports a union type from its index file:

- **`Block`** — union of all block types (`@noemata/frames-schema/blocks/nodes/blocks/index.ts`)
- **`Expression`** — union of all expression types (`@noemata/frames-schema/blocks/nodes/expressions/index.ts`)
- **`Element`** — union of all element types (`@noemata/frames/shared/blocks/nodes/blocks/index.ts`)

Adding a new block, expression, or element requires adding it to the corresponding
union. The `Block` union is enforced by the registry — it won't compile until
registered.

### `Block` vs `AbstractBlock`

Always use the concrete `Block` union in schema types, element output types, and
reducer signatures. `AbstractBlock` is a structural type (`{ [K in \`@block/\${string}\`]: unknown }`) —
any object with an `@block/`key matches it, including invalid or misspelled
block types. The`Block` union restricts references to registered block types.

```ts
// ✅ Correct — only valid block types are accepted
type ElementTabsInput = {
  children: Block;
};

// ❌ Wrong — any { '@block/typo': ... } would match
type ElementTabsInput = {
  children: AbstractBlock;
};
```

`AbstractBlock` is only appropriate in runtime internals (engine, snapshot builder)
that must handle any block generically.

## Prefer Enum Constants

Use design token enums from `blocks/constants.ts` instead of raw `number` or `string`
for sizing, spacing, and color properties:

| Concept          | Type              | Values                                                   |
| ---------------- | ----------------- | -------------------------------------------------------- |
| Size             | `Size`            | `'xs' \| 'sm' \| 'md' \| 'lg' \| 'xl'`                   |
| Spacing          | `Spacing`         | `Size \| 'none'`                                         |
| Text color       | `TextColor`       | `'default' \| 'muted' \| 'inverted' \| ...`              |
| Background color | `BackgroundColor` | `TextColor \| 'info'`                                    |
| Justify content  | `JustifyContent`  | `'start' \| 'center' \| 'end' \| 'space-between' \| ...` |

Each has a corresponding `*Schema` and `Expressible*` variant with schema.

## Schema Composition

Compose types and schemas from lower-level blocks instead of duplicating definitions.

```ts
// row_schema.ts derives its props from stack
type BlockRowProps = {
  gap?: BlockStackProps['gap']; // reuses Size from stack
  items: BlockStackProps['children']; // reuses Block[] from stack
};
```

This ensures changes to shared types (e.g. `gap` changing from `number` to `Size`)
propagate automatically.

## Normalization and Memoization

When an expression instance normalizes progressive input, compare primitive input parts in
`next` and reuse child slots when their inputs are unchanged. Reducers can use `useMemo`
with primitive dependencies to avoid recomputation caused by object identity changes.

```ts
// ✅ Good — templateStr is a primitive, stable across renders
const { template: templateStr } = normalizeInput(input);
return useMemo(() => { ... }, [templateStr]);

// ❌ Bad — input is a new object each render
return useMemo(() => { ... }, [input]);
```

### Complete `useMemo` Dependency Lists

All values referenced inside a `useMemo` callback **must** be listed in the
dependency array. Missing dependencies cause stale closures — the memoized
value references an old binding while the engine believes nothing changed.

```ts
// ✅ All referenced values listed
const result$ = useMemo(
  () => resolveExpressible(input.value, compile, 'value'),
  [input.value, compile],
);

// ❌ Missing `compile` — stale closure if compile changes
const result$ = useMemo(() => resolveExpressible(input.value, compile, 'value'), [input.value]);
```

> **TODO:** Enable an ESLint rule (e.g. `exhaustive-deps` equivalent) for
> `useMemo` and `useEffect` to catch missing dependencies automatically.

## Expressible Schemas

Use the typed `Expressible*` variants from `expressible.ts` instead of
`ts.raw({})` or `ts.any()` in schemas. The `Expressible*` schemas validate
that the value is either a correct raw type or a known `Expression`.

| Type                 | Schema                     | Raw side  |
| -------------------- | -------------------------- | --------- |
| `ExpressibleString`  | `expressibleStringSchema`  | `string`  |
| `ExpressibleNumber`  | `expressibleNumberSchema`  | `number`  |
| `ExpressibleBoolean` | `expressibleBooleanSchema` | `boolean` |
| `ExpressibleUnknown` | `expressibleUnknownSchema` | `unknown` |
| `ExpressibleBlock`   | `expressibleBlockSchema`   | `Block`   |

```ts
// ✅ Typed — validates raw value shape
each: expressibleUnknownSchema,

// ❌ Untyped escape hatch — accepts anything, no validation
each: ts.raw({}),
```

### `ExpressibleBlock` lives in `expressible_block.ts`

`ExpressibleBlock` is in a separate file (`nodes/expressible_block.ts`)
to avoid a circular import: `expressible.ts` → `blocks/index.ts` →
block schemas → `expressible.ts`. Import it from `expressible_block.ts`
rather than `expressible.ts`.

## File Structure

Each block or expression lives in its own folder:

```
nodes/blocks/text/
├── text_schema.ts       # Types + tinyschema
├── text_reducer.ts      # Default-exported Reducer
├── text_reducer.test.ts # Engine-based tests
└── README.md            # Documentation

nodes/expressions/literal/
├── literal_schema.ts       # Types + tinyschema
├── literal_compiler.ts     # Default-exported ExpressionInstance class
├── literal_compiler.test.ts
└── README.md
```

### Element Schemas

Elements do **not** need `tinyschema` definitions. Element types only need
a TypeScript `type` alias:

```ts
// ✅ Type alias is sufficient
type ElementPlot = {
  '@element/plot': ElementPlotInput;
};

// ❌ Unnecessary — elements are not validated at runtime
const elementPlotSchema: Definition<ElementPlot> = blocksDocument.def('ElementPlot', ...);
```

The engine passes element output directly from the reducer to the component.
Schemas are only needed for **block** and **expression** types, which are
validated and dispatched by the registry.

## Exports

- **Reducers and expression instance classes** use **default exports** so the registry can import them
  simply: `() => import('./text_reducer.ts')`.
- **Schemas and types** use named exports.
- **Index files** (`blocks/index.ts`, `expressions/index.ts`) export only the union
  type and schema. Do not re-export individual type members.

## Progressive Schemas

Use progressively expanding schemas to allow simple usage while supporting full
configuration:

```ts
// Simple → Complex
type BlockTextInput = string | Expression | BlockTextProps;

// String shorthand for @expr/handlebars
type ExprHandlebarsFullInput = string | ExprHandlebarsInput;
```

Use `asExpressibleSchema()` from `expressible.ts` to create props that accept either
a raw value or an expression.

When all properties in an object schema are required, use `ts.robject` instead
of `ts.object` with `{ required: [...] }`:

```ts
// ✅ Concise — all properties required by default
ts.robject({ key: ts.string(), title: expressibleStringSchema });

// ❌ Redundant — verbose required list
ts.object({ key: ts.string(), title: expressibleStringSchema }, { required: ['key', 'title'] });
```

## Reducers & Compilers

### Block Reducers

Use reducer helpers from `util/reducer_helpers.ts`:

- `createBlockToElementReducer<P, E>(fn)` — maps props → element
- `createBlockToBlockReducer<P, B>(fn)` — delegates to another block

For reducers needing hooks not supported by helpers (e.g. `useCompiler`,
`useChildContext`), export a raw `{ reduce(props) {} }` object as default.

Datum-level interaction slots have shared implementations — use them instead
of re-wiring the mechanism per block:

- `nodes/blocks/use_triggerable_detail.ts` — shared wiring for datum selection
  and trigger surfaces; used by `@block/table`, `@block/graph`,
  `@block/waffle`, `@block/timeline`, `@block/button`, `@block/checkbox` and
  `@block/form`. Its `sample` argument returns the selection `noemata test`
  activates to open the surface once. Pass `null` when the block has no
  representative selection.
- `nodes/blocks/link/row_link_nodes.ts` — the per-row `@block/link` desugar
  behind `@block/table` row links and `@block/waffle` cell links.
- `nodes/blocks/hierarchy/use_hierarchy_color_scale.ts` exports
  `useSharedChannelColorScale(authored, values$)` — the frame-shared colour
  merge for any block with a colour channel.
- Contributing a filter is two independent choices — what the predicate says,
  and how the control's entry behaves over time. Build the predicate with
  `buildFieldFilter` (`column = value`, `runtime/use_field_filter.ts`),
  `buildFieldInFilter` (`column IN (…)`, `runtime/use_field_in_filter.ts`) or
  `buildRangeFilter` (`column >= a AND < b`, `runtime/range_filter.ts`), then
  register it the way the control works:
  - **`useFieldFilter().toggle`** when the same gesture undoes itself — a
    clicked legend entry, table cell, or waffle group header.
  - **`runtime/use_filter_slots.ts`** when the control supersedes its own
    contribution: a brushed axis, a search bar, a selection list. A slot holds
    one entry; `commit` replaces it **in place** and `clear` empties it. Don't
    hand-roll this with a handle ref and remove-then-add — two writes re-emit
    `allFilters$`, so every query in the frame recompiles and runs once against
    a state the reader never asked for.

### `WithBlock` Child Extraction

`WithBlock<T, C extends AbstractBlock>` combines a block's own props with
flexible children (inline `@block/...` key or explicit `block` property).
The second type parameter `C` is required — use `Block` to restrict to
registered block types:

```ts
// ✅ Correct — only valid block types accepted
type BlockTabsItem = WithBlock<{ title: string }, Block>;

// ❌ Wrong — accepts any structurally matching object
type BlockTabsItem = WithBlock<{ title: string }, AbstractBlock>;
```

Two utilities extract the child block:

- **`extractWithBlock(props)`** — pure function. Returns a typed
  `{ type, value }` pair (similar to `FromExternalVariant`).
  Use outside hooks or when you need the key/value separately.
- **`useWithBlock(props)`** — hook (memoized). Reconstructs the full
  block `{ [type]: value }` from the entry. Use inside reducers.

Both handle `undefined` inputs — if the input type can be `undefined`,
the return includes `| null`.

Both are exported from `runtime/hooks/use_with_block.ts`.

```ts
// In a reducer — returns BlockText (full block, memoized)
const children = useWithBlock(props);

// Pure extraction — returns { type: '@block/text', value: ... } | null
const entry = extractWithBlock(tabItemRest);
const child = entry ? ({ [entry.type]: entry.value } as Block) : null;
```

### Element Children & Named Slots

The engine recurses into `children` of element output. The `children` property
supports three structural shapes, and the shape is preserved through the
snapshot and into the UI component:

| Shape                           | Engine key      | Component receives                   |
| ------------------------------- | --------------- | ------------------------------------ |
| Single: `Block`                 | `"0"`           | `React.ReactElement`                 |
| Array: `Block[]`                | `"0"`, `"1"`, … | `React.ReactElement[]`               |
| Record: `Record<string, Block>` | record keys     | `Record<string, React.ReactElement>` |

**Named slots** use the record shape. The element input type declares children
as a typed record, and the component destructures them by name:

```ts
// Schema: typed record children with named slots
type ElementPanelInput = {
  description?: string;
  chrome: boolean;
  children: {
    title?: Block;
    aside?: Block;
    body: Node;
  };
};

// Reducer: produces named children in the element output
return {
  '@element/panel': {
    description,
    children: {
      title: titleBlock,
      body: bodyBlock,
    },
  },
};

// Component: receives pre-rendered React elements in the same shape
const PanelComponent: ComponentElement<ElementPanel> = (props) => {
  const { title, body } = props.children; // both React.ReactElement
  return (
    <Card.Root>
      <Card.Title>{title}</Card.Title>
      <Card.Body>{body}</Card.Body>
    </Card.Root>
  );
};
```

**Type fidelity**: `ComponentProps<TInput>` applies `MapToReactNode<T>` to
the `children` key, recursively replacing `AbstractNode` positions with
`React.ReactNode`. The record shape is preserved — `{ title: Block; body: Block }`
becomes `{ title: React.ReactNode; body: React.ReactNode }`.

**How it works end-to-end**:

1. **Reducer** returns element with `children` containing blocks/elements.
2. **Engine** calls `normalizeChildren()` to extract `@block/` and `@element/` entries,
   creating child nodes keyed by position (`"0"`, `"1"`) or record key (`"title"`, `"body"`).
3. **Snapshot builder** resolves children into `SnapshotNode`s, preserving the
   original shape (single / array / record).
4. **`ComponentElementSlot`** pre-renders `SnapshotChildren` into React elements
   via `renderSnapshotChildren()`, mapping nodes → elements while keeping structure.
5. **Component** receives the mapped children shape via `ComponentProps<TInput>`.

**Only `children` is traversed** — other props are passed through as-is. Use
`@element/static` to wrap element subtrees that the engine should not traverse.

For more complex children shapes (e.g. an array of records), use `@block/fragment`
to wrap sub-trees.

### Expression Instances

Default-export a class that extends `ExpressionInstance<TInput, TOutput>`. Follow
the implementation rules in `packages/dev-docs/content/frames/expression-instances.md`.

```ts
class GetContextExpression extends ExpressionInstance<string, unknown> {
  readonly output$ = new SwitchedOutput<unknown>(this.env.owner);
  private input: string | null = null;

  next(input: string): void {
    if (input === this.input) {
      return;
    }
    this.input = input;
    this.output$.next(this.env.context.value$(input));
  }

  dispose(): void {
    this.output$.complete();
  }
}
export default GetContextExpression;
```

- Compare each input part with its previous value in `next`, and reuse child
  slots whose input is unchanged. Instances do not use hooks.
- `useCompiler` keeps one instance per compile key while the input and compile
  context stay the same.

## Registry

Both `createBlockRegistry()` and `createExpressionRegistry()` use type-safe
registration. The type parameter is derived from the `Block`/`Expression` union,
so adding a new type to the union requires registering it.

## Testing

### Engine-Based Tests

All tests run through the `Engine`:

```ts
const engine = await createTestEngine();
const snapshot = await renderAndSettle(engine, block);
expect(snapshot.root!.props).toEqual({ ... });
engine.dispose();
```

### Reactivity Tests

Include tests that verify re-rendering when context values change:

```ts
engine.getContext('$/0').setBindingValue('key', 'new value');
await engine.waitUntilSettled();
const snapshot = engine.buildSnapshot();
```

Also test changing props, potentially in combination with context values:

```ts
// Update prop
let snapshot = await renderAndSettle(engine, {
  '@block/text': { text: { '@expr/handlebars': 'New template: {{name}}' } },
});

// Update prop + context
engine.getContext('$/0').setBindingValue('name', 'Bob');
snapshot = await renderAndSettle(engine, {
  '@block/text': { text: { '@expr/handlebars': 'Another: {{name}}' } },
});
```

This catches bugs in `useMemo()`/`useEffect()` dependency tracking.

## Context Value Replacement (`Observable<Observable<T>>`)

`context.get(key)` returns `Observable<Observable<T>>` — a stream of value
sources. The outer Observable (backed by a `ReplaySubject`) emits a new
inner Observable each time the source for that key is replaced (e.g. when
`context.update()` receives a recompiled expression).

### Consuming context values

| Hook / API            | What it does                                                     |
| --------------------- | ---------------------------------------------------------------- |
| `context.value$(key)` | The declaring context's shared, flattened stream for the key     |
| `useContext(key)`     | Reads `value$`, subscribes via `useObservable` → `AsyncValue<T>` |
| `useContext$(key)`    | Reads `value$` at subscribe time, returns `Observable<T>`        |
| Expression instances  | Call `this.env.context.value$(key)` directly                     |

The context that declares a key builds `value$` once per slot
(`switchAll()` shared through `SharedReplay`, the state behind
`abortableShareReplay()`), so every reader of the slot shares
one subscription to it. Use `context.get(key)` only when you need the source
itself, such as `@expr/context_state` returning a binding's `Subject`, or a
synchronous peek.

### Abort on source replacement

When the context replaces a computed Observable (e.g. autocomplete input
changes), the slot's `value$` stream unsubscribes from the old source. When
that was the old source's last subscriber, its upstream is unsubscribed and
`finalize(() => controller.abort())` fires.

## `shareReplay()` Guidance

Share streams at boundaries where multiple readers must reuse a computation or
retain a completed result. An `ExpressionSlot` output, which `useCompiler`
returns for a non-`Subject` instance output, shares the instance's output and
attributes its errors. `context.value$` shares each context slot. Keep
additional sharing inside an instance only where its internal consumers require
it.

Seed an already-computed constant into a context as a memoized `of(value)`.
`value$` already shares the slot, so another share layer under it only adds
allocations. A `defer` factory,
a mapped computation or an asynchronous source may need sharing even when its
result is constant. Preserve writable Subjects such as `@expr/state` unchanged.

Use `abortableShareReplay()` when sharing is required. It tears down in-flight
work when the last subscriber leaves, retries after errors, and retains a
completed result. Its deferred teardown preserves asynchronous take-one reads;
its connection guard prevents duplicate subscriptions during synchronous
re-entrant delivery. Bare `shareReplay(1)` does not provide this cancellation
contract.

### Testing `shareReplay`

To verify shared Observables don't re-execute the producer, spy on the expression
and assert call count after multiple subscribers read the same context key.
Cover the **re-entrant** subscribe too — a consumer that subscribes the same
shared source from inside the first emission's delivery. `abortableShareReplay`
must replay to it, not start a second source subscription.

### Re-entrance is a diamond, not a cycle

Two `extend` entries reading a third (a query-valued entry and a filter control
both reading `_filter`) re-enter that entry's slot while it is mid-delivery.
`guardCircularResolution` only reports `CircularContextExtendError` when the
re-entered entry has **not yet emitted** — an entry that already emitted replays
and nothing parks. Never widen it back to "any re-entrance".

## `useAsyncValue` — Unwrapping Async Values

`useAsyncValue` unwraps `AsyncValue<T>` values returned by `useObservable`,
`useExpressionValue`, or `useContext`. Resolved values are returned; pending
values throw `BlockSuspendSignal`; rejected values throw the error.

### Avoid sequential unwrapping

Calling `useAsyncValue` once per expression creates a **waterfall** — the first
pending value throws `BlockSuspendSignal` before subsequent hooks can subscribe:

```ts
// ❌ Waterfall — size/color never subscribe if text is pending
const text = useAsyncValue(useExpressionValue<string>(textProp));
const size = useAsyncValue(useExpressionValue<Size>(sizeProp));
const color = useAsyncValue(useExpressionValue<TextColor>(colorProp));
```

Instead, call all expression hooks first, then unwrap them together using
an **array**:

```ts
// ✅ Batch — all three expressions subscribe, then suspend once
const [text, size, color] = useAsyncValue([
  useExpressionValue<string>(textProp),
  useExpressionValue<Size>(sizeProp),
  useExpressionValue<TextColor>(colorProp),
]);
```

The array form evaluates all values before deciding to suspend.
Priority: **errors > pending > resolved** — if any value is rejected, the
first error is thrown; if any is pending, `BlockSuspendSignal` is thrown.

### When to use single vs array

| Pattern                    | Use when                                              |
| -------------------------- | ----------------------------------------------------- |
| `useAsyncValue(av)`        | Single value, or no other async hooks follow          |
| `useAsyncValue([a, b, c])` | Multiple async values that should resolve in parallel |

## Context Keys

Well-known context keys are declared as typed `ContextKey<T>` constants.
Expression instances should import these constants instead of using raw
string literals — this gives type safety and a single source of truth.

| Constant              | Module                       | Type                | Injected by               | Required |
| --------------------- | ---------------------------- | ------------------- | ------------------------- | -------- |
| `DBEngineContext`     | `runtime/db_runtime_context` | `DBEngine`          | `Engine` (root)           | Yes      |
| `FrameRuntimeContext` | `runtime/db_runtime_context` | `FrameRuntime`      | `Engine` (root)           | Yes      |
| `TimerangeContext`    | `runtime/timerange_context`  | `AbsoluteTimerange` | `@block/timerange` / host | No       |

**Soft dependencies:** When a context key is optional, use `useContext$`
with `catchError` to fall back gracefully:

```ts
const timerange$ = useMemo(() => {
  return useContext$(TimerangeContext).pipe(catchError(() => of(null)));
}, []);
```

### Private context keys

When a block-to-block reducer needs internal context keys that should not
be used by consumers, prefix them with `#` followed by the block name and
a colon:

```ts
// ✅ Private key — clearly internal to @block/cycle
'#cycle:displayed';

// ❌ Ambiguous — could clash with user-defined keys
'_displayed';
'internalDisplayed';
```

The `#` prefix signals that the key is an implementation detail. It is not
enforced at runtime but serves as a naming convention to prevent collisions.

## RxJS-first Async Composition

When a reducer needs to resolve multiple independent async data sources
(e.g. per-mark data and labels in the plot block), prefer composing
`Observable` pipelines with RxJS operators over multiple `useExpressionValue`
calls. Call `useAsyncValue` only once at the end.

### `useExpressionValue` vs Observable composition

| Use case                    | Approach               |
| --------------------------- | ---------------------- |
| Simple prop → element       | `useExpressionValue`   |
| Complex multi-step pipeline | Observable composition |

**`useExpressionValue`** is for simple scenarios: resolve a single expression
from a prop and pass the result directly to an element. Example: resolving
`text` in `@block/text`.

**Observable composition** is for complex data pipelines with multiple steps,
context value combinations, or batched queries. Compose with `combineLatest`,
`switchMap`, `map`, and call `useAsyncValue(useObservable(...))` once at the end.

### Why

`useExpressionValue` internally calls `useObservable`, which returns an
`AsyncValue<T>`. If you call `useAsyncValue` on each one sequentially,
the first pending value throws `BlockSuspendSignal` before downstream
hooks can subscribe — creating a waterfall.

### Pattern

```ts
// ✅ Compose observables, unwrap once at the end
const data$ = useMemo(() => {
  return getMarksWithExpressions({ marks, runtime, timerange$ }).pipe(abortableShareReplay());
}, [marks, runtime, timerange$]);

const marksWithData = useAsyncValue(useObservable(data$));

// Then compile in a separate step (requires hook context):
const resolved$ = useMemo(() => {
  const compile = useCompiler();
  return compileMarks({ marks: marksWithData, compile });
}, [marksWithData]);

const resolved = useAsyncValue(useObservable(resolved$));
```

### Expression instances: keep state that picks the output in the stream

An instance receives `next` only when its input changes. A value that it reads
once in `next` and uses to choose the observable it follows stays at that first
value. Keep such values in the stream and let the output react to them:

```ts
// ❌ The first discriminant value picks the source for the life of the input
const selected = peekContext(this.env.context, input.discriminant);
this.output$.next(this.branches.outputs$[selected]);

// ✅ Evaluate every alternative in a slot; select between them in the stream
this.output$.next(discriminant$.pipe(map(pickBranch), distinctUntilChanged(), switchAll()));
```

Evaluating every alternative is safe: slot outputs are lazy, so an unselected
one is never subscribed and its queries never run.

Reading state in `next` is fine when it does not choose the output, and when
`next` throws `BlockSuspendSignal` until the state is available (the state
types in `expression-instances.md`).

### `useCompiler()` requires hook context

`useCompiler()` can only be called inside an active hook cycle (reducer
execution). Call it inside `useMemo` or the reducer body, and not inside a
`combineLatest` callback or RxJS operator. The `compile()` function it returns
may be called from a stream callback later:

```ts
// ✅ compile() called inside useMemo (hook context active)
const results$ = useMemo(() => {
  const compile = useCompiler();
  return combineLatest(marks.map((m) => compile(m.data)));
}, [marks]);

// ❌ compile() called inside switchMap (no hook context)
const results$ = data$.pipe(
  switchMap((marks) => {
    const compile = useCompiler(); // 💥 Error
    return combineLatest(marks.map((m) => compile('key', m.data)));
  }),
);
```

### Fan out with `useCompiledExpressions()`, not an index key

A compile key names an **expression bridge that persists across cycles**, so
keying a per-item fan-out by position — ``compile(`mark:${i}`, …)`` — hands
the item that shifts into a slot the instance state of the item that left it.
An `@expr/state` subject created once per scope is the visible symptom: drop
the first of two items and the survivor renders the removed one's value.

`useCompiledExpressions(entries, deps)` is the fix: it runs each input through
`useMemoArray`, whose child scope resets when the input at that position
changes identity, and attributes a failure — thrown synchronously or on the
stream — to the authored path.

```ts
// ✅ identity-keyed, and a failure reads `` `case:1`: … ``
const labels = useCompiledExpressions<string>(
  entries.map(([, label], index) => ({ path: `case:${index}`, expression: label })),
  [entries],
);
return combineLatestOrEmpty(labels.map((label$, i) => label$.pipe(map(toCase(i)))));

// ❌ `case:0`'s scope outlives the case that owned it
return combineLatest(entries.map(([, label], i) => compile(`case:${i}`, label)));
```

It is a hook, so the list must be known at cycle time. A list that arrives on a
stream (`@block/option`'s resolved `options`) cannot use it — compile inside
the `switchMap` and accept that per-item instances are shared by position.

### Fan-outs must survive an empty list

`combineLatest([])` completes **without emitting**. A reducer that fans out one
stream per item — per column, per row, per mark, per param — therefore hangs on
the empty case: `useAsyncValue` never resolves, and the element stays `loading`
until the settle timeout instead of rendering its empty state. An empty result
set is data, not an error, so every per-item fan-out goes through
`combineLatestOrEmpty()`:

```ts
// ✅ emits [] when there are no rows
return combineLatestOrEmpty(rows.map((row, i) => compile(`row:${i}`, row.value)));

// ❌ never emits for `rows: []` — the block hangs
return combineLatest(rows.map((row, i) => compile(`row:${i}`, row.value)));
```

Nested fan-outs need it at **both** levels: a per-column stream that itself fans
out per row hangs on zero columns _and_ on zero rows.

### Prefer `useCompiler()` inside `useMemo()`

Call `useCompiler()` **inside** `useMemo()` rather than at the reducer's
top level. `useMemo()` creates its own child scope, which owns the
expression bridges of its compile calls and keeps expression deps
self-contained:

```ts
// ✅ Preferred — compile is scoped to this memo
const items$ = useMemo(() => {
  const compile = useCompiler();
  return compile<Item[]>(props.items).pipe(abortableShareReplay());
}, [props.items]);

// ⚠️ Avoid — compile at top level keeps its bridges in the
// parent scope and must be threaded as a dep everywhere
const compile = useCompiler();
const items$ = useMemo(
  () => compile<Item[]>(props.items).pipe(abortableShareReplay()),
  [props.items, compile],
);
```

When multiple independent expressions need compilation, use separate
`useMemo` blocks each with their own `useCompiler()` call.

Reserve `useExpressionValue` for the common case where you need a single
expression resolved within a keyed scope.

## Docs Maintenance

After modifying a block or expression, **always** update:

1. The block/expression's own `README.md`
2. This `CONTRIBUTING.md` if the change affects patterns, conventions, or guidelines
