import { describe, expect, test } from 'vitest';
import { Table } from '@noemata/table/table.ts';
import { testMeasure } from '../../../../testing/test_measure.ts';
import type { ScalarFixture } from '../../../../testing/view_fixtures.ts';
import type { ParameterizedViewNode } from '../../../../view/model/parameterized_view_node.ts';
import { parameterizedViewOf } from '../../../../testing/view_fixtures.ts';
import { createMockFrameRuntime } from '../../testing/create_mock_db_runtime.ts';
import { applyColumnPresentation } from './apply_column_presentation.ts';

/** A view whose tables declare the given scalars, in the order they are listed. */
function viewOf(tables: Record<string, Record<string, ScalarFixture>>): ParameterizedViewNode {
  return parameterizedViewOf(
    new Map(
      Object.entries(tables).map(([name, scalars]) => [
        name,
        { table: name, scalars: new Map(Object.entries(scalars)) },
      ]),
    ),
  );
}

function stamp(
  table: Table,
  tables: Record<string, Record<string, ScalarFixture>>,
  sources: ReadonlyMap<string, string> = new Map(),
): Table {
  return applyColumnPresentation(table, createMockFrameRuntime({ view: viewOf(tables) }), sources);
}

describe('applyColumnPresentation', () => {
  test('stamps the declaration of the column that an alias renames', () => {
    const table = stamp(
      Table.fromArrays({ Latency: [1], DurationP95: [2] }),
      {
        spans: {
          DurationP95: {
            expression: 'quantileOrNull(0.95)(DurationMs)',
            title: 'p95 latency',
            format: 'duration',
          },
        },
      },
      new Map([['Latency', 'DurationP95']]),
    );

    expect(table.columnMeta).toEqual({
      Latency: { label: 'p95 latency', format: 'duration' },
      DurationP95: { label: 'p95 latency', format: 'duration' },
    });
  });

  test('stamps the declared title and format of an expression scalar', () => {
    const table = stamp(Table.fromArrays({ DurationP95: [1], Other: [2] }), {
      spans: {
        DurationP95: {
          expression: 'quantileOrNull(0.95)(DurationMs)',
          title: 'p95 latency',
          format: 'duration',
        },
      },
    });

    expect(table.columnMeta).toEqual({
      DurationP95: { label: 'p95 latency', format: 'duration' },
    });
  });

  test('stamps a measure scalar the same way', () => {
    const table = stamp(Table.fromArrays({ Throughput: [1] }), {
      spans: {
        Throughput: {
          title: 'Requests / s',
          format: 'rate',
          measure: testMeasure({ counter: { value: 'Count', temporality: 'delta' } }),
        },
      },
    });

    expect(table.columnMeta).toEqual({ Throughput: { label: 'Requests / s', format: 'rate' } });
  });

  test('a scalar with no format stamps its label alone', () => {
    const table = stamp(Table.fromArrays({ ServiceName: ['checkout'] }), {
      spans: { ServiceName: { expression: 'ServiceName', title: 'Service' } },
    });

    expect(table.columnMeta).toEqual({ ServiceName: { label: 'Service' } });
  });

  test('a result that projects no declared scalar comes back untouched', () => {
    const source = Table.fromArrays({ x: [1] });
    const table = stamp(source, {
      spans: { Duration: { expression: 'Duration', title: 'Duration' } },
    });

    expect(table).toBe(source);
  });

  test('a name declared by two tables resolves to the last one', () => {
    const table = stamp(Table.fromArrays({ Duration: [1] }), {
      spans: { Duration: { expression: 'Duration', title: 'Span duration', format: 'duration' } },
      logs: { Duration: { expression: 'Duration', title: 'Log duration', format: 'number' } },
    });

    expect(table.columnMeta).toEqual({ Duration: { label: 'Log duration', format: 'number' } });
  });

  test('a title-only binding clears a format the column arrived with', () => {
    // The upstream format belongs to whatever the column used to hold. Leaving
    // it under the new name would pair one column's units with another's title.
    const source = Table.fromArrays({ Ratio: [0.4] }).withColumnMeta({
      Ratio: { label: 'Latency', format: 'duration' },
    });
    const table = stamp(source, {
      spans: { Ratio: { expression: 'a / b', title: 'Ratio' } },
    });

    expect(table.columnMeta.Ratio.label).toBe('Ratio');
    expect(table.columnMeta.Ratio.format).toBeUndefined();
  });

  test('the stamp merges with metadata the column already carries', () => {
    const source = Table.fromArrays({ Payload: ['{}'] }).withColumnMeta({
      Payload: { codec: 'json' },
    });
    const table = stamp(source, {
      spans: { Payload: { expression: 'Payload', title: 'Payload' } },
    });

    expect(table.columnMeta).toEqual({ Payload: { codec: 'json', label: 'Payload' } });
  });

  test('a rename carries the stamp to the new name', () => {
    const table = stamp(Table.fromArrays({ DurationP95: [1] }), {
      spans: { DurationP95: { expression: 'q(0.95)(d)', title: 'p95', format: 'duration' } },
    }).rename({ DurationP95: 'Latency' });

    expect(table.columnMeta).toEqual({ Latency: { label: 'p95', format: 'duration' } });
  });
});
