import { expect, test } from 'vitest';
import type { Schema } from '@noemata/tinyschema';
import { blocksDocument } from '@noemata/frames-schema/schema_documents.ts';
import { exprQuerySchema } from '@noemata/frames-schema/blocks/nodes/expressions/query/query_schema.ts';
import { exprRangeQuerySchema } from '@noemata/frames-schema/blocks/nodes/expressions/query/range_query_schema.ts';
import { exprTimeseriesQuerySchema } from '@noemata/frames-schema/blocks/nodes/expressions/query/timeseries_query_schema.ts';
import { exprUnboundQuerySchema } from '@noemata/frames-schema/blocks/nodes/expressions/query/unbound_query_schema.ts';

// Bare `Schema` (the heterogeneous form `Document.toValidator` itself takes):
// `Schema<T>` is invariant, so the four tag types have no common parameter.
const TAG_SCHEMAS: Record<string, Schema> = {
  '@expr/query': exprQuerySchema,
  '@expr/range_query': exprRangeQuerySchema,
  '@expr/timeseries_query': exprTimeseriesQuerySchema,
  '@expr/unbound_query': exprUnboundQuerySchema,
};

/**
 * Bodies probing the per-tag options and the closedness of the body. `transform`
 * lives under `timerange` on every tag; the explicit window (`start`/`end`)
 * lives under `timerange` too, but only `@expr/unbound_query` accepts it. Both
 * the body and the nested `timerange` object are closed, so a typo in either is
 * rejected rather than silently ignored.
 *
 * `select` / `where` / `group_by` / `resolution` and the `@expr/unbound_query`
 * window bounds are all expressible — an `@expr/*` value validates in each —
 * and bounds also accept date-math / ISO strings. `select` and `group_by` admit
 * one per *position* too (a select alias-map value, a single `group_by`
 * dimension), so varying one column or dimension doesn't mean restating the
 * clause. `resolution: 'none'` is accepted everywhere except
 * `@expr/timeseries_query`, which rejects the literal.
 */
