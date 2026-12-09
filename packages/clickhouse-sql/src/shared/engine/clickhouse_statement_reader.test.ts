import { isDeepStrictEqual } from 'node:util';
import { describe, expect, it } from 'vitest';
import {
  ASTRegionDisposedError,
  ASTStaleFragmentError,
  UnknownASTRegionError,
} from '@noemata/sql/ast/ast_errors.ts';
import type { ASTFragment } from '@noemata/sql/ast/ast_fragment.ts';
import type { ASTRegion } from '@noemata/sql/ast/ast_region.ts';
import type { StatementAST } from '@noemata/sql/ast/statement_ast.ts';
import { astChunkOf } from '@noemata/sql/ast/ast_words.ts';
import { ASTWriter } from '@noemata/sql/ast/ast_writer.ts';
import { FragmentPrograms } from '@noemata/sql/engine/fragment_programs.ts';
import { createRegionOf } from '@noemata/sql/ast/testing/plain_region.ts';
import {
  ALIASED,
  AST_TAG,
  CALL,
  CASE,
  CASE_BRANCH,
  CAST,
  IDENTIFIER,
  INTERVAL,
  ITEMS,
  NAME,
  NUMBER,
  ROWS,
  SELECT,
  SORT,
  TABLE,
  TUPLE,
  WINDOW_SPEC,
} from '../../../artifacts/ast_tags.ts';
import { encodeAST } from '../ast_encode.ts';
import { AST_FLAG_AGGREGATE } from '../ast_flags.ts';
import { ClickHouseDialect } from '../dialect.ts';
import { SQLParseError } from '../parse_error.ts';
import { parseExpression } from '../parser.ts';
import { noemataStatements, verifiedRoundTrips } from '../testing/fixtures.ts';
import {
  fragmentPlannerView,
  fragmentPlanning,
  harvestedStatements,
  parsedStatementAST,
  sharesProgram,
  statementFragment,
  synthesizedParameters,
  viewSummary,
  type FragmentPlanning,
  type PlannerView,
} from '../testing/fragment_planner_views.ts';
import {
  DEEPLY_NESTED_EXPRESSION,
  PLANNER_PROBE_STATEMENTS,
} from '../testing/planner_probe_statements.ts';

/** The query settings each statement is planned under, by variant index. */
const VARIANTS: readonly ClickHouseDialect[] = [
  new ClickHouseDialect(),
  new ClickHouseDialect({
    join_default_strictness: 'ALL',
    count_distinct_implementation: 'uniqExact',
    enable_global_with_statement: 0,
    transform_null_in: 1,
  }),
  new ClickHouseDialect({
    join_default_strictness: 'ALL',
    count_distinct_implementation: 'uniqExact',
    enable_global_with_statement: 1,
  }),
];

/** The decision of the engine that the outcome of a listed statement records. */
const CASE_REASONS = {
  join_using:
    'The engine reads a join with the ALL strictness, and a join whose USING holds an expression, as a join, and refuses USING by its own keyword.',
  window_sort_modifier:
    'The engine refuses a window whose ORDER BY holds COLLATE or WITH FILL, and does not plan the window without the modifier.',
  macro_expansion:
    'A fragment holds a macro as its expansion, so statement text that spells the expansion of iso_timestamp, encode_route_segment or sha256_hex (lower(hex(SHA256(s)))) plans as the macro does.',
  nesting_depth:
    'The engine refuses a select item nested deeper than the planning limit as a projection item, because the flags of the root fragment show no aggregate call.',
  interval_negative: 'The engine reads the count of an interval with its sign.',
  operator_function:
    'A fragment holds a call of the function of an operator, such as minus(a, b), as the record of the operator, so the engine plans the call as it plans the operator, which is what ClickHouse computes.',
} as const;

const ALL_VARIANTS = [0, 1, 2];
const JOIN_ALL_VARIANTS = [1, 2];

/**
 * Statements whose outcome records a decision of the engine, with the
 * settings variants the outcome holds under. `outcome` is `plan`, or the
 * keyword of a remote result. `equal` is statement text that the engine
 * returns the same result for, or `null`.
 */
const ENGINE_CASES: readonly {
  reason: keyof typeof CASE_REASONS;
  sql: string;
  variants: readonly number[];
  outcome: string;
  equal: string | null;
}[] = [
  {
    reason: 'join_using',
    sql: 'SELECT l.tag FROM l ALL INNER JOIN r USING(k)',
    variants: ALL_VARIANTS,
    outcome: 'join_using',
    equal: null,
  },
  {
    reason: 'join_using',
    sql: 'SELECT l.a FROM l ALL LEFT JOIN r USING (k)',
    variants: ALL_VARIANTS,
    outcome: 'join_using',
    equal: null,
  },
  {
    reason: 'join_using',
    sql: 'SELECT l.a FROM l INNER JOIN r USING (k + 1)',
    variants: JOIN_ALL_VARIANTS,
    outcome: 'join_using',
    equal: null,
  },
  {
    reason: 'window_sort_modifier',
    sql: "SELECT a, row_number() OVER (PARTITION BY b ORDER BY c COLLATE 'en') AS n FROM ext",
    variants: ALL_VARIANTS,
    outcome: 'window_function',
    equal: null,
  },
  {
    reason: 'window_sort_modifier',
    sql: 'SELECT a, row_number() OVER (PARTITION BY b ORDER BY c WITH FILL) AS n FROM ext',
    variants: ALL_VARIANTS,
    outcome: 'window_function',
    equal: null,
  },
  {
    reason: 'macro_expansion',
    sql: "SELECT concat(substring(formatDateTime(toDateTime64(t, 3, 'UTC'), '%Y-%m-%dT%H:%i:%S.%f', 'UTC'), 1, 23), 'Z') AS iso FROM ext",
    variants: ALL_VARIANTS,
    outcome: 'plan',
    equal: null,
  },
  {
    reason: 'macro_expansion',
    sql: "SELECT replaceAll(replaceAll(replaceAll(replaceAll(replaceAll(replaceAll(encodeURLComponent(a), '%21', '!'), '%27', '\\''), '%28', '('), '%29', ')'), '%2A', '*'), '%40', '@') AS seg FROM ext",
    variants: ALL_VARIANTS,
    outcome: 'plan',
    equal: null,
  },
  {
    reason: 'macro_expansion',
    sql: 'SELECT lower(hex(SHA256(a))) AS digest FROM ext',
    variants: ALL_VARIANTS,
    outcome: 'plan',
    equal: null,
  },
  {
    reason: 'nesting_depth',
    sql: `SELECT ${DEEPLY_NESTED_EXPRESSION} AS x FROM ext`,
    variants: ALL_VARIANTS,
    outcome: 'projection_item',
    equal: null,
  },
  {
    reason: 'interval_negative',
    sql: 'SELECT t + INTERVAL -1 DAY AS x FROM ext',
    variants: ALL_VARIANTS,
    outcome: 'plan',
    equal: null,
  },
  {
    reason: 'interval_negative',
    sql: 'SELECT t - INTERVAL -2 HOUR AS x FROM ext',
    variants: ALL_VARIANTS,
    outcome: 'plan',
    equal: null,
  },
  ...(
    [
      ['minus', '-'],
      ['multiply', '*'],
      ['equals', '='],
      ['less', '<'],
      ['and', 'AND'],
      ['plus', '+'],
    ] as const
  ).map(([name, operator]) => ({
    reason: 'operator_function' as const,
    sql: `SELECT ${name}(a, b) AS x FROM ext`,
    variants: ALL_VARIANTS,
    outcome: 'plan',
    equal: `SELECT a ${operator} b AS x FROM ext`,
  })),
];

