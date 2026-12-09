import { describe, expect, test } from 'vitest';
import { Table } from '@noemata/table/table.ts';
import type { ScalarFixture } from '../../../testing/view_fixtures.ts';
import type { ParameterizedViewNode } from '../../../view/model/parameterized_view_node.ts';
import { parameterizedViewOf } from '../../../testing/view_fixtures.ts';
import { createMockFrameRuntime } from '../testing/create_mock_db_runtime.ts';
import { resolveColumnPresentation } from './column_presentation.ts';

/** A single-table view declaring the given scalars. */
function viewOf(scalars: Record<string, ScalarFixture>): ParameterizedViewNode {
  return parameterizedViewOf({
    spans: { table: 'spans', scalars: new Map(Object.entries(scalars)) },
  });
}

const VIEW = viewOf({
  DurationP95: { expression: 'q(0.95)(d)', title: 'p95 latency', format: 'duration' },
  Workspace: { expression: 'Workspace', title: 'Workspace name' },
});

function resolve(names: string[], table: Table | undefined) {
  const resolved = resolveColumnPresentation(names, table, createMockFrameRuntime({ view: VIEW }));
  return Object.fromEntries([...resolved].sort(([a], [b]) => a.localeCompare(b)));
}

describe('resolveColumnPresentation', () => {
  test('reads a stamped column off the result', () => {
    const table = Table.fromArrays({ DurationP95: [1] }).withColumnMeta({
      DurationP95: { label: 'Elapsed', format: 'number' },
    });

    expect(resolve(['DurationP95'], table)).toEqual({
      DurationP95: { label: 'Elapsed', format: 'number' },
    });
  });

  test('falls back to the view for a name the result does not carry', () => {
    // A `column` naming the view column a cell filters on, which the query
    // aggregated away — the table cannot answer for it.
    const table = Table.fromArrays({ Alias: ['checkout'] });

    expect(resolve(['Alias', 'Workspace'], table)).toEqual({
      Workspace: { label: 'Workspace name', format: undefined },
    });
  });

  test('falls back for every name while the result has not arrived', () => {
    expect(resolve(['DurationP95'], undefined)).toEqual({
      DurationP95: { label: 'p95 latency', format: 'duration' },
    });
  });

  test('omits a name nothing declares', () => {
    expect(resolve(['Whatever'], Table.fromArrays({ Whatever: [1] }))).toEqual({});
  });
});
