import {
  columnFromArray,
  dictionary,
  field,
  int32,
  list,
  Table as ArrowTable,
  utf8,
} from '@uwdata/flechette';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { encodeAST } from '@noemata/clickhouse-sql/ast_encode.ts';
import { ClickHouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import { ClickHouseStatementReader } from '@noemata/clickhouse-sql/engine/clickhouse_statement_reader.ts';
import { CLICKHOUSE_STATEMENT_AST } from '@noemata/clickhouse-sql/statement_ast_dialect.ts';
import {
  clickHouseEngineSettings,
  type ClickHouseEngineSettings,
  type InMemoryClickHouseSettings,
} from '@noemata/clickhouse-sql/engine/clickhouse_engine_settings.ts';
import { CLICKHOUSE_IN_MEMORY_RULES } from '@noemata/clickhouse-sql/in_memory_rules.ts';
import { parse } from '@noemata/clickhouse-sql/parser.ts';
import { placeholderValues } from '@noemata/clickhouse-sql/testing/fragment_planner_views.ts';
import { boundStatementAST } from '@noemata/sql/testing/bound_statement_ast.ts';
import {
  ASTRegionDisposedError,
  ASTStaleFragmentError,
  UnknownASTRegionError,
} from '@noemata/sql/ast/ast_errors.ts';
import { ASTFragment } from '@noemata/sql/ast/ast_fragment.ts';
import type { ASTRegion } from '@noemata/sql/ast/ast_region.ts';
import { astChunkOf } from '@noemata/sql/ast/ast_words.ts';
import { ASTWriter } from '@noemata/sql/ast/ast_writer.ts';
import type { StatementASTDialect } from '@noemata/sql/ast/statement_ast_dialect.ts';
import type { PlanOperand } from '@noemata/sql/engine/statement_reader.ts';
import { planInMemory } from '@noemata/sql/testing/plan_in_memory_query.ts';
import {
  disableNodeAccounting,
  enableNodeAccounting,
  NodeCounts,
} from '@noemata/sql/node_accounting.ts';
import { q } from '@noemata/sql/query_node.ts';
import { Table } from '@noemata/table/table.ts';
import { countDisposalListeners } from '@noemata/sql/ast/testing/disposal_listeners.ts';
import {
  adoptRegion,
  createRegionOf,
  regionBuffers,
} from '@noemata/sql/ast/testing/plain_region.ts';
import { createFrameFixture } from '../testing/frame_fixture.ts';
import { CallingThreadInMemoryEngine, type InMemoryEngineStatement } from './in_memory_engine.ts';
import type { InMemoryExecution } from './in_memory_executor.ts';
import {
  isInMemoryRefusal,
  runInMemoryStatement,
  type InMemoryRunResult,
} from './in_memory_statement_program.ts';

const SETTINGS: InMemoryClickHouseSettings = {
  join_default_strictness: 'ALL',
  join_use_nulls: 0,
  count_distinct_implementation: 'uniqExact',
};
const settings = clickHouseEngineSettings(SETTINGS);
const dialect = new ClickHouseDialect(SETTINGS);
const RULES = { clickhouse: CLICKHOUSE_IN_MEMORY_RULES };

const users = Table.fromArrays(
  {
    id: [1, 2, 3, 4, 5],
    name: ['alice', 'bob', 'charlie', 'diana', 'eve'],
    team: [1, 2, 1, 2, 3],
    age: [30, 25, 35, 28, 41],
  },
  { types: { id: int32(), name: utf8(), team: int32(), age: int32() } },
);
const teams = Table.fromArrays(
  { id: [1, 2], title: ['core', 'data'] },
  { types: { id: int32(), title: utf8() } },
);
const tables = new Map([
  ['users', users],
  ['teams', teams],
]);

/** The statement AST of `sql`, encoded from its parse into `region`, with `parameters` by name. */
function statementOf(
  region: ASTRegion,
  sql: string,
  parameters: Readonly<Record<string, unknown>> = {},
): InMemoryEngineStatement<ClickHouseEngineSettings> {
  const ast = boundStatementAST(
    encodeAST(new ASTWriter(region), parse(sql)),
    region,
    [region],
    placeholderValues(sql, parameters),
  );
  return { ast, settings };
}

/** The mode of `execution` with the description of its result. */
function outcome(execution: InMemoryExecution): unknown {
  const result = execution.run();
  if (result instanceof Promise) {
    throw new Error('The engine on the calling thread returned a promise.');
  }
  return { mode: execution.mode, ...described(result) };
}

/** The rows and the columns of a result table, or the keyword of a refusal. */
function described(result: InMemoryRunResult): object {
  if (isInMemoryRefusal(result)) {
    return { refused: result.refused.keyword };
  }
  return {
    columns: result.toArrow().schema.fields.map(({ name, type, nullable }) => ({
      name,
      type: String(type.typeId),
      nullable,
    })),
    rows: result.toRecords(),
  };
}

describe('CallingThreadInMemoryEngine', () => {
  let controller: AbortController;
  let signal: AbortSignal;
  beforeEach(() => {
    controller = new AbortController();
    signal = controller.signal;
  });
  afterEach(() => {
    controller.abort();
  });

  /** The outcome of the statement that the dialect composes from the query nodes of `sql`, planned and run on the calling thread. */
  function fromNodes(sql: string, parameters: Readonly<Record<string, unknown>>): unknown {
    const planned = planInMemory(
      dialect.parseOrThrow(q.uncached, sql, { ...parameters }),
      parameters,
      dialect,
    );
    if ('remote' in planned.plan) {
      return { mode: 'inline', refused: planned.plan.remote.keyword };
    }
    return {
      mode: 'inline',
      ...described(runInMemoryStatement(planned.plan.statement, tables, planned.parameters, RULES)),
    };
  }

  /**
   * An engine whose reader counts the operation records that a planning
   * lowers. The planner lowers a record through the reader when the engine
   * kept no program of the record.
   */
  function countingEngine() {
    let lowered = 0;
    class CountingReader extends ClickHouseStatementReader {
      override lower(
        expression: number,
        plan: PlanOperand,
      ): ReturnType<ClickHouseStatementReader['lower']> {
        lowered++;
        return super.lower(expression, plan);
      }
    }
    const counting: StatementASTDialect<ClickHouseEngineSettings> = {
      ...CLICKHOUSE_STATEMENT_AST,
      reader: (statement, readerSettings) => new CountingReader(statement, readerSettings),
    };
    const engine = new CallingThreadInMemoryEngine({ dialect: counting, rules: RULES });
    return {
      engine,
      /** The outcome of `statement` and the number of records that its planning lowered. */
      executed: (statement: InMemoryEngineStatement<ClickHouseEngineSettings>) => {
        lowered = 0;
        const result = outcome(
          engine.execute(statement, tables, { signal, lifetime: null, resultSize: null }),
        );
        return { result, lowered };
      },
    };
  }

  it.each([
    { name: 'a projection and a filter', sql: 'SELECT id, name FROM users WHERE age > 26' },
    {
      name: 'an aggregation',
      sql: 'SELECT team, count() AS n, sum(age) AS total FROM users GROUP BY team ORDER BY team',
    },
    {
      name: 'a join',
      sql: 'SELECT u.name AS name, t.title AS title FROM users AS u INNER JOIN teams AS t ON u.team = t.id',
    },
    {
      name: 'a parameter',
      sql: 'SELECT id, age + {step:Int64} AS next FROM users WHERE age > {low:Int64}',
      parameters: { step: 2, low: 27 },
    },
    {
      name: 'a UNION ALL',
      sql: 'SELECT id FROM users WHERE age > 30 UNION ALL SELECT id FROM users WHERE age < 26',
    },
    {
      name: 'a window',
      sql: 'SELECT id, row_number() OVER (PARTITION BY team ORDER BY age) AS n FROM users',
    },
  ])(
    'returns the table of the statement composed from query nodes for $name',
    ({ sql, parameters = {} }) => {
      using region = createRegionOf(false, false);
      const engine = new CallingThreadInMemoryEngine({
        dialect: CLICKHOUSE_STATEMENT_AST,
        rules: RULES,
      });
      const result = outcome(
        engine.execute(statementOf(region, sql, parameters), tables, {
          signal,
          lifetime: null,
          resultSize: null,
        }),
      );
      expect(result).toHaveProperty('rows');
      expect(result).toEqual(fromNodes(sql, parameters));
    },
  );

  it('refuses a statement the planner does not plan, and one that reads a table without an inline input', () => {
    using region = createRegionOf(false, false);
    const engine = new CallingThreadInMemoryEngine({
      dialect: CLICKHOUSE_STATEMENT_AST,
      rules: RULES,
    });
    const run = (sql: string) => {
      const execution = engine.execute(statementOf(region, sql), tables, {
        signal,
        lifetime: null,
        resultSize: null,
      });
      const result = execution.run();
      return 'refused' in result ? { mode: execution.mode, ...result.refused } : result;
    };
    expect({
      distinct: run('SELECT DISTINCT id FROM users'),
      missing: run('SELECT id FROM events'),
    }).toEqual({
      distinct: {
        mode: 'inline',
        keyword: 'distinct',
        reason: 'DISTINCT is not supported in memory',
        refusals: [],
      },
      missing: {
        mode: 'inline',
        keyword: 'not_external_table',
        reason: 'table "events" is not an external in-memory table',
        refusals: [],
      },
    });
  });

  it('returns from execute and throws from run for a statement that cannot be read', () => {
    using live = createRegionOf(false, true);
    using other = createRegionOf(false, true);
    const gone = createRegionOf(false, true);
    const engine = new CallingThreadInMemoryEngine({
      dialect: CLICKHOUSE_STATEMENT_AST,
      rules: RULES,
    });
    const sql = 'SELECT id FROM users';
    const stale = statementOf(live, sql);
    live.free(astChunkOf(stale.ast.root.offset));
    const disposed = statementOf(gone, sql);
    gone[Symbol.dispose]();
    const listed = statementOf(live, sql);
    const unlisted = { ...listed, ast: { ...listed.ast, regions: [other] } };

    const thrownBy = (statement: InMemoryEngineStatement<ClickHouseEngineSettings>) => {
      // `execute` returns for each statement, and the error comes from `run`.
      const execution = engine.execute(statement, tables, {
        signal,
        lifetime: null,
        resultSize: null,
      });
      try {
        execution.run();
      } catch (error) {
        return { mode: execution.mode, error };
      }
      return { mode: execution.mode, error: null };
    };
    const errors = {
      stale: thrownBy(stale),
      disposed: thrownBy(disposed),
      unlisted: thrownBy(unlisted),
    };
    expect({
      stale: [errors.stale.mode, ASTStaleFragmentError.is(errors.stale.error)],
      disposed: [errors.disposed.mode, ASTRegionDisposedError.is(errors.disposed.error)],
      unlisted: [errors.unlisted.mode, UnknownASTRegionError.is(errors.unlisted.error)],
    }).toEqual({
      stale: ['inline', true],
      disposed: ['inline', true],
      unlisted: ['inline', true],
    });
  });

  it('renders a statement with the dialect printer', () => {
    using region = createRegionOf(false, false);
    const engine = new CallingThreadInMemoryEngine({
      dialect: CLICKHOUSE_STATEMENT_AST,
      rules: RULES,
    });
    const { ast } = statementOf(region, 'select id from users where age > {low:Int64}', {
      low: 27,
    });
    expect({
      line: engine.render(ast, { pretty: false, signal }),
      pretty: engine.render(ast, { pretty: true, signal }),
    }).toEqual({
      line: {
        sql: 'SELECT id FROM users WHERE age > {qp0:Int64}',
        parameters: { qp0: 27 },
        positions: { qp0: 0 },
        placeholders: [{ name: 'qp0', type: 'Int64', start: 33, end: 44 }],
      },
      pretty: {
        sql: 'SELECT id\nFROM users\nWHERE age > {qp0:Int64}',
        parameters: { qp0: 27 },
        positions: { qp0: 0 },
      },
    });
  });

  it('keeps the programs of a kept region until the region frees their chunk or the engine is disposed, and then leaves no listener on the region', () => {
    const kept = createRegionOf(false, true);
    using run = createRegionOf(false, false);
    const listeners = countDisposalListeners(kept);
    const { engine, executed } = countingEngine();
    const sql = 'SELECT id, age + 1 AS next FROM users WHERE age > 26';
    const statement = statementOf(kept, sql);
    const first = executed(statement);
    const second = executed(statement);
    // A record of a run's region keeps no program.
    const ofRun = statementOf(run, sql);
    const ofRunFirst = executed(ofRun);
    const ofRunSecond = executed(ofRun);

    kept.free(astChunkOf(statement.ast.root.offset));
    const rewritten = statementOf(kept, 'SELECT id FROM users WHERE age > 26');
    const afterFree = executed(rewritten);
    const keptAfterFree = executed(rewritten);
    const followed = { ...listeners };
    engine[Symbol.dispose]();
    const disposed = executed(rewritten);
    // The region outlives the engine and calls no listener of it.
    kept[Symbol.dispose]();

    expect({
      first: first.result,
      second: second.result,
      third: afterFree.result,
      lowered: {
        kept: [first.lowered, second.lowered],
        ofRun: [ofRunFirst.lowered, ofRunSecond.lowered],
        afterFree: [afterFree.lowered, keptAfterFree.lowered],
        disposed: disposed.lowered,
      },
      followed,
      listeners,
    }).toEqual({
      first: {
        mode: 'inline',
        columns: [
          { name: 'id', type: expect.any(String), nullable: true },
          { name: 'next', type: expect.any(String), nullable: true },
        ],
        rows: [
          { id: 1, next: 31n },
          { id: 3, next: 36n },
          { id: 4, next: 29n },
          { id: 5, next: 42n },
        ],
      },
      second: first.result,
      third: {
        mode: 'inline',
        columns: [{ name: 'id', type: expect.any(String), nullable: true }],
        rows: [{ id: 1 }, { id: 3 }, { id: 4 }, { id: 5 }],
      },
      lowered: {
        kept: [2, 0],
        ofRun: [2, 2],
        afterFree: [1, 0],
        disposed: 1,
      },
      // The engine subscribed once for the statements of the region, and its disposal removed the listener.
      followed: { added: 1, removed: 0, called: 0 },
      listeners: { added: 1, removed: 1, called: 0 },
    });
  });

  it('drops the programs of the region of a store when the store is disposed, without a later statement of the region', async () => {
    const store = (await createFrameFixture({})).store();
    // The kept region of the store's table, which the disposal of the store disposes.
    const { region } = store.interning.astWriter;
    const listeners = countDisposalListeners(region);
    const { executed } = countingEngine();
    const statement = statementOf(region, 'SELECT id, age + 1 AS next FROM users WHERE age > 26');
    // A copy of the region under the region's ID, which stays readable after the disposal. The
    // engine files its programs by region ID, so a statement of the copy plans with the programs
    // of the region for as long as the engine keeps them.
    using copy = adoptRegion(
      region.id,
      true,
      regionBuffers(region).map((buffer) => new Uint8Array(buffer).slice().buffer),
    );
    const ofCopy: InMemoryEngineStatement<ClickHouseEngineSettings> = {
      ast: {
        ...statement.ast,
        root: new ASTFragment(copy, statement.ast.root.offset),
        regions: [copy],
      },
      settings,
    };
    const first = executed(statement);
    const kept = executed(ofCopy);
    // The owner of the store tells the engine nothing: the region calls the engine's listener.
    store.dispose();
    const called = { ...listeners };
    // The copy shows what the engine kept at the disposal: its statement plans every record again.
    const afterDisposal = executed(ofCopy);
    const again = executed(ofCopy);

    expect({
      disposed: region.disposed,
      rows: (first.result as { rows: unknown[] }).rows.length,
      results: [kept.result, afterDisposal.result, again.result],
      lowered: [first.lowered, kept.lowered, afterDisposal.lowered, again.lowered],
      called,
    }).toEqual({
      disposed: true,
      rows: 4,
      results: [first.result, first.result, first.result],
      lowered: [2, 0, 2, 0],
      called: { added: 1, removed: 0, called: 1 },
    });
  });

  it('throws when the signal is aborted before planning or rendering', () => {
    using region = createRegionOf(false, false);
    const engine = new CallingThreadInMemoryEngine({
      dialect: CLICKHOUSE_STATEMENT_AST,
      rules: RULES,
    });
    const statement = statementOf(region, 'SELECT id FROM users');
    controller.abort();
    expect(() =>
      engine.execute(statement, tables, { signal, lifetime: null, resultSize: null }),
    ).toThrow(signal.reason as Error);
    expect(() => engine.render(statement.ast, { pretty: false, signal })).toThrow(
      signal.reason as Error,
    );
  });
});

describe('the kept plans of a statement on the calling thread', () => {
  const signal = new AbortController().signal;
  let counts: NodeCounts;
  beforeEach(() => {
    counts = new NodeCounts();
    enableNodeAccounting(counts);
  });
  afterEach(() => {
    disableNodeAccounting();
  });

  function engineOf() {
    return new CallingThreadInMemoryEngine({ dialect: CLICKHOUSE_STATEMENT_AST, rules: RULES });
  }

  /** `statement` with the parameter values `values`, in the order of its names. */
  function withValues(
    statement: InMemoryEngineStatement<ClickHouseEngineSettings>,
    values: readonly unknown[],
  ): InMemoryEngineStatement<ClickHouseEngineSettings> {
    return { ...statement, ast: { ...statement.ast, parameters: values } };
  }

  /** The rows of an execution, and the engine counts of the execution. */
  function executed(
    engine: CallingThreadInMemoryEngine<ClickHouseEngineSettings>,
    statement: InMemoryEngineStatement<ClickHouseEngineSettings>,
    inputs: ReadonlyMap<string, Table>,
  ) {
    const result = engine
      .execute(statement, inputs, { signal, lifetime: null, resultSize: null })
      .run() as InMemoryRunResult;
    return {
      rows: isInMemoryRefusal(result) ? { refused: result.refused.keyword } : result.toRecords(),
      counts: counts.engine.take(),
    };
  }

  /**
   * The rows of an execution, and what the engine did for it: plannings, the
   * plannings it kept, and the kept plannings it used.
   */
  function run(
    engine: CallingThreadInMemoryEngine<ClickHouseEngineSettings>,
    statement: InMemoryEngineStatement<ClickHouseEngineSettings>,
    inputs: ReadonlyMap<string, Table> = tables,
  ) {
    const {
      rows,
      counts: { plannings, keptPlans },
    } = executed(engine, statement, inputs);
    return {
      rows,
      work: [
        `planned ${plannings.total}`,
        `kept ${keptPlans.plannings}`,
        `used ${keptPlans.planningUses}`,
      ].join(', '),
    };
  }

  it('plans once for executions whose values plan the same way, each with its own values', () => {
    using kept = createRegionOf(false, true);
    const engine = engineOf();
    const statement = statementOf(
      kept,
      'SELECT id, age + {step:Int64} AS next FROM users WHERE age > {low:Int64}',
      { step: 2, low: 27 },
    );
    const all = [
      { id: 1, next: 32n },
      { id: 3, next: 37n },
      { id: 4, next: 30n },
      { id: 5, next: 43n },
    ];
    expect([
      run(engine, statement),
      run(engine, withValues(statement, [10, 30])),
      run(engine, withValues(statement, [2, 27])),
    ]).toEqual([
      { rows: all, work: 'planned 1, kept 1, used 0' },
      {
        rows: [
          { id: 3, next: 45n },
          { id: 5, next: 51n },
        ],
        work: 'planned 0, kept 0, used 1',
      },
      { rows: all, work: 'planned 0, kept 0, used 1' },
    ]);
  });

  it('shares a planning among the numbers of a Float64 parameter, and keeps another for integer text that types from its value', () => {
    using kept = createRegionOf(false, true);
    const engine = engineOf();
    // The driver writes a `Float64` value into the text, so its number text types the hole.
    const statement = statementOf(
      kept,
      'SELECT id, age * {w:Float64} AS scaled FROM users WHERE id < 3',
      { w: 2 },
    );
    expect(
      [2, 300, 2.5, '2.0', '2', 7].map((w) => run(engine, withValues(statement, [w]))),
    ).toEqual([
      // A number is written as float text, a `Float64` whatever its value is.
      {
        rows: [
          { id: 1, scaled: 60 },
          { id: 2, scaled: 50 },
        ],
        work: 'planned 1, kept 1, used 0',
      },
      {
        rows: [
          { id: 1, scaled: 9000 },
          { id: 2, scaled: 7500 },
        ],
        work: 'planned 0, kept 0, used 1',
      },
      {
        rows: [
          { id: 1, scaled: 75 },
          { id: 2, scaled: 62.5 },
        ],
        work: 'planned 0, kept 0, used 1',
      },
      // Number text with a fraction is a `Float64`.
      {
        rows: [
          { id: 1, scaled: 60 },
          { id: 2, scaled: 50 },
        ],
        work: 'planned 0, kept 0, used 1',
      },
      // Integer text types from its value: a `UInt8`.
      {
        rows: [
          { id: 1, scaled: 60n },
          { id: 2, scaled: 50n },
        ],
        work: 'planned 1, kept 1, used 0',
      },
      {
        rows: [
          { id: 1, scaled: 210 },
          { id: 2, scaled: 175 },
        ],
        work: 'planned 0, kept 0, used 1',
      },
    ]);
  });

  it('shares a planning between integers whose values give their types', () => {
    using kept = createRegionOf(false, true);
    const engine = engineOf();
    // The driver writes an integer value into the text as integer text, which types by its magnitude.
    const statement = statementOf(
      kept,
      'SELECT id, age * {w:Int64} AS scaled FROM users WHERE id < 3',
      { w: 2 },
    );
    expect([2, 300].map((w) => run(engine, withValues(statement, [w])))).toEqual([
      {
        rows: [
          { id: 1, scaled: 60n },
          { id: 2, scaled: 50n },
        ],
        work: 'planned 1, kept 1, used 0',
      },
      // A `UInt16`.
      {
        rows: [
          { id: 1, scaled: 9000n },
          { id: 2, scaled: 7500n },
        ],
        work: 'planned 0, kept 0, used 1',
      },
    ]);
  });

  it('keeps the refusal of a planning for the values that plan the same way', () => {
    using kept = createRegionOf(false, true);
    const engine = engineOf();
    const statement = statementOf(kept, 'SELECT id FROM users ORDER BY id LIMIT {n:Int64}', {
      n: 2,
    });
    expect([2, 3, -1, -5, 1].map((n) => run(engine, withValues(statement, [n])))).toEqual([
      { rows: [{ id: 1 }, { id: 2 }], work: 'planned 1, kept 1, used 0' },
      { rows: [{ id: 1 }, { id: 2 }, { id: 3 }], work: 'planned 0, kept 0, used 1' },
      // A value that is no row count.
      { rows: { refused: 'row_count_parameter' }, work: 'planned 1, kept 1, used 0' },
      { rows: { refused: 'row_count_parameter' }, work: 'planned 0, kept 0, used 1' },
      { rows: [{ id: 1 }], work: 'planned 0, kept 0, used 1' },
    ]);
  });

  it("types a kept plan against the schemas of each execution's inputs", () => {
    using kept = createRegionOf(false, true);
    const engine = engineOf();
    const statement = statementOf(kept, 'SELECT id, age + 1 AS next FROM users WHERE id < 3');
    const floats = new Map([
      [
        'users',
        Table.fromArrays({ id: [1, 2, 3], age: [1.5, 2.5, 3.5] }, { types: { id: int32() } }),
      ],
    ]);
    const ofIntegers = [
      { id: 1, next: 31n },
      { id: 2, next: 26n },
    ];
    const ofFloats = [
      { id: 1, next: 2.5 },
      { id: 2, next: 3.5 },
    ];
    expect([
      run(engine, statement),
      run(engine, statement, floats),
      run(engine, statement),
      run(engine, statement, floats),
    ]).toEqual([
      { rows: ofIntegers, work: 'planned 1, kept 1, used 0' },
      { rows: ofFloats, work: 'planned 0, kept 0, used 1' },
      { rows: ofIntegers, work: 'planned 0, kept 0, used 1' },
      { rows: ofFloats, work: 'planned 0, kept 0, used 1' },
    ]);
  });

  it('runs a kept plan over inputs of other sizes and dictionaries without the rows of an earlier execution', () => {
    using kept = createRegionOf(false, true);
    const engine = engineOf();
    const statement = statementOf(
      kept,
      "SELECT name, concat(name, '!') AS loud, count() OVER (PARTITION BY name) AS n FROM users WHERE team = {team:Int64} ORDER BY name",
      { team: 1 },
    );
    const inputOf = (names: string[], teams: number[]) =>
      new Map([
        [
          'users',
          Table.fromArrays(
            { name: names, team: teams },
            { types: { name: dictionary(utf8()), team: int32() } },
          ),
        ],
      ]);
    const large = inputOf(
      ['a', 'b', 'c', 'd', 'e', 'f', 'a', 'b', 'c', 'd'],
      [1, 1, 1, 1, 1, 1, 1, 1, 2, 2],
    );
    const small = inputOf(['z', 'y', 'z'], [1, 2, 1]);
    expect([
      run(engine, statement, large),
      run(engine, statement, small),
      run(engine, withValues(statement, [2]), large),
      run(engine, withValues(statement, [3]), small),
    ]).toEqual([
      {
        rows: [
          { name: 'a', loud: 'a!', n: 2n },
          { name: 'a', loud: 'a!', n: 2n },
          { name: 'b', loud: 'b!', n: 2n },
          { name: 'b', loud: 'b!', n: 2n },
          { name: 'c', loud: 'c!', n: 1n },
          { name: 'd', loud: 'd!', n: 1n },
          { name: 'e', loud: 'e!', n: 1n },
          { name: 'f', loud: 'f!', n: 1n },
        ],
        work: 'planned 1, kept 1, used 0',
      },
      {
        rows: [
          { name: 'z', loud: 'z!', n: 2n },
          { name: 'z', loud: 'z!', n: 2n },
        ],
        work: 'planned 0, kept 0, used 1',
      },
      {
        rows: [
          { name: 'c', loud: 'c!', n: 1n },
          { name: 'd', loud: 'd!', n: 1n },
        ],
        work: 'planned 0, kept 0, used 1',
      },
      { rows: [], work: 'planned 0, kept 0, used 1' },
    ]);
  });

  /**
   * The rows of an execution and the specialized plans the engine cached and
   * used for it. The rows must equal those of a new engine, which
   * specializes the plan for the execution.
   */
  function specialized(
    engine: CallingThreadInMemoryEngine<ClickHouseEngineSettings>,
    statement: InMemoryEngineStatement<ClickHouseEngineSettings>,
    inputs: ReadonlyMap<string, Table> = tables,
  ) {
    const {
      rows,
      counts: { plannings, keptPlans },
    } = executed(engine, statement, inputs);
    using fresh = engineOf();
    expect(executed(fresh, statement, inputs).rows).toEqual(rows);
    return {
      rows,
      work: [
        `planned ${plannings.total}`,
        `typed ${keptPlans.cachedPlans}`,
        `reused ${keptPlans.cachedPlanHits}`,
      ].join(', '),
    };
  }

  it('types a kept planning once for inputs of one schema and parameter values of the same types', () => {
    using kept = createRegionOf(false, true);
    const engine = engineOf();
    const statement = statementOf(
      kept,
      'SELECT id, age + {step:Int64} AS next FROM users WHERE age > {low:Int64}',
      { step: 2, low: 27 },
    );
    expect([
      specialized(engine, statement),
      specialized(engine, withValues(statement, [10, 30])),
    ]).toEqual([
      {
        rows: [
          { id: 1, next: 32n },
          { id: 3, next: 37n },
          { id: 4, next: 30n },
          { id: 5, next: 43n },
        ],
        work: 'planned 1, typed 1, reused 0',
      },
      {
        rows: [
          { id: 3, next: 45n },
          { id: 5, next: 51n },
        ],
        work: 'planned 0, typed 0, reused 1',
      },
    ]);
  });

  it('types a kept planning again for a number whose value gives it another type', () => {
    using kept = createRegionOf(false, true);
    const engine = engineOf();
    const statement = statementOf(
      kept,
      'SELECT id, age * {w:UInt32} AS scaled FROM users WHERE id < 3',
      { w: 12 },
    );
    // Integer text has the type of its value: a `UInt8`, a `UInt16`, a `UInt32`, and a `UInt8` again.
    expect(
      [12, 300, 70000, 13].map((w) => specialized(engine, withValues(statement, [w]))),
    ).toEqual([
      {
        rows: [
          { id: 1, scaled: 360n },
          { id: 2, scaled: 300n },
        ],
        work: 'planned 1, typed 1, reused 0',
      },
      {
        rows: [
          { id: 1, scaled: 9000n },
          { id: 2, scaled: 7500n },
        ],
        work: 'planned 0, typed 1, reused 0',
      },
      {
        rows: [
          { id: 1, scaled: 2100000n },
          { id: 2, scaled: 1750000n },
        ],
        work: 'planned 0, typed 1, reused 0',
      },
      {
        rows: [
          { id: 1, scaled: 390n },
          { id: 2, scaled: 325n },
        ],
        work: 'planned 0, typed 1, reused 0',
      },
    ]);
  });

  it('caches one specialized plan for each input schema that executions alternate between', () => {
    using kept = createRegionOf(false, true);
    const engine = engineOf();
    const statement = statementOf(kept, 'SELECT id, age + 1 AS next FROM users WHERE id < 3');
    const floats = new Map([
      [
        'users',
        Table.fromArrays({ id: [1, 2, 3], age: [1.5, 2.5, 3.5] }, { types: { id: int32() } }),
      ],
    ]);
    const ofIntegers = [
      { id: 1, next: 31n },
      { id: 2, next: 26n },
    ];
    const ofFloats = [
      { id: 1, next: 2.5 },
      { id: 2, next: 3.5 },
    ];
    expect([
      specialized(engine, statement),
      specialized(engine, statement, floats),
      specialized(engine, statement),
      specialized(engine, statement, floats),
    ]).toEqual([
      { rows: ofIntegers, work: 'planned 1, typed 1, reused 0' },
      { rows: ofFloats, work: 'planned 0, typed 1, reused 0' },
      { rows: ofIntegers, work: 'planned 0, typed 0, reused 1' },
      { rows: ofFloats, work: 'planned 0, typed 0, reused 1' },
    ]);
  });

  it('uses the cached plan of equal input schemas that are different objects', () => {
    using kept = createRegionOf(false, true);
    const engine = engineOf();
    const statement = statementOf(kept, 'SELECT id FROM users WHERE id < 3');
    // A dictionary of lists gets a new descriptor, so every table with one gets a new schema object.
    const inputOf = () => {
      const type = dictionary(list(utf8()));
      return new Map([
        [
          'users',
          Table.fromArrow(
            new ArrowTable(
              {
                fields: [field('id', int32(), false), field('tags', type, false)],
                metadata: new Map(),
              },
              [columnFromArray([1, 2, 3], int32()), columnFromArray([['a'], ['b'], []], type)],
            ),
          ),
        ],
      ]);
    };
    const first = inputOf();
    const second = inputOf();
    const rows = [{ id: 1 }, { id: 2 }];
    expect({
      same: first.get('users')!.getSchema() === second.get('users')!.getSchema(),
      runs: [
        specialized(engine, statement, first),
        specialized(engine, statement, second),
        specialized(engine, statement, first),
      ],
    }).toEqual({
      same: false,
      runs: [
        { rows, work: 'planned 1, typed 1, reused 0' },
        { rows, work: 'planned 0, typed 0, reused 1' },
        { rows, work: 'planned 0, typed 0, reused 1' },
      ],
    });
  });

  it('uses one cached plan for input schemas that differ in a column the plan does not read', () => {
    using kept = createRegionOf(false, true);
    const engine = engineOf();
    const statement = statementOf(kept, 'SELECT id, age + 1 AS next FROM users WHERE id < 3');
    const usersOf = (columns: Record<string, unknown[]>) =>
      new Map([['users', Table.fromArrays(columns, { types: { id: int32(), age: int32() } })]]);
    const id = [1, 2, 3];
    const age = [30, 25, 35];
    // Each input has the columns the plan reads at other positions.
    const first = usersOf({ id, age, note_a: ['x', 'y', 'z'] });
    const second = usersOf({ note_b: [1.5, 2.5, 3.5], id, age });
    const third = usersOf({ age, note_c: ['x', 'y', 'z'], id });
    const rows = [
      { id: 1, next: 31n },
      { id: 2, next: 26n },
    ];
    expect(
      [first, second, third, first].map((inputs) => specialized(engine, statement, inputs)),
    ).toEqual([
      { rows, work: 'planned 1, typed 1, reused 0' },
      { rows, work: 'planned 0, typed 0, reused 1' },
      { rows, work: 'planned 0, typed 0, reused 1' },
      { rows, work: 'planned 0, typed 0, reused 1' },
    ]);
  });

  it('types a kept planning for each schema of an input whose columns a star reads', () => {
    using kept = createRegionOf(false, true);
    const engine = engineOf();
    const star = statementOf(kept, 'SELECT * FROM teams WHERE id < 2');
    const withNote = new Map([
      [
        'teams',
        Table.fromArrays(
          { id: [1, 2], title: ['core', 'data'], note: ['x', 'y'] },
          { types: { id: int32(), title: utf8() } },
        ),
      ],
    ]);
    expect([
      specialized(engine, star),
      specialized(engine, star, withNote),
      specialized(engine, star),
    ]).toEqual([
      { rows: [{ id: 1, title: 'core' }], work: 'planned 1, typed 1, reused 0' },
      { rows: [{ id: 1, title: 'core', note: 'x' }], work: 'planned 0, typed 1, reused 0' },
      { rows: [{ id: 1, title: 'core' }], work: 'planned 0, typed 0, reused 1' },
    ]);
  });

  it('uses one cached plan of a join for inputs that differ in a column the statement does not name', () => {
    using kept = createRegionOf(false, true);
    const engine = engineOf();
    const join = statementOf(
      kept,
      'SELECT users.id AS id, title FROM users JOIN teams ON users.team = teams.id WHERE users.id < 2',
    );
    const teamsOf = (columns: Record<string, unknown[]>) =>
      Table.fromArrays(columns, { types: { id: int32(), title: utf8() } });
    const id = [1, 2];
    const title = ['core', 'data'];
    // The second and third inputs have the named columns at other positions.
    const withNote = new Map([
      ['users', users],
      ['teams', teamsOf({ note: ['x', 'y'], id, title })],
    ]);
    const withOther = new Map([
      ['users', users],
      ['teams', teamsOf({ title, other: [1.5, 2.5], id })],
    ]);
    const rows = [{ id: 1, title: 'core' }];
    expect(
      [tables, withNote, withOther, tables].map((inputs) => specialized(engine, join, inputs)),
    ).toEqual([
      { rows, work: 'planned 1, typed 1, reused 0' },
      { rows, work: 'planned 0, typed 0, reused 1' },
      { rows, work: 'planned 0, typed 0, reused 1' },
      { rows, work: 'planned 0, typed 0, reused 1' },
    ]);
  });

  it('keeps the rows of a join side none of whose columns the statement names', () => {
    using kept = createRegionOf(false, true);
    const engine = engineOf();
    const join = statementOf(kept, 'SELECT title FROM users CROSS JOIN teams ORDER BY title');
    const titles = (title: string) => Array.from({ length: 5 }, () => ({ title }));
    expect(specialized(engine, join)).toEqual({
      rows: [...titles('core'), ...titles('data')],
      work: 'planned 1, typed 1, reused 0',
    });
  });

  it('types a join again for a side that gains columns after an input without columns', () => {
    using kept = createRegionOf(false, true);
    const engine = engineOf();
    const count = statementOf(kept, 'SELECT count() AS n FROM users CROSS JOIN teams');
    const title = statementOf(kept, 'SELECT title FROM users CROSS JOIN teams ORDER BY title');
    // A table without columns has no rows.
    const empty = new Map([
      ['users', Table.fromArrays({})],
      ['teams', teams],
    ]);
    const titles = (name: string) => Array.from({ length: 5 }, () => ({ title: name }));
    expect({
      count: [specialized(engine, count, empty), specialized(engine, count)],
      title: [specialized(engine, title, empty), specialized(engine, title)],
    }).toEqual({
      count: [
        { rows: [{ n: 0n }], work: 'planned 1, typed 1, reused 0' },
        { rows: [{ n: 10n }], work: 'planned 0, typed 1, reused 0' },
      ],
      title: [
        { rows: [], work: 'planned 1, typed 1, reused 0' },
        { rows: [...titles('core'), ...titles('data')], work: 'planned 0, typed 1, reused 0' },
      ],
    });
  });

  it('types a join again for an input that gains a column the statement names', () => {
    using kept = createRegionOf(false, true);
    const engine = engineOf();
    const join = statementOf(
      kept,
      'SELECT users.id AS id, title FROM users JOIN teams ON users.team = teams.id WHERE users.id < 2',
    );
    // `title` names a column of both sides for these inputs.
    const ambiguous = new Map([
      [
        'users',
        Table.fromArrays(
          { id: [1], team: [1], title: ['lead'] },
          { types: { id: int32(), team: int32(), title: utf8() } },
        ),
      ],
      ['teams', teams],
    ]);
    expect([
      specialized(engine, join),
      specialized(engine, join, ambiguous),
      specialized(engine, join),
    ]).toEqual([
      { rows: [{ id: 1, title: 'core' }], work: 'planned 1, typed 1, reused 0' },
      { rows: { refused: 'ambiguous_column' }, work: 'planned 0, typed 0, reused 0' },
      { rows: [{ id: 1, title: 'core' }], work: 'planned 0, typed 0, reused 1' },
    ]);
  });

  it('reuses a kept planning for other values of the parameters of an IN list', () => {
    using kept = createRegionOf(false, true);
    const engine = engineOf();
    const statement = statementOf(
      kept,
      'SELECT id FROM users WHERE id IN ({a:Int32}, {b:Int32}, 5) ORDER BY id',
      { a: 1, b: 2 },
    );
    expect([
      specialized(engine, statement),
      specialized(engine, withValues(statement, [3, 4])),
      specialized(engine, withValues(statement, [1, 2])),
      specialized(engine, withValues(statement, [4, 3])),
    ]).toEqual([
      { rows: [{ id: 1 }, { id: 2 }, { id: 5 }], work: 'planned 1, typed 1, reused 0' },
      { rows: [{ id: 3 }, { id: 4 }, { id: 5 }], work: 'planned 0, typed 0, reused 1' },
      { rows: [{ id: 1 }, { id: 2 }, { id: 5 }], work: 'planned 0, typed 0, reused 1' },
      { rows: [{ id: 3 }, { id: 4 }, { id: 5 }], work: 'planned 0, typed 0, reused 1' },
    ]);
  });

  it('reuses a kept planning for IN items whose values have other integer widths', () => {
    using kept = createRegionOf(false, true);
    const engine = engineOf();
    const statement = statementOf(
      kept,
      'SELECT id FROM users WHERE id IN ({a:Int32}, {b:Int32}) ORDER BY id',
      { a: 1, b: 2 },
    );
    // 1 types as a `UInt8`, 300 as a `UInt16`, 70000 as a `UInt32` and -1 as an `Int8`.
    expect(
      [
        [1, 2],
        [300, 2],
        [70000, 4],
        [-1, 3],
      ].map((values) => specialized(engine, withValues(statement, values))),
    ).toEqual([
      { rows: [{ id: 1 }, { id: 2 }], work: 'planned 1, typed 1, reused 0' },
      { rows: [{ id: 2 }], work: 'planned 0, typed 0, reused 1' },
      { rows: [{ id: 4 }], work: 'planned 0, typed 0, reused 1' },
      { rows: [{ id: 3 }], work: 'planned 0, typed 0, reused 1' },
    ]);
  });

  it('types a kept planning again for an IN item whose width another expression reads', () => {
    using kept = createRegionOf(false, true);
    const engine = engineOf();
    const statement = statementOf(
      kept,
      'SELECT id, id + {a:Int32} AS next FROM users WHERE id IN ({a:Int32}, 2) ORDER BY id',
      { a: 1 },
    );
    expect([1, 300, 1].map((a) => specialized(engine, withValues(statement, [a])))).toEqual([
      {
        rows: [
          { id: 1, next: 2n },
          { id: 2, next: 3n },
        ],
        work: 'planned 1, typed 1, reused 0',
      },
      { rows: [{ id: 2, next: 302n }], work: 'planned 0, typed 1, reused 0' },
      {
        rows: [
          { id: 1, next: 2n },
          { id: 2, next: 3n },
        ],
        work: 'planned 0, typed 1, reused 0',
      },
    ]);
  });

  it('uses one cached plan for every value of a JSON key or a slice offset that is a parameter', () => {
    using kept = createRegionOf(false, true);
    const engine = engineOf();
    const inputs = new Map([
      [
        'events',
        Table.fromArrays(
          {
            id: [1, 2, 3],
            body: ['{"a":"x","b":{"c":"y","d":"w"}}', '{"a":"z","b":{"c":"v"}}', 'not json'],
            hops: [[1, 2, 3], [4], []],
          },
          { types: { id: int32(), body: utf8(), hops: list(int32()) } },
        ),
      ],
    ]);
    const key = statementOf(
      kept,
      'SELECT id, JSONExtractString(body, {key:String}) AS v FROM events ORDER BY id',
      { key: 'a' },
    );
    const nested = statementOf(
      kept,
      "SELECT id, JSONExtractString(body, 'b', {key:String}) AS v FROM events ORDER BY id",
      { key: 'c' },
    );
    const slice = statementOf(
      kept,
      'SELECT id, arraySlice(hops, {offset:Int64}) AS v FROM events ORDER BY id',
      { offset: 2 },
    );
    /** The `v` of each row of an execution with `values`, and the plan work it took. */
    const run = (
      statement: InMemoryEngineStatement<ClickHouseEngineSettings>,
      values: readonly unknown[],
    ) => {
      const { rows, work } = specialized(engine, withValues(statement, values), inputs);
      return {
        values: Array.isArray(rows)
          ? rows.map(({ v }) => (typeof v === 'string' ? v : Array.from(v as ArrayLike<unknown>)))
          : rows,
        work,
      };
    };
    expect({
      key: [run(key, ['a']), run(key, ['missing'])],
      nested: [run(nested, ['c']), run(nested, ['d'])],
      // Integer text has the type of its value, `UInt8` for 2 and `Int8` for -1; the
      // slice rule reads only the kind of the offset's type.
      slice: [2, 1, 0, -1, -2].map((offset) => run(slice, [offset])),
    }).toEqual({
      key: [
        { values: ['x', 'z', ''], work: 'planned 1, typed 1, reused 0' },
        { values: ['', '', ''], work: 'planned 0, typed 0, reused 1' },
      ],
      nested: [
        { values: ['y', 'v', ''], work: 'planned 1, typed 1, reused 0' },
        { values: ['w', '', ''], work: 'planned 0, typed 0, reused 1' },
      ],
      slice: [
        { values: [[2, 3], [], []], work: 'planned 1, typed 1, reused 0' },
        { values: [[1, 2, 3], [4], []], work: 'planned 0, typed 0, reused 1' },
        { values: [[], [], []], work: 'planned 0, typed 0, reused 1' },
        { values: [[3], [4], []], work: 'planned 0, typed 0, reused 1' },
        { values: [[2, 3], [4], []], work: 'planned 0, typed 0, reused 1' },
      ],
    });
  });

  it('types a kept planning again when a parameter that a type rule reads as an option changes', () => {
    using kept = createRegionOf(false, true);
    const engine = engineOf();
    const statement = statementOf(
      kept,
      'SELECT id, fromUnixTimestamp64Milli(age, {tz:String}) AS t FROM users WHERE id < 2',
      { tz: 'UTC' },
    );
    expect([
      specialized(engine, statement),
      specialized(engine, withValues(statement, ['UTC'])),
      specialized(engine, withValues(statement, ['Europe/Amsterdam'])),
    ]).toEqual([
      { rows: [{ id: 1, t: 30 }], work: 'planned 1, typed 1, reused 0' },
      { rows: [{ id: 1, t: 30 }], work: 'planned 0, typed 0, reused 1' },
      { rows: [{ id: 1, t: 30 }], work: 'planned 0, typed 1, reused 0' },
    ]);
  });

  it('caches no specialized plan for a statement of a run region', () => {
    using region = createRegionOf(false, false);
    const engine = engineOf();
    const statement = statementOf(region, 'SELECT id FROM users WHERE age > {low:Int64}', {
      low: 30,
    });
    expect([specialized(engine, statement), specialized(engine, statement)]).toEqual([
      { rows: [{ id: 3 }, { id: 5 }], work: 'planned 1, typed 0, reused 0' },
      { rows: [{ id: 3 }, { id: 5 }], work: 'planned 1, typed 0, reused 0' },
    ]);
  });

  it('keeps no plans for a statement of a run region', () => {
    using region = createRegionOf(false, false);
    const engine = engineOf();
    const statement = statementOf(region, 'SELECT id FROM users WHERE age > {low:Int64}', {
      low: 30,
    });
    expect([run(engine, statement), run(engine, statement)]).toEqual([
      { rows: [{ id: 3 }, { id: 5 }], work: 'planned 1, kept 0, used 0' },
      { rows: [{ id: 3 }, { id: 5 }], work: 'planned 1, kept 0, used 0' },
    ]);
  });

  it('plans again after the region frees the chunk of the root or is disposed', () => {
    const kept = createRegionOf(false, true);
    const engine = engineOf();
    const statement = statementOf(kept, 'SELECT id FROM users WHERE age > 30');
    const first = [run(engine, statement), run(engine, statement)];
    kept.free(astChunkOf(statement.ast.root.offset));
    // A statement that the region writes into the freed chunk.
    const rewritten = statementOf(kept, 'SELECT name FROM users WHERE age > 30');
    const afterFree = [run(engine, rewritten), run(engine, rewritten)];
    // A copy of the region under its ID, which stays readable after the disposal of the region.
    using copy = adoptRegion(
      kept.id,
      true,
      regionBuffers(kept).map((buffer) => new Uint8Array(buffer).slice().buffer),
    );
    const ofCopy: InMemoryEngineStatement<ClickHouseEngineSettings> = {
      ast: {
        ...rewritten.ast,
        root: new ASTFragment(copy, rewritten.ast.root.offset),
        regions: [copy],
      },
      settings,
    };
    const beforeDisposal = run(engine, ofCopy);
    kept[Symbol.dispose]();
    const afterDisposal = [run(engine, ofCopy), run(engine, ofCopy)];
    engine[Symbol.dispose]();

    const names = [{ name: 'charlie' }, { name: 'eve' }];
    expect({
      first,
      sameChunk: astChunkOf(rewritten.ast.root.offset) === astChunkOf(statement.ast.root.offset),
      afterFree,
      beforeDisposal,
      afterDisposal,
    }).toEqual({
      first: [
        { rows: [{ id: 3 }, { id: 5 }], work: 'planned 1, kept 1, used 0' },
        { rows: [{ id: 3 }, { id: 5 }], work: 'planned 0, kept 0, used 1' },
      ],
      sameChunk: true,
      afterFree: [
        { rows: names, work: 'planned 1, kept 1, used 0' },
        { rows: names, work: 'planned 0, kept 0, used 1' },
      ],
      // The engine files plans by region ID, so the copy's statement uses the plans of the region.
      beforeDisposal: { rows: names, work: 'planned 0, kept 0, used 1' },
      afterDisposal: [
        { rows: names, work: 'planned 1, kept 1, used 0' },
        { rows: names, work: 'planned 0, kept 0, used 1' },
      ],
    });
  });
});