const BODIES: Record<string, unknown> = {
  'sql text': 'SELECT 1',
  'sql object': { sql: 'SELECT 1' },
  'sql object + resolution': { sql: 'SELECT 1', resolution: 'high' },
  'sql object + resolution none': { sql: 'SELECT 1', resolution: 'none' },
  structured: { from: 'spans' },
  'structured + resolution': { from: 'spans', resolution: 'low' },
  'structured + resolution none': { from: 'spans', resolution: 'none' },
  'structured + resolution expression': {
    from: 'spans',
    resolution: { '@expr/get_context': 'grain' },
  },
  // A level carrying a bucket-width clamp. Legal on every tag (it is a level,
  // not `'none'`); the clamp object is closed, so an unknown level or bound is
  // rejected rather than silently ignored.
  'structured + clamped resolution': {
    from: 'spans',
    resolution: { high: { min_interval: { value: 1, unit: 'minutes' } } },
  },
  'structured + clamped resolution both bounds': {
    from: 'spans',
    resolution: {
      low: {
        min_interval: { value: 30, unit: 'seconds' },
        max_interval: { value: 1, unit: 'hours' },
      },
    },
  },
  // A fixed width names the bucket interval outright; its wrapper is closed
  // like the level wrappers, so a level beside it is rejected.
  'structured + fixed resolution': {
    from: 'spans',
    resolution: { interval: { value: 5, unit: 'minutes' } },
  },
  'structured + fixed resolution beside a level': {
    from: 'spans',
    resolution: { interval: { value: 5, unit: 'minutes' }, high: {} },
  },
  'structured + fixed resolution zero width': {
    from: 'spans',
    resolution: { interval: { value: 0, unit: 'minutes' } },
  },
  'structured + clamped resolution unknown level': {
    from: 'spans',
    resolution: { medium: { min_interval: { value: 1, unit: 'minutes' } } },
  },
  'structured + clamped resolution unknown bound': {
    from: 'spans',
    resolution: { high: { min_bucket: { value: 1, unit: 'minutes' } } },
  },
  // The level wrapper is closed too, so a bound written one level too high —
  // the likely slip — is rejected rather than silently doing nothing.
  'structured + clamped resolution misplaced bound': {
    from: 'spans',
    resolution: { high: {}, min_interval: { value: 1, unit: 'minutes' } },
  },
  'structured + clamped resolution stray sibling': {
    from: 'spans',
    resolution: { high: { min_interval: { value: 1, unit: 'minutes' } }, typo: 1 },
  },
  // A width is a positive whole number of units; a signed or fractional one is
  // meaningful on a relative bound but not here.
  'structured + clamped resolution zero width': {
    from: 'spans',
    resolution: { high: { min_interval: { value: 0, unit: 'minutes' } } },
  },
  'structured + clamped resolution negative width': {
    from: 'spans',
    resolution: { high: { max_interval: { value: -5, unit: 'minutes' } } },
  },
  'structured + clamped resolution fractional width': {
    from: 'spans',
    resolution: { high: { max_interval: { value: 0.5, unit: 'seconds' } } },
  },
  'structured + expressible select': { from: 'spans', select: { '@expr/get_context': 'metric' } },
  // An expression as an `as` map *value* — one named column driven from state.
  'structured + aliased expressible select': {
    from: 'spans',
    select: [{ as: { Metric: { '@expr/get_context': 'metric' } } }],
  },
  // One `as` names several output columns, beside the bare items around it.
  'structured + multi-key as': {
    from: 'spans',
    select: ['ServiceName', { as: { Requests: 'count()', Errors: 'countIf(IsError)' } }],
  },
  'structured + expressible group_by': {
    from: 'spans',
    group_by: { '@expr/get_context': 'dimension' },
  },
  // An expression as one dimension of the list — a breakdown control varying a
  // single dimension while its siblings stay fixed.
  'structured + expressible group_by item': {
    from: 'spans',
    group_by: ['ServiceName', { '@expr/get_context': 'dimension' }],
  },
  'structured + expressible where': {
    from: 'spans',
    where: { '@expr/get_context': 'predicate' },
  },
  // Sorting by an expression: the name→direction map cannot reach an unaliased
  // aggregate, so a direction pairs with the expression instead.
  'structured + order_by expression tuple': {
    from: 'spans',
    order_by: ['count()', { desc: {} }],
  },
  // A comparison period picked at runtime rather than fixed per chart.
  'structured + expressible timerange.transform': {
    from: 'spans',
    timerange: { transform: { '@expr/get_context': 'compare_to' } },
  },
  'structured + timerange.transform shift': {
    from: 'spans',
    timerange: { transform: { shift: 'previous_period' } },
  },
  'structured + timerange.transform expand': {
    from: 'spans',
    timerange: { transform: { expand: { value: 1, unit: 'hours' } } },
  },
  'structured + explicit window': { from: 'spans', timerange: { start: 1, end: 2 } },
  'structured + window and transform': {
    from: 'spans',
    timerange: { start: 1, end: 2, transform: { shift: 'previous_period' } },
  },
  // A lone `start` is now a whole window on `@expr/unbound_query` (`end` defaults
  // to now); context-bound tags still reject `start` outright (no window bounds).
  'structured + lone window start': { from: 'spans', timerange: { start: 1 } },
  // A lone `end` stays half a window — `end` depends on `start` — so it's rejected.
  'structured + lone window end': { from: 'spans', timerange: { end: 2 } },
  'structured + datemath window': { from: 'spans', timerange: { start: 'now-7d' } },
  'structured + expressible window bound': {
    from: 'spans',
    timerange: { start: { '@expr/get_context': 'from' } },
  },
  // The pre-nesting shape (top-level `transform`) must now be rejected outright.
  'structured + top-level transform': {
    from: 'spans',
    transform: { shift: 'previous_period' },
  },
  // A union level: two or more arms, each what a `from` slot accepts, plus the
  // clauses SQL lets follow a set operation and the level options.
  'union of tagged levels': {
    union_all: [{ query: { from: 'spans' } }, { unbound_query: { from: 'spans' } }],
  },
  'union of a table name and an expression': {
    union_all: ['spans', { '@expr/get': 'rows' }],
  },
  'union + trailing clauses': {
    with: { recent: { cte: { query: { from: 'spans' } } } },
    union_all: ['recent', 'spans'],
    order_by: { by: { n: 'DESC' } },
    limit: 10,
  },
  'union + resolution': { union_all: ['a', 'b'], resolution: 'low' },
  'union + single arm': { union_all: [{ query: { from: 'spans' } }] },
  'union + from': { from: 'spans', union_all: ['a', 'b'] },
  'union + select': { union_all: ['a', 'b'], select: 'x' },
  'union + where': { union_all: ['a', 'b'], where: 'x > 1' },
  // An arm in a frame body carries an explicit tag, like a nested `from`.
  'union + bare arm': { union_all: [{ from: 'spans' }, 'b'] },
  'sql object + unknown key': { sql: 'SELECT 1', bogus: 1 },
  'structured + unknown key': { from: 'spans', bogus: 1 },
  'structured + typo inside timerange': {
    from: 'spans',
    timerange: { transfrom: { shift: 'previous_period' } },
  },
};

