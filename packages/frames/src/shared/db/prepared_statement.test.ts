import { describe, expect, it } from 'vitest';
import { clickhouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import { printASTText } from '@noemata/clickhouse-sql/print_ast.ts';
import type { QueryInterningTable } from '@noemata/sql/query_interning_table.ts';
import { q, type QueryNode } from '@noemata/sql/query_node.ts';
import {
  bindMockStatement,
  MOCK_COMPILER,
} from '../blocks/nodes/testing/create_mock_db_runtime.ts';
import { discovered, TEST_COMPILER_DRIVER } from '../testing/compile_view.ts';
import { TEST_NODE_HOST } from '../testing/test_node_host.ts';
import { emptyViewInstance } from '../view/model/view_instance_node.ts';
import { CompileReads } from './compile_reads.ts';
import type { PlanDriver } from './engine_plan.ts';
import type { PlanExecution } from './plan_execution.ts';
import { ExecutionRegions } from './execution_regions.ts';
import type { DBQueryContext } from './frame_runtime.ts';
import { planId } from './plan_id.ts';
import { PreparedStatement } from './prepared_statement.ts';
import { compiledStatementOf as compiled } from './testing/compiled_statement.ts';
import { ViewCompiler } from './view_compiler.ts';

const u = q.uncached;

const clickhouse: PlanDriver = {
  queryDialect: clickhouseDialect,
  render: (node, options) => clickhouseDialect.render(node, options),
  bind: bindMockStatement,
};

const instance = emptyViewInstance(TEST_NODE_HOST);

/** The reads of a compile by `compiler` that read the root level of `root` and nothing else. */
function readsOf(compiler: ViewCompiler, root: DBQueryContext): CompileReads {
  const plan = compiler.planCompilation(instance, root);
  plan.level(plan.root, true);
  return CompileReads.of(plan)!;
}

/** A store table and a preparation of `node` in it, with the compile's values `parameters`. */
function store() {
  const table = q.table();
  const region = table.astWriter.region;
  const regions = new ExecutionRegions();
  const prepare = (
    node: QueryNode,
    options: {
      parameters?: Record<string, unknown>;
      root?: DBQueryContext;
      own?: ReadonlySet<string>;
      compiler?: ViewCompiler;
      interning?: QueryInterningTable;
    } = {},
  ) => {
    const compiler = options.compiler ?? MOCK_COMPILER;
    return PreparedStatement.prepare(
      { driver: clickhouse, compiler, regions },
      compiled(node, options.parameters ?? {}, options.interning ?? table),
      readsOf(compiler, options.root ?? {}),
      instance,
      options.own ?? new Set(),
    );
  };
  return { table, region, regions, prepare };
}

/** `SELECT name FROM plans WHERE id > <bound>`, a literal slot value that prints as the placeholder of its position. */
const template = q.template('statement', { bound: 'number' }, (slots, tq) =>
  tq.select({
    items: [tq.selectItem(tq.ident('name'))],
    from: tq.ident('plans'),
    where: tq.binary(tq.ident('id'), { greater_than: {} }, slots.bound),
  }),
);
const bounded = (bound: number) => template.bind({ bound: u.number(bound) });

/** `SELECT name FROM plans WHERE ts > {_time_start:Int64} AND zone = {Zone:String}` */
const windowed = (): QueryNode =>
  u.select({
    items: [u.selectItem(u.ident('name'))],
    from: u.ident('plans'),
    where: u.syntax.expression('ts > {_time_start:Int64} AND zone = {Zone:String}'),
  });

/** The text, positions and parameters of `execution` with the values of `statement`, after which it disposes the execution. */
function printedAST(execution: PlanExecution, statement: PreparedStatement) {
  using opened = execution;
  const printed = printASTText(opened.ast(statement.values));
  return printed;
}

/** The name of the error that `read` throws, or `none`. */
function thrown(read: () => unknown): string {
  try {
    read();
    return 'none';
  } catch (error) {
    return error instanceof Error ? error.name : String(error);
  }
}

describe('PreparedStatement', () => {
  it('shares the kept statement of one root hash, writes nothing for a hit, and reads one text for every plan', () => {
    const { table, region, regions, prepare } = store();
    const three = prepare(bounded(3));
    const point = region.writePoint;
    const bytes = region.bytes;
    const four = prepare(bounded(4));
    using threeOpen = three.open(regions);
    using fourOpen = four.open(regions);
    const roots = [threeOpen.ast(three.values).root, fourOpen.ast(four.values).root];
    expect({
      shared: three.kept === four.kept,
      users: three.kept.users,
      writePoint: region.writePoint === point,
      bytes: region.bytes === bytes,
      root: roots[0] === roots[1] && roots[0] === three.kept.root,
      sql: [three.text().sql, four.text().sql],
      sameText: three.text() === four.text() && three.text() === three.kept.text(clickhouseDialect),
      values: [three.values, four.values],
      // Both run regions were released. Each execution holds the kept statement and the
      // template body that the same table keeps.
      open: table.openStatements,
    }).toEqual({
      shared: true,
      users: 2,
      writePoint: true,
      bytes: true,
      root: true,
      sql: [
        'SELECT name FROM plans WHERE id > {qp0:Float64}',
        'SELECT name FROM plans WHERE id > {qp0:Float64}',
      ],
      sameText: true,
      values: [['3'], ['4']],
      open: 4,
    });
    regions[Symbol.dispose]();
    table[Symbol.dispose]();
  });

  it('shares one shape among the prepared statements of a kept statement whose compiles read the same, and keeps its own otherwise', () => {
    const { table, prepare } = store();
    const other = new ViewCompiler(
      TEST_COMPILER_DRIVER,
      discovered(() => undefined),
    );
    const three = prepare(bounded(3));
    const four = prepare(bounded(4));
    const bounded5 = prepare(bounded(5), { root: { timerange: { start: 0, end: 60_000 } } });
    const otherCompiler = prepare(bounded(6), { compiler: other });
    expect({
      kept: [four, bounded5, otherCompiler].map((prepared) => prepared.kept === three.kept),
      shape: [four, bounded5, otherCompiler].map((prepared) => prepared.shape === three.shape),
      keptShape: three.kept.value === three.shape,
      id: three.id === planId(three.statementKey),
      keys: [three.key === four.key, three.key.startsWith(`${three.statementKey}.`)],
      // A statement without a `lookup` hole lists the shared empty positions.
      positions: three.kept.positions === four.kept.positions,
    }).toEqual({
      kept: [true, true, true],
      shape: [true, false, false],
      keptShape: true,
      id: true,
      keys: [false, true],
      positions: true,
    });
    table[Symbol.dispose]();
  });

  it('holds the constants of the workflow, and each occurrence fills the values of the root level and of its own parameters', () => {
    const { table, prepare } = store();
    const root = { timerange: { start: 1_000, end: 61_000 } };
    const prepared = prepare(windowed(), {
      parameters: { _time_start: 1_000, Zone: 'a' },
      root,
      own: new Set(['Zone']),
    });
    const later = prepared.occurrence({
      timerange: { start: 2_000, end: 62_000 },
      values: { Zone: 'b' },
    });
    expect({
      holes: prepared.holes,
      values: prepared.values,
      occurrence: {
        values: later.values,
        positions: later.positions,
        plan: later.plan === prepared,
      },
      holesOfShape: prepared.shape.occurrenceHoles,
      sql: prepared.text().sql,
    }).toEqual({
      holes: [
        { lookup: { name: '_time_start', type: 'Int64' } },
        { lookup: { name: 'Zone', type: 'String' } },
      ],
      values: [undefined, undefined],
      occurrence: { values: [2_000, 'b'], positions: { _time_start: 0, Zone: 1 }, plan: true },
      holesOfShape: [
        { name: '_time_start', position: 0, from: 'level' },
        { name: 'Zone', position: 1, from: 'own' },
      ],
      sql: 'SELECT name FROM plans WHERE ts > {qp0:Int64} AND zone = {qp1:String}',
    });
    table[Symbol.dispose]();
  });

  it('drops the kept statement when its last user is released, and composes and prints from the source tree after its release', () => {
    const { table, regions, prepare } = store();
    const three = prepare(bounded(3));
    const four = prepare(bounded(4));
    const unprinted = prepare(windowed());
    const printed = four.text().sql;
    const { kept } = three;
    const first = three.dropAST();
    const last = four.dropAST();
    unprinted.dropAST();
    const fromSource = unprinted.text().sql;
    // The statement left the table, so the next preparation of the structure copies it again.
    const five = prepare(bounded(5));
    // An execution of a released statement composes the source tree again in a run region.
    using reopened = three.open(regions);
    const { root } = reopened.ast(three.values);
    expect({
      first: first.length,
      last: last.length === kept.fragments.length && last.length > 0,
      again: five.kept !== kept,
      users: five.kept.users,
      live: [three.live, four.live, five.live],
      reopened: { kept: root === kept.root || root === five.kept.root, region: root.region.kept },
      // A statement that never printed composes its source tree again for a reader of its text.
      unprinted: fromSource === prepare(windowed()).text().sql && fromSource.length > 0,
      // The text that the kept statement printed before the release stays readable to each of its users.
      printed: [four.text().sql === printed, three.text().sql === printed],
    }).toEqual({
      first: 0,
      last: true,
      again: true,
      users: 1,
      live: [false, false, true],
      reopened: { kept: false, region: false },
      unprinted: true,
      printed: [true, true],
    });
    table[Symbol.dispose]();
  });

  it('keeps the fragments of a statement that its owner released readable until the execution that opened it is disposed', () => {
    const { table, regions, prepare } = store();
    const replaced = prepare(windowed());
    table.keepStatementAST(replaced);
    const execution = replaced.open(regions);
    const { root } = execution.ast(replaced.values);
    const listed = table.keptStatementCount;
    table.releaseStatementAST(replaced);
    const whileOpen = {
      listed: table.keptStatementCount,
      live: replaced.live,
      stale: root.stale,
      sql: clickhouseDialect.print(replaced.kept.composed(replaced.values)).sql,
    };
    execution[Symbol.dispose]();
    expect({ listed, whileOpen, staleAfterDispose: root.stale }).toEqual({
      listed: 1,
      whileOpen: {
        listed: 0,
        live: false,
        stale: false,
        sql: 'SELECT name FROM plans WHERE ts > {qp0:Int64} AND zone = {qp1:String}',
      },
      staleAfterDispose: true,
    });
    regions[Symbol.dispose]();
    table[Symbol.dispose]();
  });

  it('keeps statements of one root hash apart when unreadable text gives them other text holes', () => {
    const { table, prepare } = store();
    const unreadable = () =>
      u.select({
        items: [
          u.selectItem(u.syntax.expression({ sql: "f('{x:Int64}' {", parameters: { x: 2 } })),
        ],
        from: u.ident('t'),
      });
    const window = prepare(unreadable(), { parameters: { window: 7 } });
    const other = prepare(unreadable(), { parameters: { other: 7 } });
    const again = prepare(unreadable(), { parameters: { window: 8 } });
    expect({
      statementKey: window.statementKey === other.statementKey,
      shared: [window.kept === other.kept, window.kept === again.kept],
      holes: [window.holes, other.holes],
    }).toEqual({
      statementKey: true,
      shared: [false, true],
      holes: [
        [{ text: { name: 'x' } }, { text: { name: 'window' } }],
        [{ text: { name: 'x' } }, { text: { name: 'other' } }],
      ],
    });
    table[Symbol.dispose]();
  });

  it('composes the source tree of a released statement again with the holes of its kept statement', () => {
    const { table, regions, prepare } = store();
    const unreadable = () =>
      u.select({
        items: [
          u.selectItem(u.syntax.expression({ sql: "f('{x:Int64}' {", parameters: { x: 2 } })),
        ],
        from: u.ident('t'),
        where: u.syntax.expression('ts > {_time_start:Int64}'),
      });
    const twice = () =>
      u.select({
        items: [
          u.selectItem(u.syntax.expression({ sql: "f('{x:Int64}' {", parameters: { x: 2 } })),
          u.selectItem(u.syntax.expression({ sql: "g('{x:Int64}' {", parameters: { x: 3 } })),
        ],
        from: u.ident('t'),
      });
    const prepared = [
      prepare(windowed(), { parameters: { _time_start: 1_000, Zone: 'a' } }),
      // A compile value under the name of a value of the text takes a hole of its own when it differs.
      prepare(unreadable(), { parameters: { window: 7, x: 2, _time_start: 1_000 } }),
      prepare(unreadable(), { parameters: { window: 7, x: 3 } }),
      // Two values of the text under one name, and no compile value under it.
      prepare(twice(), { parameters: { window: 7 } }),
    ];
    /** The holes of the source tree of `statement` composed with `parameters`. */
    const holesWith = (
      statement: PreparedStatement,
      parameters: Record<string, unknown> | undefined,
    ) => {
      const region = regions.acquire();
      try {
        using composed = clickhouseDialect.ast(statement.kept.source, {
          region,
          levels: false,
          parameters,
          interning: table,
        });
        return composed.holes;
      } finally {
        regions.release(region);
      }
    };
    // The composition of `open`: the tree's holes, then those of the text parameters after them.
    const recomposedHoles = prepared.map((statement) =>
      holesWith(statement, statement.kept.textParameters(holesWith(statement, undefined).length)),
    );
    const printed = prepared.map((statement) => printedAST(statement.open(regions), statement));
    for (const statement of prepared) {
      statement.dropAST();
    }
    expect({
      holes: prepared.map(({ holes }) => holes.length),
      recomposedHoles,
      recomposed: prepared.map((statement) => printedAST(statement.open(regions), statement)),
    }).toEqual({
      holes: [2, 3, 4, 3],
      recomposedHoles: prepared.map(({ holes }) => holes),
      recomposed: printed,
    });
    regions[Symbol.dispose]();
    table[Symbol.dispose]();
  });

  it('copies a statement that differs in structure into a statement of its own', () => {
    const { table, region, prepare } = store();
    const bound = prepare(bounded(3));
    const point = region.writePoint;
    const other = prepare(windowed(), { parameters: { Zone: 'a' } });
    expect({
      distinct: bound.kept !== other.kept,
      wrote: region.writePoint !== point,
      regions: other.kept.regions[0] === region,
    }).toEqual({ distinct: true, wrote: true, regions: true });
    table[Symbol.dispose]();
  });

  it('refuses a compile in the process table, whose statement no store keeps', () => {
    const { prepare } = store();
    expect(thrown(() => prepare(bounded(3), { interning: q.process }))).toBe('TypeError');
  });
});
