import { BehaviorSubject } from 'rxjs';
import type { Observable } from 'rxjs';
import { describe, expect, test } from 'vitest';
import { blocksDocument } from '@noemata/frames-schema/schema_documents.ts';
import type { Table } from '@noemata/table/table.ts';
import type { Size } from '@noemata/frames-schema/blocks/nodes/blocks/constants.ts';
import { expressibleSizeSchema } from '@noemata/frames-schema/blocks/nodes/blocks/constants.ts';
import type { Expression } from '@noemata/frames-schema/blocks/nodes/expressions/index.ts';
import type { Block } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';
import type { ExpressibleStringOrBlock } from '@noemata/frames-schema/blocks/nodes/expressible_block.ts';
import { POLYMORPHIC_EXPR_IDS } from '@noemata/frames-schema/blocks/nodes/expressions/expression_output.ts';
import type { Expressible } from '@noemata/frames-schema/blocks/nodes/expressible.ts';
import { asExpression } from '@noemata/frames/shared/blocks/nodes/expressible.ts';
import {
  expressibleDataTableSchema,
  expressibleScalarSchema,
  expressibleStringSchema,
} from '@noemata/frames-schema/blocks/nodes/expressible.ts';
import { useExpressionValue } from '../runtime/hooks/use_expression_value.ts';
import { useCompiler } from '../runtime/hooks/use_compiler.ts';
import type { AsyncValue } from '../runtime/async_value.ts';
import { useReadableContext } from '../runtime/hooks/use_readable_context.ts';

/**
 * The type layer's half of the table below, checked by `tsc` rather than at
 * runtime — the same accept/reject pairs, one level deep.
 *
 * `Expressible<T>` narrows what an expression carries *directly*: a literal
 * payload, a case branch, a state default. Anything nested below that is a
 * plain `Expression` to TypeScript and is left to the schema, which checks to
 * any depth. That boundary is deliberate — recursing `T` through the variants
 * makes TypeScript treat the parameter as invariant, at which point
 * `Expression<Size>` stops being an `Expression` and every untyped boundary
 * needs a cast.
 */
type Accepts<TValue, TSlot> = [TValue] extends [TSlot] ? true : false;
type Assert<T extends true> = T;

type _AcceptsBareValue = Assert<Accepts<'md', Expressible<Size>>>;
type _AcceptsLiteral = Assert<Accepts<{ '@expr/literal': 'md' }, Expressible<Size>>>;
type _AcceptsCase = Assert<
  Accepts<
    { '@expr/case': { lookup: { from: { '@expr/get': 'f' }; cases: { a: 'md' } } } },
    Expressible<Size>
  >
>;
type _AcceptsState = Assert<Accepts<{ '@expr/state': 'md' }, Expressible<Size>>>;
type _AcceptsStateDefaults = Assert<
  Accepts<{ '@expr/state': { defaults: 'md' } }, Expressible<Size>>
>;
type _AcceptsOpaque = Assert<Accepts<{ '@expr/get_context': 'size' }, Expressible<Size>>>;
// Overlap, not containment — a `Size` is a scalar, so a scalar read fits.
type _AcceptsScalar = Assert<Accepts<{ '@expr/scalar': { '@expr/get': 'x' } }, Expressible<Size>>>;
// A narrowed expression is still an expression: `T` stays covariant.
type _NarrowedIsAnExpression = Assert<Accepts<Expression<Size>, Expression>>;

type Rejects<TValue, TSlot> = Accepts<TValue, TSlot> extends true ? false : true;

type _RejectsBareValue = Assert<Rejects<'huge', Expressible<Size>>>;
type _RejectsLiteral = Assert<Rejects<{ '@expr/literal': 'huge' }, Expressible<Size>>>;
type _RejectsCase = Assert<
  Rejects<
    { '@expr/case': { lookup: { from: { '@expr/get': 'f' }; cases: { a: 'huge' } } } },
    Expressible<Size>
  >
>;
type _RejectsState = Assert<Rejects<{ '@expr/state': 'huge' }, Expressible<Size>>>;
type _RejectsStateDefaults = Assert<
  Rejects<{ '@expr/state': { defaults: 'huge' } }, Expressible<Size>>
>;
type _RejectsTableProducer = Assert<
  Rejects<{ '@expr/query': { from: 'spans' } }, Expressible<Size>>
