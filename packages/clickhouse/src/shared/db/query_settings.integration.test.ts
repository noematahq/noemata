import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { lastValueFrom } from 'rxjs';
import { int32, Table as ArrowTable } from '@uwdata/flechette';
import { lowerAuthoredExpression } from '@noemata/frames/shared/testing/lower_authored_expression.ts';
import { q } from '@noemata/sql/query_node.ts';
import { Table } from '@noemata/table/table.ts';
import { ServerLoggerProvider } from '@noemata/telemetry/server';
import { emptyViewInstance } from '@noemata/frames/shared/view/model/view_instance_node.ts';
import { TEST_NODE_HOST } from '@noemata/frames/shared/testing/test_node_host.ts';
import {
  createTestClient,
  createTestConnection,
  createTestDispatch,
} from '../testing/test_client.ts';
import { createClickHouseDBEngine } from './create_clickhouse_db_runtime.ts';
import { NO_RESOURCE_LEDGER } from './resources/resource_ledger_store.ts';

const EMPTY_VIEW = emptyViewInstance(TEST_NODE_HOST);

function input(k: number) {
  const arrow = Table.fromArrays(
    { k: [k], v: [7] },
    { types: { k: int32(), v: int32() } },
  ).toArrow();
  return Table.fromArrow(
    new ArrowTable(
      {
        ...arrow.schema,
        fields: arrow.schema.fields.map((field) => ({ ...field, nullable: false })),
      },
      arrow.children,
    ),
  );
}
const tables = new Map([
  ['l', input(1)],
  ['r', input(2)],
]);
const sql = 'SELECT l.k AS k, r.v AS v FROM l LEFT JOIN r ON l.k = r.k';
const logger = new ServerLoggerProvider().get();

