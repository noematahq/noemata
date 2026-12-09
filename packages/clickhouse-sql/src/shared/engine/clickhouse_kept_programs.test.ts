import { isDeepStrictEqual } from 'node:util';
import { describe, expect, it } from 'vitest';
import type { ASTFragment } from '@noemata/sql/ast/ast_fragment.ts';
import { ASTRegion } from '@noemata/sql/ast/ast_region.ts';
import { astChunkOf } from '@noemata/sql/ast/ast_words.ts';
import { ASTWriter } from '@noemata/sql/ast/ast_writer.ts';
import type { StatementAST } from '@noemata/sql/ast/statement_ast.ts';
import { FragmentPrograms } from '@noemata/sql/engine/fragment_programs.ts';
import { planStatementAST } from '@noemata/sql/engine/plan_statement.ts';
import type { InMemoryFragmentProgram } from '@noemata/sql/plan/in_memory_fragment_program.ts';
import { expandedPlanView } from '@noemata/sql/testing/expanded_plan_view.ts';
import { createRegionOf } from '@noemata/sql/ast/testing/plain_region.ts';
import { boundStatementAST } from '@noemata/sql/testing/bound_statement_ast.ts';
import { q, type QueryNode } from '@noemata/sql/query_node.ts';
import { encodeAST } from '../ast_encode.ts';
import { clickhouseDialect } from '../dialect.ts';
import { parse } from '../parser.ts';
import { composeTemplate, writeTemplate } from '../testing/ast_templates.ts';
import {
  clickHouseEngineSettings,
  type ClickHouseEngineSettings,
} from './clickhouse_engine_settings.ts';
import { ClickHouseStatementReader } from './clickhouse_statement_reader.ts';

const SETTINGS = clickHouseEngineSettings({});

/** One planning of a statement that plans in memory. */
interface Planning {
  /** The plan as `expandedPlanView` shows it. */
  readonly view: unknown;
  /** The program of each fragment the plan uses. */
  readonly fragments: readonly InMemoryFragmentProgram[];
}

function plan(
  statement: StatementAST,
  programs: FragmentPrograms,
  settings: ClickHouseEngineSettings = SETTINGS,
): Planning {
  const planned = planStatementAST(
    new ClickHouseStatementReader(statement, settings),
    statement.parameters,
    programs,
  );
  if ('remote' in planned.plan) {
    throw new Error(`The statement does not plan in memory: ${planned.plan.remote.reason}`);
  }
  return {
    view: expandedPlanView(planned.plan.statement, planned.parameters),
    fragments: planned.plan.statement.fragments,
  };
}

function statement(
  root: ASTFragment,
  regions: readonly ASTRegion[],
  parameters: readonly unknown[] = [],
): StatementAST {
  return { root, regions, parameters };
}

/** The statement of `sql`, encoded into `region`. */
function encoded(region: ASTRegion, sql: string): StatementAST {
  return statement(encodeAST(new ASTWriter(region), parse(sql)), [region]);
}

/** The view of `sql` planned from a region of a run, which keeps no program. */
function inline(sql: string, settings: ClickHouseEngineSettings = SETTINGS): unknown {
  using region = createRegionOf(false, false);
  return plan(encoded(region, sql), new FragmentPrograms(), settings).view;
}

/** Whether the two plannings use a common program. */
function sharesProgram(first: Planning, second: Planning): boolean {
  return first.fragments.some((program) => second.fragments.includes(program));
}

const THREE_OPERATIONS = 'SELECT a + 1 AS v, a * b AS w FROM ext WHERE a > 2';
/** A statement whose records lie where the records of {@link THREE_OPERATIONS} lie. */
const THREE_OTHER_OPERATIONS = 'SELECT a * 1 AS v, a + b AS w FROM ext WHERE a > 3';

/**
 * A reader that counts its lowerings, which is how often a planning plans
 * a program instead of taking a kept one. The first lowering runs `write`
 * before it reads, as the owner of a shared region does when it frees and
 * reuses a chunk while a worker plans from the shared buffer.
 */
class ObservedReader extends ClickHouseStatementReader {
  lowerings = 0;
  #write: (() => void) | null;

  constructor(statement: StatementAST, write: (() => void) | null = null) {
    super(statement, SETTINGS);
    this.#write = write;
  }