>;
type _RejectsObjectProducer = Assert<
  Rejects<{ '@expr/timerange': { from: 'now-1h' } }, Expressible<Size>>
>;

/**
 * A runtime hook must infer `T` as everything the slot can resolve to, or the
 * reducer silently stops handling a case it still receives. The trap is
 * `AbstractExpression`: it is structural (`Record<\`@expr/${string}\`, unknown>`)
 * and so matches any object carrying no `@expr/` key — a `Block` included. Used
 * as `BindableInput`'s escape arm it swallowed the `Block` half of a
 * `ExpressibleStringOrBlock`, resolving `useExpressionValue(props.title)` to
 * `AsyncValue<string | undefined>`.
 */
type Eq<X, Y> = (<G>() => G extends X ? 1 : 2) extends <G>() => G extends Y ? 1 : 2 ? true : false;

// Never called — `tsc` checks the inference, the runtime never runs a hook
// outside a block context.
function _inferenceProbe(
  stringOrBlock: ExpressibleStringOrBlock | undefined,
  size: Expressible<Size>,
) {
  const _title = useExpressionValue(stringOrBlock);
  const _size = useExpressionValue(size);
  type _KeepsBothArmsOfAUnionSlot = Assert<
    Eq<typeof _title, AsyncValue<string | Block | undefined>>
  >;
  type _KeepsANarrowedSlot = Assert<Eq<typeof _size, AsyncValue<Size>>>;

  // `compile` infers the same way, keyed or not. It used to have an overload
  // taking `BindableInput<unknown>` — which is `unknown`, so it matched every
  // call and collapsed the result before inference ran.
  const compilationContext = useReadableContext();
  const compile = useCompiler();
  const _compiled = compile(stringOrBlock, compilationContext);
  const _compiledKeyed = compile('k', size, compilationContext);
  type _CompileKeepsBothArms = Assert<Eq<typeof _compiled, Observable<string | Block | undefined>>>;
  type _CompileKeyedKeepsANarrowedSlot = Assert<Eq<typeof _compiledKeyed, Observable<Size>>>;
}

/**
 * Which `compile` call sites still need an explicit type argument, and which
 * do not — the rule that decides whether one is documentation or dead weight.
 *
 * A slot carries its value type, so `compile` reads it off the argument. A bare
 * `Expression` carries nothing, and would otherwise infer `T` as `Expression`
 * itself — the expression, not what it evaluates to. `CompileFn` matches that
 * case on a non-generic overload first so it lands on `unknown`, which is why
 * `compile<Table>(toDataTableExpression(from))` keeps its argument: it is an
 * assertion about a value nothing can infer.
 */
function _compileInferenceProbe(
  slot: Expressible<Size>,
  bare: Expression,
  compile: ReturnType<typeof useCompiler>,
) {
  const context = useReadableContext();
  // @ts-expect-error Compilation requires an explicit context.
  compile(slot);
  // @ts-expect-error Keyed compilation also requires an explicit context.
  compile('key', bare);
  const _fromSlot = compile(slot, context);
  const _fromBare = compile(bare, context);
  const _asserted = compile<Table>(bare, context);
  type _SlotInfers = Assert<Eq<typeof _fromSlot, Observable<Size>>>;
  type _BareIsUnknown = Assert<Eq<typeof _fromBare, Observable<unknown>>>;
  type _ExplicitStillWins = Assert<Eq<typeof _asserted, Observable<Table>>>;
}

// One slot over `string | Block`, not a union of a string slot and a block
// slot: a single `@expr/case` may return a bare label for one branch and a
// block for another. Under `oneOf([ExpressibleString, Block])` that satisfied
// neither arm, since the expression arm only ever carried `string`.
type _SpansBothArms = Assert<
  Accepts<
    {
      '@expr/case': {
        lookup: {
          from: { '@expr/get': 'f' };
          cases: { a: 'plain'; b: { '@block/badge': 'rich' } };
        };
      };
    },
    ExpressibleStringOrBlock
  >
>;

