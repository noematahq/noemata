import { describe, expect, it } from 'vitest';
import type { ResolvedPlotScalelessMark } from '@noemata/frames-schema/blocks/nodes/blocks/plot/plot_mark.ts';
import { StructuredNodeQueryNode } from '../../expressions/query/node_query.ts';
import { buildMarkQuery } from './plot_build_query.ts';

/** `otel_traces` is a view table; everything else resolves to a table. */
const isViewTable = (name: string) => name === 'otel_traces';

function build(mark: ResolvedPlotScalelessMark, compact = false) {
  return buildMarkQuery(mark, { isViewTable, compact });
}

describe('buildMarkQuery', () => {
  describe('view-table mode (channels are SQL expressions)', () => {
    it('buckets an implicit time domain into a timeseries query', () => {
      expect(build({ line_y: { from: 'otel_traces', y: 'avg(Duration)' } })).toEqual({
        '@expr/timeseries_query': { from: 'otel_traces', select: 'avg(Duration)' },
      });
    });

    it('groups a column-valued color as an extra dimension', () => {
      expect(
        build({ line_y: { from: 'otel_traces', y: 'avg(Duration)', color: 'ServiceName' } }),
      ).toEqual({
        '@expr/timeseries_query': {
          from: 'otel_traces',
          select: ['ServiceName', 'avg(Duration)'],
          group_by: 'ServiceName',
        },
      });
    });

    it('selects every series of a value list', () => {
      expect(
        build({
          line_y: { from: 'otel_traces', y: ['avg(Duration)', 'quantile(0.99)(Duration)'] },
        }),
      ).toEqual({
        '@expr/timeseries_query': {
          from: 'otel_traces',
          select: ['avg(Duration)', 'quantile(0.99)(Duration)'],
        },
      });
    });

    it('treats an explicit categorical domain as a grouped plain query', () => {
      expect(
        build({ bar_y: { from: 'otel_traces', y: 'count()', x: 'ServiceName', limit: 10 } }),
      ).toEqual({
        '@expr/query': {
          from: 'otel_traces',
          select: ['ServiceName', 'count()'],
          group_by: 'ServiceName',
          order_by: ['count()', { desc: {} }],
          limit: 10,
        },
      });
    });

    it('groups a facet channel as an extra dimension', () => {
      expect(
        build({
          bar_y: { from: 'otel_traces', y: 'count()', x: 'ServiceName', fx: 'Region' },
        }),
      ).toEqual({
        '@expr/query': {
          from: 'otel_traces',
          select: ['ServiceName', 'Region', 'count()'],
          group_by: ['ServiceName', 'Region'],
          order_by: ['count()', { desc: {} }],
        },
      });
    });

    // The `{ column: 'DESC' }` dict compiles its key to a *quoted identifier*.
    // A measure is usually an aggregate and channels are selected value-as-name
    // with no alias, so `ORDER BY \`count()\` DESC` names a column the query
    // never produced and ClickHouse rejects it. Ordering by the expression works
    // for an aggregate and a bare column alike.
    it('ranks by the measure expression, never a quoted identifier', () => {
      for (const measure of ['count()', 'avg(DurationMs)', 'quantile(0.95)(D)']) {
        const query = build({ bar_y: { from: 'otel_traces', y: measure, x: 'ServiceName' } }) as {
          '@expr/query': { order_by?: unknown };
        };
        expect(query['@expr/query'].order_by).toEqual([measure, { desc: {} }]);
      }
    });

    it('keeps the author order_by over the ranked-bar default', () => {
      expect(
        build({
          bar_y: {
            from: 'otel_traces',
            y: 'count()',
            x: 'ServiceName',
            order_by: { by: { ServiceName: 'ASC' } },
          },
        }),
      ).toEqual({
        '@expr/query': {
          from: 'otel_traces',
          select: ['ServiceName', 'count()'],
          group_by: 'ServiceName',
          order_by: { by: { ServiceName: 'ASC' } },
        },
      });
    });

    it('does not auto-order a ranked bar with multiple measures', () => {
      expect(
        build({
          bar_y: { from: 'otel_traces', y: ['count()', 'uniq(TraceId)'], x: 'ServiceName' },
        }),
      ).toEqual({
        '@expr/query': {
          from: 'otel_traces',
          select: ['ServiceName', 'count()', 'uniq(TraceId)'],
          group_by: 'ServiceName',
        },
      });
    });

    it('renders a bare rule as a whole-window aggregate (no bucket, no group)', () => {
      expect(build({ rule_y: { from: 'otel_traces', y: 'quantile(0.99)(Duration)' } })).toEqual({
        '@expr/query': { from: 'otel_traces', select: 'quantile(0.99)(Duration)' },
      });
    });

    it('groups a colored rule into one threshold per series', () => {
      expect(
        build({ rule_y: { from: 'otel_traces', y: 'avg(Duration)', color: 'ServiceName' } }),
      ).toEqual({
        '@expr/query': {
          from: 'otel_traces',
          select: ['ServiceName', 'avg(Duration)'],
          group_by: 'ServiceName',
        },
      });
    });

    it('projects a dot as raw rows with no grouping or default limit', () => {
      expect(build({ dot: { from: 'otel_traces', x: 'Duration', y: 'SpanCount' } })).toEqual({
        '@expr/query': { from: 'otel_traces', select: ['Duration', 'SpanCount'] },
      });
    });

    it('buckets a 1-D heatmap over time, color as the measure', () => {
      expect(build({ cell: { from: 'otel_traces', y: 'StatusCode', color: 'count()' } })).toEqual({
        '@expr/timeseries_query': {
          from: 'otel_traces',
          select: ['StatusCode', 'count()'],
          group_by: 'StatusCode',
        },
      });
    });

    it('groups a 2-D heatmap by both categorical axes', () => {
      expect(
        build({
          cell: { from: 'otel_traces', x: 'ServiceName', y: 'StatusCode', color: 'count()' },
        }),
      ).toEqual({
        '@expr/query': {
          from: 'otel_traces',
          select: ['ServiceName', 'StatusCode', 'count()'],
          group_by: ['ServiceName', 'StatusCode'],
        },
      });
    });

    it('compiles a mark where into the query WHERE', () => {
      expect(
        build({
          line_y: { from: 'otel_traces', y: 'avg(Duration)', where: 'ServiceName = {svc:String}' },
        }),
      ).toEqual({
        '@expr/timeseries_query': {
          from: 'otel_traces',
          select: 'avg(Duration)',
          where: 'ServiceName = {svc:String}',
        },
      });
    });

    it('coarsens a compact plot to low resolution', () => {
      expect(build({ line_y: { from: 'otel_traces', y: 'avg(Duration)' } }, true)).toEqual({
        '@expr/timeseries_query': {
          from: 'otel_traces',
          select: 'avg(Duration)',
          resolution: 'low',
        },
      });
    });

    it('treats a column-valued style channel as a dimension, like any other channel', () => {
      expect(
        build({ line_y: { from: 'otel_traces', y: 'avg(Duration)', stroke_width: 'Tier' } }),
      ).toEqual({
        '@expr/timeseries_query': {
          from: 'otel_traces',
          select: ['Tier', 'avg(Duration)'],
          group_by: 'Tier',
        },
      });
    });
  });

  describe('constant-only marks (no data needed)', () => {
    it('needs no query for a bare constant threshold and tolerates a missing from', () => {
      expect(build({ rule_y: { y: 100 } })).toBeUndefined();
    });

    it('needs no query for an explicit { literal } threshold', () => {
      expect(build({ rule_y: { y: { literal: 100 } } })).toBeUndefined();
    });

    it('skips the query even when a constant threshold names a from', () => {
      expect(build({ rule_y: { from: 'otel_traces', y: 100 } })).toBeUndefined();
    });

    it('applies to any mark, not just rules (a constant reference dot)', () => {
      expect(build({ dot: { x: 50, y: 100 } })).toBeUndefined();
    });

    it('treats a list of constants as constant (no column)', () => {
      expect(build({ rule_y: { y: [100, 200] } })).toBeUndefined();
    });
  });

  describe('resolved-table mode (channels are column names)', () => {
    it('resolves a context key to a table reference when unshaped', () => {
      const query = build({ line_y: { from: 'my_series', y: 'avg_duration' } }) as {
        '@expr/data_table': unknown;
      };
      expect(StructuredNodeQueryNode.is(query['@expr/data_table'])).toBe(true);
    });

    it('wraps a context key in a query to apply where / order_by / limit', () => {
      expect(
        build({
          line_y: {
            from: 'my_series',
            y: 'avg_duration',
            where: 'ServiceName = {svc:String}',
            limit: 100,
          },
        }),
      ).toEqual({
        '@expr/query': {
          from: 'my_series',
          where: 'ServiceName = {svc:String}',
          limit: 100,
        },
      });
    });
  });

  it('a compact mark coarsens only a timeseries, never an explicit domain', () => {
    // A resolution on a query grouped by an authored expression injects a
    // bucket nothing selects and re-windows rows the author asked for by
    // category — a sparkline over a ranked bar is not a timeseries.
    expect(
      buildMarkQuery({ bar_y: { from: 'spans', x: 'ServiceName', y: 'count()' } } as never, {
        isViewTable: () => true,
        compact: true,
      }),
    ).toEqual({
      '@expr/query': {
        from: 'spans',
        select: ['ServiceName', 'count()'],
        group_by: 'ServiceName',
        order_by: ['count()', { desc: {} }],
      },
    });

    expect(
      buildMarkQuery({ line_y: { from: 'spans', y: 'count()' } } as never, {
        isViewTable: () => true,
        compact: true,
      }),
    ).toEqual({
      '@expr/timeseries_query': { from: 'spans', select: 'count()', resolution: 'low' },
    });
  });
});
