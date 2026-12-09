import { describe, expect, it } from 'vitest';
import { buildRangeFilter, rangeFilterLabel } from './range_filter.ts';

const MS_DURATION = { duration: { input: 'milliseconds' } } as const;

describe('buildRangeFilter', () => {
  it('builds a half-open predicate with both bounds bound as parameters', () => {
    expect(
      buildRangeFilter({ column: 'DurationMs', start: 100, end: 3000, endInclusive: false }),
    ).toEqual({
      expression: {
        kind: 'binary',
        body: {
          left: {
            kind: 'binary',
            body: {
              left: { kind: 'identifier', body: 'DurationMs' },
              operator: { greater_than_or_equal: {} },
              right: {
                kind: 'param',
                body: { name: 'DurationMs_start', value: 100, type: 'float64' },
              },
            },
          },
          operator: { and: {} },
          right: {
            kind: 'binary',
            body: {
              left: { kind: 'identifier', body: 'DurationMs' },
              operator: { less_than: {} },
              right: {
                kind: 'param',
                body: { name: 'DurationMs_end', value: 3000, type: 'float64' },
              },
            },
          },
        },
      },
      // No axis format → the compact number formatter renders the bounds.
      label: 'DurationMs 100 – 3K',
    });
  });

  it('closes the upper bound when the range includes it', () => {
    const filter = buildRangeFilter({ column: 'Core', start: 2, end: 5, endInclusive: true });
    expect(filter.expression).toMatchObject({
      kind: 'binary',
      body: { right: { kind: 'binary', body: { operator: { less_than_or_equal: {} } } } },
    });
    expect(filter.label).toBe('Core 2 – 5');
  });

  it('an unbounded range is a lower bound only', () => {
    expect(
      buildRangeFilter({ column: 'DurationMs', start: 30000, end: null, endInclusive: false }),
    ).toEqual({
      expression: {
        kind: 'binary',
        body: {
          left: { kind: 'identifier', body: 'DurationMs' },
          operator: { greater_than_or_equal: {} },
          right: {
            kind: 'param',
            body: { name: 'DurationMs_start', value: 30000, type: 'float64' },
          },
        },
      },
      label: 'DurationMs ≥ 30K',
    });
  });

  // The bound names are hints named after the column; the renderer is what makes
  // them placeholder-safe (see `render_query_node`).
  it('names each bound after its column and scopes to tables', () => {
    expect(
      buildRangeFilter({
        column: 'span.duration',
        start: 1,
        end: 2,
        endInclusive: false,
        tables: ['traces'],
      }),
    ).toMatchObject({
      expression: {
        kind: 'binary',
        body: {
          left: {
            kind: 'binary',
            body: { right: { kind: 'param', body: { name: 'span.duration_start' } } },
          },
        },
      },
      tables: ['traces'],
    });
  });
});

describe('rangeFilterLabel', () => {
  it('renders the bounds with the axis format', () => {
    expect(
      rangeFilterLabel({
        column: 'DurationMs',
        start: 100,
        end: 3000,
        endInclusive: false,
        format: MS_DURATION,
      }),
    ).toBe('DurationMs 100ms – 3s');
  });

  it('collapses a single closed value to an equality', () => {
    expect(rangeFilterLabel({ column: 'Core', start: 3, end: 3, endInclusive: true })).toBe(
      'Core = 3',
    );
  });
});