interface CorpusRecord {
  /**
   * Plannings of a statement that the parser reads: one for each statement,
   * settings variant and set of parameter values. Each is compared with two
   * plannings of the statement in a kept region.
   */
  compared: number;
  /** Plannings that return a plan. */
  plans: number;
  /** Statements that the parser does not read. */
  unread: number;
  /** Plannings that return a remote result, by keyword. */
  refusals: Record<string, number>;
}

/** A planning whose result in a kept region differs from its result in a run region. */
interface KeptDifference {
  sql: string;
  variant: number;
  values: boolean;
  run: string;
  kept: string;
}

/** `refusals` with its keywords in order. */
function sortedRefusals(refusals: Readonly<Record<string, number>>): Record<string, number> {
  return Object.fromEntries(
    Object.entries(refusals).sort(([left], [right]) => left.localeCompare(right)),
  );
}

describe('the fragment planner over the corpora', () => {
  it(
    'returns the recorded outcomes for every corpus, and one result for a statement in a run region and in a kept region',
    { timeout: 300_000 },
    () => {
      const corpora: readonly (readonly [string, readonly string[]])[] = [
        ['probes', PLANNER_PROBE_STATEMENTS],
        [
          'round_trips',
          verifiedRoundTrips().flatMap(({ original, printed }) => [original, printed]),
        ],
        ['noemata', noemataStatements()],
        [
          'harvested',
          harvestedStatements([
            new URL('../', import.meta.url),
            new URL('../../../../frames/src/shared/db/', import.meta.url),
            new URL('../../../../frames/src/server/db/', import.meta.url),
          ]),
        ],
      ];
      using run = createRegionOf(false, false);
      using kept = createRegionOf(false, true);
      const unkept = new FragmentPrograms();
      const programs = new FragmentPrograms();
      const records: Record<string, CorpusRecord> = {};
      const keptDifferences: KeptDifference[] = [];
      /** Plannings of a kept statement that used a program of the planning before them. */
      let keptUses = 0;
      const seen = new Set<string>();
      for (const [corpus, statements] of corpora) {
        const record: CorpusRecord = { compared: 0, plans: 0, unread: 0, refusals: {} };
        records[corpus] = record;
        for (const sql of statements) {
          if (seen.has(sql)) {
            continue;
          }
          seen.add(sql);
          let runRoot: ASTFragment;
          let keptRoot: ASTFragment;
          try {
            runRoot = statementFragment(sql, run);
            keptRoot = statementFragment(sql, kept);
          } catch (error) {
            if (!SQLParseError.is(error)) {
              throw error;
            }
            record.unread++;
            continue;
          }
          const synthesized = synthesizedParameters(sql);
          const valueSets = Object.keys(synthesized).length > 0 ? [{}, synthesized] : [{}];
          for (let variant = 0; variant < VARIANTS.length; variant++) {
            const settings = VARIANTS[variant]!.engineSettings;
            for (const parameters of valueSets) {
              record.compared++;
              const view = fragmentPlannerView(
                parsedStatementAST(sql, runRoot, parameters),
                settings,
                unkept,
              );
              const keptStatement = parsedStatementAST(sql, keptRoot, parameters);
              const first = fragmentPlanning(keptStatement, settings, programs);
              const second = fragmentPlanning(keptStatement, settings, programs);
              if (sharesProgram(first, second)) {
                keptUses++;
              }
              if (!isDeepStrictEqual(view, first.view) || !isDeepStrictEqual(view, second.view)) {
                keptDifferences.push({
                  sql,
                  variant,
                  values: parameters === synthesized,
                  run: viewSummary(view),
                  kept: `${viewSummary(first.view)}, then ${viewSummary(second.view)}`,
                });
              }
              if ('plan' in view) {
                record.plans++;
              } else {
                const { keyword } = view.remote;
                record.refusals[keyword] = (record.refusals[keyword] ?? 0) + 1;
              }
            }
          }
        }
        record.refusals = sortedRefusals(record.refusals);
      }

      expect(keptDifferences).toEqual([]);
      const { harvested, ...fixed } = records;
      expect(fixed).toEqual({
        probes: {
          compared: 720,
          plans: 246,
          unread: 0,
          refusals: {
            aggregate_output_names: 6,
            array_join_arrays: 3,
            distinct: 3,
            duplicate_scalar_with: 2,
            group_by_expression: 6,
            group_by_position: 3,
            grouping_sets: 9,
            join_star_projection: 2,
            join_using: 10,
            missing_from: 6,
            nested_column_path: 3,
            opaque_source: 58,
            order_by_expression: 3,
            order_by_form: 6,
            order_by_nulls: 3,
            projection_item: 55,
            qualified_star: 3,
            qualified_table: 3,
            row_count_form: 21,
            row_count_literal: 3,
            row_count_parameter: 6,
            row_count_range: 3,
            scalar_with_alias_conflict: 2,
            scalar_with_scope: 17,
            select_aggregate: 26,
            set_operation: 15,
            set_operation_with: 3,
            source_column_aliases: 9,
            statement_kind: 45,
            table_function: 6,
            table_with: 2,
            unsupported_function: 36,
            where_expression: 66,
            window_clause: 6,
            window_frame: 3,
            window_function: 18,
            window_nulls: 3,
          },
        },
        round_trips: {
          compared: 2949,
          plans: 540,
          unread: 0,
          refusals: {
            aggregate_output_names: 75,
            distinct: 6,
            group_by_expression: 49,
            group_by_position: 3,
            join_on_expression: 4,
            join_star_projection: 4,
            join_using: 12,
            missing_from: 998,
            nested_column_path: 21,
            opaque_source: 53,
            order_by_expression: 3,
            order_by_nulls: 3,
            projection_item: 79,
            qualified_table: 258,
            row_count_form: 3,
            scalar_with_scope: 30,
            select_aggregate: 73,
            select_star_aggregation: 3,
            set_operation: 6,
            statement_kind: 336,
            table_function: 202,
            table_with: 20,
            unsupported_function: 75,
            where_expression: 81,
            window_alias: 9,
            window_frame: 3,
          },
        },
        noemata: {
          compared: 4347,
          plans: 2290,
          unread: 8,
          refusals: {
            aggregate_output_names: 189,
            distinct: 4,
            group_by_expression: 150,
            join_star_projection: 18,
            join_using: 24,
            missing_from: 129,
            opaque_source: 91,
            order_by_expression: 6,
            order_by_nulls: 3,
            projection_item: 283,
            qualified_star: 6,
            qualified_table: 99,
            row_count_form: 21,
            row_count_literal: 3,
            scalar_with_scope: 46,
            select_aggregate: 326,
            select_star_aggregation: 3,
            statement_kind: 21,
            table_function: 3,
            table_with: 90,
            unsupported_function: 223,
            where_expression: 234,
            window_alias: 45,
            window_clause: 28,
            window_frame: 12,
          },
        },
      });
      // The harvested statements change with the tests they are read from.
      expect(harvested!.compared).toBeGreaterThan(2000);
      expect(harvested!.plans).toBeGreaterThan(900);
      expect(keptUses).toBeGreaterThan(1000);
    },
  );

  it('returns the listed outcome for each statement that records a decision of the engine', () => {
    using region = createRegionOf(false, false);
    const view = (sql: string, variant: number): PlannerView =>
      fragmentPlannerView(
        parsedStatementAST(sql, statementFragment(sql, region), {}),
        VARIANTS[variant]!.engineSettings,
        new FragmentPrograms(),
      );
    expect(
      ENGINE_CASES.flatMap(({ sql, variants, equal }) =>
        variants.map((variant) => {
          const planned = view(sql, variant);
          return {
            sql,
            variant,
            outcome: viewSummary(planned),
            equal: equal === null ? null : isDeepStrictEqual(planned, view(equal, variant)),
          };
        }),
      ),
    ).toEqual(
      ENGINE_CASES.flatMap(({ sql, variants, outcome, equal }) =>
        variants.map((variant) => ({
          sql,
          variant,
          outcome,
          equal: equal === null ? null : true,
        })),
      ),
    );
  });

  it('lists a statement for every decision of the engine', () => {
    expect([...new Set(ENGINE_CASES.map(({ reason }) => reason))].sort()).toEqual(
      Object.keys(CASE_REASONS).sort(),
    );
  });
});

