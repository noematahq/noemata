import {
  columnFromArray,
  field,
  float64,
  int32,
  list,
  map,
  struct,
  tableFromArrays,
  tableFromColumns,
  Type,
  utf8,
} from '@uwdata/flechette';
import type { Column as ArrowColumn } from '@uwdata/flechette';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { Table } from '@noemata/table/table.ts';
import { createTestClient, createTestConnection } from '../testing/test_client.ts';
import type { ClickHouseConnection } from './create_clickhouse_db_runtime.ts';
import type { ClickHouseClientLike } from './clickhouse_client_like.ts';
import type { ClickHouseRequest } from './clickhouse_request.ts';
import {
  dataTableToClickHouseExternal,
  type ClickHouseExternalTable,
} from './clickhouse_external_table.ts';

function uniqueSuffix() {
  return `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

/** A never-aborting signal — these tests don't exercise cancellation. */
const NEVER_ABORT = new AbortController().signal;

/**
 * Adapt the old `(query, tables, connection)` call shape to the request-based
 * `executeWithExternalTables`, threading a never-aborting signal. The module
 * is imported lazily, as the original per-test `await import` did.
 */
async function runExternal(
  query: string | { sql: string; parameters?: Record<string, unknown> },
  externalTables: ClickHouseExternalTable[],
  connection: ClickHouseConnection,
): Promise<Table> {
  const { executeWithExternalTables } = await import('./execute_with_external_tables.ts');
  const request: ClickHouseRequest =
    typeof query === 'string'
      ? { query, signal: NEVER_ABORT }
      : { query: query.sql, query_params: query.parameters, signal: NEVER_ABORT };
  return executeWithExternalTables(
    request,
    externalTables,
    connection,
    {
      text: typeof query === 'string' ? query : query.sql,
      executed: typeof query === 'string' ? query : query.sql,
    },
    { work: { kind: 'panel' } },
  );
}

/** Build a ClickHouseExternalTable from column arrays (Arrow IPC format). */
function extTable(
  name: string,
  columns: Record<string, unknown[] | Int32Array | Float32Array | Float64Array>,
): ClickHouseExternalTable {
  const arrow = tableFromArrays(columns);
  return dataTableToClickHouseExternal(name, Table.fromArrow(arrow));
}

/**
 * Build a ClickHouseExternalTable from explicitly typed Arrow columns —
 * the only way to get nested types, which `tableFromArrays` can't infer.
 */
function typedExtTable(
  name: string,
  columns: Record<string, ArrowColumn<unknown>>,
): ClickHouseExternalTable {
  return dataTableToClickHouseExternal(name, Table.fromArrow(tableFromColumns(columns)));
}

describe('external tables', () => {
  let client: ClickHouseClientLike;
  let connection: ClickHouseConnection;
  const tablesToCleanup: string[] = [];

  beforeAll(async () => {
    client = createTestClient();
    connection = createTestConnection();
  });

  afterEach(async () => {
    for (const table of tablesToCleanup) {
      await client.command({ query: `DROP TABLE IF EXISTS ${table}` });
    }
    tablesToCleanup.length = 0;
  });

  afterAll(async () => {
    await client.close();
  });

  async function createTable(name: string, schema: string): Promise<string> {
    const fullName = `${name}_${uniqueSuffix()}`;
    tablesToCleanup.push(fullName);
    await client.command({
      query: `CREATE TABLE ${fullName} (${schema}) ENGINE = MergeTree ORDER BY tuple()`,
    });
    return fullName;
  }

  async function insertRows(table: string, values: Record<string, unknown>[]): Promise<void> {
    await client.insert({ table, values, format: 'JSONEachRow' });
  }

  describe('cancellation', () => {
    it('honors an aborted signal instead of returning a result', async () => {
      const { executeWithExternalTables } = await import('./execute_with_external_tables.ts');
      const query = 'SELECT count() AS cnt FROM payments';
      const controller = new AbortController();
      controller.abort();

      // The signal reaches the executor, so the query must not resolve. Both
      // backends reject, with their own error type — the assertion is that
      // cancellation is honored at all, which it wasn't while the chDB path
      // dropped the request's signal on the floor.
      await expect(
        executeWithExternalTables(
          { query, signal: controller.signal },
          [extTable('payments', { id: Int32Array.from([1, 2, 3]) })],
          connection,
          { text: query, executed: query },
          { work: { kind: 'panel' } },
        ),
      ).rejects.toThrow();
    });
  });

  describe('basic queries', () => {
    it('aggregates over external table data', async () => {
      const table = await runExternal(
        'SELECT count() AS cnt, sum(amount) AS total FROM payments',
        [
          extTable('payments', {
            id: Int32Array.from([1, 2, 3]),
            amount: Float64Array.from([10.5, 20.25, 30.0]),
          }),
        ],
        connection,
      );

      const rows = [...table];
      expect(rows).toHaveLength(1);
      expect(Number(rows[0].cnt)).toBe(3);
      expect(Number(rows[0].total)).toBeCloseTo(60.75);
    });

    it('applies WHERE filter on external table columns', async () => {
      const table = await runExternal(
        'SELECT name FROM users WHERE id >= 2 ORDER BY id',
        [
          extTable('users', {
            id: Int32Array.from([1, 2, 3]),
            name: ['alice', 'bob', 'charlie'],
          }),
        ],
        connection,
      );

      const rows = [...table];
      expect(rows).toHaveLength(2);
      expect(rows.map((r) => r.name)).toEqual(['bob', 'charlie']);
    });

    it('supports GROUP BY and ORDER BY on external tables', async () => {
      const table = await runExternal(
        'SELECT department, count() AS cnt FROM employees GROUP BY department ORDER BY department',
        [
          extTable('employees', {
            id: Int32Array.from([1, 2, 3, 4, 5]),
            department: ['engineering', 'design', 'engineering', 'design', 'engineering'],
          }),
        ],
        connection,
      );

      const rows = [...table];
      expect(rows).toHaveLength(2);
      expect(rows[0].department).toBe('design');
      expect(Number(rows[0].cnt)).toBe(2);
      expect(rows[1].department).toBe('engineering');
      expect(Number(rows[1].cnt)).toBe(3);
    });

    it('handles a query that returns no rows from external table', async () => {
      const table = await runExternal(
        'SELECT count() AS cnt FROM ext_tbl WHERE 1 = 0',
        [
          extTable('ext_tbl', {
            id: Int32Array.from([1]),
          }),
        ],
        connection,
      );

      const rows = [...table];
      expect(rows).toHaveLength(1);
      expect(Number(rows[0].cnt)).toBe(0);
    });
  });

  describe('multiple external tables', () => {
    it('queries two external tables independently', async () => {
      const table = await runExternal(
        `SELECT
           (SELECT count() FROM users) AS user_count,
           (SELECT count() FROM orders) AS order_count`,
        [
          extTable('users', {
            id: Int32Array.from([1, 2]),
            name: ['alice', 'bob'],
          }),
          extTable('orders', {
            id: Int32Array.from([1, 2, 3]),
            user_id: Int32Array.from([1, 1, 2]),
            amount: Float64Array.from([100, 200, 150]),
          }),
        ],
        connection,
      );

      const rows = [...table];
      expect(rows).toHaveLength(1);
      expect(Number(rows[0].user_count)).toBe(2);
      expect(Number(rows[0].order_count)).toBe(3);
    });

    it('joins two external tables', async () => {
      const table = await runExternal(
        `SELECT u.name, sum(o.amount) AS total
         FROM orders AS o
         INNER JOIN users AS u ON o.user_id = u.id
         GROUP BY u.name
         ORDER BY u.name`,
        [
          extTable('users', {
            id: Int32Array.from([1, 2]),
            name: ['alice', 'bob'],
          }),
          extTable('orders', {
            id: Int32Array.from([1, 2, 3]),
            user_id: Int32Array.from([1, 1, 2]),
            amount: Float64Array.from([100, 200, 150]),
          }),
        ],
        connection,
      );

      const rows = [...table];
      expect(rows).toHaveLength(2);
      expect(rows[0].name).toBe('alice');
      expect(Number(rows[0].total)).toBeCloseTo(300);
      expect(rows[1].name).toBe('bob');
      expect(Number(rows[1].total)).toBeCloseTo(150);
    });

    it('handles three external tables with a multi-way join', async () => {
      const table = await runExternal(
        `SELECT
           u.name AS user_name,
           p.name AS product_name,
           o.quantity
         FROM orders AS o
         INNER JOIN users AS u ON o.user_id = u.id
         INNER JOIN products AS p ON o.product_id = p.id
         ORDER BY u.name, p.name`,
        [
          extTable('users', {
            id: Int32Array.from([1, 2]),
            name: ['alice', 'bob'],
          }),
          extTable('products', {
            id: Int32Array.from([10, 20]),
            name: ['widget', 'gadget'],
          }),
          extTable('orders', {
            user_id: Int32Array.from([1, 1, 2]),
            product_id: Int32Array.from([10, 20, 10]),
            quantity: Int32Array.from([5, 3, 7]),
          }),
        ],
        connection,
      );

      const rows = [...table];
      expect(rows).toHaveLength(3);
      expect(rows[0]).toMatchObject({ user_name: 'alice', product_name: 'gadget' });
      expect(Number(rows[0].quantity)).toBe(3);
      expect(rows[1]).toMatchObject({ user_name: 'alice', product_name: 'widget' });
      expect(Number(rows[1].quantity)).toBe(5);
      expect(rows[2]).toMatchObject({ user_name: 'bob', product_name: 'widget' });
      expect(Number(rows[2].quantity)).toBe(7);
    });
  });

  // ---------------------------------------------------------------------------
  // Joining with ClickHouse tables
  // ---------------------------------------------------------------------------

  describe('joining with ClickHouse tables', () => {
    it('joins external table with a ClickHouse table', async () => {
      const ordersTable = await createTable('orders', 'user_id Int32, amount UInt64');

      await insertRows(ordersTable, [
        { user_id: 1, amount: 100 },
        { user_id: 2, amount: 200 },
        { user_id: 3, amount: 300 },
        { user_id: 1, amount: 150 },
      ]);

      const table = await runExternal(
        `SELECT u.name, sum(o.amount) AS total
         FROM ${ordersTable} AS o
         INNER JOIN users AS u ON o.user_id = u.id
         GROUP BY u.name
         ORDER BY u.name`,
        [
          extTable('users', {
            id: Int32Array.from([1, 2]),
            name: ['alice', 'bob'],
          }),
        ],
        connection,
      );

      const rows = [...table];
      expect(rows).toHaveLength(2);
      expect(rows[0].name).toBe('alice');
      expect(Number(rows[0].total)).toBe(250);
      expect(rows[1].name).toBe('bob');
      expect(Number(rows[1].total)).toBe(200);
    });

    it('uses external table in a subquery with a ClickHouse table', async () => {
      const eventsTable = await createTable('events', 'user_id Int32, event String');

      await insertRows(eventsTable, [
        { user_id: 1, event: 'click' },
        { user_id: 2, event: 'view' },
        { user_id: 3, event: 'click' },
        { user_id: 1, event: 'purchase' },
      ]);

      const table = await runExternal(
        `SELECT event, count() AS cnt
         FROM ${eventsTable}
         WHERE user_id IN (SELECT id FROM vip_users)
         GROUP BY event
         ORDER BY event`,
        [extTable('vip_users', { id: Int32Array.from([1, 3]) })],
        connection,
      );

      const rows = [...table];
      expect(rows).toHaveLength(2);
      expect(rows[0].event).toBe('click');
      expect(Number(rows[0].cnt)).toBe(2);
      expect(rows[1].event).toBe('purchase');
      expect(Number(rows[1].cnt)).toBe(1);
    });
  });

  describe('query parameters', () => {
    it('combines query parameters with external table data', async () => {
      const table = await runExternal(
        {
          sql: 'SELECT name FROM users WHERE id > {min_id:Int32} ORDER BY id',
          parameters: { min_id: 1 },
        },
        [
          extTable('users', {
            id: Int32Array.from([1, 2, 3]),
            name: ['alice', 'bob', 'charlie'],
          }),
        ],
        connection,
      );

      const rows = [...table];
      expect(rows).toHaveLength(2);
      expect(rows.map((r) => r.name)).toEqual(['bob', 'charlie']);
    });

    it('uses multiple parameters with external tables', async () => {
      const table = await runExternal(
        {
          sql: `SELECT name FROM users
                WHERE id BETWEEN {lo:Int32} AND {hi:Int32}
                ORDER BY id`,
          parameters: { lo: 2, hi: 4 },
        },
        [
          extTable('users', {
            id: Int32Array.from([1, 2, 3, 4, 5]),
            name: ['alice', 'bob', 'charlie', 'diana', 'eve'],
          }),
        ],
        connection,
      );

      const rows = [...table];
      expect(rows).toHaveLength(3);
      expect(rows.map((r) => r.name)).toEqual(['bob', 'charlie', 'diana']);
    });
  });

  // ---------------------------------------------------------------------------
  // Data types
  // ---------------------------------------------------------------------------

  describe('data types', () => {
    it('handles integer types (Int32, UInt64)', async () => {
      const table = await runExternal(
        'SELECT id, big_num FROM nums ORDER BY id',
        [
          extTable('nums', {
            id: Int32Array.from([1, 2]),
            big_num: [1000000000000, 9999999999999],
          }),
        ],
        connection,
      );

      const rows = [...table];
      expect(rows).toHaveLength(2);
      expect(Number(rows[0].big_num)).toBe(1000000000000);
      expect(Number(rows[1].big_num)).toBe(9999999999999);
    });

    it('handles Float64 with precision', async () => {
      const table = await runExternal(
        'SELECT sum(val) AS total FROM measurements',
        [extTable('measurements', { val: Float64Array.from([0.1, 0.2, 0.3]) })],
        connection,
      );

      const rows = [...table];
      expect(Number(rows[0].total)).toBeCloseTo(0.6, 10);
    });

    it('handles String columns with special characters', async () => {
      const table = await runExternal(
        'SELECT msg FROM messages ORDER BY msg',
        [extTable('messages', { msg: ['hello world', 'foo bar baz', 'üñîcödé'] })],
        connection,
      );

      const rows = [...table];
      expect(rows).toHaveLength(3);
      expect(rows.map((r) => r.msg).sort()).toEqual(['foo bar baz', 'hello world', 'üñîcödé']);
    });
  });

  // ---------------------------------------------------------------------------
  // Nested types
  // ---------------------------------------------------------------------------

  describe('nested types', () => {
    it('sends a struct column as a named Tuple', async () => {
      const table = await runExternal(
        `SELECT id, pair.fg AS fg, pair.bg AS bg FROM metrics ORDER BY id`,
        [
          typedExtTable('metrics', {
            id: columnFromArray([1, 2, 3], int32()),
            pair: columnFromArray(
              [{ fg: 1.5, bg: 'a' }, { fg: 2.5, bg: 'b' }, null],
              struct([field('fg', float64()), field('bg', utf8())]),
            ),
          }),
        ],
        connection,
      );

      const rows = [...table];
      expect(rows.map((r) => [r.fg, r.bg])).toEqual([
        [1.5, 'a'],
        [2.5, 'b'],
        // ClickHouse can't express `Nullable(Tuple(…))`, so a null struct
        // row arrives as a tuple of null elements.
        [null, null],
      ]);
    });

    it('sends a list column as an Array', async () => {
      const table = await runExternal(
        // Elements are `Nullable`, since that is where a nested column's
        // nullability has to live — hence `arraySum`'s lambda form, as bare
        // `arraySum` refuses `Array(Nullable(Float64))`.
        `SELECT id, vals, arraySum(x -> assumeNotNull(x), vals) AS total
         FROM samples ORDER BY id`,
        [
          typedExtTable('samples', {
            id: columnFromArray([1, 2, 3, 4], int32()),
            // Row 3 carries a NULL *element*, the only case where
            // `Array(Nullable(T))` — the shape this mapping always emits —
            // differs observably from `Array(T)`. Row 4 is a null row,
            // which ClickHouse cannot distinguish from an empty one.
            vals: columnFromArray([[1.5, 2.5], [], [1.5, null], null], list(float64())),
          }),
        ],
        connection,
      );

      const rows = [...table];
      expect(rows.map((r) => [...(r.vals as (number | null)[])])).toEqual([
        [1.5, 2.5],
        [],
        [1.5, null],
        [],
      ]);
      expect(Number(rows[0].total)).toBeCloseTo(4);
    });

    it('sends a map column as a Map', async () => {
      const table = await runExternal(
        `SELECT attrs['cpu'] AS cpu, mapKeys(attrs) AS keys FROM tagged`,
        [
          typedExtTable('tagged', {
            attrs: columnFromArray(
              [
                [
                  ['cpu', 0.5],
                  ['mem', 0.25],
                ],
              ],
              map(utf8(), float64()),
            ),
          }),
        ],
        connection,
      );

      const rows = [...table];
      expect(Number(rows[0].cpu)).toBeCloseTo(0.5);
      expect([...(rows[0].keys as string[])]).toEqual(['cpu', 'mem']);
    });

    it('sends an array of structs', async () => {
      const table = await runExternal(
        `SELECT arrayJoin(items).sku AS sku FROM orders ORDER BY sku`,
        [
          typedExtTable('orders', {
            items: columnFromArray(
              [[{ sku: 'a' }, { sku: 'b' }]],
              list(struct([field('sku', utf8())])),
            ),
          }),
        ],
        connection,
      );

      expect([...table].map((r) => r.sku)).toEqual(['a', 'b']);
    });

    it('preserves struct field names that need back-quoting', async () => {
      // ClickHouse matches Arrow struct children to tuple elements by name
      // and silently nulls a mismatch, so every name must survive quoting
      // *and* whatever escaping the transport applies on top of it. The
      // backslash cases are the ones that regress silently: ClickHouse
      // un-escapes C-style sequences inside a quoted identifier, so a name
      // like `re\bad` reads back as all-nulls if either layer under-escapes.
      const names = ['service.name', 'has space', '1st', 'has`tick', 're\\bad', 'trailing\\'];
      const table = await runExternal(
        `SELECT ${names.map((_, i) => `res.${i + 1} AS f${i}`).join(', ')} FROM spans`,
        [
          typedExtTable('spans', {
            res: columnFromArray(
              [Object.fromEntries(names.map((n, i) => [n, `v${i}`]))],
              struct(names.map((n) => field(n, utf8()))),
            ),
          }),
        ],
        connection,
      );

      const [row] = [...table];
      expect(names.map((_, i) => row[`f${i}`])).toEqual(names.map((_, i) => `v${i}`));
    });

    it('feeds a ClickHouse result holding nested columns back in as an external table', async () => {
      // The `@expr/paired_query` shape: a query emits a struct per metric,
      // and that result becomes the `from:` of the next query.
      const paired = await runExternal(
        `SELECT
           name,
           (sum(value), count()) :: Tuple(total Float64, samples UInt64) AS agg,
           groupArray(value) AS series,
           map('unit', 's') AS labels
         FROM readings
         GROUP BY name
         ORDER BY name`,
        [
          extTable('readings', {
            name: ['cpu', 'cpu', 'mem'],
            value: Float64Array.from([1, 2, 4]),
          }),
        ],
        connection,
      );

      const table = await runExternal(
        `SELECT name, agg.total AS total, agg.samples AS samples,
                length(series) AS points, labels['unit'] AS unit
         FROM prior ORDER BY name`,
        [dataTableToClickHouseExternal('prior', paired)],
        connection,
      );

      const rows = [...table];
      expect(rows.map((r) => r.name)).toEqual(['cpu', 'mem']);
      expect(rows.map((r) => Number(r.total))).toEqual([3, 4]);
      expect(rows.map((r) => Number(r.samples))).toEqual([2, 1]);
      expect(rows.map((r) => Number(r.points))).toEqual([2, 1]);
      expect(rows.map((r) => r.unit)).toEqual(['s', 's']);
    });
  });

  describe('record batches', () => {
    it('feeds back a multi-batch result whose blocks send different dictionaries', async () => {
      const prior = await runExternal(
        `SELECT toLowCardinality(concat('s-', toString(number))) AS service, number AS n
         FROM numbers(10)
         SETTINGS max_block_size = 4`,
        [],
        connection,
      );
      const service = prior.getChild('service').toArrow();
      expect(service.data.length).toBeGreaterThan(1);

      const table = await runExternal(
        'SELECT arraySort(groupArray(service)) AS services FROM prior',
        [dataTableToClickHouseExternal('prior', prior)],
        connection,
      );

      expect([...table][0]?.services).toEqual(
        Array.from({ length: 10 }, (_, index) => `s-${index}`),
      );
    });

    it('feeds back a multi-batch result whose blocks share one dictionary', async () => {
      const prior = await runExternal(
        `SELECT toLowCardinality(concat('service-', toString(number % 3))) AS service, number AS n
         FROM numbers(10)
         SETTINGS max_block_size = 4`,
        [],
        connection,
      );
      const service = prior.getChild('service').toArrow();
      expect({ type: service.type.typeId, multiBatch: service.data.length > 1 }).toEqual({
        type: Type.Dictionary,
        multiBatch: true,
      });

      const table = await runExternal(
        'SELECT service, sum(n) AS total FROM prior GROUP BY service ORDER BY service',
        [dataTableToClickHouseExternal('prior', prior)],
        connection,
      );

      expect([...table].map((row) => [row.service, Number(row.total)])).toEqual([
        ['service-0', 18],
        ['service-1', 12],
        ['service-2', 15],
      ]);
    });
  });

  describe('complex queries', () => {
    it('uses external table as CTE source', async () => {
      const table = await runExternal(
        `WITH ranked AS (
           SELECT name, score, row_number() OVER (ORDER BY score DESC) AS rank
           FROM contestants
         )
         SELECT name, score FROM ranked WHERE rank <= 2`,
        [
          extTable('contestants', {
            name: ['alice', 'bob', 'charlie', 'diana'],
            score: Int32Array.from([90, 85, 95, 80]),
          }),
        ],
        connection,
      );

      const rows = [...table];
      expect(rows).toHaveLength(2);
      const names = rows.map((r) => r.name).sort();
      expect(names).toEqual(['alice', 'charlie']);
    });

    it('uses UNION ALL across external tables', async () => {
      const table = await runExternal(
        `SELECT * FROM (
           SELECT name, 'employee' AS source FROM employees
           UNION ALL
           SELECT name, 'contractor' AS source FROM contractors
         ) ORDER BY name`,
        [
          extTable('employees', { name: ['alice', 'bob'] }),
          extTable('contractors', { name: ['charlie', 'diana'] }),
        ],
        connection,
      );

      const rows = [...table];
      expect(rows).toHaveLength(4);
      expect(rows[0]).toMatchObject({ name: 'alice', source: 'employee' });
      expect(rows[2]).toMatchObject({ name: 'charlie', source: 'contractor' });
    });

    it('filters with IN subquery using external table', async () => {
      const logsTable = await createTable('logs', 'user_id Int32, message String');

      await insertRows(logsTable, [
        { user_id: 1, message: 'login' },
        { user_id: 2, message: 'action' },
        { user_id: 3, message: 'login' },
        { user_id: 4, message: 'action' },
      ]);

      const table = await runExternal(
        `SELECT DISTINCT user_id
         FROM ${logsTable}
         WHERE user_id IN (SELECT id FROM active_users)
         ORDER BY user_id`,
        [extTable('active_users', { id: Int32Array.from([1, 3]) })],
        connection,
      );

      const rows = [...table];
      expect(rows).toHaveLength(2);
      expect(Number(rows[0].user_id)).toBe(1);
      expect(Number(rows[1].user_id)).toBe(3);
    });

    it('uses arrayJoin on computed array from external data', async () => {
      const table = await runExternal(
        `SELECT tag, count() AS cnt
         FROM (
            SELECT arrayJoin(splitByChar(',', assumeNotNull(tags))) AS tag
            FROM items
         )
         GROUP BY tag
         ORDER BY tag`,
        [
          extTable('items', {
            id: Int32Array.from([1, 2, 3]),
            tags: ['red,blue', 'blue,green', 'red'],
          }),
        ],
        connection,
      );

      const rows = [...table];
      expect(rows).toHaveLength(3);
      expect(rows[0]).toMatchObject({ tag: 'blue' });
      expect(Number(rows[0].cnt)).toBe(2);
      expect(rows[1]).toMatchObject({ tag: 'green' });
      expect(Number(rows[1].cnt)).toBe(1);
      expect(rows[2]).toMatchObject({ tag: 'red' });
      expect(Number(rows[2].cnt)).toBe(2);
    });
  });

  describe('error handling', () => {
    it('reports ClickHouse errors for invalid SQL', async () => {
      await expect(
        runExternal(
          'SELECT nonexistent_column FROM ext_table',
          [extTable('ext_table', { id: Int32Array.from([1]) })],
          connection,
        ),
      ).rejects.toThrow();
    });
  });
});