describe('statement settings', () => {
  let client: ReturnType<typeof createTestClient>;
  const controller = new AbortController();
  beforeAll(() => {
    client = createTestClient();
  });
  afterAll(async () => {
    controller.abort();
    await client.close();
  });

  it.each([{ timeout: { ms: 10_000, onTimeout: 'partial' as const } }, { allColumns: true }])(
    'forwards typed options when local execution cannot honor them: %j',
    async (options) => {
      const engine = createClickHouseDBEngine({
        inMemory: null,
        cache: null,
        querySettings: null,
        requestTimeoutSeconds: null,
        readOnlyLevel: 1,
        clusterName: 'default',
        dispatch: createTestDispatch(client),
        connection: createTestConnection(),
        logger,
        deployment: 'noemata',
        ledger: NO_RESOURCE_LEDGER,
      });
      const send = vi.spyOn(engine, 'query');
      try {
        const plan = engine.plan(
          engine.compileStatement(
            await engine.discover(EMPTY_VIEW),
            q.uncached.syntax.statement('SELECT v FROM l'),
          ),
          { closed: true },
        );
        const local = await lastValueFrom(engine.execute(plan, { tables }));
        expect(send).not.toHaveBeenCalled();
        const remote = await lastValueFrom(engine.execute(plan, { tables, ...options }));
        expect(send).toHaveBeenCalledExactlyOnceWith(
          expect.anything(),
          expect.objectContaining(options),
        );
        expect(remote.toRecords()).toEqual(local.toRecords());
        const localAgain = await lastValueFrom(
          engine.execute(plan, {
            tables,
            allColumns: false,
            settings: { duckdb: { arbitrary: 1 } },
          }),
        );
        expect(send).toHaveBeenCalledTimes(1);
        expect(localAgain.toRecords()).toEqual(local.toRecords());
      } finally {
        send.mockRestore();
      }
    },
  );

  it.each([0, 1])(
    'overrides connection join_use_nulls=%s without changing other statements',
    async (base) => {
      const engine = createClickHouseDBEngine({
        inMemory: null,
        cache: null,
        requestTimeoutSeconds: null,
        readOnlyLevel: 1,
        clusterName: 'default',
        dispatch: createTestDispatch(client),
        connection: createTestConnection(),
        logger,
        deployment: 'noemata',
        ledger: NO_RESOURCE_LEDGER,
        querySettings: { join_use_nulls: base, join_default_strictness: 'ALL' },
      });
      const send = vi.spyOn(engine, 'query');
      const plan = engine.plan(
        engine.compileStatement(
          await engine.discover(EMPTY_VIEW),
          q.uncached.syntax.statement(sql),
        ),
        { closed: true },
      );
      for (const override of [1 - base, base, 1 - base]) {
        const settings = { clickhouse: { join_use_nulls: override } };
        const local = await lastValueFrom(engine.execute(plan, { tables, settings }));
        expect(send).not.toHaveBeenCalled();
        const remote = await engine.query(sql, {
          kind: 'panel',
          format: 'arrow',
          data: tables,
          signal: controller.signal,
          settings,
        });
        expect({ rows: local.toRecords(), fields: local.toArrow().schema.fields }).toEqual({
          rows: remote.toRecords(),
          fields: remote.toArrow().schema.fields,
        });
        expect(local.toRecords()).toEqual([{ k: 1, v: override === 1 ? null : 0 }]);
        send.mockClear();
      }
      const defaultResult = await lastValueFrom(engine.execute(plan, { tables }));
      expect(send).not.toHaveBeenCalled();
      expect(defaultResult.toRecords()).toEqual([{ k: 1, v: base === 1 ? null : 0 }]);
      send.mockRestore();
    },
  );

  it.each([0, 1])('applies aggregate and IN overrides locally: %s', async (value) => {
    const engine = createClickHouseDBEngine({
      inMemory: null,
      cache: null,
      requestTimeoutSeconds: null,
      readOnlyLevel: 1,
      clusterName: 'default',
      dispatch: createTestDispatch(client),
      connection: createTestConnection(),
      logger,
      deployment: 'noemata',
      ledger: NO_RESOURCE_LEDGER,
      querySettings: {
        aggregate_functions_null_for_empty: 1 - value,
        transform_null_in: 1 - value,
      },
    });
    const send = vi.spyOn(engine, 'query');
    const cases = [
      {
        sql: 'SELECT max(v) AS result FROM src',
        table: input(1).take([]),
        setting: 'aggregate_functions_null_for_empty',
        expected: value === 1 ? null : 0,
      },
      {
        sql: 'SELECT k IN (NULL, 1) AS result FROM src',
        table: Table.fromArrays({ k: [null] }, { types: { k: int32() } }),
        setting: 'transform_null_in',
        expected: value === 1 ? 1 : null,
      },
    ];
    for (const entry of cases) {
      const data = new Map([['src', entry.table]]);
      const settings = { clickhouse: { [entry.setting]: value } };
      const local = await lastValueFrom(
        engine.execute(
          engine.plan(
            engine.compileStatement(
              await engine.discover(EMPTY_VIEW),
              q.uncached.syntax.statement(entry.sql),
            ),
            { closed: true },
          ),
          {
            tables: data,
            settings,
          },
        ),
      );
      expect(send).not.toHaveBeenCalled();
      const remote = await engine.query(entry.sql, {
        kind: 'panel',
        format: 'arrow',
        data,
        signal: controller.signal,
        settings,
      });
      expect({ rows: local.toRecords(), fields: local.toArrow().schema.fields }).toEqual({
        rows: remote.toRecords(),
        fields: remote.toArrow().schema.fields,
      });
      expect(local.toRecords()).toEqual([{ result: entry.expected }]);
      send.mockClear();
    }
    send.mockRestore();
  });

  it.each([1, true, '1'])('normalizes equivalent root settings: %j', async (value) => {
    const engine = createClickHouseDBEngine({
      inMemory: null,
      cache: null,
      querySettings: null,
      requestTimeoutSeconds: null,
      readOnlyLevel: 1,
      clusterName: 'default',
      dispatch: createTestDispatch(client),
      connection: createTestConnection(),
      logger,
      deployment: 'noemata',
      ledger: NO_RESOURCE_LEDGER,
    });
    const lowered = lowerAuthoredExpression(
      {
        '@expr/query': {
          from: { query: sql },
          settings: { clickhouse: { join_use_nulls: value } },
        },
      },
      { timezone: 'UTC', roundTimerange: false },
      engine.queryDialect,
    );
    expect(lowered.settings).toEqual({ clickhouse: { join_use_nulls: 1 } });
    const result = await lastValueFrom(
      engine.execute(
        engine.plan(engine.compileStatement(await engine.discover(EMPTY_VIEW), lowered.node), {
          closed: true,
        }),
        {
          tables,
          settings: lowered.settings,
        },
      ),
    );
    expect(result.toRecords()).toEqual([{ k: 1, v: null }]);
  });

  it('defers invalid ASOF default strictness to the database error even without a join', async () => {
    const engine = createClickHouseDBEngine({
      inMemory: null,
      cache: null,
      querySettings: null,
      requestTimeoutSeconds: null,
      readOnlyLevel: 1,
      clusterName: 'default',
      dispatch: createTestDispatch(client),
      connection: createTestConnection(),
      logger,
      deployment: 'noemata',
      ledger: NO_RESOURCE_LEDGER,
    });
    const send = vi.spyOn(engine, 'query');
    try {
      await expect(
        lastValueFrom(
          engine.execute(
            engine.plan(
              engine.compileStatement(
                await engine.discover(EMPTY_VIEW),
                q.uncached.syntax.statement('SELECT k FROM l'),
              ),
              { closed: true },
            ),
            {
              tables,
              settings: { clickhouse: { join_default_strictness: 'ASOF' } },
            },
          ),
        ),
      ).rejects.toThrow(/Unexpected value of JoinStrictness/);
      expect(send).toHaveBeenCalledOnce();
    } finally {
      send.mockRestore();
    }
  });

  it('passes unmodeled settings to remote execution and keeps cache entries distinct', async () => {
    const engine = createClickHouseDBEngine({
      inMemory: null,
      cache: null,
      querySettings: null,
      requestTimeoutSeconds: null,
      readOnlyLevel: 1,
      clusterName: 'default',
      dispatch: createTestDispatch(client),
      connection: createTestConnection(),
      logger,
      deployment: 'noemata',
      ledger: NO_RESOURCE_LEDGER,
    });
    const plan = engine.plan(
      engine.compileStatement(await engine.discover(EMPTY_VIEW), q.uncached.syntax.statement(sql)),
      { closed: true },
    );
    const send = vi.spyOn(engine, 'query');
    for (const joinUseNulls of [0, 1, 0]) {
      const settings = { clickhouse: { max_threads: 1, join_use_nulls: joinUseNulls } };
      const result = await lastValueFrom(engine.execute(plan, { tables, settings }));
      expect(result.toRecords()).toEqual([{ k: 1, v: joinUseNulls === 1 ? null : 0 }]);
      expect(send.mock.lastCall?.[1]).toMatchObject({ settings });
    }
    send.mockRestore();
  });
});
