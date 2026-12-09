import { describe, expect, it } from 'vitest';
import { buildView, tableBinding } from '../../testing/view_fixtures.ts';
import { viewAggregateScalars } from './view_aggregate_scalars.ts';

const view = buildView({
  tables: {
    hook_executions: tableBinding({
      scalars: {
        HookName: "Attributes['hook_name']",
        HookDurationMs: "toFloat64(Attributes['duration_ms'])",
        HookDurationP95: 'quantileOrNull(0.95)(HookDurationMs)',
        HookDurationP95S: 'HookDurationP95 / 1000',
      },
    }),
  },
});

describe('viewAggregateScalars', () => {
  it('names the aggregate scalars of the view table, including those that read one', () => {
    expect(viewAggregateScalars(view, 'hook_executions')).toEqual([
      'HookDurationP95',
      'HookDurationP95S',
    ]);
  });

  it('reads the value its view relation keeps', () => {
    expect(viewAggregateScalars(view, 'hook_executions')).toBe(
      view.relations.get('hook_executions')?.aggregateScalars,
    );
  });

  it('is empty for a query source or a table the view does not declare', () => {
    expect(viewAggregateScalars(view, { from: 'hook_executions', select: ['HookName'] })).toEqual(
      [],
    );
    expect(viewAggregateScalars(view, 'otel_logs')).toEqual([]);
  });
});
