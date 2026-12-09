import { describe, expect, it } from 'vitest';
import type { Table } from '@noemata/table/table.ts';
import type { FrameRouteParams } from '../../../db/frame_route_params.ts';
import { CANONICAL_DATASET } from '../fixtures/datasets.ts';
import { fixtureOf, type FrameFixture } from '../fixtures/frames.ts';
import { createFrameHarness } from '../helpers/frame_harness.ts';
import { probe, readProbeValue } from '../../../runner/probe_block.ts';
import { filterByService } from '../helpers/reference.ts';
import { tableToRows } from '../helpers/serialize_table.ts';
import type { GetSuiteContext } from '../suite_context.ts';

/**
 * A frame declaring a `ServiceName` param. Its single view table is
 * auto-scoped by the param unless `disableAutoScope` opts the table out
 * (in which case the param reaches the page only via the seeded context).
 */
function serviceFrame(traces: string, disableAutoScope?: boolean): FrameFixture {
  return fixtureOf({
    scope: { params: ['ServiceName'] },
    view: {
      tables: {
        [traces]: {
          table: {
            timestamp: 'Timestamp',
            ...(disableAutoScope ? { disable_auto_scope: true } : {}),
          },
        },
      },
    },
  });
}

/** A frame whose view `where` references the param explicitly. */
function serviceFrameExplicitWhere(traces: string): FrameFixture {
  return fixtureOf({
    scope: { params: ['ServiceName'] },
    view: {
      tables: {
        [traces]: {
          table: {
            timestamp: 'Timestamp',
            where: 'ServiceName = {ServiceName:String}',
          },
        },
      },
    },
  });
}

/**
 * A `disable_auto_scope` frame whose view `where` references the param. The
 * auto-WHERE is suppressed, so the only thing that can bind the
 * `{ServiceName:String}` placeholder is the param's availability binding on
 * the view invocation — i.e. the param is *available* without being *applied*.
 */
function serviceFrameExplicitWhereNoScope(traces: string): FrameFixture {
  return fixtureOf({
    scope: { params: ['ServiceName'] },
    view: {
      tables: {
        [traces]: {
          table: {
            timestamp: 'Timestamp',
            disable_auto_scope: true,
            where: 'ServiceName = {ServiceName:String}',
          },
        },
      },
    },
  });
}

/**
 * Param resolution end-to-end: a resolved route param must reach both the
 * block/expression layer (seeded into context) and the view's WHERE
 * (auto-injected by the runtime), all the way into generated SQL. Database
 * contract — observed through queries executed in the engine.
 */
export function runParamResolutionSuite(get: GetSuiteContext): void {
  /** Run a `count(*)` query through a frame + params and return the count. */
  async function queryCount(
    definition: (traces: string) => FrameFixture,
    sql: (traces: string) => string,
    params?: FrameRouteParams,
  ): Promise<number> {
    const { engine, createDataset } = get();
    const data = await createDataset();
    try {
      await data.ingest(CANONICAL_DATASET);
      const traces = data.tableName('traces');
      const harness = await createFrameHarness(engine, definition(traces), { params });
      try {
        const snapshot = await harness.settle(probe({ '@expr/query': sql(traces) }));
        expect(harness.errors).toEqual([]);
        return tableToRows(readProbeValue<Table>(snapshot), { columns: ['cnt'] })[0].cnt as number;
      } finally {
        harness.dispose();
      }
    } finally {
      await data.dispose();
    }
  }

  const webCount = filterByService(CANONICAL_DATASET.spans, 'web').length;
  const totalCount = CANONICAL_DATASET.spans.length;

  describe('param resolution', () => {
    describe('in blocks and expressions', () => {
      it('reads a seeded param value via @expr/get', async () => {
        const { engine, createDataset } = get();
        const data = await createDataset();
        try {
          await data.ingest(CANONICAL_DATASET);
          const traces = data.tableName('traces');
          // The table opts out of auto-scoping, so the value reaches the
          // page only through the seeded block context.
          const harness = await createFrameHarness(engine, serviceFrame(traces, true), {
            params: { ServiceName: 'web' },
          });
          try {
            const snapshot = await harness.settle(probe({ '@expr/get': 'ServiceName' }));
            expect(harness.errors).toEqual([]);
            expect(readProbeValue<string>(snapshot)).toBe('web');
          } finally {
            harness.dispose();
          }
        } finally {
          await data.dispose();
        }
      });

      it('binds a seeded param to a {Name:Type} placeholder in a page query', async () => {
        // disable_auto_scope → no auto-WHERE, so the only path the value can
        // reach the query is the seeded block context.
        const cnt = await queryCount(
          (traces) => serviceFrame(traces, true),
          (traces) =>
            `SELECT count(*) AS cnt FROM ${traces} WHERE ServiceName = {ServiceName:String}`,
          { ServiceName: 'web' },
        );
        expect(cnt).toBe(webCount);
      });
    });

    describe('in the view WHERE', () => {
      it('auto-scopes the view to the param with no explicit WHERE', async () => {
        const cnt = await queryCount(
          serviceFrame,
          (traces) => `SELECT count(*) AS cnt FROM ${traces}`,
          { ServiceName: 'web' },
        );
        expect(cnt).toBe(webCount);
      });

      it('does not filter when the table opts out (disable_auto_scope)', async () => {
        const cnt = await queryCount(
          (traces) => serviceFrame(traces, true),
          (traces) => `SELECT count(*) AS cnt FROM ${traces}`,
          { ServiceName: 'web' },
        );
        expect(cnt).toBe(totalCount);
      });

      it('binds an explicit {Name:Type} placeholder written in a view WHERE', async () => {
        const cnt = await queryCount(
          serviceFrameExplicitWhere,
          (traces) => `SELECT count(*) AS cnt FROM ${traces}`,
          { ServiceName: 'web' },
        );
        expect(cnt).toBe(webCount);
      });

      it('binds a view-WHERE placeholder on a disable_auto_scope table (available, not auto-applied)', async () => {
        // The auto-WHERE is opted out, but the author's `{ServiceName:String}`
        // still binds via the param's availability binding — so the explicit
        // filter applies and the count is service-scoped, not the total.
        const cnt = await queryCount(
          serviceFrameExplicitWhereNoScope,
          (traces) => `SELECT count(*) AS cnt FROM ${traces}`,
          { ServiceName: 'web' },
        );
        expect(cnt).toBe(webCount);
      });

      it('binds a different param value independently', async () => {
        const cnt = await queryCount(
          serviceFrame,
          (traces) => `SELECT count(*) AS cnt FROM ${traces}`,
          { ServiceName: 'api' },
        );
        expect(cnt).toBe(filterByService(CANONICAL_DATASET.spans, 'api').length);
      });
    });
  });
}
