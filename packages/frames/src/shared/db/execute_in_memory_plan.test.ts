import {
  columnFromArray,
  decimal,
  type DataType,
  field,
  int32,
  int64,
  list,
  Table as ArrowTable,
  utf8,
} from '@uwdata/flechette';
import { describe, expect, it } from 'vitest';
import { testDialect } from '@noemata/test-dialect/dialect.ts';
import {
  planInMemory,
  planInMemoryQuery,
  type PlannedStatement,
} from '@noemata/sql/testing/plan_in_memory_query.ts';
import { isInMemoryPlan, type QueryPlan } from '@noemata/sql/plan/query_plan.ts';
import { Table } from '@noemata/table/table.ts';
import { q, type QueryNode } from '@noemata/sql/query_node.ts';
import { executeInMemoryPlan } from './execute_in_memory_plan.ts';
import { InMemoryPlanProgram } from './in_memory_plan_program.ts';
import { inMemorySchemas } from './in_memory_schema.ts';

/** Plan authored SQL over `data`, as the frames execute stage does from the compiled tree. */
function planSQL(sql: string, data: ReadonlyMap<string, Table>): PlannedStatement<QueryPlan> {
  return planInMemoryQuery(
    testDialect.parseOrThrow(q.uncached, sql),
    inMemorySchemas(data),
    {},
    testDialect,
  );
}

function planAndRun(sql: string, tables: Record<string, Table>): Record<string, unknown>[] {
  const data = new Map(Object.entries(tables));
  const { plan, parameters } = planSQL(sql, data);
  if (!isInMemoryPlan(plan)) {
    throw new Error(`plan went remote: ${plan.remote.reason}`);
  }
  return executeInMemoryPlan(plan.in_memory, data, { parameters, program: null }).toRecords();
}

const users = Table.fromArrays({
  id: [1, 2, 3, 4, 5],
  name: ['alice', 'bob', 'charlie', 'diana', 'eve'],
  age: [30, 25, 35, 28, null],
});

