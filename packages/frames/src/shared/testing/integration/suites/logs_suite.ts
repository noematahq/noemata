import { describe, expect, it } from 'vitest';
import type { Table } from '@noemata/table/table.ts';
import { CANONICAL_DATASET } from '../fixtures/datasets.ts';
import { singleTableFrame } from '../fixtures/frames.ts';
import { probe, readProbeValue } from '../../../runner/probe_block.ts';
import { countByLogSeverity } from '../helpers/reference.ts';
import { withFrame } from '../helpers/scenario.ts';
import { tableToRows, type TableToRowsOptions } from '../helpers/serialize_table.ts';
import type { GetSuiteContext } from '../suite_context.ts';

const CANONICAL_LOGS = CANONICAL_DATASET.logs ?? [];

/**
 * Logs signal: the canonical dataset's `otel_logs` records, queried through the
 * engine over a logs-timestamped view.
 */
export function runLogsSuite(get: GetSuiteContext): void {
  async function logsQuery(
    buildSql: (logs: string) => string,
    rowOptions?: TableToRowsOptions,
  ): Promise<Record<string, unknown>[]> {
    let rows: Record<string, unknown>[] = [];
    await withFrame(
      get,
      (data) => singleTableFrame(data.tableName('logs'), 'Timestamp'),
      async ({ harness, data }) => {
        await data.ingest(CANONICAL_DATASET);
        const snapshot = await harness.settle(
          probe({ '@expr/query': buildSql(data.tableName('logs')) }),
        );
        expect(harness.errors).toEqual([]);
        rows = tableToRows(readProbeValue<Table>(snapshot), rowOptions);
      },
    );
    return rows;
  }

  describe('logs', () => {
    it('counts all log records', async () => {
      const rows = await logsQuery((l) => `SELECT count(*) AS cnt FROM ${l}`, { columns: ['cnt'] });
      expect(rows).toEqual([{ cnt: CANONICAL_LOGS.length }]);
    });

    it('groups counts by severity', async () => {
      const { conventions } = get();
      const rows = await logsQuery(
        (l) =>
          `SELECT SeverityText, count(*) AS cnt FROM ${l} GROUP BY SeverityText ORDER BY SeverityText`,
        { columns: ['SeverityText', 'cnt'], sortBy: ['SeverityText'] },
      );
      expect(rows).toEqual(countByLogSeverity(CANONICAL_LOGS, conventions));
    });

    it('filters by severity', async () => {
      const { conventions } = get();
      const errorText = conventions.logSeverity('ERROR');
      const rows = await logsQuery(
        (l) => `SELECT count(*) AS cnt FROM ${l} WHERE SeverityText = '${errorText}'`,
        { columns: ['cnt'] },
      );
      const expected = CANONICAL_LOGS.filter((log) => log.severity === 'ERROR').length;
      expect(rows).toEqual([{ cnt: expected }]);
    });
  });
}