  override lower(
    ...operands: Parameters<ClickHouseStatementReader['lower']>
  ): ReturnType<ClickHouseStatementReader['lower']> {
    const write = this.#write;
    this.#write = null;
    write?.();
    this.lowerings++;
    return super.lower(...operands);
  }
}

/** The number of lowerings of one planning of `statement` with `programs`. */
function lowerings(statement: StatementAST, programs: FragmentPrograms): number {
  const reader = new ObservedReader(statement);
  planStatementAST(reader, statement.parameters, programs);
  return reader.lowerings;
}

/**
 * The plannings of the kept statements of `statements` with one
 * `FragmentPrograms`: whether every program of the statement that binds the
 * fewest values is a program of each other statement, the lowerings of a
 * planning after both, and whether each view is the view of a planning
 * without kept programs.
 */
function sharedPrograms(statements: readonly QueryNode[]): unknown {
  using store = q.table();
  using region = ASTRegion.create(false);
  const kept = statements.map((node) => {
    using composed = clickhouseDialect.ast(node, {
      region,
      levels: false,
      parameters: undefined,
      interning: store,
    });
    const statement = store.keepStatement(composed, node);
    return statement.composed(composed.statement.parameters).statement;
  });
  const programs = new FragmentPrograms();
  const [first, ...rest] = kept.map((statement) => plan(statement, programs)) as [
    Planning,
    ...Planning[],
  ];
  return {
    // The records of the body lie at one position of the table's kept region.
    shared:
      first.fragments.length > 0 &&
      rest.every((other) => first.fragments.every((program) => other.fragments.includes(program))),
    relowered: kept.map((statement) => lowerings(statement, programs)),
    views: [first, ...rest].map(
      (planning, index) =>
        isDeepStrictEqual(planning.view, plan(kept[index]!, new FragmentPrograms()).view) &&
        planning.view,
    ),
  };
}