/** A record of `tag` that holds `fields`, by field index. */
function record(writer: ASTWriter, tag: number, fields: Readonly<Record<number, number>>): number {
  let mask = 0;
  for (const field in fields) {
    mask |= 1 << Number(field);
  }
  const item = writer.record(tag, mask);
  for (const field in fields) {
    writer.put(item, Number(field), fields[field]!);
  }
  return item;
}

function list(writer: ASTWriter, words: readonly number[]): number {
  const item = writer.list(words.length);
  for (let index = 0; index < words.length; index++) {
    writer.element(item, index, words[index]!);
  }
  return item;
}

function identifier(writer: ASTWriter, name: string): number {
  return record(writer, AST_TAG.identifier, {
    [IDENTIFIER.parts]: list(writer, [writer.string(name)]),
  });
}

function number(writer: ASTWriter, text: string): number {
  return record(writer, AST_TAG.number, { [NUMBER.text]: writer.string(text) });
}

function call(writer: ASTWriter, name: string, args: readonly number[]): number {
  return record(writer, AST_TAG.call, {
    [CALL.name]: writer.string(name),
    [CALL.args]: list(writer, args),
  });
}

function aliased(writer: ASTWriter, expression: number, alias: string): number {
  return record(writer, AST_TAG.aliased, {
    [ALIASED.expression]: expression,
    [ALIASED.alias]: writer.string(alias),
  });
}

/** `SELECT items FROM ext [WHERE where]`, with the other clauses in `clauses` by field index. */
function select(
  writer: ASTWriter,
  items: readonly number[],
  where?: number,
  clauses: Readonly<Record<number, number>> = {},
): number {
  const fields: Record<number, number> = {
    [SELECT.items]: list(writer, items),
    [SELECT.from]: record(writer, AST_TAG.table, {
      [TABLE.name]: record(writer, AST_TAG.name, {
        [NAME.parts]: list(writer, [writer.string('ext')]),
      }),
    }),
    ...clauses,
  };
  if (where !== undefined) {
    fields[SELECT.where] = where;
  }
  return record(writer, AST_TAG.select, fields);
}

/** A call of `name` whose argument list is the word `args`, over the window `over` when given. */
function callOver(writer: ASTWriter, name: string, args: number, over?: number): number {
  const fields: Record<number, number> = { [CALL.name]: writer.string(name), [CALL.args]: args };
  if (over !== undefined) {
    fields[CALL.over] = over;
  }
  return record(writer, AST_TAG.call, fields);
}

function interval(writer: ASTWriter, count: number, unit: number): number {
  return record(writer, AST_TAG.interval, { [INTERVAL.value]: count, [INTERVAL.unit]: unit });
}

function tuple(writer: ASTWriter, items: number): number {
  return record(writer, AST_TAG.tuple, { [TUPLE.items]: items });
}

function branch(writer: ASTWriter, when: number, then: number): number {
  return record(writer, AST_TAG.case_branch, {
    [CASE_BRANCH.when]: when,
    [CASE_BRANCH.then]: then,
  });
}

function sort(writer: ASTWriter, expression: number): number {
  return record(writer, AST_TAG.sort, { [SORT.expression]: expression });
}

/** `a > 1`. */
function condition(writer: ASTWriter): number {
  return call(writer, 'greater', [identifier(writer, 'a'), number(writer, '1')]);
}

/**
 * A body with holes and compositions of it. Each use has the arguments of
 * one composition and the text of the statement that `SELECT <composition>
 * AS x FROM ext` reads as.
 */
interface ComposedCase {
  readonly name: string;
  readonly body: (writer: ASTWriter) => number;
  readonly uses: readonly {
    readonly arguments: (writer: ASTWriter) => readonly number[];
    readonly sql: string;
  }[];
}

/**
 * A hole at each position that a lowering reads without planning it as an
 * operand, and at operands beside such positions.
 */