describe('executeInMemoryPlan', () => {
  describe('SELECT *', () => {
    it('returns every row of an external table', () => {
      const rows = planAndRun('SELECT * FROM users', { users });
      expect(rows).toHaveLength(5);
      expect(rows[0]).toMatchObject({ id: 1, name: 'alice', age: 30 });
    });

    it('passes through column meta untouched for a star projection', () => {
      // Smoke check that the executor doesn't re-wrap the source.
      const data = new Map([['users', users]]);
      const { plan, parameters } = planSQL('SELECT * FROM users', data);
      if (!isInMemoryPlan(plan)) throw new Error('expected in-memory');
      const result = executeInMemoryPlan(plan.in_memory, data, { parameters, program: null });
      expect(result.names).toEqual(['id', 'name', 'age']);
    });
  });

  describe('column projection', () => {
    it('picks a single column', () => {
      const rows = planAndRun('SELECT name FROM users', { users });
      expect(rows.map((r) => r.name)).toEqual(['alice', 'bob', 'charlie', 'diana', 'eve']);
      expect(Object.keys(rows[0]!)).toEqual(['name']);
    });

    it('reorders columns to match the SELECT list', () => {
      const rows = planAndRun('SELECT name, id FROM users', { users });
      expect(Object.keys(rows[0]!)).toEqual(['name', 'id']);
    });

    it('renames columns via AS', () => {
      const rows = planAndRun('SELECT name AS who, id FROM users', { users });
      expect(rows[0]).toMatchObject({ who: 'alice', id: 1 });
    });

    it('projects the same source column twice under different aliases', () => {
      const rows = planAndRun('SELECT id, id AS dup FROM users', { users });
      expect(rows[0]).toMatchObject({ id: 1, dup: 1 });
      expect(Object.keys(rows[0]!)).toEqual(['id', 'dup']);
    });

    it('rejects (at plan time) a projected column missing from the source', () => {
      // Schema validation in the planner keeps the executor from ever
      // seeing a column that does not exist.
      const { plan } = planSQL('SELECT nonexistent FROM users', new Map([['users', users]]));
      expect(isInMemoryPlan(plan)).toBe(false);
    });
  });

  describe('ORDER BY', () => {
    it('sorts ascending by default', () => {
      const rows = planAndRun('SELECT id FROM users ORDER BY id', { users });
      expect(rows.map((r) => r.id)).toEqual([1, 2, 3, 4, 5]);
    });

    it('sorts descending with DESC', () => {
      const rows = planAndRun('SELECT id FROM users ORDER BY id DESC', { users });
      expect(rows.map((r) => r.id)).toEqual([5, 4, 3, 2, 1]);
    });

    it('orders by multiple keys', () => {
      const t = Table.fromArrays({
        dept: ['eng', 'eng', 'design', 'design'],
        salary: [120, 100, 90, 110],
      });
      const rows = planAndRun('SELECT dept, salary FROM t ORDER BY dept, salary DESC', { t });
      expect(rows).toEqual([
        { dept: 'design', salary: 110 },
        { dept: 'design', salary: 90 },
        { dept: 'eng', salary: 120 },
        { dept: 'eng', salary: 100 },
      ]);
    });

    it('sorts by a source column not in the projection', () => {
      const rows = planAndRun('SELECT name FROM users ORDER BY id DESC', { users });
      expect(rows.map((r) => r.name)).toEqual(['eve', 'diana', 'charlie', 'bob', 'alice']);
    });

    it('places nulls last by default (ascending)', () => {
      const rows = planAndRun('SELECT name, age FROM users ORDER BY age', { users });
      const ages = rows.map((r) => r.age);
      // 25, 28, 30, 35, then null
      expect(ages).toEqual([25, 28, 30, 35, null]);
    });

    it('places nulls last on DESC too (matching ClickHouse, not SQL-standard)', () => {
      // ClickHouse defaults to `NULLS LAST` for both directions; the
      // SQL-standard default (and `Table.orderby`'s default) is
      // NULLS FIRST for DESC. The executor pins `nulls: 'last'` so
      // the in-memory path agrees with the database.
      const rows = planAndRun('SELECT name, age FROM users ORDER BY age DESC', { users });
      const ages = rows.map((r) => r.age);
      // 35, 30, 28, 25, then null — NOT [null, 35, 30, 28, 25]
      expect(ages).toEqual([35, 30, 28, 25, null]);
    });

    it('unwraps parenthesized ORDER BY columns', () => {
      const rows = planAndRun('SELECT id FROM users ORDER BY (id) DESC', { users });
      expect(rows.map((r) => r.id)).toEqual([5, 4, 3, 2, 1]);
    });
  });

  describe('LIMIT and OFFSET', () => {
    it('returns the first N rows', () => {
      const rows = planAndRun('SELECT id FROM users ORDER BY id LIMIT 2', { users });
      expect(rows.map((r) => r.id)).toEqual([1, 2]);
    });

    it('skips OFFSET rows', () => {
      const rows = planAndRun('SELECT id FROM users ORDER BY id LIMIT 2 OFFSET 2', { users });
      expect(rows.map((r) => r.id)).toEqual([3, 4]);
    });

    it('returns zero rows for LIMIT 0', () => {
      // Verifies the truthy-LIMIT-0 contract is honored end-to-end:
      // the executor must treat `{ value: 0 }` as a real limit, not
      // "no limit".
      const rows = planAndRun('SELECT id FROM users ORDER BY id LIMIT 0', { users });
      expect(rows).toEqual([]);
    });

    it('returns zero rows when OFFSET >= numRows', () => {
      const rows = planAndRun('SELECT id FROM users ORDER BY id LIMIT 10 OFFSET 100', { users });
      expect(rows).toEqual([]);
    });

    it('handles OFFSET n ROWS syntax', () => {
      const rows = planAndRun('SELECT id FROM users ORDER BY id OFFSET 2 ROWS', { users });
      expect(rows.map((r) => r.id)).toEqual([3, 4, 5]);
    });

    it('handles the MySQL-style LIMIT offset, count form', () => {
      const rows = planAndRun('SELECT id FROM users ORDER BY id LIMIT 1, 2', { users });
      expect(rows.map((r) => r.id)).toEqual([2, 3]);
    });
  });

  describe('COUNT aggregates', () => {
    it('returns a single-row table with the row count', () => {
      const rows = planAndRun('SELECT count() FROM users', { users });
      expect(rows).toHaveLength(1);
      expect(rows[0]!['count()']).toBe(5n);
    });

    it('preserves the user spelling of COUNT in the output column name', () => {
      const rows = planAndRun('SELECT COUNT() FROM users', { users });
      expect(Object.keys(rows[0]!)).toEqual(['COUNT()']);
      expect(rows[0]!['COUNT()']).toBe(5n);
    });

    it('aliases the count output', () => {
      const rows = planAndRun('SELECT count() AS n FROM users', { users });
      expect(rows).toHaveLength(1);
      expect(rows[0]!.n).toBe(5n);
    });

    it('handles COUNT(*) the same as COUNT()', () => {
      const rows = planAndRun('SELECT count(*) AS n FROM users', { users });
      expect(rows[0]!.n).toBe(5n);
    });

    it('returns zero for a count over an empty source', () => {
      const empty = Table.fromArrays({ id: [] });
      const rows = planAndRun('SELECT count() AS n FROM empty', { empty });
      expect(rows).toHaveLength(1);
      expect(rows[0]!.n).toBe(0n);
    });

    it('LIMIT 0 on an aggregate returns no rows (SQL semantics)', () => {
      // The aggregate produces 1 row first; LIMIT 0 then drops it.
      const rows = planAndRun('SELECT count() AS n FROM users LIMIT 0', { users });
      expect(rows).toEqual([]);
    });

    it('LIMIT 5 on an aggregate keeps the single row', () => {
      const rows = planAndRun('SELECT count() AS n FROM users LIMIT 5', { users });
      expect(rows).toHaveLength(1);
      expect(rows[0]!.n).toBe(5n);
    });

    it('supports multiple count projections', () => {
      const rows = planAndRun('SELECT count() AS a, count(*) AS b FROM users', { users });
      expect(rows).toHaveLength(1);
      expect(rows[0]!.a).toBe(5n);
      expect(rows[0]!.b).toBe(5n);
    });
  });

  describe('subqueries', () => {
    it('runs a SELECT over a FROM-subquery', () => {
      const rows = planAndRun('SELECT id FROM (SELECT id, name FROM users) ORDER BY id LIMIT 2', {
        users,
      });
      expect(rows.map((r) => r.id)).toEqual([1, 2]);
    });

    it('counts rows from a subquery', () => {
      const rows = planAndRun('SELECT count() AS n FROM (SELECT name FROM users)', { users });
      expect(rows).toHaveLength(1);
      expect(Number(rows[0]!.n)).toBe(5);
    });

    it('handles nested subqueries', () => {
      const rows = planAndRun(
        'SELECT id FROM (SELECT id FROM (SELECT id FROM users)) ORDER BY id LIMIT 1',
        { users },
      );
      expect(rows).toEqual([{ id: 1 }]);
    });

    it('runs aliased subqueries with qualified column refs', () => {
      const rows = planAndRun(
        'SELECT s.name FROM (SELECT id, name FROM users) AS s ORDER BY s.name LIMIT 2',
        { users },
      );
      expect(rows.map((r) => r.name)).toEqual(['alice', 'bob']);
    });
  });

  describe('error reporting', () => {
    it('throws a clear error if an external table is missing from the data map', () => {
      // Plan against a Table-bearing map, then execute against an
      // empty one — exercises the executor's "the planner promised
      // this table, but the executor doesn't have it" path.
      const { plan, parameters } = planSQL('SELECT * FROM users', new Map([['users', users]]));
      if (!isInMemoryPlan(plan)) throw new Error('expected in-memory');
      expect(() =>
        executeInMemoryPlan(plan.in_memory, new Map(), { parameters, program: null }),
      ).toThrow(/external table "users" was not provided/);
    });

    it('rejects (at plan time) a query referencing a column not on the source', () => {
      // The planner now validates columns against the Table schema,
      // so a missing-column query never reaches the executor — it
      // goes remote, and the ClickHouse fallback surfaces the error.
      const { plan } = planSQL(
        'SELECT id FROM users ORDER BY missing',
        new Map([['users', users]]),
      );
      expect(isInMemoryPlan(plan)).toBe(false);
    });
  });
});

