import { Column } from '@noemata/table/column.ts';
import { Table } from '@noemata/table/table.ts';
import { pairColumn } from '@noemata/table/pair.ts';

/**
 * Story fixtures for a **pair** — the `foreground`/`background` struct
 * `@expr/paired_query` emits once a background is declared, and the only thing
 * `@block/stat` reads to know it has a comparison to draw. Stories can't run a
 * query, so they build the shape directly.
 */

/**
 * A one-row table whose `Value` column is a whole-window reading and its
 * background. Both halves take the type inferred from the two values together:
 * a lone `null` would infer Arrow's `Null` type, which a pair struct cannot hold.
 */
export function pairedValue(foreground: number | null, background: number | null): Table {
  const { type } = Column.fromArray([foreground, background]);
  return Table.fromColumns([
    [
      'Value',
      pairColumn(Column.fromArray([foreground], type), Column.fromArray([background], type)),
    ],
  ]);
}

/** Sample values shaped like a metric over time. */
export function sparklineValues(n: number, base: number, amplitude: number, phase = 0): number[] {
  return Array.from(
    { length: n },
    (_, i) => base + Math.sin(i / 5 + phase) * amplitude + Math.random() * amplitude * 0.3,
  );
}

/** An `x`/`y` sparkline table whose `y` is a pair, so the stat draws it twice. */
export function pairedSparkline(n: number, base: number, amplitude: number): Table {
  return Table.fromColumns([
    ['x', Column.fromArray(Array.from({ length: n }, (_, i) => i))],
    [
      'y',
      pairColumn(
        Column.fromArray(sparklineValues(n, base, amplitude)),
        Column.fromArray(sparklineValues(n, base * 0.85, amplitude, 1.5)),
      ),
    ],
  ]);
}
