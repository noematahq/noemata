import { describe, expect, test } from 'vitest';
import { dbDocument } from './sql_document.ts';
import type { StructuredQuery } from './structured_query.ts';
import {
  createStructuredQuerySchema,
  isStructuredUnion,
  mapStructuredQueryFroms,
  structuredQueryFroms,
} from './structured_query.ts';

const nested: StructuredQuery = { from: 'b', where: 'x > 1' };

describe('a level is a select or a union', () => {
  test('the type rejects a body carrying both keys or select clauses on a union', () => {
    // @ts-expect-error `from` and `union_all` are exclusive.
    const both: StructuredQuery = { from: 'a', union_all: [nested, nested] };
    // @ts-expect-error a union level has no `select`.
    const selecting: StructuredQuery = { union_all: [nested, nested], select: 'x' };
    expect(isStructuredUnion(both)).toBe(true);
    expect(isStructuredUnion(selecting)).toBe(true);
  });
});

describe('structuredQueryFroms', () => {
  test('lists the from, the join target, and the structured CTEs of a select level', () => {
    expect(
      structuredQueryFroms<undefined, never, never>({
        with: { recent: { cte: nested }, raw: { cte: 'SELECT 1' }, total: { cse: 'count()' } },
        from: 'a',
        left_join: { from: { from: 'c' }, using: 'id' },
      }),
    ).toEqual(['a', { from: 'c' }, nested]);
  });

  test('lists every arm of a union level before its CTEs', () => {
    expect(
      structuredQueryFroms<undefined, never, never>({
        with: { recent: { cte: nested } },
        union_all: ['a', { from: 'c' }],
      }),
    ).toEqual(['a', { from: 'c' }, nested]);
  });
});

describe('mapStructuredQueryFroms', () => {
  const upper = (from: unknown) => (typeof from === 'string' ? from.toUpperCase() : from);

  test('maps each arm of a union level and its CTEs, keeping the clauses', () => {
    const mapped = mapStructuredQueryFroms<object, object>(
      { with: { recent: { cte: nested } }, union_all: ['a', nested], limit: 5 },
      upper as never,
    );
    expect(mapped).toEqual({
      with: { recent: { cte: nested } },
      union_all: ['A', nested],
      limit: 5,
    });
    expect(isStructuredUnion(mapped)).toBe(true);
  });
});

/**
 * The self-recursive schema binds its nested-query slot to itself. A table
 * name in that slot is a known gap of the recursive binding (a join target
 * written as a name is rejected too), so these cases nest queries in every
 * arm; the frame-bound schemas cover name and fragment arms.
 */
describe('the self-recursive structured query schema', () => {
  const validator = dbDocument.toValidator({ root: createStructuredQuerySchema() });
  const accepts = (value: unknown) => validator.validate(value).valid;
  const a = { from: 'a' };
  const b = { from: 'b' };

  test.each([
    ['a union of nested queries', { union_all: [a, b] }],
    ['a nested union', { union_all: [{ union_all: [a, b] }, { from: 'c' }] }],
    ['a union with trailing clauses', { union_all: [a, b], order_by: { all: {} }, limit: 1 }],
    ['a union with a CTE', { with: { x: { cte: a } }, union_all: [{ from: 'x' }, b] }],
    ['a union in a from slot', { from: { union_all: [a, b] }, where: 'x > 1' }],
  ])('accepts %s', (_label, value) => {
    expect(accepts(value)).toBe(true);
  });

  test.each([
    ['a single arm', { union_all: [a] }],
    ['a union beside a from', { from: 'a', union_all: [a, b] }],
    ['a non-relation arm', { union_all: [a, 1] }],
    ['a select on a union level', { union_all: [a, b], select: 'x' }],
    ['a join on a union level', { union_all: [a, b], left_join: { from: 'c', using: 'id' } }],
  ])('rejects %s', (_label, value) => {
    expect(accepts(value)).toBe(false);
  });
});