describe('column presentation across an alias', () => {
  const measured = Table.fromArrays({ DurationP95: [1200], Rows: [3] }).withColumnMeta({
    DurationP95: { label: 'p95 latency', format: 'duration' },
  });

  it('keeps a column projected under its own name intact', () => {
    const data = new Map([['spans', measured]]);
    const { plan, parameters } = planSQL('SELECT DurationP95, Rows FROM spans', data);
    if (!isInMemoryPlan(plan)) throw new Error('expected in-memory');
    expect(
      executeInMemoryPlan(plan.in_memory, data, { parameters, program: null }).columnMeta,
    ).toEqual({
      DurationP95: { label: 'p95 latency', format: 'duration' },
    });
  });

  it('keeps the source column metadata under an alias', () => {
    const data = new Map([['spans', measured]]);
    const { plan, parameters } = planSQL('SELECT DurationP95 AS Latency FROM spans', data);
    if (!isInMemoryPlan(plan)) throw new Error('expected in-memory');
    const result = executeInMemoryPlan(plan.in_memory, data, { parameters, program: null });
    expect(result.columnMeta.Latency).toBe(measured.columnMeta.DurationP95);
  });

  it('projects computed columns beside source columns and their aliases', () => {
    const data = new Map([['spans', measured]]);
    const { plan, parameters } = planSQL(
      'SELECT Rows + 1 AS Next, DurationP95, DurationP95 AS Latency, Rows * 2 AS Twice FROM spans',
      data,
    );
    if (!isInMemoryPlan(plan)) throw new Error('expected in-memory');
    const result = executeInMemoryPlan(plan.in_memory, data, { parameters, program: null });
    expect({ rows: result.toRecords(), meta: result.columnMeta }).toEqual({
      rows: [{ Next: 4, DurationP95: 1200, Latency: 1200, Twice: 6 }],
      meta: {
        DurationP95: { label: 'p95 latency', format: 'duration' },
        Latency: { label: 'p95 latency', format: 'duration' },
      },
    });
  });

  it('keeps a codec across an alias', () => {
    const encoded = Table.fromArrays({ payload: ['{"a":1}'] }).withColumnMeta({
      payload: { codec: 'json', label: 'Payload' },
    });
    const data = new Map([['events', encoded]]);
    const { plan, parameters } = planSQL('SELECT payload AS body FROM events', data);
    if (!isInMemoryPlan(plan)) throw new Error('expected in-memory');
    expect(
      executeInMemoryPlan(plan.in_memory, data, { parameters, program: null }).columnMeta,
    ).toEqual({
      body: { codec: 'json', label: 'Payload' },
    });
  });

  it('preserves input column metadata across a join', () => {
    const events = Table.fromArrays({ id: [1, 2], payload: ['"a"', '{"b":2}'] }).withColumnMeta({
      payload: { codec: 'json' },
    });
    const users = Table.fromArrays({ id: [1, 2], name: ['ana', 'bo'] }).withColumnMeta({
      name: { label: 'User' },
    });
    const data = new Map([
      ['events', events],
      ['users', users],
    ]);
    const { plan, parameters } = planSQL(
      'SELECT e.payload AS body, u.name AS name FROM events AS e ALL INNER JOIN users AS u ON e.id = u.id ORDER BY e.id',
      data,
    );
    if (!isInMemoryPlan(plan)) throw new Error('expected in-memory');
    const result = executeInMemoryPlan(plan.in_memory, data, { parameters, program: null });
    expect({ rows: result.toRecords(), meta: result.columnMeta }).toEqual({
      rows: [
        { body: 'a', name: 'ana' },
        { body: { b: 2 }, name: 'bo' },
      ],
      meta: { body: { codec: 'json' }, name: { label: 'User' } },
    });
  });

  it('reads the empty-string fill of an unmatched JSON column as null', () => {
    const nonNullable = (columns: Record<string, [DataType, unknown[]]>) =>
      Table.fromArrow(
        new ArrowTable(
          {
            fields: Object.entries(columns).map(([name, [type]]) => field(name, type, false)),
            metadata: new Map(),
          },
          Object.values(columns).map(([type, values]) => columnFromArray(values, type)),
        ),
      );
    const users = nonNullable({ id: [int32(), [1, 2]], name: [utf8(), ['ana', 'bo']] });
    // ClickHouse fills an unmatched non-nullable `String` with '' under `join_use_nulls = 0`.
    const events = nonNullable({
      id: [int32(), [1]],
      payload: [utf8(), ['{"b":2}']],
    }).withColumnMeta({ payload: { codec: 'json' } });
    const data = new Map([
      ['users', users],
      ['events', events],
    ]);
    const { plan, parameters } = planSQL(
      'SELECT u.name AS name, e.payload AS body FROM users AS u LEFT JOIN events AS e ON u.id = e.id ORDER BY u.id',
      data,
    );
    if (!isInMemoryPlan(plan)) throw new Error(plan.remote.reason);
    const result = executeInMemoryPlan(plan.in_memory, data, { parameters, program: null });
    expect({ rows: result.toRecords(), meta: result.columnMeta }).toEqual({
      rows: [
        { name: 'ana', body: { b: 2 } },
        { name: 'bo', body: null },
      ],
      meta: { body: { codec: 'json' } },
    });
  });

  it('preserves metadata for a GROUP BY key that names a column', () => {
    const events = Table.fromArrays({
      payload: ['"a"', '"a"', '{"b":2}'],
      n: [1, 2, 3],
    }).withColumnMeta({ payload: { codec: 'json' } });
    const data = new Map([['events', events]]);
    const { plan, parameters } = planSQL(
      'SELECT payload, count() AS rows FROM events GROUP BY payload ORDER BY rows DESC',
      data,
    );
    if (!isInMemoryPlan(plan)) throw new Error('expected in-memory');
    const result = executeInMemoryPlan(plan.in_memory, data, { parameters, program: null });
    expect({ rows: result.toRecords(), meta: result.columnMeta }).toEqual({
      rows: [
        { payload: 'a', rows: 2n },
        { payload: { b: 2 }, rows: 1n },
      ],
      meta: { payload: { codec: 'json' } },
    });
  });

  it('preserves union column metadata when every arm agrees', () => {
    const left = Table.fromArrays({ payload: ['"a"'], note: ['x'] }).withColumnMeta({
      payload: { codec: 'json' },
      note: { label: 'Left' },
    });
    const right = Table.fromArrays({ payload: ['{"b":2}'], note: ['y'] }).withColumnMeta({
      payload: { codec: 'json' },
      note: { label: 'Right' },
    });
    const data = new Map([
      ['l', left],
      ['r', right],
    ]);
    const { plan, parameters } = planSQL(
      'SELECT payload, note FROM l UNION ALL SELECT payload, note FROM r',
      data,
    );
    if (!isInMemoryPlan(plan)) throw new Error('expected in-memory');
    const result = executeInMemoryPlan(plan.in_memory, data, { parameters, program: null });
    expect({ rows: result.toRecords(), meta: result.columnMeta }).toEqual({
      rows: [
        { payload: 'a', note: 'x' },
        { payload: { b: 2 }, note: 'y' },
      ],
      meta: { payload: { codec: 'json' } },
    });
  });
});