describe('FragmentPrograms over ClickHouse fragments', () => {
  it('plans the program of an operation record of a kept region once', () => {
    using region = createRegionOf(false, true);
    const programs = new FragmentPrograms();
    const kept = encoded(region, THREE_OPERATIONS);
    const first = plan(kept, programs);
    const second = plan(kept, programs);
    expect({
      fragments: first.fragments.length,
      samePrograms: first.fragments.every((program, index) => program === second.fragments[index]),
      sameView: [first.view, second.view],
    }).toEqual({
      fragments: 3,
      samePrograms: true,
      sameView: [inline(THREE_OPERATIONS), inline(THREE_OPERATIONS)],
    });
  });

  it('keeps nothing for a region of a run', () => {
    using region = createRegionOf(false, false);
    const programs = new FragmentPrograms();
    const run = encoded(region, THREE_OPERATIONS);
    const first = plan(run, programs);
    const second = plan(run, programs);
    expect({
      shared: sharesProgram(first, second),
      sameView: first.view,
    }).toEqual({ shared: false, sameView: second.view });
  });

  it('drops the programs of a chunk that the region freed, at the next read of the chunk', () => {
    using region = createRegionOf(false, true);
    const programs = new FragmentPrograms();
    const first = encoded(region, THREE_OPERATIONS);
    const chunk = astChunkOf(first.root.offset);
    const planned = plan(first, programs);
    const generation = region.generation(chunk);
    region.free(chunk);
    // The region writes the same statement over the words of the freed one,
    // so each record of it lies where a record with a kept program lay.
    const second = encoded(region, THREE_OPERATIONS);
    const replanned = plan(second, programs);
    const again = plan(second, programs);
    expect({
      sameChunk: astChunkOf(second.root.offset) === chunk,
      sameRoot: second.root.offset === first.root.offset,
      generations: region.generation(chunk) - generation,
      view: replanned.view,
      sharedWithFreed: sharesProgram(planned, replanned),
      keptAgain: replanned.fragments.every((program, index) => program === again.fragments[index]),
    }).toEqual({
      sameChunk: true,
      sameRoot: true,
      generations: 1,
      view: inline(THREE_OPERATIONS),
      sharedWithFreed: false,
      keptAgain: true,
    });
  });

  it('keeps no program of a planning during which the region freed and reused the chunk', () => {
    using region = createRegionOf(false, true);
    const programs = new FragmentPrograms();
    const first = encoded(region, THREE_OPERATIONS);
    const chunk = astChunkOf(first.root.offset);
    let second: StatementAST | undefined;
    // The planning reads the words of the first statement and then the words
    // of the second one, so no program of it is a program of either statement.
    const during = new ObservedReader(first, () => {
      region.free(chunk);
      second = encoded(region, THREE_OTHER_OPERATIONS);
    });
    planStatementAST(during, first.parameters, programs);
    expect({
      sameRoot: second!.root.offset === first.root.offset,
      staleAfterwards: first.root.stale,
      duringTheWrite: during.lowerings,
      afterTheWrite: lowerings(second!, programs),
      again: lowerings(second!, programs),
      view: plan(second!, programs).view,
    }).toEqual({
      sameRoot: true,
      staleAfterwards: true,
      duringTheWrite: 3,
      afterTheWrite: lowerings(second!, new FragmentPrograms()),
      again: 0,
      view: inline(THREE_OTHER_OPERATIONS),
    });
  });

  it('drops every program of a region that is released', () => {
    using region = createRegionOf(false, true);
    using other = createRegionOf(false, true);
    const programs = new FragmentPrograms();
    const kept = encoded(region, THREE_OPERATIONS);
    const first = plan(kept, programs);
    const unreleased = encoded(other, 'SELECT a + 1 AS v FROM ext');
    const otherFirst = plan(unreleased, programs);
    programs.release(region.id);
    const second = plan(kept, programs);
    const third = plan(kept, programs);
    expect({
      shared: sharesProgram(first, second),
      keptAgain: sharesProgram(second, third),
      otherRegion: sharesProgram(otherFirst, plan(unreleased, programs)),
    }).toEqual({ shared: false, keptAgain: true, otherRegion: true });
  });

  it('plans a program again for another expression lowering', () => {
    using region = createRegionOf(false, true);
    const programs = new FragmentPrograms();
    const sql = 'SELECT a IN (1, 2) AS v FROM ext';
    const propagate = clickHouseEngineSettings({ transform_null_in: 0 });
    const equal = clickHouseEngineSettings({ transform_null_in: 1 });
    const kept = encoded(region, sql);
    const first = plan(kept, programs, propagate);
    const again = plan(kept, programs, clickHouseEngineSettings({ transform_null_in: 0 }));
    const second = plan(kept, programs, equal);
    const third = plan(kept, programs, propagate);
    expect({
      // Two settings objects with one `transform_null_in` share the lowering.
      sameLowering: sharesProgram(first, again),
      otherLowering: [sharesProgram(first, second), sharesProgram(second, third)],
      // One record keeps one program, so the first program was replaced.
      replaced: sharesProgram(first, third),
      views: [first.view, second.view, third.view],
      sameAcrossSettings: isDeepStrictEqual(inline(sql, propagate), inline(sql, equal)),
    }).toEqual({
      sameLowering: true,
      otherLowering: [false, false],
      replaced: false,
      views: [inline(sql, propagate), inline(sql, equal), inline(sql, propagate)],
      sameAcrossSettings: false,
    });
  });

  it('plans each use of a kept body with the argument of the use', () => {
    using kept = createRegionOf(false, true);
    using run = createRegionOf(false, false);
    const programs = new FragmentPrograms();
    const body = writeTemplate(new ASTWriter(kept), parse('SELECT a + hole_0 AS v FROM ext'));
    const use = (argument: string): Planning =>
      plan(statement(composeTemplate(new ASTWriter(run), body, [argument]), [run, kept]), programs);
    const column = use('b');
    const product = use('c * 2');
    // An interval operand makes the sum an interval shift, which the kept program is not.
    const interval = use('INTERVAL 1 DAY');
    expect({
      views: [column.view, product.view, interval.view],
      shared: [sharesProgram(column, product), sharesProgram(column, interval)],
    }).toEqual({
      views: [
        inline('SELECT a + b AS v FROM ext'),
        inline('SELECT a + c * 2 AS v FROM ext'),
        inline('SELECT a + INTERVAL 1 DAY AS v FROM ext'),
      ],
      shared: [true, false],
    });
  });

  it('does not use a kept program for a use whose hole fills a list differently', () => {
    using kept = createRegionOf(false, true);
    using run = createRegionOf(false, false);
    const programs = new FragmentPrograms();
    const body = writeTemplate(
      new ASTWriter(kept),
      parse('SELECT a IN (1, 5, hole_0) AS v FROM ext'),
    );
    const use = (argument: string | readonly string[] | null): Planning =>
      plan(statement(composeTemplate(new ASTWriter(run), body, [argument]), [run, kept]), programs);
    const single = use('2');
    const other = use('b');
    const list = use(['2', '3']);
    const absent = use(null);
    expect({
      views: [single.view, other.view, list.view, absent.view],
      shared: [
        sharesProgram(single, other),
        sharesProgram(single, list),
        sharesProgram(single, absent),
      ],
    }).toEqual({
      views: [
        inline('SELECT a IN (1, 5, 2) AS v FROM ext'),
        inline('SELECT a IN (1, 5, b) AS v FROM ext'),
        inline('SELECT a IN (1, 5, 2, 3) AS v FROM ext'),
        inline('SELECT a IN (1, 5) AS v FROM ext'),
      ],
      shared: [true, false, false],
    });
  });

  it('plans a parameter of a kept record with the value of each statement', () => {
    using region = createRegionOf(false, true);
    const programs = new FragmentPrograms();
    const sql = 'SELECT a + {low:Int64} AS v FROM ext WHERE a > {low:Int64} + {high:Int64}';
    const root = encodeAST(new ASTWriter(region), parse(sql));
    using run = createRegionOf(false, false);
    const first = plan(boundStatementAST(root, run, [run, region], { low: 5, high: 7 }), programs);
    // The same record reads another position of another statement's parameter list.
    const second = plan(boundStatementAST(root, run, [run, region], { high: 7, low: 9 }), programs);
    using fresh = createRegionOf(false, false);
    const inlineWith = (values: Readonly<Record<string, unknown>>): unknown =>
      plan(
        boundStatementAST(encodeAST(new ASTWriter(fresh), parse(sql)), fresh, [fresh], values),
        new FragmentPrograms(),
      ).view;
    expect({
      shared: first.fragments.every((program, index) => program === second.fragments[index]),
      views: [first.view, second.view],
    }).toEqual({
      shared: true,
      views: [inlineWith({ low: 5, high: 7 }), inlineWith({ high: 7, low: 9 })],
    });
  });

  it('files one program for each record of a statement template body that two kept statements share', () => {
    const u = q.uncached;
    const staged = q.template(
      'statement',
      {
        value: 'expression',
        bound: 'number',
        alias: 'unqualified_identifier',
        extra: { list: 'select_item' },
        input: 'relation',
        context: 'context',
      },
      ({ value, bound, alias, extra, input, context }, tq) =>
        tq.select({
          items: [
            tq.aliasedSelectItem(
              tq.selectItem(
                tq.binary(tq.binary(value, { add: {} }, bound), { multiply: {} }, tq.ident('c')),
              ),
              alias,
            ),
            extra,
          ],
          from: input,
          where: tq.binary(value, { greater_than: {} }, bound),
          context,
        }),
    );
    const statements = [
      staged.bind({
        value: u.ident('a'),
        bound: u.number(1),
        alias: u.unqualifiedIdentifier('v'),
        extra: [],
        input: u.ident('ext'),
        context: undefined,
      }),
      staged.bind({
        value: u.ident('b'),
        bound: u.number(7),
        alias: u.unqualifiedIdentifier('w'),
        extra: [u.selectItemAs('x', u.ident('a'))],
        input: u.ident('ext'),
        context: { level: 0 },
      }),
    ];
    using store = q.table();
    using region = ASTRegion.create(false);
    const kept = statements.map((node) => {
      using composed = clickhouseDialect.ast(node, {
        region,
        levels: false,
        parameters: undefined,
        interning: store,
      });
      const statement = store.keepStatement(composed, node);
      return statement.composed(composed.statement.parameters).statement;
    });
    const programs = new FragmentPrograms();
    const [first, second] = kept.map((statement) => plan(statement, programs)) as [
      Planning,
      Planning,
    ];
    expect({
      kept: staged.keptBody('clickhouse')?.fragment.region === store.astRegion,
      // The records of the body lie at one position of the table's kept region.
      shared:
        first.fragments.length > 0 &&
        first.fragments.every((program, index) => program === second.fragments[index]),
      relowered: kept.map((statement) => lowerings(statement, programs)),
      views: [first.view, second.view],
    }).toEqual({
      kept: true,
      shared: true,
      relowered: [0, 0],
      // Each planning reads the arguments of its statement.
      views: kept.map((statement) => plan(statement, new FragmentPrograms()).view),
    });
  });

  it('files one program for each record of a body whose optional clauses one statement leaves out', () => {
    const u = q.uncached;
    const projection = q.template(
      'statement',
      {
        value: 'expression',
        where: { optional: 'expression' },
        limit: { optional: 'number' },
      },
      (slots, tq) =>
        tq.select({
          items: [tq.selectItemAs('v', tq.binary(slots.value, { multiply: {} }, tq.number(2)))],
          from: tq.ident('ext'),
          where: slots.where,
          fetch: { count: slots.limit },
        }),
    );
    const result = sharedPrograms([
      projection.bind({ value: u.ident('a'), where: undefined, limit: undefined }) as QueryNode,
      projection.bind({
        value: u.ident('b'),
        where: u.binary(u.ident('a'), { greater_than: {} }, u.number(1)),
        limit: u.number(4),
      }) as QueryNode,
    ]) as { views: unknown[] };
    expect({ ...result, views: result.views.map((view) => view !== false) }).toEqual({
      shared: true,
      relowered: [0, 0],
      views: [true, true],
    });
  });

  it('files one program for each record of a body whose sort list two statements bind with different lengths', () => {
    const u = q.uncached;
    const ordered = q.template(
      'statement',
      { rank: 'expression', order_by: { list: 'sort' } },
      (slots, tq) =>
        tq.select({
          items: [
            tq.selectStar(),
            tq.selectItemAs('order', tq.binary(slots.rank, { multiply: {} }, tq.number(2))),
          ],
          from: tq.ident('ext'),
          order_by: slots.order_by,
        }),
    );
    const result = sharedPrograms([
      ordered.bind({ rank: u.ident('a'), order_by: [] }) as QueryNode,
      ordered.bind({
        rank: u.ident('b'),
        order_by: [u.sort(u.ident('a'), { direction: { desc: {} } }), u.sort(u.ident('b'))],
      }) as QueryNode,
    ]) as { views: unknown[] };
    expect({ ...result, views: result.views.map((view) => view !== false) }).toEqual({
      shared: true,
      relowered: [0, 0],
      views: [true, true],
    });
  });

  it('plans the call of a list macro for each planning, whose argument list holds a list hole', () => {
    const u = q.uncached;
    const statements = [[u.ident('a'), u.number(2)], [u.ident('b')]].map((elements) =>
      u.select({ items: [u.selectItemAs('v', u.list(elements))], from: u.ident('ext') }),
    );
    const result = sharedPrograms(statements) as { views: unknown[] };
    expect({ ...result, views: result.views.map((view) => view !== false) }).toEqual({
      // The planner keeps no program of a record whose lowering reads its argument list through a hole.
      shared: false,
      relowered: [1, 1],
      views: [true, true],
    });
  });

  it('files one program for each record of a body whose values each statement places', () => {
    const u = q.uncached;
    const valued = q.template('statement', { value: 'expression' }, (slots, tq) =>
      tq.select({
        items: [
          tq.selectItemAs(
            'v',
            tq.binary(slots.value, { add: {} }, tq.param(undefined, 7, 'int64')),
          ),
        ],
        from: tq.ident('ext'),
        where: u.syntax.expression({ sql: 'a < {high:Int64}', parameters: { high: 9 } }),
      }),
    );
    const result = sharedPrograms([
      valued.bind({ value: u.ident('a') }) as QueryNode,
      valued.bind({ value: u.ident('b') }) as QueryNode,
    ]) as { views: unknown[] };
    expect({ ...result, views: result.views.map((view) => view !== false) }).toEqual({
      shared: true,
      relowered: [0, 0],
      views: [true, true],
    });
  });
});
