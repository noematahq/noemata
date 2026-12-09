import { describe, expect, it } from 'vitest';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import { q } from '@noemata/sql/query_node.ts';
import { testDialect } from '@noemata/test-dialect/dialect.ts';
import { secondBuildConstructions } from '../testing/second_build_constructions.ts';
import { effectiveTimerange, windowMacro, windowPlaceholderMacro } from './window_macro.ts';

describe('effectiveTimerange', () => {
  it('applies the context transform to its time range', () => {
    const timerange = {
      start: 3_600_000,
      end: 7_200_000,
      comparison: { value: -1, unit: 'hours' as const },
    };
    expect({
      none: effectiveTimerange({}),
      plain: effectiveTimerange({ timerange }),
      shifted: effectiveTimerange({ timerange, transform: { shift: 'previous_period' } }),
    }).toEqual({
      none: undefined,
      plain: timerange,
      shifted: { start: 0, end: 3_600_000 },
    });
  });
});

describe('windowMacro', () => {
  it('binds the bounds of each window at positions of its own', () => {
    const source = q.uncached.ident('Timestamp');
    const current = windowMacro(source, { start: 3_600_000, end: 7_200_000 });
    const previous = windowMacro(source, { start: 0, end: 3_600_000 });
    expect({
      one: testDialect.render(current),
      two: testDialect.render(q.uncached.binary(current, { or: {} }, previous)),
    }).toEqual({
      one: {
        sql: 'Timestamp >= fromUnixTimestamp64Milli({qp0:Int64}) AND Timestamp < fromUnixTimestamp64Milli({qp1:Int64})',
        parameters: { qp0: 3_600_000, qp1: 7_200_000 },
      },
      two: {
        sql: 'Timestamp >= fromUnixTimestamp64Milli({qp0:Int64}) AND Timestamp < fromUnixTimestamp64Milli({qp1:Int64}) OR Timestamp >= fromUnixTimestamp64Milli({qp2:Int64}) AND Timestamp < fromUnixTimestamp64Milli({qp3:Int64})',
        parameters: { qp0: 3_600_000, qp1: 7_200_000, qp2: 0, qp3: 3_600_000 },
      },
    });
  });
});

describe('windowPlaceholderMacro', () => {
  it('builds the placeholder predicate once and the bounds of a window on each build', () => {
    const source = q.cached.ident('Timestamp');
    expect(
      secondBuildConstructions((run) => [
        windowPlaceholderMacro(testInterning.cached, source),
        windowMacro(source, { start: run, end: run + 1 }),
      ]),
    ).toEqual([
      'param uncached constructions=2 distinct=2',
      'macro uncached constructions=1 distinct=1',
    ]);
  });
});

describe('window predicate expansion', () => {
  it('reuses the expansion of a window placeholder predicate', () => {
    expect(
      secondBuildConstructions(() =>
        windowPlaceholderMacro(testInterning.cached, q.cached.ident('Timestamp')).lower(
          testDialect.context,
          testInterning.cached,
        ),
      ),
    ).toEqual([]);
  });

  it('builds a window predicate with value parameters on each expansion', () => {
    expect(
      secondBuildConstructions((run) =>
        windowMacro(q.cached.ident('Timestamp'), { start: run, end: run + 1 }).lower(
          testDialect.context,
          testInterning.cached,
        ),
      ),
    ).toEqual([
      // The bounds are `param` nodes that hold the window's values, so every
      // node above them is built for each window.
      'binary bypass constructions=3 distinct=3',
      'function_call bypass constructions=2 distinct=2',
      'param uncached constructions=2 distinct=2',
      'macro uncached constructions=1 distinct=1',
    ]);
  });
});
