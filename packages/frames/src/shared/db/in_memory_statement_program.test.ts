import { dictionary, float64, int32, utf8 } from '@uwdata/flechette';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { testDialect } from '@noemata/test-dialect/dialect.ts';
import { planInMemory, planInMemoryQuery } from '@noemata/sql/testing/plan_in_memory_query.ts';
import { isInMemoryPlan } from '@noemata/sql/plan/query_plan.ts';
import type { UntypedStatementPlan } from '@noemata/sql/plan/untyped_plan.ts';
import { q } from '@noemata/sql/query_node.ts';
import { Table } from '@noemata/table/table.ts';
import { executeInMemoryPlan } from './execute_in_memory_plan.ts';
import { CallingThreadInMemoryEngine, type InMemoryEngine } from './in_memory_engine.ts';
import { InMemoryPlanProgram } from './in_memory_plan_program.ts';
import { inMemorySchemas } from './in_memory_schema.ts';
import {
  isInMemoryRefusal,
  runInMemoryStatement,
  type InMemoryRunResult,
} from './in_memory_statement_program.ts';
import { registerStatementTasks } from './register_statement_tasks.ts';
import { executeEngineStatement } from './testing/execute_engine_statement.ts';
import { inProcessSQLWorkers } from './testing/in_process_sql_workers.ts';
import { resultTable } from './testing/result_table.ts';

const DIALECTS = { [testDialect.name]: testDialect.inMemoryStatements.dialect };
const RULES = { [testDialect.name]: testDialect.inMemoryTypeRules };
const signal = new AbortController().signal;

afterEach(() => vi.restoreAllMocks());

/** The statement plan of `sql`, which each call plans without kept programs. */
function statement(sql: string): UntypedStatementPlan {
  const { plan } = planInMemory(testDialect.parseOrThrow(q.uncached, sql), {}, testDialect);
  if (!('statement' in plan)) {
    throw new Error(`expected a statement plan, got remote: ${plan.remote.reason}`);
  }
  return plan.statement;
}

function input(values: number[], type: 'float64' | 'int32' = 'float64'): Map<string, Table> {
  const types = { value: type === 'int32' ? int32() : float64() };
  return new Map([['t', Table.fromArrays({ value: values }, { types })]]);
}

/** The rows of a result table, or the keyword of the executor's refusal. */
function outcome(result: InMemoryRunResult): Record<string, unknown>[] | { refused: string } {
  return isInMemoryRefusal(result) ? { refused: result.refused.keyword } : result.toRecords();
}