describe('asExpression', () => {
  test('wraps a primitive as an opaque literal', () => {
    expect(asExpression(42)).toEqual({ '@expr/literal': 42 });
    expect(asExpression('hello')).toEqual({ '@expr/literal': 'hello' });
    expect(asExpression(null)).toEqual({ '@expr/literal': null });
  });

  test('wraps a plain object that is not expression-shaped as a literal', () => {
    expect(asExpression({ a: 1, b: 2 })).toEqual({ '@expr/literal': { a: 1, b: 2 } });
  });

  test('passes an existing expression through untouched', () => {
    const expression = { '@expr/get_context': 'foo' };
    expect(asExpression(expression)).toBe(expression);
  });

  test('injects a live Observable via @expr/raw, preserving identity', () => {
    const subject$ = new BehaviorSubject<string>('initial');
    const result = asExpression(subject$);
    expect(result).toEqual({ '@expr/raw': subject$ });
    // Identity is preserved so the subject stays writable downstream.
    expect((result as { '@expr/raw': unknown })['@expr/raw']).toBe(subject$);
  });
});

describe('expressibleDataTableSchema', () => {
  const validator = blocksDocument.toValidator({ root: expressibleDataTableSchema });
  const accepts = (value: unknown) => validator.validate(value).valid;

  test.each([
    ['a table-name string', 'spans'],
    ['a query expression', { '@expr/query': { from: 'spans' } }],
    ['a tagged query (composed)', { query: { from: 'spans', select: 'ServiceName' } }],
    ['a tagged unbound query', { unbound_query: 'SELECT 1' }],
    ['raw rows', [{ id: 1 }]],
  ])('accepts %s in a block `from`', (_desc, value) => {
    expect(accepts(value)).toBe(true);
  });

  test('rejects a malformed tagged-query body (the tagged branch is validated)', () => {
    expect(accepts({ query: { from: 'spans', bogus: 1 } })).toBe(false);
  });
});

describe('asExpressibleSchema threads the value type through expressions', () => {
  const validator = blocksDocument.toValidator({ root: expressibleSizeSchema });
  const accepts = (value: unknown) => validator.validate(value).valid;

  test.each([
    ['a bare value of the slot type', 'md'],
    ['an opaque context read', { '@expr/get_context': 'size' }],
    ['a literal carrying the slot type', { '@expr/literal': 'md' }],
    [
      'a case whose branches are all of the slot type',
      { '@expr/case': { lookup: { from: { '@expr/get': 'f' }, cases: { a: 'md' } } } },
    ],
    [
      'a case branch holding a nested opaque expression',
      {
        '@expr/case': {
          lookup: { from: { '@expr/get': 'f' }, cases: { a: { '@expr/get': 'x' } }, default: 'lg' },
        },
      },
    ],
    ['a state defaulting to the slot type', { '@expr/state': 'md' }],
    [
      'a state whose object-form default is of the slot type',
      { '@expr/state': { defaults: 'md' } },
    ],
    [
      'a context wrapper around a valid case',
      {
        '@expr/context': {
          extend: {},
          '@expr/case': { lookup: { from: { '@expr/get': 'f' }, cases: { a: 'md' } } },
        },
      },
    ],
  ])('accepts %s', (_desc, value) => {
    expect(accepts(value)).toBe(true);
  });

  test.each([
    ['a bare value outside the slot type', 'enormous'],
    ['a literal outside the slot type', { '@expr/literal': 'enormous' }],
    [
      'a case branch outside the slot type',
      {
        '@expr/case': {
          lookup: { from: { '@expr/get': 'f' }, cases: { a: 'md' }, default: 'huge' },
        },
      },
    ],
    ['a state defaulting outside the slot type', { '@expr/state': { defaults: 'huge' } }],
    [
      'a doubly-nested case with an invalid leaf',
      {
        '@expr/case': {
          lookup: {
            from: { '@expr/get': 'f' },
            cases: {
              a: { '@expr/case': { lookup: { from: { '@expr/get': 'g' }, cases: { b: 'nope' } } } },
            },
          },
        },
      },
    ],
    [
      'a context wrapper around an invalid case',
      {
        '@expr/context': {
          extend: {},
          '@expr/case': { lookup: { from: { '@expr/get': 'f' }, cases: { a: 'huge' } } },
        },
      },
    ],
    // The wrapper's own key is the expression it inlines, and the shared
    // `ExprContextInput` accepts every id there — so the narrowed union
    // re-applies the slot's admitted set to it.
    [
      'a context wrapper inlining an expression the slot does not admit',
      { '@expr/context': { extend: {}, '@expr/query': { from: 'spans' } } },
    ],
    [
      'a nested context wrapper around an invalid value',
      { '@expr/context': { extend: {}, '@expr/context': { extend: {}, '@expr/literal': 'huge' } } },
    ],
    [
      'a context wrapper whose `expression` is invalid',
      { '@expr/context': { extend: {}, expression: { '@expr/literal': 'huge' } } },
    ],
  ])('rejects %s', (_desc, value) => {
    expect(accepts(value)).toBe(false);
  });

  test('rejects a table-producing expression in a scalar slot', () => {
    expect(accepts({ '@expr/query': { from: 'spans' } })).toBe(false);
  });

  test('admits a string-producing expression in a string-enum slot (overlap, not containment)', () => {
    expect(accepts({ '@expr/handlebars': '{{Size}}' })).toBe(true);
  });

  test('rejects a state whose object form omits the default it is meant to constrain', () => {
    expect(accepts({ '@expr/state': { schema: {} } })).toBe(false);
  });
});

