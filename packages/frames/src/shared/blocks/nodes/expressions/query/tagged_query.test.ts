import { describe, expect, test } from 'vitest';
import { blocksDocument } from '@noemata/frames-schema/schema_documents.ts';
import {
  isTaggedQuery,
  taggedQuerySchema,
  taggedToQueryExpr,
  type TaggedQuery,
} from '@noemata/frames-schema/blocks/nodes/expressions/query/tagged_query.ts';

describe('isTaggedQuery', () => {
  test.each([
    ['query', { query: { from: 'spans' } }],
    ['unbound_query', { unbound_query: 'SELECT 1' }],
    ['range_query', { range_query: { from: 'spans' } }],
    ['timeseries_query', { timeseries_query: { from: 'spans' } }],
  ])('accepts a %s tag', (_tag, value) => {
    expect(isTaggedQuery(value)).toBe(true);
  });

  test.each([
    ['an @expr/ query expression', { '@expr/query': { from: 'spans' } }],
    ['a non-query expression', { '@expr/get_context': 'x' }],
    ['a plain table string', 'spans'],
    ['a { sql } fragment', { sql: 'SELECT 1' }],
    ['a multi-key object', { query: {}, unbound_query: {} }],
    ['an unknown single key', { subquery: { from: 'spans' } }],
    ['an array', [{ query: { from: 'spans' } }]],
    ['null', null],
  ])('rejects %s', (_desc, value) => {
    expect(isTaggedQuery(value)).toBe(false);
  });
});

describe('taggedToQueryExpr', () => {
  test.each([
    [{ query: { from: 'spans' } }, { '@expr/query': { from: 'spans' } }],
    [{ unbound_query: 'SELECT 1' }, { '@expr/unbound_query': 'SELECT 1' }],
    [{ range_query: { from: 'spans' } }, { '@expr/range_query': { from: 'spans' } }],
    [{ timeseries_query: { from: 'spans' } }, { '@expr/timeseries_query': { from: 'spans' } }],
  ])('maps %o to its @expr/ form (body preserved by reference)', (tagged, expected) => {
    const result = taggedToQueryExpr(tagged as TaggedQuery);
    expect(result).toEqual(expected);
    // The body is spliced through untouched, not cloned.
    const body = Object.values(tagged)[0];
    expect(Object.values(result)[0]).toBe(body);
  });
});

describe('taggedQuerySchema', () => {
  const validator = blocksDocument.toValidator({ root: taggedQuerySchema });
  const accepts = (value: unknown) => validator.validate(value).valid;

  test.each([
    ['a structured query tag', { query: { from: 'spans', select: 'ServiceName' } }],
    ['a raw-SQL body', { unbound_query: 'SELECT 1' }],
    ['range_query with resolution', { range_query: { from: 'spans', resolution: 'high' } }],
    ['timeseries_query structured', { timeseries_query: { from: 'spans' } }],
    ['an unbound explicit window', { unbound_query: { from: 'spans', timerange: { start: 1 } } }],
    ['a nested tagged from', { query: { from: { range_query: { from: 'child' } } } }],
  ])('accepts %s', (_desc, value) => {
    expect(accepts(value)).toBe(true);
  });

  test.each([
    ['the @expr/ form (prefixed)', { '@expr/query': { from: 'spans' } }],
    ['an unknown tag', { subquery: { from: 'spans' } }],
    ['two tags at once', { query: { from: 'spans' }, range_query: { from: 'spans' } }],
    ['a closed-body typo', { query: { from: 'spans', bogus: 1 } }],
    // `resolution: 'none'` is a genuine type/schema error on a timeseries.
    ['timeseries resolution none', { timeseries_query: { from: 'spans', resolution: 'none' } }],
    // An explicit window belongs only to `unbound_query`.
    ['an explicit window on query', { query: { from: 'spans', timerange: { start: 1 } } }],
  ])('rejects %s', (_desc, value) => {
    expect(accepts(value)).toBe(false);
  });
});

test.each(['query', 'range_query', 'timeseries_query', 'unbound_query'])(
  '%s rejects authored subquery execution options',
  (tag) => {
    const validator = blocksDocument.toValidator({ root: taggedQuerySchema });
    for (const [key, value] of Object.entries({
      settings: { clickhouse: { join_use_nulls: 1 } },
      timeout: { ms: 100, on_timeout: 'reject' },
      all_columns: true,
    })) {
      expect(validator.validate({ [tag]: { from: 'src', [key]: value } }).valid).toBe(false);
    }
  },
);