const COMPOSED_CASES: readonly ComposedCase[] = [
  {
    name: 'a call whose argument list is a hole',
    body: (writer) => callOver(writer, 'coalesce', writer.hole(0)),
    uses: [
      {
        arguments: (writer) => [list(writer, [identifier(writer, 'a'), identifier(writer, 'b')])],
        sql: 'SELECT coalesce(a, b) AS x FROM ext',
      },
      {
        arguments: (writer) => [
          list(writer, [identifier(writer, 'c'), number(writer, '1'), number(writer, '2')]),
        ],
        sql: 'SELECT coalesce(c, 1, 2) AS x FROM ext',
      },
    ],
  },
  {
    name: 'a call with a hole among its arguments',
    body: (writer) => call(writer, 'coalesce', [identifier(writer, 'a'), writer.hole(0)]),
    uses: [
      {
        arguments: (writer) => [identifier(writer, 'b')],
        sql: 'SELECT coalesce(a, b) AS x FROM ext',
      },
      {
        arguments: (writer) => [list(writer, [identifier(writer, 'b'), identifier(writer, 'c')])],
        sql: 'SELECT coalesce(a, b, c) AS x FROM ext',
      },
    ],
  },
  {
    name: 'an operator call whose argument list is a hole',
    body: (writer) => callOver(writer, 'plus', writer.hole(0)),
    uses: [
      {
        arguments: (writer) => [list(writer, [identifier(writer, 'a'), identifier(writer, 'b')])],
        sql: 'SELECT a + b AS x FROM ext',
      },
    ],
  },
  {
    name: 'a conditional call whose argument list is a hole',
    body: (writer) => callOver(writer, 'if', writer.hole(0)),
    uses: [
      {
        arguments: (writer) => [
          list(writer, [condition(writer), identifier(writer, 'b'), identifier(writer, 'c')]),
        ],
        sql: 'SELECT if(a > 1, b, c) AS x FROM ext',
      },
    ],
  },
  {
    name: 'a call whose name is a hole',
    body: (writer) =>
      record(writer, AST_TAG.call, {
        [CALL.name]: writer.hole(0),
        [CALL.args]: list(writer, [identifier(writer, 'a'), identifier(writer, 'b')]),
      }),
    uses: [
      {
        arguments: (writer) => [writer.string('coalesce')],
        sql: 'SELECT coalesce(a, b) AS x FROM ext',
      },
      { arguments: (writer) => [writer.string('plus')], sql: 'SELECT a + b AS x FROM ext' },
    ],
  },
  {
    name: 'an interval whose count is a hole',
    body: (writer) =>
      call(writer, 'plus', [
        writer.hole(0),
        interval(writer, writer.hole(1), writer.string('DAY')),
      ]),
    uses: [
      {
        arguments: (writer) => [identifier(writer, 't'), number(writer, '1')],
        sql: 'SELECT t + INTERVAL 1 DAY AS x FROM ext',
      },
      {
        arguments: (writer) => [identifier(writer, 'u'), number(writer, '7')],
        sql: 'SELECT u + INTERVAL 7 DAY AS x FROM ext',
      },
    ],
  },
  {
    name: 'an interval whose unit is a hole',
    body: (writer) =>
      call(writer, 'plus', [
        identifier(writer, 't'),
        interval(writer, number(writer, '1'), writer.hole(0)),
      ]),
    uses: [
      {
        arguments: (writer) => [writer.string('DAY')],
        sql: 'SELECT t + INTERVAL 1 DAY AS x FROM ext',
      },
      {
        arguments: (writer) => [writer.string('HOUR')],
        sql: 'SELECT t + INTERVAL 1 HOUR AS x FROM ext',
      },
    ],
  },
  {
    name: 'an IN list whose items are a hole',
    body: (writer) => call(writer, 'in', [identifier(writer, 'a'), tuple(writer, writer.hole(0))]),
    uses: [
      {
        arguments: (writer) => [list(writer, [number(writer, '1'), number(writer, '2')])],
        sql: 'SELECT a IN (1, 2) AS x FROM ext',
      },
    ],
  },
  {
    name: 'an IN list that is a hole',
    body: (writer) => call(writer, 'in', [identifier(writer, 'a'), writer.hole(0)]),
    uses: [
      {
        arguments: (writer) => [
          tuple(writer, list(writer, [number(writer, '1'), number(writer, '2')])),
        ],
        sql: 'SELECT a IN (1, 2) AS x FROM ext',
      },
    ],
  },
  {
    name: 'a cast whose operand is a hole',
    body: (writer) =>
      record(writer, AST_TAG.cast, {
        [CAST.expression]: writer.hole(0),
        [CAST.type]: writer.string('Int64'),
      }),
    uses: [
      {
        arguments: (writer) => [identifier(writer, 'a')],
        sql: 'SELECT CAST(a AS Int64) AS x FROM ext',
      },
      {
        arguments: (writer) => [
          call(writer, 'plus', [identifier(writer, 'b'), number(writer, '1')]),
        ],
        sql: 'SELECT CAST(b + 1 AS Int64) AS x FROM ext',
      },
    ],
  },
  {
    name: 'a cast whose type is a hole',
    body: (writer) =>
      record(writer, AST_TAG.cast, {
        [CAST.expression]: identifier(writer, 'a'),
        [CAST.type]: writer.hole(0),
      }),
    uses: [
      {
        arguments: (writer) => [writer.string('Int64')],
        sql: 'SELECT CAST(a AS Int64) AS x FROM ext',
      },
      {
        arguments: (writer) => [writer.string('String')],
        sql: 'SELECT CAST(a AS String) AS x FROM ext',
      },
    ],
  },
  {
    name: 'a CASE with holes in a branch and for ELSE',
    body: (writer) =>
      record(writer, AST_TAG.case, {
        [CASE.branches]: list(writer, [branch(writer, writer.hole(0), writer.hole(1))]),
        [CASE.else]: writer.hole(2),
      }),
    uses: [
      {
        arguments: (writer) => [
          condition(writer),
          identifier(writer, 'b'),
          identifier(writer, 'c'),
        ],
        sql: 'SELECT CASE WHEN a > 1 THEN b ELSE c END AS x FROM ext',
      },
      {
        arguments: (writer) => [condition(writer), identifier(writer, 'b')],
        sql: 'SELECT CASE WHEN a > 1 THEN b END AS x FROM ext',
      },
    ],
  },
  {
    name: 'a CASE whose operand is a hole',
    body: (writer) =>
      record(writer, AST_TAG.case, {
        [CASE.operand]: writer.hole(0),
        [CASE.branches]: list(writer, [
          branch(writer, identifier(writer, 'a'), identifier(writer, 'b')),
        ]),
        [CASE.else]: identifier(writer, 'c'),
      }),
    uses: [
      {
        arguments: (writer) => [identifier(writer, 'd')],
        sql: 'SELECT CASE d WHEN a THEN b ELSE c END AS x FROM ext',
      },
      { arguments: () => [], sql: 'SELECT CASE WHEN a THEN b ELSE c END AS x FROM ext' },
    ],
  },
  {
    name: 'a CASE whose branch list is a hole',
    body: (writer) =>
      record(writer, AST_TAG.case, {
        [CASE.branches]: writer.hole(0),
        [CASE.else]: identifier(writer, 'c'),
      }),
    uses: [
      {
        arguments: (writer) => [
          list(writer, [branch(writer, condition(writer), identifier(writer, 'b'))]),
        ],
        sql: 'SELECT CASE WHEN a > 1 THEN b ELSE c END AS x FROM ext',
      },
    ],
  },
  {
    name: 'a CASE with a hole for a branch',
    body: (writer) =>
      record(writer, AST_TAG.case, {
        [CASE.branches]: list(writer, [writer.hole(0)]),
        [CASE.else]: identifier(writer, 'c'),
      }),
    uses: [
      {
        arguments: (writer) => [branch(writer, condition(writer), identifier(writer, 'b'))],
        sql: 'SELECT CASE WHEN a > 1 THEN b ELSE c END AS x FROM ext',
      },
      {
        arguments: (writer) => [
          list(writer, [
            branch(writer, condition(writer), identifier(writer, 'b')),
            branch(writer, identifier(writer, 'd'), identifier(writer, 'e')),
          ]),
        ],
        sql: 'SELECT CASE WHEN a > 1 THEN b WHEN d THEN e ELSE c END AS x FROM ext',
      },
    ],
  },
  {
    name: 'a window call with holes for its argument, a partition item and a sort expression',
    body: (writer) =>
      callOver(
        writer,
        'sum',
        list(writer, [writer.hole(0)]),
        record(writer, AST_TAG.window_spec, {
          [WINDOW_SPEC.partition_by]: list(writer, [writer.hole(1)]),
          [WINDOW_SPEC.order_by]: list(writer, [sort(writer, writer.hole(2))]),
        }),
      ),
    uses: [
      {
        arguments: (writer) => [
          identifier(writer, 'a'),
          identifier(writer, 'b'),
          identifier(writer, 'c'),
        ],
        sql: 'SELECT sum(a) OVER (PARTITION BY b ORDER BY c) AS x FROM ext',
      },
      {
        arguments: (writer) => [
          identifier(writer, 'a'),
          list(writer, [identifier(writer, 'b'), identifier(writer, 'd')]),
          identifier(writer, 'c'),
        ],
        sql: 'SELECT sum(a) OVER (PARTITION BY b, d ORDER BY c) AS x FROM ext',
      },
    ],
  },
  {
    name: 'a window call whose partition list and sort list are holes',
    body: (writer) =>
      callOver(
        writer,
        'row_number',
        list(writer, []),
        record(writer, AST_TAG.window_spec, {
          [WINDOW_SPEC.partition_by]: writer.hole(0),
          [WINDOW_SPEC.order_by]: writer.hole(1),
        }),
      ),
    uses: [
      {
        arguments: (writer) => [
          list(writer, [identifier(writer, 'b')]),
          list(writer, [sort(writer, identifier(writer, 'c'))]),
        ],
        sql: 'SELECT row_number() OVER (PARTITION BY b ORDER BY c) AS x FROM ext',
      },
      {
        arguments: (writer) => [0, list(writer, [sort(writer, identifier(writer, 'c'))])],
        sql: 'SELECT row_number() OVER (ORDER BY c) AS x FROM ext',
      },
    ],
  },
  {
    name: 'a window call whose window is a hole',
    body: (writer) => callOver(writer, 'count', list(writer, []), writer.hole(0)),
    uses: [
      {
        arguments: (writer) => [
          record(writer, AST_TAG.window_spec, {
            [WINDOW_SPEC.partition_by]: list(writer, [identifier(writer, 'b')]),
          }),
        ],
        sql: 'SELECT count() OVER (PARTITION BY b) AS x FROM ext',
      },
    ],
  },
  {
    name: 'a window call with an operation over a hole in its partition',
    body: (writer) =>
      callOver(
        writer,
        'sum',
        list(writer, [identifier(writer, 'a')]),
        record(writer, AST_TAG.window_spec, {
          [WINDOW_SPEC.partition_by]: list(writer, [
            call(writer, 'plus', [identifier(writer, 'b'), writer.hole(0)]),
          ]),
        }),
      ),
    uses: [
      {
        arguments: (writer) => [number(writer, '1')],
        sql: 'SELECT sum(a) OVER (PARTITION BY b + 1) AS x FROM ext',
      },
      {
        arguments: (writer) => [identifier(writer, 'c')],
        sql: 'SELECT sum(a) OVER (PARTITION BY b + c) AS x FROM ext',
      },
    ],
  },
  {
    name: 'an aggregate call whose argument list is a hole',
    body: (writer) => {
      writer.flag(AST_FLAG_AGGREGATE);
      return callOver(writer, 'sum', writer.hole(0));
    },
    uses: [
      {
        arguments: (writer) => [list(writer, [identifier(writer, 'b')])],
        sql: 'SELECT sum(b) AS x FROM ext',
      },
    ],
  },
  {
    name: 'an operation over an aggregate call with a hole',
    body: (writer) => {
      writer.flag(AST_FLAG_AGGREGATE);
      return call(writer, 'divide', [call(writer, 'sum', [writer.hole(0)]), writer.hole(1)]);
    },
    uses: [
      {
        arguments: (writer) => [identifier(writer, 'a'), number(writer, '2')],
        sql: 'SELECT sum(a) / 2 AS x FROM ext',
      },
      {
        arguments: (writer) => [identifier(writer, 'b'), number(writer, '4')],
        sql: 'SELECT sum(b) / 4 AS x FROM ext',
      },
    ],
  },
];