describe('WHERE execution', () => {
  it.each([
    ['age >= 30', [1, 3]],
    ['age IN (30, 35)', [1, 3]],
    ['age NOT IN (30, 35)', [2, 4]],
    ['age < 30', [2, 4]],
    ['age = 30', [1]],
    ['age != 30', [2, 3, 4]],
    ['age IS NULL', [5]],
    ['age IS NOT NULL', [1, 2, 3, 4]],
    ['isNull(age)', [5]],
    ['isNotNull(age)', [1, 2, 3, 4]],
    ['NOT (age > 30)', [1, 2, 4]],
    ['age > 30 OR age IS NULL', [3, 5]],
    ['age > 30 AND age IS NULL', []],
    ['age = NULL', []],
    ['true OR age = NULL', [1, 2, 3, 4, 5]],
    ['false AND age = NULL', []],
    ['NOT (false OR age = NULL)', []],
    ["name = 'alice'", [1]],
  ])('evaluates %s', (predicate, expected) => {
    expect(planAndRun(`SELECT id FROM users WHERE ${predicate}`, { users })).toEqual(
      expected.map((id) => ({ id })),
    );
  });

  it('filters before sorting and slicing, then projects', () => {
    expect(
      planAndRun('SELECT name FROM users WHERE age >= 28 ORDER BY id DESC LIMIT 1 OFFSET 1', {
        users,
      }),
    ).toEqual([{ name: 'charlie' }]);
  });

  it('filters before counting and applies the slice to the aggregate result', () => {
    expect(planAndRun('SELECT count() AS n FROM users WHERE age > 30', { users })).toEqual([
      { n: 1n },
    ]);
    expect(planAndRun('SELECT count() AS n FROM users WHERE age > 100', { users })).toEqual([
      { n: 0n },
    ]);
    expect(
      planAndRun('SELECT count() AS n FROM users WHERE age > 30 LIMIT 1 OFFSET 1', { users }),
    ).toEqual([]);
  });

  it('resolves qualified references and nested output columns', () => {
    expect(planAndRun('SELECT name FROM users AS u WHERE u.age > 30', { users })).toEqual([
      { name: 'charlie' },
    ]);
    expect(
      planAndRun(
        'SELECT x FROM (SELECT age AS x FROM users WHERE id > 2) AS sub WHERE sub.x > 30',
        { users },
      ),
    ).toEqual([{ x: 35 }]);
  });

  it('compares large integers without number coercion', () => {
    const t = Table.fromArrays({ n: [9007199254740992n, 9007199254740993n, null] });
    expect(planAndRun('SELECT n FROM t WHERE n = 9007199254740993', { t })).toEqual([
      { n: 9007199254740993n },
    ]);
  });

  it('uses ClickHouse UTF-8 ordering for supplementary characters', () => {
    const t = Table.fromArrays({ s: ['\uE000', '\u{10000}'] });
    expect(planAndRun("SELECT s FROM t WHERE s > '\uE000'", { t })).toEqual([{ s: '\u{10000}' }]);
  });

  it('preserves NaN comparison semantics', () => {
    const t = Table.fromArrays({ n: [Number.NaN, 1, null] });
    expect(planAndRun('SELECT n FROM t WHERE n = n', { t })).toEqual([{ n: 1 }]);
    expect(planAndRun('SELECT n FROM t WHERE n != n', { t })).toEqual([{ n: Number.NaN }]);
  });

  it.each(['missing = 1', 'unsupported(age) = 1', "age = '30'", 'age IN (SELECT age FROM users)'])(
    'refuses unsupported predicates: %s',
    (predicate) => {
      expect(
        isInMemoryPlan(
          planSQL(`SELECT * FROM users WHERE ${predicate}`, new Map([['users', users]])).plan,
        ),
      ).toBe(false);
    },
  );

  it('refuses nested values and aliases that would change WHERE resolution', () => {
    const t = Table.fromArrays(
      { a: [1], b: [2], nested: [[1, 2]] },
      { types: { nested: list(int32()) } },
    );
    expect(
      isInMemoryPlan(planSQL('SELECT * FROM t WHERE nested = nested', new Map([['t', t]])).plan),
    ).toBe(false);
    expect(
      isInMemoryPlan(planSQL('SELECT a AS b FROM t WHERE b = 1', new Map([['t', t]])).plan),
    ).toBe(false);
  });
});