function acceptedBodies(tag: string, schema: Schema): string[] {
  const validator = blocksDocument.toValidator({ root: schema });
  return Object.entries(BODIES)
    .filter(([, body]) => validator.validate({ [tag]: body }).valid)
    .map(([label]) => label)
    .sort();
}

/**
 * Each tag's body is `createQuerySchema(<per-tag options>)`, whose emitted
 * schema has to agree with the declared TS type: the tag's own options
 * validate, and both the body and its nested `timerange` object are closed
 * (`unevaluatedProperties` / `additionalProperties: false`) so a typo — or an
 * option that belongs to a different tag — is reported, not silently ignored.
 */
test('each query tag accepts exactly its own options', () => {
  const accepted = Object.fromEntries(
    Object.entries(TAG_SCHEMAS).map(([tag, schema]) => [tag, acceptedBodies(tag, schema)]),
  );

  // Bodies every tag accepts: the shared options plus the expressible slots.
  // `resolution: 'none'` is deliberately excluded here (timeseries rejects it).
  const common = [
    'sql text',
    'sql object',
    'sql object + resolution',
    'structured',
    'structured + resolution',
    'structured + resolution expression',
    'structured + clamped resolution',
    'structured + clamped resolution both bounds',
    'structured + fixed resolution',
    'structured + expressible select',
    'structured + aliased expressible select',
    'structured + multi-key as',
    'structured + expressible group_by',
    'structured + expressible group_by item',
    'structured + expressible where',
    'structured + order_by expression tuple',
    'structured + expressible timerange.transform',
    'structured + timerange.transform shift',
    'structured + timerange.transform expand',
    'union of tagged levels',
    'union of a table name and an expression',
    'union + trailing clauses',
    'union + resolution',
  ];

  // `'none'` is a legal resolution everywhere except a timeseries.
  const withNone = ['sql object + resolution none', 'structured + resolution none'];

  expect(accepted).toEqual({
    // Context-bound tags share `ContextQueryOptions`, whose `timerange` holds
    // only `transform` — an explicit window (`start`/`end`) is rejected.
    '@expr/query': [...common, ...withNone].sort(),
    '@expr/range_query': [...common, ...withNone].sort(),
    // A timeseries is defined by its buckets, so it rejects a literal `'none'`.
    '@expr/timeseries_query': [...common].sort(),
    // Only `@expr/unbound_query` accepts a window on `timerange` (a number, a
    // date-math/ISO string, or an expression; a lone `start` defaults `end` to now).
    '@expr/unbound_query': [
      ...common,
      ...withNone,
      'structured + explicit window',
      'structured + window and transform',
      'structured + lone window start',
      'structured + datemath window',
      'structured + expressible window bound',
    ].sort(),
  });
});

test.each(Object.entries(TAG_SCHEMAS))('%s validates statement setting values', (tag, schema) => {
  const validator = blocksDocument.toValidator({ root: schema });
  const validate = (value: unknown) => validator.validate(value).valid;
  for (const body of [{ sql: 'SELECT 1' }, { from: 'src' }]) {
    expect(
      validate({
        [tag]: {
          ...body,
          settings: {
            clickhouse: { join_use_nulls: 1, join_default_strictness: 'ALL', log_queries: false },
          },
        },
      }),
    ).toBe(true);
    expect(
      validate({ [tag]: { ...body, settings: { clickhouse: { join_use_nulls: null } } } }),
    ).toBe(false);
    expect(validate({ [tag]: { ...body, settings: { misspelled_dialect: {} } } })).toBe(false);
    expect(validate({ [tag]: { ...body, settings: { clickhouse: { readonly: 2 } } } })).toBe(false);
  }
});

test.each(Object.entries(TAG_SCHEMAS))('%s validates typed execution options', (tag, schema) => {
  const validator = blocksDocument.toValidator({ root: schema });
  const accepts = (options: object) =>
    validator.validate({ [tag]: { from: 'src', ...options } }).valid;
  expect([
    accepts({ timeout: { ms: 0, on_timeout: 'reject' }, all_columns: false }),
    accepts({ timeout: { ms: 100, on_timeout: 'partial' }, all_columns: true }),
    accepts({ timeout: { ms: -1, on_timeout: 'reject' } }),
    accepts({ timeout: { ms: 100 } }),
    accepts({ timeout: { ms: 100, onTimeout: 'reject' } }),
    accepts({ all_columns: 1 }),
  ]).toEqual([true, true, false, false, false, false]);
});
