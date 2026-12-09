import { describe, expect, it } from 'vitest';
import { planInMemoryQuery } from '@noemata/sql/testing/plan_in_memory_query.ts';
import { isInMemoryPlan } from '@noemata/sql/plan/query_plan.ts';
import { q } from '@noemata/sql/query_node.ts';
import { inlinedInMemoryFragments } from '@noemata/sql/testing/inline_in_memory_fragments.ts';
import { clickhouseDialect } from './dialect.ts';

const NULLABLE = ['c', 'd', 'e', 'f', 'g', 'h'];
const schema = {
  columns: new Set(['a', 'b', ...NULLABLE]),
  scalar_types: new Map([
    ['a', { value: { integer: { bits: 32 as const, signed: true } }, nullable: false }],
    ['b', { value: { integer: { bits: 32 as const, signed: true } }, nullable: false }],
    ...NULLABLE.map(
      (name) =>
        [
          name,
          { value: { integer: { bits: 32 as const, signed: true } }, nullable: true },
        ] as const,
    ),
  ]),
  unorderable: new Set<string>(),
};

describe('greatest and least rendering', () => {
  it('render as their SQL names verbatim', () => {
    expect(
      clickhouseDialect.render(
        q.uncached.call('greatest', [q.uncached.ident('a'), q.uncached.number(0)]),
      ).sql,
    ).toBe('greatest(a, 0)');
    expect(
      clickhouseDialect.render(
        q.uncached.call('least', [q.uncached.ident('a'), q.uncached.ident('b')]),
      ).sql,
    ).toBe('least(a, b)');
  });
});

describe('greatest and least in the in-memory planner', () => {
  const plan = (sql: string) =>
    planInMemoryQuery(
      clickhouseDialect.parseOrThrow(q.uncached, sql),
      new Map([['t', schema]]),
      {},
      clickhouseDialect,
    ).plan;

  it('plan a two-argument call over non-nullable numeric columns', () => {
    expect(isInMemoryPlan(plan('SELECT greatest(a, b) AS m FROM t'))).toBe(true);
    expect(isInMemoryPlan(plan('SELECT least(a, b) AS m FROM t'))).toBe(true);
  });

  it('plan a nested call by right-folding', () => {
    expect(isInMemoryPlan(plan('SELECT greatest(a, b, 0) AS m FROM t'))).toBe(true);
  });

  it('plan a call over n nullable operands in a size that grows with the square of n', () => {
    const size = (count: number) => {
      const planned = plan(`SELECT greatest(${NULLABLE.slice(0, count).join(', ')}) AS m FROM t`);
      if (!isInMemoryPlan(planned)) {
        throw new Error(planned.remote.reason);
      }
      return JSON.stringify(inlinedInMemoryFragments(planned.in_memory)).length;
    };
    const [three, six] = [size(3), size(6)];
    // Six operands hold four times the comparisons of three; a nested form doubles per operand.
    expect(six / three).toBeLessThan(6);
  });

  it('plan a call with a nullable operand', () => {
    expect(isInMemoryPlan(plan('SELECT greatest(a, c) AS m FROM t'))).toBe(true);
    expect(isInMemoryPlan(plan("SELECT greatest('fallback', NULL) AS m FROM t"))).toBe(true);
  });

  it('refuse in-memory planning for a 64-bit integer and float argument pair', () => {
    const refusals = (sql: string) => {
      const planned = plan(sql);
      return 'remote' in planned ? planned.remote.refusals : [];
    };
    expect([
      refusals('SELECT greatest(count(), 0.5) AS m FROM t'),
      refusals('SELECT least(toInt64(a), 0.5) AS m FROM t'),
      refusals('SELECT greatest(a, 0.5) AS m FROM t'),
    ]).toEqual([['greatest_least_types'], ['greatest_least_types'], []]);
  });

  it('leaves calls with Bool arguments to ClickHouse, which returns UInt8', () => {
    const planned = [
      plan('SELECT greatest(a > 0, false) AS m FROM t'),
      plan('SELECT least(true, b > 0, a = 1) AS m FROM t'),
    ];
    expect(planned.map((result) => ('remote' in result ? result.remote.refusals : []))).toEqual([
      ['greatest_least_bool'],
      ['greatest_least_bool'],
    ]);
  });
});