it('refuses scalar representations that cannot be compared faithfully', () => {
  // A `Timestamp` column is comparable through the temporal scalar type
  // shipped with the `epoch_millis`/`iso_timestamp` macros; the executor
  // reads a temporal cell as its epoch-millisecond number and compares
  // faithfully. A decimal is the case the executor still cannot bind. An
  // Int64 column, read as `bigint`, is compared exactly, and a string column
  // with the `json` codec is compared as its JSON text, which is what the
  // database compares when the table is uploaded.
  const plans = (input: Table) =>
    isInMemoryPlan(planSQL('SELECT * FROM t WHERE value = value', new Map([['t', input]])).plan);
  expect(plans(Table.fromArrays({ value: [1.25] }, { types: { value: decimal(18, 2) } }))).toBe(
    false,
  );
  expect(
    [
      Table.fromArrays({ value: [9007199254740993n] }, { types: { value: int64() } }),
      Table.fromArrays({ value: ['{}'] }).withColumnMeta({ value: { codec: 'json' } }),
    ].map(plans),
  ).toEqual([true, true]);
});

describe('column pruning', () => {
  const wide = Table.fromArrays({
    id: [1, 2, 3, 4, 5],
    name: ['alice', 'bob', 'charlie', 'diana', 'eve'],
    team: ['a', 'b', 'a', 'b', 'a'],
    age: [30, 25, 35, 28, 41],
  });

  it('filters and sorts on columns the result does not select', () => {
    expect(
      planAndRun("SELECT name FROM wide WHERE team = 'a' ORDER BY age DESC", { wide }),
    ).toEqual([{ name: 'eve' }, { name: 'charlie' }, { name: 'alice' }]);
  });

  it('counts every row when the query reads no column', () => {
    expect(planAndRun('SELECT count(*) AS n FROM wide WHERE 1 = 1', { wide })).toEqual([{ n: 5n }]);
  });
});

