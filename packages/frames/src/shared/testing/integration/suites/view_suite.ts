import { describe, expect, it } from 'vitest';
import type { Table } from '@noemata/table/table.ts';
import { CANONICAL_DATASET } from '../fixtures/datasets.ts';
import { multiTableFrame } from '../fixtures/frames.ts';
import { createFrameHarness } from '../helpers/frame_harness.ts';
import { probe, readProbeValue } from '../../../runner/probe_block.ts';
import { tableToRows } from '../helpers/serialize_table.ts';
import type { GetSuiteContext } from '../suite_context.ts';

const CANONICAL_LOGS = CANONICAL_DATASET.logs ?? [];

/**
 * Multi-table views: a view declaring two tables (traces + logs, each with its
 * own timestamp) compiles both as CTEs, and a query may reference both.
 */
export function runViewSuite(get: GetSuiteContext): void {
  describe('multi-table views', () => {
    it('compiles a two-table view and queries both signals', async () => {
      const { engine, createDataset } = get();
      const data = await createDataset();
      try {
        await data.ingest(CANONICAL_DATASET);
        const traces = data.tableName('traces');
        const logs = data.tableName('logs');
        const frame = multiTableFrame([
          { table: traces, timestamp: 'Timestamp' },
          { table: logs, timestamp: 'Timestamp' },
        ]);
        const harness = await createFrameHarness(engine, frame);
        try {
          const snapshot = await harness.settle(
            probe({
              '@expr/query':
                `SELECT 'trace' AS kind, count(*) AS cnt FROM ${traces} ` +
                `UNION ALL SELECT 'log' AS kind, count(*) AS cnt FROM ${logs} ` +
                `ORDER BY kind`,
            }),
          );
          expect(harness.errors).toEqual([]);
          expect(
            tableToRows(readProbeValue<Table>(snapshot), {
              columns: ['kind', 'cnt'],
              sortBy: ['kind'],
            }),
          ).toEqual([
            { kind: 'log', cnt: CANONICAL_LOGS.length },
            { kind: 'trace', cnt: CANONICAL_DATASET.spans.length },
          ]);
        } finally {
          harness.dispose();
        }
      } finally {
        await data.dispose();
      }
    });
  });
}
