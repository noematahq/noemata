import { Column as ArrowColumn, tableFromColumns } from '@uwdata/flechette';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Table } from '@noemata/table/table.ts';
import { deriveTable } from '@noemata/table/ops/derive.ts';
import type { FramesIntegrationContext } from '@noemata/frames/shared/testing/integration/frames_integration_context.ts';
import { createClickHouseFramesDB } from './clickhouse_frames_db.ts';

/**
 * Regression coverage for the intermittent `@block/table` crash
 * (`Cannot read properties of undefined (reading 'at')`): when a query
 * result arrives as several Arrow record batches and an in-memory column
 * is combined on top (a derived/templated column, a join, the date
 * normalizer), the columns end up on mismatched batch boundaries and
 * Flechette's row factory reads `.at` off an absent batch in
 * `toRecords()`.
 *
 * ClickHouse over HTTP streams a multi-batch `ArrowStream` for any
 * multi-block result, but the in-process chDB engine used here coalesces
 * its Arrow output into a single record batch, so it can't emit the
 * failing shape directly. We reconstruct it faithfully from *real* engine
 * output: two queries each yield a single-batch Table, and we concatenate
 * their batches into the multi-batch layout HTTP transport would have
 * produced. Combining a fresh column over that (here via `derive`) is
 * what tripped the crash; the assertion is that the real
 * `fromArrow`/alignment pipeline now reads it back row-wise.
 */
describe('Frames integration (chDB): multi-batch result combined with an in-memory column', () => {
  let ctx: FramesIntegrationContext;

  beforeAll(async () => {
    ctx = await createClickHouseFramesDB({ engine: 'Memory' });
  });

  afterAll(async () => {
    await ctx?.dispose();
  });

  /** A SELECT slice returning a string `Service` and an integer `Count`. */
  async function slice(offset: number, count: number): Promise<Table> {
    return ctx.engine.query(
      {
        sql:
          `SELECT concat('svc-', toString(number + ${offset})) AS Service, ` +
          `toInt64(number + ${offset}) AS Count ` +
          `FROM numbers(${count})`,
      },
      { kind: 'panel', format: 'arrow', signal: AbortSignal.timeout(30_000) },
    );
  }

  it('reads back rows instead of crashing in toRecords()', async () => {
    const [first, second] = await Promise.all([slice(0, 3), slice(3, 3)]);

    // Real chDB output: each slice is a single record batch.
    expect(first.getChild('Count').toArrow().data.length).toBe(1);

    // Stitch the two slices into the multi-batch layout HTTP transport
    // would have delivered for one multi-block result.
    const multiBatch = Table.fromArrow(
      tableFromColumns(
        first.fields().map((field): [string, ArrowColumn<unknown>] => {
          const a = first.getChild(field.name).toArrow();
          const b = second.getChild(field.name).toArrow();
          return [field.name, new ArrowColumn([...a.data, ...b.data], a.type)];
        }),
      ),
    );
    // A uniform multi-batch result is preserved as-is (batches kept).
    expect(multiBatch.getChild('Count').toArrow().data.length).toBe(2);

    // Combining a single-batch column over the multi-batch result is the
    // crash path — alignment must reconcile the layouts before toRecords.
    const derived = deriveTable(multiBatch, {
      Label: { fn: (row) => `${row.Service as string}=${row.Count as bigint}` },
    });

    expect(derived.toRecords()).toEqual([
      { Service: 'svc-0', Count: 0n, Label: 'svc-0=0' },
      { Service: 'svc-1', Count: 1n, Label: 'svc-1=1' },
      { Service: 'svc-2', Count: 2n, Label: 'svc-2=2' },
      { Service: 'svc-3', Count: 3n, Label: 'svc-3=3' },
      { Service: 'svc-4', Count: 4n, Label: 'svc-4=4' },
      { Service: 'svc-5', Count: 5n, Label: 'svc-5=5' },
    ]);
  });
});
