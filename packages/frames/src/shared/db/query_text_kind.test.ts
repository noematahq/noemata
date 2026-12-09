import { describe, expect, test } from 'vitest';
import { blockSchema } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';
import { queryTextKindAtPath } from './query_text_kind.ts';

describe('queryTextKindAtPath against real block schemas', () => {
  const waterfall = {
    '@block/waterfall': {
      from: 'spans',
      x1: 'min(Start)',
      x2: 'max(End)',
      y: 'Name',
      title: 'Name',
    },
  };

  test('a scalar-expression field resolves to `scalar`', () => {
    expect(queryTextKindAtPath(blockSchema, ['@block/waterfall', 'x1'], waterfall)).toBe('scalar');
    expect(queryTextKindAtPath(blockSchema, ['@block/waterfall', 'label'], waterfall)).toBe(
      'scalar',
    );
  });

  test("a block's `from` resolves to `table`", () => {
    expect(queryTextKindAtPath(blockSchema, ['@block/waterfall', 'from'], waterfall)).toBe('table');
  });

  test('a non-query field resolves to undefined', () => {
    const stat = { '@block/stat': { value: 'count()', label: 'Total' } };
    expect(queryTextKindAtPath(blockSchema, ['@block/stat', 'label'], stat)).toBe(undefined);
  });

  test('an unknown path resolves to undefined', () => {
    expect(queryTextKindAtPath(blockSchema, ['@block/waterfall', 'nope'], waterfall)).toBe(
      undefined,
    );
  });

  // Most query-text lives inside an `@expr/query`, reached through the
  // Expressible `ifThenElse` boundary.
  const statWithQuery = {
    '@block/stat': {
      title: 'Records',
      value: {
        '@expr/query': {
          from: 'otel_logs',
          select: [{ as: { LogCount: 'count()' } }],
          where: "ServiceName = 'api'",
        },
      },
    },
  };

  test("an @expr/query's `from` inside a block resolves to `table`", () => {
    expect(
      queryTextKindAtPath(
        blockSchema,
        ['@block/stat', 'value', '@expr/query', 'from'],
        statWithQuery,
      ),
    ).toBe('table');
  });

  test("an @expr/query's select expression resolves to `scalar`", () => {
    expect(
      queryTextKindAtPath(
        blockSchema,
        ['@block/stat', 'value', '@expr/query', 'select', 0, 'as', 'LogCount'],
        statWithQuery,
      ),
    ).toBe('scalar');
  });

  test("an @expr/query's `where` resolves to `where`", () => {
    expect(
      queryTextKindAtPath(
        blockSchema,
        ['@block/stat', 'value', '@expr/query', 'where'],
        statWithQuery,
      ),
    ).toBe('where');
  });

  // `where` and each `group_by` dimension admit an expression beside the literal,
  // so the schema at those paths is a `oneOf`. What must keep holding is the two
  // positions a cursor can actually reach: a literal dimension is still SQL, and
  // a string *inside* the expression beside it is not — otherwise editing a
  // context key would be offered column completions.
  const statWithBreakdown = {
    '@block/stat': {
      title: 'Records',
      value: {
        '@expr/query': {
          from: 'otel_logs',
          select: [{ as: { LogCount: 'count()' } }],
          group_by: ['ServiceName', { '@expr/get_context': 'breakdown' }],
          where: { '@expr/get_context': 'predicate' },
        },
      },
    },
  };

  test('a literal `group_by` dimension beside an expression one resolves to `scalar`', () => {
    expect(
      queryTextKindAtPath(
        blockSchema,
        ['@block/stat', 'value', '@expr/query', 'group_by', 0],
        statWithBreakdown,
      ),
    ).toBe('scalar');
  });

  test('a string inside an expression in a query-text slot is not query text', () => {
    expect(
      queryTextKindAtPath(
        blockSchema,
        ['@block/stat', 'value', '@expr/query', 'group_by', 1, '@expr/get_context'],
        statWithBreakdown,
      ),
    ).toBe(undefined);
    expect(
      queryTextKindAtPath(
        blockSchema,
        ['@block/stat', 'value', '@expr/query', 'where', '@expr/get_context'],
        statWithBreakdown,
      ),
    ).toBe(undefined);
  });

  // A mark channel is query text, not a column name: when `from` names a view
  // table the block builds the query and the channel becomes a `select` item,
  // so an aggregate is the normal case. A `{ literal }` beside it is a constant
  // and must not be offered query completions at all.
  const plot = {
    '@block/plot': {
      line_y: {
        from: 'otel_traces',
        y: 'avg(Duration)',
        color: { literal: 'steelblue' },
      },
    },
  };

  test('a mark channel resolves to `scalar`', () => {
    expect(queryTextKindAtPath(blockSchema, ['@block/plot', 'line_y', 'y'], plot)).toBe('scalar');
  });

  test('a `{ literal }` constant is not query text', () => {
    expect(
      queryTextKindAtPath(blockSchema, ['@block/plot', 'line_y', 'color', 'literal'], plot),
    ).toBe(undefined);
  });

  // Client-side table ops name columns of an already-materialized table, so
  // they stay `column` where a mark channel is `scalar`.
  const densified = {
    '@block/plot': {
      line_y: {
        from: {
          '@expr/densify': {
            from: { '@expr/query': 'SELECT 1' },
            along: '_time_bucket',
            by: ['ServiceName'],
          },
        },
        y: 'Count',
      },
    },
  };

  test("@expr/densify's `along` resolves to `column`", () => {
    expect(
      queryTextKindAtPath(
        blockSchema,
        ['@block/plot', 'line_y', 'from', '@expr/densify', 'along'],
        densified,
      ),
    ).toBe('column');
  });
});

test('offers table completion in an empty block source and statement completion for query SQL', () => {
  expect(
    queryTextKindAtPath(blockSchema, ['@block/waterfall', 'from'], { '@block/waterfall': {} }),
  ).toBe('table');
  const value = {
    '@block/stat': { value: { '@expr/query': { sql: 'SELECT count() FROM spans' } } },
  };
  expect(
    queryTextKindAtPath(blockSchema, ['@block/stat', 'value', '@expr/query', 'sql'], value),
  ).toBe('statement');
});