describe('the fragment planner over composed statements', () => {
  const settings = VARIANTS[1]!.engineSettings;

  /**
   * The views of two plannings of `statement` with `programs`, and the view
   * of the statement `sql` with the values `parameters`, written inline in a
   * region of its own.
   */
  function composedAndInline(
    statement: StatementAST,
    programs: FragmentPrograms,
    sql: string,
    parameters: Readonly<Record<string, unknown>> = {},
  ): { first: FragmentPlanning; second: FragmentPlanning; inline: PlannerView } {
    using region = createRegionOf(false, false);
    return {
      first: fragmentPlanning(statement, settings, programs),
      second: fragmentPlanning(statement, settings, programs),
      inline: fragmentPlannerView(
        parsedStatementAST(sql, statementFragment(sql, region), parameters),
        settings,
        new FragmentPrograms(),
      ),
    };
  }

  function expectInline(views: {
    first: FragmentPlanning;
    second: FragmentPlanning;
    inline: PlannerView;
  }): void {
    expect(viewSummary(views.inline)).toBe('plan');
    expect(views.first.view).toEqual(views.inline);
    expect(views.second.view).toEqual(views.inline);
  }

  it('reads references to kept fragments as the records they name', () => {
    using kept = createRegionOf(false, true);
    using run = createRegionOf(false, false);
    const keptWriter = new ASTWriter(kept);
    const item = encodeAST(keptWriter, parseExpression('b + 1 AS c'));
    const condition = encodeAST(keptWriter, parseExpression("a > 1 AND b = 'x'"));
    const root = new ASTWriter(run).fragment(
      (writer) =>
        select(
          writer,
          [identifier(writer, 'a'), writer.reference(item)],
          writer.reference(condition),
        ),
      null,
    );
    const views = composedAndInline(
      { root, regions: [run, kept], parameters: [] },
      new FragmentPrograms(),
      "SELECT a, b + 1 AS c FROM ext WHERE a > 1 AND b = 'x'",
    );
    expectInline(views);
    // The second planning uses the programs that the first one kept.
    expect(views.second.fragments).toEqual(views.first.fragments);
    expect(sharesProgram(views.first, views.second)).toBe(true);
  });

  it('reads the holes of one kept body with the arguments of each composition', () => {
    using kept = createRegionOf(false, true);
    using run = createRegionOf(false, false);
    // `{0} + {1} * 2`
    const body = new ASTWriter(kept).fragment(
      (writer) =>
        call(writer, 'plus', [
          writer.hole(0),
          call(writer, 'multiply', [writer.hole(1), number(writer, '2')]),
        ]),
      null,
    );
    const root = new ASTWriter(run).fragment(
      (writer) =>
        select(writer, [
          aliased(
            writer,
            writer.composition(
              body,
              list(writer, [identifier(writer, 'a'), identifier(writer, 'b')]),
            ),
            'x',
          ),
          aliased(
            writer,
            writer.composition(body, list(writer, [identifier(writer, 'c'), number(writer, '1')])),
            'y',
          ),
        ]),
      null,
    );
    const views = composedAndInline(
      { root, regions: [run, kept], parameters: [] },
      new FragmentPrograms(),
      'SELECT a + b * 2 AS x, c + 1 * 2 AS y FROM ext',
    );
    expectInline(views);
    // Both compositions and both plannings use the one program of the body.
    expect(new Set([...views.first.fragments, ...views.second.fragments]).size).toBe(1);
  });

  it('gives the names of one text a position for each binding', () => {
    using kept = createRegionOf(false, true);
    using run = createRegionOf(false, false);
    const text = encodeAST(
      new ASTWriter(kept),
      parseExpression('a > {low:Int64} AND b = {s:String}'),
    );
    const root = new ASTWriter(run).fragment((writer) => {
      const bound = (low: number, s: number): number =>
        writer.binding(
          text,
          list(writer, [
            writer.string('low'),
            writer.integer(low),
            writer.string('s'),
            writer.integer(s),
          ]),
        );
      return select(
        writer,
        [identifier(writer, 'a')],
        call(writer, 'and', [bound(0, 1), bound(3, 2)]),
      );
    }, null);
    expectInline(
      composedAndInline(
        { root, regions: [run, kept], parameters: [5, 'x', 'y', 7] },
        new FragmentPrograms(),
        'SELECT a FROM ext WHERE (a > {l1:Int64} AND b = {s1:String}) AND (a > {l2:Int64} AND b = {s2:String})',
        { l1: 5, s1: 'x', l2: 7, s2: 'y' },
      ),
    );
  });

  it('reads a parameter record as the parameter of its position', () => {
    using run = createRegionOf(false, false);
    const root = new ASTWriter(run).fragment(
      (writer) =>
        select(
          writer,
          [identifier(writer, 'a')],
          call(writer, 'and', [
            call(writer, 'greater', [identifier(writer, 'a'), writer.parameter(1, 'Int64', false)]),
            call(writer, 'equals', [identifier(writer, 'b'), writer.parameter(0, 'String', false)]),
          ]),
        ),
      null,
    );
    expectInline(
      composedAndInline(
        { root, regions: [run], parameters: ['x', 5] },
        new FragmentPrograms(),
        'SELECT a FROM ext WHERE a > {low:Int64} AND b = {s:String}',
        { low: 5, s: 'x' },
      ),
    );
  });

  it('splices a list argument into an IN list and plans the statement without the kept program', () => {
    using kept = createRegionOf(false, true);
    using run = createRegionOf(false, false);
    // `{0} IN (1, {1})`
    const body = new ASTWriter(kept).fragment(
      (writer) =>
        call(writer, 'in', [
          writer.hole(0),
          record(writer, AST_TAG.tuple, {
            [TUPLE.items]: list(writer, [number(writer, '1'), writer.hole(1)]),
          }),
        ]),
      null,
    );
    const statement = (values: (writer: ASTWriter) => number): StatementAST => ({
      root: new ASTWriter(run).fragment(
        (writer) =>
          select(
            writer,
            [identifier(writer, 'a')],
            writer.composition(body, list(writer, [identifier(writer, 'a'), values(writer)])),
          ),
        null,
      ),
      regions: [run, kept],
      parameters: [],
    });
    const programs = new FragmentPrograms();
    expectInline(
      composedAndInline(
        statement((writer) => number(writer, '2')),
        programs,
        'SELECT a FROM ext WHERE a IN (1, 2)',
      ),
    );
    expectInline(
      composedAndInline(
        statement((writer) => list(writer, [number(writer, '2'), number(writer, '3')])),
        programs,
        'SELECT a FROM ext WHERE a IN (1, 2, 3)',
      ),
    );
  });

  it('plans an interval behind a hole as an interval shift', () => {
    using kept = createRegionOf(false, true);
    using run = createRegionOf(false, false);
    // `{0} + {1}`
    const body = new ASTWriter(kept).fragment(
      (writer) => call(writer, 'plus', [writer.hole(0), writer.hole(1)]),
      null,
    );
    const statement = (amount: (writer: ASTWriter) => number): StatementAST => ({
      root: new ASTWriter(run).fragment(
        (writer) =>
          select(writer, [
            aliased(
              writer,
              writer.composition(body, list(writer, [identifier(writer, 't'), amount(writer)])),
              'x',
            ),
          ]),
        null,
      ),
      regions: [run, kept],
      parameters: [],
    });
    const programs = new FragmentPrograms();
    expectInline(
      composedAndInline(
        statement((writer) => number(writer, '1')),
        programs,
        'SELECT t + 1 AS x FROM ext',
      ),
    );
    expectInline(
      composedAndInline(
        statement((writer) =>
          record(writer, AST_TAG.interval, {
            [INTERVAL.value]: number(writer, '1'),
            [INTERVAL.unit]: writer.string('DAY'),
          }),
        ),
        programs,
        'SELECT t + INTERVAL 1 DAY AS x FROM ext',
      ),
    );
  });

  it('reads the aggregate flag of a composed body', () => {
    using kept = createRegionOf(false, true);
    using run = createRegionOf(false, false);
    // `sum({0})`
    const body = new ASTWriter(kept).fragment((writer) => {
      writer.flag(AST_FLAG_AGGREGATE);
      return call(writer, 'sum', [writer.hole(0)]);
    }, null);
    const root = new ASTWriter(run).fragment(
      (writer) =>
        select(writer, [
          aliased(writer, writer.composition(body, list(writer, [identifier(writer, 'b')])), 's'),
        ]),
      null,
    );
    expect(root.flags & AST_FLAG_AGGREGATE).toBe(AST_FLAG_AGGREGATE);
    expectInline(
      composedAndInline(
        { root, regions: [run, kept], parameters: [] },
        new FragmentPrograms(),
        'SELECT sum(b) AS s FROM ext',
      ),
    );
  });

  it.each(COMPOSED_CASES)(
    'plans $name alike from a run region, from a kept region and with its kept programs',
    ({ body, uses }) => {
      using kept = createRegionOf(false, true);
      using unkept = createRegionOf(false, false);
      using run = createRegionOf(false, false);
      const keptBody = new ASTWriter(kept).fragment(body, null);
      const unkeptBody = new ASTWriter(unkept).fragment(body, null);
      // One set of programs serves every use, so a use reads what an earlier use kept.
      const programs = new FragmentPrograms();
      for (const { arguments: args, sql } of uses) {
        const statement = (fragment: ASTFragment): StatementAST => ({
          root: new ASTWriter(run).fragment(
            (writer) =>
              select(writer, [
                aliased(writer, writer.composition(fragment, list(writer, args(writer))), 'x'),
              ]),
            null,
          ),
          regions: [run, fragment.region],
          parameters: [],
        });
        const fromRun = fragmentPlannerView(
          statement(unkeptBody),
          settings,
          new FragmentPrograms(),
        );
        const views = composedAndInline(statement(keptBody), programs, sql);
        expect(viewSummary(views.inline)).toBe('plan');
        expect({ run: fromRun, first: views.first.view, second: views.second.view }).toEqual({
          run: views.inline,
          first: views.inline,
          second: views.inline,
        });
      }
    },
  );

  it('plans a kept record with its arguments after a planning that read it outside every composition', () => {
    using kept = createRegionOf(false, true);
    using run = createRegionOf(false, false);
    // `SELECT coalesce(<arguments := {0}>) AS x FROM ext`
    const body = new ASTWriter(kept).fragment(
      (writer) =>
        select(writer, [aliased(writer, callOver(writer, 'coalesce', writer.hole(0)), 'x')]),
      null,
    );
    const programs = new FragmentPrograms();
    // Outside a composition the hole reads no argument list, and the planner
    // has read the shape of the call before it plans the call's program.
    fragmentPlannerView({ root: body, regions: [kept], parameters: [] }, settings, programs);
    const root = new ASTWriter(run).fragment(
      (writer) =>
        writer.composition(
          body,
          list(writer, [list(writer, [identifier(writer, 'a'), identifier(writer, 'b')])]),
        ),
      null,
    );
    expectInline(
      composedAndInline(
        { root, regions: [run, kept], parameters: [] },
        programs,
        'SELECT coalesce(a, b) AS x FROM ext',
      ),
    );
  });

  it('plans a kept record that reads through a reference to another fragment as the reference reads', () => {
    using kept = createRegionOf(false, true);
    using run = createRegionOf(false, false);
    const keptWriter = new ASTWriter(kept);
    const day = keptWriter.fragment(
      (writer) => interval(writer, number(writer, '1'), writer.string('DAY')),
      null,
    );
    const hour = keptWriter.fragment(
      (writer) => interval(writer, number(writer, '2'), writer.string('HOUR')),
      null,
    );
    // `{0} + <amount>`, where the amount is a fragment of its own.
    const shifted = (amount: ASTFragment): ASTFragment =>
      keptWriter.fragment(
        (writer) => call(writer, 'plus', [writer.hole(0), writer.reference(amount)]),
        null,
      );
    const statement = (body: ASTFragment): StatementAST => ({
      root: new ASTWriter(run).fragment(
        (writer) =>
          select(writer, [
            aliased(writer, writer.composition(body, list(writer, [identifier(writer, 't')])), 'x'),
          ]),
        null,
      ),
      regions: [run, kept],
      parameters: [],
    });
    const programs = new FragmentPrograms();
    expectInline(
      composedAndInline(
        statement(shifted(day)),
        programs,
        'SELECT t + INTERVAL 1 DAY AS x FROM ext',
      ),
    );
    expectInline(
      composedAndInline(
        statement(shifted(hour)),
        programs,
        'SELECT t + INTERVAL 2 HOUR AS x FROM ext',
      ),
    );
  });

  it('reads a LIMIT whose count is a hole without an argument as no limit', () => {
    using kept = createRegionOf(false, true);
    using run = createRegionOf(false, false);
    const limited = (limit: (writer: ASTWriter) => number): ASTFragment =>
      new ASTWriter(kept).fragment(
        (writer) =>
          select(writer, [identifier(writer, 'a')], undefined, { [SELECT.limit]: limit(writer) }),
        null,
      );
    const rows = (writer: ASTWriter, count: number): number =>
      record(writer, AST_TAG.rows, { [ROWS.count]: count });
    // `SELECT a FROM ext LIMIT {0}`, with the hole as the count and as the whole clause.
    const count = limited((writer) => rows(writer, writer.hole(0)));
    const clause = limited((writer) => writer.hole(0));
    const statement = (
      body: ASTFragment,
      args: (writer: ASTWriter) => readonly number[],
    ): StatementAST => ({
      root: new ASTWriter(run).fragment(
        (writer) => writer.composition(body, list(writer, args(writer))),
        null,
      ),
      regions: [run, kept],
      parameters: [],
    });
    const programs = new FragmentPrograms();
    const five = 'SELECT a FROM ext LIMIT 5';
    const unlimited = 'SELECT a FROM ext';
    expectInline(
      composedAndInline(
        statement(count, (writer) => [number(writer, '5')]),
        programs,
        five,
      ),
    );
    expectInline(
      composedAndInline(
        statement(count, () => []),
        programs,
        unlimited,
      ),
    );
    expectInline(
      composedAndInline(
        statement(clause, (writer) => [rows(writer, number(writer, '5'))]),
        programs,
        five,
      ),
    );
    expectInline(
      composedAndInline(
        statement(clause, () => []),
        programs,
        unlimited,
      ),
    );
  });

  it('groups by the value of a parameter without a declared type or with a string value, and refuses a declared number', () => {
    using run = createRegionOf(false, false);
    // `SELECT count() AS n FROM ext GROUP BY <parameter 0>`
    const grouped = (type: string | null, value: unknown): StatementAST => ({
      root: new ASTWriter(run).fragment((writer) => {
        writer.flag(AST_FLAG_AGGREGATE);
        return select(writer, [aliased(writer, call(writer, 'count', []), 'n')], undefined, {
          [SELECT.group_by]: record(writer, AST_TAG.items, {
            [ITEMS.value]: list(writer, [writer.parameter(0, type, false)]),
          }),
        });
      }, null),
      regions: [run],
      parameters: [value],
    });
    const outcome = (type: string | null, value: unknown): string =>
      viewSummary(fragmentPlannerView(grouped(type, value), settings, new FragmentPrograms()));
    expect({
      untyped: outcome(null, 1),
      declared: outcome('Int64', 1),
      // The statement holds a number text of a number type as a number, which can be a position.
      numberText: outcome('Int64', '1'),
      string: outcome('String', 'k'),
      digits: outcome('String', '1'),
    }).toEqual({
      untyped: 'plan',
      declared: 'group_by_position',
      numberText: 'group_by_position',
      string: 'plan',
      digits: 'plan',
    });
  });

  it('reads a row count with a fraction of zeros as its integer, in a literal and in a parameter that holds its text', () => {
    using run = createRegionOf(false, false);
    const view = (statement: StatementAST): PlannerView =>
      fragmentPlannerView(statement, settings, new FragmentPrograms());
    const parsed = (sql: string, parameters: Readonly<Record<string, unknown>> = {}): PlannerView =>
      view(parsedStatementAST(sql, statementFragment(sql, run), parameters));
    // `SELECT a FROM ext LIMIT <count>`
    const limited = (
      count: (writer: ASTWriter) => number,
      parameters: readonly unknown[],
    ): PlannerView =>
      view({
        root: new ASTWriter(run).fragment(
          (writer) =>
            select(writer, [identifier(writer, 'a')], undefined, {
              [SELECT.limit]: record(writer, AST_TAG.rows, { [ROWS.count]: count(writer) }),
            }),
          null,
        ),
        regions: [run],
        parameters,
      });
    const two = parsed('SELECT a FROM ext LIMIT 2');
    const bound = parsed('SELECT a FROM ext LIMIT {n:Float64}', { n: 2 });
    const reason = (planned: PlannerView): string =>
      'remote' in planned ? planned.remote.reason : 'plan';
    expect({
      literal: isDeepStrictEqual(parsed('SELECT a FROM ext LIMIT 2.0'), two),
      point: isDeepStrictEqual(parsed('SELECT a FROM ext LIMIT 2.'), two),
      record: isDeepStrictEqual(
        limited((writer) => number(writer, '2.0'), []),
        two,
      ),
      offset: isDeepStrictEqual(
        parsed('SELECT a FROM ext LIMIT 3 OFFSET 1.0'),
        parsed('SELECT a FROM ext LIMIT 3 OFFSET 1'),
      ),
      text: isDeepStrictEqual(parsed('SELECT a FROM ext LIMIT {n:Float64}', { n: '2.0' }), bound),
      position: isDeepStrictEqual(
        limited((writer) => writer.parameter(0, 'Float64', false), ['2.0']),
        bound,
      ),
      zero: viewSummary(parsed('SELECT a FROM ext LIMIT 0.0')),
      half: reason(parsed('SELECT a FROM ext LIMIT 0.5')),
      exponent: reason(parsed('SELECT a FROM ext LIMIT 2e0')),
      // The refusal of a parameter names it where its record has a name.
      halfText: reason(parsed('SELECT a FROM ext LIMIT {n:Float64}', { n: '0.5' })),
      halfOffset: reason(parsed('SELECT a FROM ext LIMIT 3 OFFSET {skip:Float64}', { skip: 0.5 })),
      halfUnnamed: reason(limited((writer) => writer.parameter(0, 'Float64', false), ['0.5'])),
    }).toEqual({
      literal: true,
      point: true,
      record: true,
      offset: true,
      text: true,
      position: true,
      zero: 'plan',
      half: 'LIMIT must be a non-negative integer literal in memory',
      exponent: 'LIMIT must be a non-negative integer literal in memory',
      halfText: 'LIMIT parameter "n" did not resolve to a non-negative integer',
      halfOffset: 'OFFSET parameter "skip" did not resolve to a non-negative integer',
      halfUnnamed: 'LIMIT parameter did not resolve to a non-negative integer',
    });
  });

  it('refuses the value of a parameter without a declared type that a literal cannot hold', () => {
    using run = createRegionOf(false, false);
    // `SELECT * FROM ext WHERE a > <parameter 0>`
    const root = new ASTWriter(run).fragment(
      (writer) =>
        select(
          writer,
          [record(writer, AST_TAG.star, {})],
          call(writer, 'greater', [identifier(writer, 'a'), writer.parameter(0, null, false)]),
        ),
      null,
    );
    const outcome = (value: unknown): string =>
      viewSummary(
        fragmentPlannerView(
          { root, regions: [run], parameters: [value] },
          settings,
          new FragmentPrograms(),
        ),
      );
    expect({
      integer: outcome(5),
      largest: outcome(2n ** 64n - 1n),
      smallest: outcome(-(2n ** 63n)),
      beyond: outcome(2n ** 70n),
      below: outcome(-(2n ** 63n) - 1n),
      beyondAsNumber: outcome(2 ** 70),
      notANumber: outcome(Number.NaN),
      infinite: outcome(Number.POSITIVE_INFINITY),
    }).toEqual({
      integer: 'plan',
      largest: 'plan',
      smallest: 'plan',
      beyond: 'where_expression',
      below: 'where_expression',
      beyondAsNumber: 'where_expression',
      notANumber: 'where_expression',
      infinite: 'where_expression',
    });
  });

  it('refuses a statement with more compositions than a cursor addresses', () => {
    const composed = (count: number): PlannerView => {
      using kept = createRegionOf(false, true);
      using run = createRegionOf(false, false);
      // `{0} + 1`
      const body = new ASTWriter(kept).fragment(
        (writer) => call(writer, 'plus', [writer.hole(0), number(writer, '1')]),
        null,
      );
      const root = new ASTWriter(run).fragment(
        (writer) =>
          select(
            writer,
            Array.from({ length: count }, (_, index) =>
              aliased(
                writer,
                writer.composition(body, list(writer, [identifier(writer, 'a')])),
                `x${index}`,
              ),
            ),
          ),
        null,
      );
      return fragmentPlannerView(
        { root, regions: [run, kept], parameters: [] },
        settings,
        new FragmentPrograms(),
      );
    };
    expect({ within: viewSummary(composed(1000)), beyond: composed(1100) }).toEqual({
      within: 'plan',
      beyond: {
        remote: {
          keyword: 'cursor_range',
          reason:
            'The environment index 1024 of a statement cursor is outside the range 0 to 1023.',
          refusals: [],
        },
      },
    });
  });

  it('throws the error of a statement whose regions cannot be read', () => {
    const sql = 'SELECT a + 1 AS x FROM ext';
    const view = (root: ASTFragment, regions: readonly ASTRegion[]): PlannerView =>
      fragmentPlannerView({ root, regions, parameters: [] }, settings, new FragmentPrograms());
    const disposed = createRegionOf(false, false);
    const lost = statementFragment(sql, disposed);
    disposed[Symbol.dispose]();
    using kept = createRegionOf(false, true);
    using run = createRegionOf(false, false);
    const item = encodeAST(new ASTWriter(kept), parseExpression('a + 1 AS x'));
    const referencing = new ASTWriter(run).fragment(
      (writer) => select(writer, [writer.reference(item)]),
      null,
    );
    const freed = statementFragment(sql, kept);
    expect(viewSummary(view(freed, [kept]))).toBe('plan');
    kept.free(astChunkOf(freed.offset));
    expect(() => view(lost, [disposed])).toThrow(ASTRegionDisposedError);
    expect(() => view(referencing, [run])).toThrow(UnknownASTRegionError);
    expect(() => view(referencing, [kept])).toThrow(UnknownASTRegionError);
    expect(() => view(freed, [kept])).toThrow(ASTStaleFragmentError);
  });
});
