import { describe, expect, it } from 'vitest';
import { q } from '@noemata/sql/query_node.ts';
import type { InMemoryValueType } from '@noemata/sql/plan/in_memory_type.ts';
import { planInMemoryQuery } from '@noemata/sql/testing/plan_in_memory_query.ts';
import { inlinedInMemoryFragments } from '@noemata/sql/testing/inline_in_memory_fragments.ts';
import { isInMemoryPlan, type InMemorySchema } from '@noemata/sql/plan/query_plan.ts';
import { ClickHouseDialect } from './dialect.ts';
const clickhouseDialect = new ClickHouseDialect({ session_timezone: 'UTC' });

const TEMPORAL: InMemoryValueType = {
  value: { temporal: { unit: 'millisecond' } },
  nullable: false,
};
const INT64: InMemoryValueType = {
  value: { integer: { bits: 64, signed: true } },
  nullable: false,
};
const schema: InMemorySchema = {
  columns: new Set(['i', 'u', 'n', 'f', 'g', 's']),
  unorderable: new Set(),
  scalar_types: new Map<string, InMemoryValueType>([
    ['i', { value: { integer: { bits: 32, signed: true } }, nullable: false }],
    ['u', { value: { integer: { bits: 64, signed: false } }, nullable: false }],
    ['n', { value: { integer: { bits: 64, signed: true } }, nullable: true }],
    ['f', { value: { float: { bits: 64 } }, nullable: false }],
    ['g', { value: { float: { bits: 64 } }, nullable: true }],
    ['s', { value: { string: {} }, nullable: false }],
  ]),
};
const schemas = new Map([['ext', schema]]);

function computedType(expression: string): InMemoryValueType | string {
  const sql = `SELECT ${expression} AS r FROM ext`;
  const { plan } = planInMemoryQuery(
    clickhouseDialect.parseOrThrow(q.uncached, sql),
    schemas,
    {},
    clickhouseDialect,
  );
  if (!isInMemoryPlan(plan)) {
    return plan.remote.reason;
  }
  const compute = plan.in_memory.operations.find((operation) => 'compute' in operation);
  if (compute === undefined || !('compute' in compute)) {
    throw new Error('expected a compute operation');
  }
  return compute.compute.columns[0]!.type;
}

describe('fromUnixTimestamp64Milli in memory', () => {
  it.each([
    ['fromUnixTimestamp64Milli(i)', TEMPORAL],
    ["fromUnixTimestamp64Milli(u, 'UTC')", TEMPORAL],
    [
      "fromUnixTimestamp64Milli(n, 'Europe/Amsterdam')",
      {
        value: { temporal: { unit: 'millisecond', timezone: 'Europe/Amsterdam' } },
        nullable: true,
      },
    ],
    ["fromUnixTimestamp64Milli(toInt64(f), 'UTC')", TEMPORAL],
  ] as const)('%s plans as a temporal', (expression, type) => {
    expect(computedType(expression)).toEqual(type);
  });

  it.each([
    'fromUnixTimestamp64Milli(f)',
    'fromUnixTimestamp64Milli(s)',
    'fromUnixTimestamp64Milli(i, s)',
    "fromUnixTimestamp64Milli(i, 'UTC', 3)",
  ])('%s stays remote', (expression) => {
    expect(computedType(expression)).toEqual(expect.any(String));
  });
});

describe('CAST(x AS Int64) in memory', () => {
  it.each(['CAST(f AS Int64)', 'toInt64(f)', 'CAST(i AS Int64)', 'CAST(u AS Int64)'])(
    '%s plans as a non-nullable Int64',
    (expression) => {
      expect(computedType(expression)).toEqual(INT64);
    },
  );

  it.each(['CAST(g AS Int64)', 'CAST(n AS Int64)', 'CAST(s AS Int64)'])(
    '%s stays remote',
    (expression) => {
      expect(computedType(expression)).toEqual(expect.any(String));
    },
  );
});

it.each([undefined, 0, 1] as const)(
  'requires known NULL behavior for nullable Float64 casts (%s)',
  (setting) => {
    const dialect = new ClickHouseDialect({ cast_keep_nullable: setting });
    const plan = inlinedInMemoryFragments(
      planInMemoryQuery(
        dialect.parseOrThrow(q.uncached, 'SELECT CAST(g AS Float64) AS r FROM ext'),
        schemas,
        {},
        dialect,
      ).plan,
    );
    if (setting === undefined) {
      expect(plan).toHaveProperty('remote');
    } else {
      expect(plan).toMatchObject({
        in_memory: {
          operations: [
            {
              compute: {
                columns: [
                  {
                    expression: {
                      cast: {
                        source_type: schema.scalar_types.get('g'),
                        nulls: setting === 0 ? 'reject' : 'propagate',
                      },
                    },
                    type: { value: { float: { bits: 64 } }, nullable: setting === 1 },
                  },
                ],
              },
            },
            { project: {} },
          ],
        },
      });
    }
  },
);