describe('runInMemoryStatement', () => {
  it('types each execution against its inputs', () => {
    const plan = statement('SELECT value + 1 AS next FROM t');
    const run = (tables: Map<string, Table>) =>
      outcome(runInMemoryStatement(plan, tables, [], RULES));
    expect([
      run(input([1, 2])),
      // Int32 plus a number literal widens to Int64.
      run(input([7], 'int32')),
      // The typer cannot type `value + 1` without a `value` column.
      run(new Map([['t', Table.fromArrays({ other: [1] })]])),
      // The referenced column at another position.
      run(new Map([['t', Table.fromArrays({ extra: [0], value: [3] })]])),
      run(new Map([['t', Table.fromArrays({ value: [1], __computed_0: [0] })]])),
    ]).toEqual([
      [{ next: 2 }, { next: 3 }],
      [{ next: 8n }],
      { refused: 'projection_item' },
      [{ next: 4 }],
      { refused: 'hidden_column_name' },
    ]);
  });

  it('evaluates a fragment whose body reads one subexpression twice, for each input type', () => {
    const plan = statement('SELECT (value + 1) * (value + 1) AS square FROM t');
    expect([
      outcome(runInMemoryStatement(plan, input([1, 2]), [], RULES)),
      outcome(runInMemoryStatement(plan, input([4], 'int32'), [], RULES)),
      outcome(runInMemoryStatement(plan, input([5]), [], RULES)),
    ]).toEqual([[{ square: 4 }, { square: 9 }], [{ square: 25n }], [{ square: 36 }]]);
  });

  it('types value holes from each execution', () => {
    // `SELECT value + <add> AS next FROM t WHERE value IN (<member>)`.
    const template = q.template('statement', { add: 'number', member: 'number' }, (slots, tq) =>
      tq.select({
        items: [
          tq.aliasedSelectItem(
            tq.selectItem(tq.binary(tq.ident('value'), { add: {} }, slots.add)),
            tq.unqualifiedIdentifier('next'),
          ),
        ],
        from: tq.ident('t'),
        where: tq.in(tq.ident('value'), { values: { expressions: [slots.member] } }),
      }),
    );
    const tables = input([1, 2, 3], 'int32');
    // Each execution plans the statement again.
    const results = [
      [1, 2],
      [5, 2],
      // A value of another type.
      [300, 2],
      // The IN rule reads its items as options.
      [300, 3],
    ].map(([add, member]) => {
      const { plan, parameters } = planInMemory(
        template.bind({ add: q.uncached.number(add!), member: q.uncached.number(member!) }),
        {},
        testDialect,
      );
      if (!('statement' in plan)) {
        throw new Error(plan.remote.reason);
      }
      return outcome(runInMemoryStatement(plan.statement, tables, parameters, RULES));
    });
    expect(results).toEqual([[{ next: 3n }], [{ next: 7n }], [{ next: 302n }], [{ next: 303n }]]);
  });

  it.each(
    [
      'SELECT * FROM t',
      'SELECT kind, value AS renamed FROM t',
      'SELECT value AS first, value AS second FROM t',
      'SELECT renamed AS value FROM (SELECT value AS renamed FROM t)',
    ].flatMap((sql) => [0, 2].map((rows) => ({ sql, rows }))),
  )('projects without the expression program: $sql ($rows rows)', ({ sql, rows }) => {
    const source = Table.fromArrays(
      { value: ['{"count":2}', null], kind: ['a', 'b'] },
      {
        types: { kind: dictionary(utf8()) },
        maxBatchRows: 1,
        columnMeta: { value: { codec: 'json', label: 'Value' }, kind: { label: 'Kind' } },
      },
    )
      .slice(0, rows)
      .withMeta({ incomplete: true, note: 42n, lookup: new Map([['a', 'b']]) })
      .withOrdering([{ column: 'kind', direction: 'asc' }]);
    const tables = new Map([['t', source]]);
    // The plan bound to the input, which `executeInMemoryPlan` runs without the projection shortcut.
    const { plan: bound, parameters } = planInMemoryQuery(
      testDialect.parseOrThrow(q.uncached, sql),
      inMemorySchemas(tables),
      {},
      testDialect,
    );
    if (!isInMemoryPlan(bound)) {
      throw new Error(bound.remote.reason);
    }
    const expected = executeInMemoryPlan(bound.in_memory, tables, { parameters, program: null });
    const plan = statement(sql);
    const programRun = vi.spyOn(InMemoryPlanProgram.prototype, 'run').mockImplementation(() => {
      throw new Error('Projection entered the expression program');
    });
    const result = resultTable(runInMemoryStatement(plan, tables, [], RULES));
    const describe = (table: Table) => ({
      rows: table.toRecords(),
      schema: table.toArrow().schema,
      meta: table.meta,
      columnMeta: table.columnMeta,
      ordering: table.ordering,
    });
    expect({
      result: describe(result),
      programs: programRun.mock.calls.length,
      reusesColumns: result
        .toArrow()
        .children.every((column) => source.toArrow().children.includes(column)),
    }).toEqual({ result: describe(expected), programs: 0, reusesColumns: true });
  });
});

/** The mode of the execution of `sql` over `tables` by `engine`, and its result. */
async function execute(
  engine: InMemoryEngine<unknown>,
  sql: string,
  tables: ReadonlyMap<string, Table>,
) {
  const execution = executeEngineStatement(
    engine,
    testDialect,
    testDialect.parseOrThrow(q.uncached, sql),
    tables,
    { parameters: {}, signal, lifetime: null, resultSize: null },
  );
  return { mode: execution.mode, result: await execution.result };
}

describe('a statement task', () => {
  it('returns the refusal of the typer from the calling thread and from each worker', async () => {
    const refused = {
      refused: {
        keyword: 'projection_item',
        reason: 'a binary projection item is not supported in memory',
        refusals: [],
      },
    };
    const dialect = testDialect.inMemoryStatements.dialect;
    const inline = new CallingThreadInMemoryEngine({ dialect, rules: RULES });
    const workers = inProcessSQLWorkers({
      workers: 2,
      dialects: DIALECTS,
      rules: RULES,
      arena: null,
      served: null,
      signal,
    });
    const worker = registerStatementTasks(workers.registry, {
      filename: new URL('file:///sql_worker.ts'),
      dialects: DIALECTS,
      arena: null,
      rules: RULES,
      signal,
    }).engine({ name: testDialect.name, dialect, inlineBelowCells: 0 });
    const sql = 'SELECT missing + 3 AS next FROM t';
    expect({
      inline: await execute(inline, sql, input([1])),
      worker: [await execute(worker, sql, input([1])), await execute(worker, sql, input([2]))],
      served: workers.sends
        .filter(({ name }) => name === 'executeStatement')
        .map((send) => send.worker),
    }).toEqual({
      inline: { mode: 'inline', result: refused },
      worker: [
        { mode: 'worker', result: refused },
        { mode: 'worker', result: refused },
      ],
      served: [0, 1],
    });
  });
});
