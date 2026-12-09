import { describe, expect, it } from 'vitest';
import type { Table } from '@noemata/table/table.ts';
import { CANONICAL_DATASET } from '../fixtures/datasets.ts';
import { tracesViewFrame } from '../fixtures/frames.ts';
import { probe, readProbeValue } from '../../../runner/probe_block.ts';
import { countByService } from '../helpers/reference.ts';
import { withFrame } from '../helpers/scenario.ts';
import { tableToRows } from '../helpers/serialize_table.ts';
import type { GetSuiteContext } from '../suite_context.ts';

/**
 * Query-backed expression composition. Pure expression algebra (literal,
 * template, get_context, object, switch, concat, combine_latest) is covered by
 * the per-expression `*_compiler.test.ts` unit tests; this exercises the one
 * path that depends on the DB — `@expr/pipeline` shaping a real query result
 * through `@expr/derive` + `@expr/filter`.
 */
export function runExpressionsSuite(get: GetSuiteContext): void {
  describe('expressions', () => {
    it('resolves expression-valued select and group_by against a real query', async () => {
      // The whole value-position wiring end to end: the walk lifts the `@expr/*`
      // values out of `select` (including an expression as an alias-map *value* —
      // the named-column-from-state pattern a `@block/case` collapses to) and
      // `group_by`, resolves them to literals, and the reconstructed query
      // compiles and runs.
      await withFrame(
        get,
        (data) => tracesViewFrame(data.tableName('traces')),
        async ({ harness, data }) => {
          await data.ingest(CANONICAL_DATASET);
          const traces = data.tableName('traces');
          const snapshot = await harness.settle(
            probe({
              '@expr/query': {
                from: traces,
                select: [
                  { as: { metric: { '@expr/literal': 'ServiceName' } } },
                  { as: { cnt: 'count(*)' } },
                ],
                group_by: { '@expr/literal': 'ServiceName' },
                order_by: { by: { metric: 'ASC' } },
              },
            }),
          );
          expect(harness.errors).toEqual([]);

          const rows = tableToRows(readProbeValue<Table>(snapshot), {
            columns: ['metric', 'cnt'],
            sortBy: ['metric'],
          });
          const expected = countByService(CANONICAL_DATASET.spans).map((group) => ({
            metric: group.ServiceName,
            cnt: group.count,
          }));
          expect(rows).toEqual(expected);
        },
      );
    });

    it('shapes a query result with @expr/pipeline (derive + filter)', async () => {
      await withFrame(
        get,
        (data) => tracesViewFrame(data.tableName('traces')),
        async ({ harness, data }) => {
          await data.ingest(CANONICAL_DATASET);
          const traces = data.tableName('traces');
          const snapshot = await harness.settle(
            probe({
              '@expr/pipeline': [
                {
                  '@expr/query': `SELECT ServiceName, count(*) AS cnt FROM ${traces} GROUP BY ServiceName ORDER BY ServiceName`,
                },
                { '@expr/derive': { as: { doubled: 'cnt * 2' } } },
                { '@expr/filter': { where: 'cnt > 6' } },
              ],
            }),
          );
          expect(harness.errors).toEqual([]);

          const rows = tableToRows(readProbeValue<Table>(snapshot), {
            columns: ['ServiceName', 'cnt', 'doubled'],
            sortBy: ['ServiceName'],
          });
          // db (5) is filtered out by cnt > 6; doubled = cnt * 2.
          const expected = countByService(CANONICAL_DATASET.spans)
            .filter((group) => group.count > 6)
            .map((group) => ({
              ServiceName: group.ServiceName,
              cnt: group.count,
              doubled: group.count * 2,
            }));
          expect(rows).toEqual(expected);
        },
      );
    });
  });
}