describe('every polymorphic expression has its value position pinned', () => {
  const validator = blocksDocument.toValidator({ root: expressibleSizeSchema });

  // Each value position now comes from the expression's own input factory (see
  // `expression_values.ts`), so a renamed key moves both the shared definition
  // and every slot instantiation at once. These pairs pin the wiring end to
  // end: one value the slot must accept and one it must reject, per
  // polymorphic expression.
  const valuePositions: Record<string, { accepts: unknown; rejects: unknown }> = {
    '@expr/case': {
      accepts: {
        when: { from: { '@expr/get': 'f' }, branches: [{ is: { null: {} }, then: 'md' }] },
      },
      rejects: {
        when: { from: { '@expr/get': 'f' }, branches: [{ is: { null: {} }, then: 'huge' }] },
      },
    },
    '@expr/context': {
      accepts: { extend: {}, '@expr/literal': 'md' },
      rejects: { extend: {}, '@expr/literal': 'huge' },
    },
    '@expr/literal': { accepts: 'md', rejects: 'huge' },
    '@expr/local_state': {
      accepts: { key: 'k', defaults: 'md' },
      rejects: { key: 'k', defaults: 'huge' },
    },
    '@expr/resolve': { accepts: 'md', rejects: 'huge' },
    '@expr/state': { accepts: { defaults: 'md' }, rejects: { defaults: 'huge' } },
    '@expr/url_state': {
      accepts: { key: 'k', schema: {}, defaults: 'md' },
      rejects: { key: 'k', schema: {}, defaults: 'huge' },
    },
    '@expr/workflow_state': {
      accepts: { key: 'k', defaults: 'md' },
      rejects: { key: 'k', defaults: 'huge' },
    },
  };

  test('covers exactly the expressions classified polymorphic', () => {
    expect(Object.keys(valuePositions).sort()).toEqual([...POLYMORPHIC_EXPR_IDS].sort());
  });

  test.each(Object.entries(valuePositions))(
    '%s carries the slot type',
    (id, { accepts, rejects }) => {
      expect(validator.validate({ [id]: accepts }).valid).toBe(true);
      expect(validator.validate({ [id]: rejects }).valid).toBe(false);
    },
  );
});

describe('narrowing by output type', () => {
  const validators = {
    string: blocksDocument.toValidator({ root: expressibleStringSchema }),
    // A slot that really narrows — `expressibleDataTableSchema`'s value type is
    // unconstrained, so it admits everything and would pass with the feature
    // reverted.
    size: blocksDocument.toValidator({ root: expressibleSizeSchema }),
    scalar: blocksDocument.toValidator({ root: expressibleScalarSchema }),
  };

  const query = { '@expr/query': { from: 'spans' } };

  test.each([
    ['a table-producing expression in a string slot', 'string', query, false],
    ['a table-producing expression in an enum slot', 'size', query, false],
    // `coerces`: `@block/stat` reads the sole cell of a one-row table.
    ['a table-producing expression in a coercing scalar slot', 'scalar', query, true],
    ['a literal table in a coercing scalar slot', 'scalar', [{ a: 1 }], false],
    ['an opaque expression in a string slot', 'string', { '@expr/get': 'x' }, true],
    ['a timerange in a string slot', 'string', { '@expr/timerange': { from: 'now-1h' } }, false],
  ] as const)('%s', (_desc, slot, value, expected) => {
    expect(validators[slot].validate(value).valid).toBe(expected);
  });
});