describe('parameter constants', () => {
  const OLDER = q.template('select', { age: 'number' }, ({ age }, tq) =>
    tq.select({
      items: [tq.selectItem(tq.ident('name'))],
      from: tq.ident('users'),
      where: tq.binary(tq.ident('age'), { greater_than: {} }, age),
    }),
  );

  /** Plans `root` over `data` and runs the plan with the execution parameters of the planning. */
  function planAndExecute(
    root: QueryNode,
    data: ReadonlyMap<string, Table>,
    parameters: Readonly<Record<string, unknown>> = {},
  ) {
    const planned = planInMemoryQuery(root, inMemorySchemas(data), parameters, testDialect);
    if (!isInMemoryPlan(planned.plan)) {
      throw new Error(`plan went remote: ${planned.plan.remote.reason}`);
    }
    const rows = executeInMemoryPlan(planned.plan.in_memory, data, {
      parameters: planned.parameters,
      program: null,
    }).toRecords();
    return { rows };
  }

  it('runs a placeholder of SQL text with the value the planning returns', () => {
    const input = Table.fromArrays({ i: [1, 2, 3] }, { types: { i: int32() } });
    const root = testDialect.parseOrThrow(q.uncached, 'SELECT i FROM t WHERE i > {n:Int32}');
    expect(planAndExecute(root, new Map([['t', input]]), { n: 2 })).toEqual({ rows: [{ i: 3 }] });
  });

  it('runs invocations that differ in a literal slot value with the value of each', () => {
    const data = new Map([['users', users]]);
    const run = (age: number) => planAndExecute(OLDER.bind({ age: q.uncached.number(age) }), data);
    const above29 = run(29);
    const above32 = run(32);
    expect({
      above29: above29.rows.map((row) => row['name']),
      above32: above32.rows.map((row) => row['name']),
    }).toEqual({ above29: ['alice', 'charlie'], above32: ['charlie'] });
  });

  it('runs a template whose LIMIT is a literal slot with the count of each invocation', () => {
    const FIRST = q.template('select', { count: 'number' }, ({ count }, tq) =>
      tq.select({
        items: [tq.selectItem(tq.ident('name'))],
        from: tq.ident('users'),
        order_by: [tq.sort(tq.ident('age'))],
        fetch: { count },
      }),
    );
    const data = new Map([['users', users]]);
    const run = (count: number) =>
      planAndExecute(FIRST.bind({ count: q.uncached.number(count) }), data).rows.map(
        (row) => row['name'],
      );
    expect({ one: run(1), two: run(2) }).toEqual({ one: ['bob'], two: ['bob', 'diana'] });
  });

  it('runs executions that differ in a string statement parameter with the value of each', () => {
    const data = new Map([['users', users]]);
    const root = testDialect.parseOrThrow(
      q.uncached,
      'SELECT age FROM users WHERE name = {who:String}',
    );
    const alice = planAndExecute(root, data, { who: 'alice' });
    const charlie = planAndExecute(root, data, { who: 'charlie' });
    expect({
      alice: alice.rows.map((row) => row['age']),
      charlie: charlie.rows.map((row) => row['age']),
    }).toEqual({ alice: [30], charlie: [35] });
  });

  it('reads the value of a string statement parameter that planning reads', () => {
    const data = new Map([['users', users]]);
    const root = testDialect.parseOrThrow(
      q.uncached,
      'SELECT age FROM users WHERE name IN ({who:String})',
    );
    const run = (who: string) => planAndExecute(root, data, { who }).rows.map((row) => row['age']);
    expect({ alice: run('alice'), charlie: run('charlie') }).toEqual({
      alice: [30],
      charlie: [35],
    });
  });
});

