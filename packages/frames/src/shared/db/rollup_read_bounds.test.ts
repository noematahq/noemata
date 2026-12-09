import { describe, expect, it } from 'vitest';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import { RollupRouteBounds } from './resources/rollup_eligibility.ts';
import { rollupBucketWhere } from './resources/rollup_edge_relation.ts';
import { isRollupBound, RollupBoundNames, rollupReadBounds } from './rollup_read_bounds.ts';

describe('rollupReadBounds', () => {
  it('names the bounds that each edge shape reads besides the window, with their values', () => {
    const bounds = Object.assign(new RollupRouteBounds(), {
      windowStart: 30_000,
      windowEnd: 3_615_000,
      coveredStart: 300_000,
      coveredEnd: 3_600_000,
    });
    const values = (names: RollupBoundNames, edges: 'none' | 'start' | 'end' | 'both') =>
      Object.fromEntries(names.read(edges).map((name) => [name, names.value(name, bounds)]));
    const first = new RollupBoundNames(0);
    expect({
      none: values(first, 'none'),
      start: values(first, 'start'),
      end: values(first, 'end'),
      both: values(first, 'both'),
      second: values(new RollupBoundNames(1), 'both'),
      edges: bounds.edges,
      bound: ['_rollup_covered_end_2', '_window_start', '_rollup_covered'].map(isRollupBound),
    }).toEqual({
      none: {},
      start: { _rollup_covered_start: 300_000 },
      end: { _rollup_covered_end: 3_600_000 },
      both: { _rollup_covered_start: 300_000, _rollup_covered_end: 3_600_000 },
      second: { _rollup_covered_start_1: 300_000, _rollup_covered_end_1: 3_600_000 },
      edges: 'both',
      bound: [true, false, false],
    });
  });

  it('builds the bounds and the bucket predicate of one edge shape as one interned node', () => {
    const build = testInterning.cached;
    const where = () =>
      rollupBucketWhere(
        build,
        '_bucket',
        [],
        rollupReadBounds(build, 'start', new RollupBoundNames(0)).covered,
      );
    expect(where()).toBe(where());
  });
});