it('plans a value-dependent aggregate from the type of the literal', () => {
  const total = q.template('select', { increment: 'number' }, ({ increment }, tq) =>
    tq.select({
      items: [
        tq.aliasedSelectItem(
          tq.selectItem(
            tq.aggregate('sum', {
              expressions: [tq.binary(tq.ident('a'), { add: {} }, increment)],
            }),
          ),
          q.uncached.unqualifiedIdentifier('total'),
        ),
      ],
      from: tq.ident('ext'),
    }),
  );
  const data = new Map([
    ['ext', Table.fromArrays({ a: [(1n << 63n) - 1n] }, { types: { a: int64() } })],
  ]);
  const run = (increment: string) => {
    const root = total.bind({ increment: q.uncached.number(increment) });
    const planned = planInMemoryQuery(root, inMemorySchemas(data), {}, testDialect);
    if (!isInMemoryPlan(planned.plan)) {
      throw new Error(`plan went remote: ${planned.plan.remote.reason}`);
    }
    const { plan } = planInMemory(root, {}, testDialect);
    if (!('statement' in plan)) {
      throw new Error(`statement went remote: ${plan.remote.reason}`);
    }
    return {
      // The statement plan as data, which is equal for executions with an equal literal.
      storage: {
        ...plan.statement,
        fragments: plan.statement.fragments.map(({ body }) => body),
      },
      rows: executeInMemoryPlan(planned.plan.in_memory, data, {
        parameters: planned.parameters,
        program: null,
      }).toRecords(),
    };
  };
  const integer = run('1');
  const floating = run('1.0');
  expect({ integer: integer.rows, floating: floating.rows }).toEqual({
    integer: [{ total: -(1n << 63n) }],
    floating: [{ total: Number(1n << 63n) }],
  });
  expect(floating.storage).not.toEqual(integer.storage);
  expect(run('1').storage).toEqual(integer.storage);
  expect(run('1.0').storage).toEqual(floating.storage);
});

describe('output fields of a shared program', () => {
  function run(sql: string, inputs: readonly Table[]): readonly object[] {
    const { plan } = planSQL(sql, new Map([['users', inputs[0]!]]));
    if (!isInMemoryPlan(plan)) {
      throw new Error('expected in-memory');
    }
    const program = new InMemoryPlanProgram();
    return inputs.map(
      (input) =>
        executeInMemoryPlan(plan.in_memory, new Map([['users', input]]), {
          parameters: [],
          program,
        }).toArrow().schema.fields,
    );
  }

  it('returns one field list for projections over inputs with the same field list', () => {
    const other = Table.fromArrays({ id: [7], name: ['zoe'], age: [40] });
    const [first, second, third] = run('SELECT name AS label, id FROM users', [
      users,
      users.slice(0, 2),
      other,
    ]);
    expect({ same: second === first, otherFields: third === first }).toEqual({
      same: true,
      otherFields: false,
    });
  });

  it('returns one field list for every execution of an aggregate', () => {
    const [first, second] = run('SELECT name, count() AS n FROM users GROUP BY name', [
      users,
      Table.fromArrays({ id: [7], name: ['zoe'], age: [40] }),
    ]);
    expect(second).toBe(first);
  });
});
