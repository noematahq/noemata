import { afterAll, beforeAll, expect, it } from 'vitest';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import { recordValues } from '@noemata/sql/compile/placeholder_values.ts';
import { q } from '@noemata/sql/query_node.ts';
import { clickhouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import { HOST_FRAME_ID } from '@noemata/frames/shared/view/model/view_scope.ts';
import { DEPLOYMENT_NAME } from '@noemata/frames/shared/db/frame_runtime.ts';
import { renderCompiledQuery } from '@noemata/sql/compile/compiled_query.ts';
import { DefinitionExpander } from '@noemata/sql/compile/expand_definitions.ts';
import { structuralKey } from '@noemata/sql/compile/with_entries.ts';
import type { TableFixture } from '@noemata/frames/shared/testing/view_fixtures.ts';
import type { ViewInstanceNode } from '@noemata/frames/shared/view/model/view_instance_node.ts';
import { unroutedInstance } from '@noemata/frames/shared/testing/compile_view.ts';
import {
  createPackTables,
  insertPackRows,
  PACK_ROW,
  PACK_TABLES,
  packBindings,
  seededRandom,
} from '../../testing/pack_tables.ts';
import { createTestClient } from '../../testing/test_client.ts';
import type { ClickHouseClientLike } from '../clickhouse_client_like.ts';
import {
  parameterizedRelationOf,
  parameterizedViewOf,
} from '../../testing/clickhouse_view_fixtures.ts';
import { CLICKHOUSE_COMPILER } from '../../testing/clickhouse_compiler_driver.ts';
import { nondeterministicCall } from './nondeterministic_functions.ts';
import { declaredTableSpec, tableDefinitionKeys } from './table_definition_keys.ts';

/** Random rows generated per table. */
const RANDOM_ROWS = 400;
/** Guided rows generated for each table filter. */
const ROWS_PER_WHERE = 10;
/** Guided rows generated for each scalar expression. */
const ROWS_PER_SCALAR = 6;
const ROW = PACK_ROW;

let client: ClickHouseClientLike;
/** Aborted when the file's tests end. */
const lifetime = new AbortController();
const database = `pack_scalars_${Math.random().toString(36).slice(2, 8)}`;

beforeAll(async () => {
  client = createTestClient();
  await client.command({ query: `CREATE DATABASE ${database}` });
});
afterAll(async () => {
  lifetime.abort();
  await client.command({ query: `DROP DATABASE IF EXISTS ${database}` });
  await client.close();
});

/** A row scalar's authored and expanded expressions. */
interface Case {
  name: string;
  expression: string;
  expanded: string;
  /**
   * The expansion with every scalar named like a physical column left as that
   * column, when that changes the expansion.
   */
  mutant: string | undefined;
}

/** A compiled view table binding and its expanded scalar and filter expressions. */
interface Prepared {
  declared: TableFixture;
  alias: string;
  cases: Case[];
  where: { sql: string } | { refused: string } | undefined;
}

/** Returns the minimum, median, and maximum of `values`. */
function spread(values: readonly number[]): { min: number; median: number; max: number } {
  const sorted = [...values].sort((a, b) => a - b);
  return {
    min: sorted[0] ?? 0,
    median: sorted[Math.floor(sorted.length / 2)] ?? 0,
    max: sorted[sorted.length - 1] ?? 0,
  };
}

interface Report {
  frames: number;
  compileFailures: string[];
  bindings: number;
  scalars: number;
  /** Number of generated rows per physical table. */
  rows: Record<string, number>;
  /** Number of scalar cases compared as authored and expanded expressions. */
  checked: number;
  equal: number;
  /** Checked scalars with more than one distinct result. */
  varying: number;
  mismatched: {
    table: string;
    name: string;
    expression: string;
    expanded: string;
    first: string;
  }[];
  refused: Record<string, number>;
  skipped: Record<string, number>;
  evaluationErrors: {
    both: number;
    bothExamples: string[];
    original: string[];
    expanded: string[];
  };
  /** Scalars whose expansion changes when shadowing scalars are left as physical columns. */
  mutants: number;
  /** Mutants whose values match the correct expansion on every row, as `table.name`. */
  survivingMutants: string[];
  whereChecked: number;
  /** Minimum, median, and maximum row counts for checked filters. */
  whereRows: { min: number; median: number; max: number; fewest: string[] };
  whereMismatched: string[];
}

it('matches expanded row scalars and filters against compiled view results', async () => {
  const report: Report = {
    frames: 0,
    compileFailures: [],
    bindings: 0,
    scalars: 0,
    rows: {},
    checked: 0,
    equal: 0,
    varying: 0,
    mismatched: [],
    refused: {},
    skipped: {},
    evaluationErrors: { both: 0, bothExamples: [], original: [], expanded: [] },
    mutants: 0,
    survivingMutants: [],
    whereChecked: 0,
    whereRows: { min: 0, median: 0, max: 0, fewest: [] },
    whereMismatched: [],
  };
  const count = (bucket: Record<string, number>, reason: string) => {
    bucket[reason] = (bucket[reason] ?? 0) + 1;
  };

  const packs = await packBindings();
  report.frames = packs.frames;
  report.compileFailures.push(...packs.compileFailures);
  report.bindings = packs.bindings.length;

  // Create the OTel source tables and read their column definitions.
  const tables = await createPackTables(client, database, lifetime.signal);
  const { columns } = tables;

  // Expand each binding's row scalars and filter over its physical columns.
  const prepared: Prepared[] = [];
  const seen = new Set<string>();
  for (const { binding: declared, alias } of packs.bindings) {
    const spec = declaredTableSpec(parameterizedRelationOf(alias, declared));
    if ('refused' in spec) {
      report.compileFailures.push(`${declared.table}: ${spec.refused}`);
      continue;
    }
    const { scope } = tableDefinitionKeys(declared, spec, recordValues({}));
    const expander = new DefinitionExpander(scope, clickhouseDialect, {
      parameters: 'keep',
      build: testInterning.cached,
    });
    const physical = columns.get(declared.table)!;
    // A wrong expansion that returns values: scalars named like a physical column read the column.
    const mutantExpander = new DefinitionExpander(
      new Map([...scope].filter(([scalar]) => !physical.has(scalar))),
      clickhouseDialect,
      { parameters: 'keep', build: testInterning.cached },
    );
    const cases: Case[] = [];
    for (const [name, scalar] of declared.scalars) {
      const resolved = scope.get(name);
      if ('measure' in scalar || resolved === undefined || !('body' in resolved)) {
        continue;
      }
      report.scalars += 1;
      const expression =
        typeof scalar.expression === 'string'
          ? scalar.expression
          : clickhouseDialect.render(scalar.expression).sql;
      const expanded = expander.expand(q.uncached.ident(name));
      if ('refused' in expanded) {
        const reason = expanded.refused.includes('opaque text')
          ? 'opaque text reads a scalar'
          : expanded.refused.includes('cycle')
            ? 'cycle'
            : expanded.refused.includes('parameter')
              ? 'binds a parameter'
              : expanded.refused.includes('subquery')
                ? 'reads a subquery'
                : 'other';
        count(report.refused, reason);
        continue;
      }
      const sql = clickhouseDialect.render(expanded.expression).sql;
      const names =
        clickhouseDialect.textFacts(q.uncached.syntax.expression(sql))?.names ?? new Set<string>();
      if ([...names].some((reference) => reference.startsWith('_') && !physical.has(reference))) {
        count(report.skipped, 'reads a binding above the table');
        continue;
      }
      if (nondeterministicCall(sql) !== undefined) {
        count(report.skipped, 'calls a non-deterministic function');
        continue;
      }
      const dedupe = `${declared.table}\u0000${name}\u0000${expression}\u0000${sql}`;
      if (seen.has(dedupe)) {
        count(report.skipped, 'duplicate of a checked scalar');
        continue;
      }
      seen.add(dedupe);
      const mutated = mutantExpander.expand(q.uncached.ident(name));
      const mutant =
        'refused' in mutated ? undefined : clickhouseDialect.render(mutated.expression).sql;
      cases.push({
        name,
        expression,
        expanded: sql,
        mutant: mutant === undefined || formOf(mutant) === formOf(sql) ? undefined : mutant,
      });
    }
    const expandedWhere = spec.where === undefined ? undefined : expander.expand(spec.where);
    prepared.push({
      declared,
      alias,
      cases,
      where:
        expandedWhere === undefined
          ? undefined
          : 'refused' in expandedWhere
            ? { refused: expandedWhere.refused }
            : { sql: clickhouseDialect.render(expandedWhere.expression).sql },
    });
  }

  // Generate rows from the values used by each scalar and filter.
  const random = seededRandom(42);
  for (const table of PACK_TABLES) {
    const over = prepared.filter(({ declared }) => declared.table === table);
    report.rows[table] = await insertPackRows(client, database, table, tables, {
      expressions: over.flatMap(({ cases }) => cases.map((c) => c.expanded)),
      wheres: over.flatMap(({ where }) =>
        where !== undefined && 'sql' in where ? [where.sql] : [],
      ),
      random,
      randomRows: RANDOM_ROWS,
      rowsPerWhere: ROWS_PER_WHERE,
      rowsPerExpression: ROWS_PER_SCALAR,
    });
  }

  const query = async (sql: string, parameters: Record<string, unknown> = {}) =>
    (
      await client.query({
        query: sql,
        query_params: parameters,
        format: 'JSONEachRow',
        clickhouse_settings: { max_threads: 1 },
      })
    ).json<Record<string, unknown>>();

  const whereRows: { where: string; kept: number }[] = [];
  for (const { declared, alias, cases, where } of prepared) {
    const binding: TableFixture = { ...declared, table: `${database}.${declared.table}` };
    const instanceOf = (table: TableFixture) =>
      unroutedInstance(parameterizedViewOf({ [alias]: table }));
    const filtered = instanceOf(binding);
    // Compare scalar values across all source rows, including rows the filter removes.
    const { where: _where, ...unfilteredBinding } = binding;
    const unfiltered = instanceOf(unfilteredBinding);
    const originalOver = async (instance: ViewInstanceNode, names: string[]) => {
      const node = clickhouseDialect.parseOrThrow(
        q.uncached,
        `SELECT ${[ROW, ...names.map((name, i) => `toString(${quote(name)}) AS c${i}`)].join(', ')} FROM ${quote(alias)} ORDER BY ${ROW}`,
      );
      const compiled = renderCompiledQuery(
        CLICKHOUSE_COMPILER.compile(instance, node),
        clickhouseDialect,
      );
      return query(compiled.sql, compiled.parameters);
    };
    const original = (names: string[]) => originalOver(unfiltered, names);
    const rewritten = async (sqls: string[], filter?: string) =>
      query(
        `SELECT ${[ROW, ...sqls.map((sql, i) => `toString(${sql}) AS c${i}`)].join(', ')} ` +
          `FROM ${binding.table}${filter === undefined ? '' : ` WHERE ${filter}`} ORDER BY ${ROW}`,
      );

    // Compare rows selected by the compiled filter with rows selected by its expansion.
    if (where !== undefined && 'refused' in where) {
      count(report.refused, `where: ${where.refused.slice(0, 60)}`);
    } else if (where !== undefined && clickhouseDialect.scanPlaceholders(where.sql).length > 0) {
      count(report.skipped, 'where binds a route parameter');
    } else if (
      where !== undefined &&
      clickhouseDialect
        .textFacts(q.uncached.syntax.expression(where.sql))
        ?.names.has(HOST_FRAME_ID) === true
    ) {
      count(report.skipped, `where reads ${HOST_FRAME_ID}`);
    } else if (
      where !== undefined &&
      clickhouseDialect
        .textFacts(q.uncached.syntax.expression(where.sql))
        ?.names.has(DEPLOYMENT_NAME) === true
    ) {
      count(report.skipped, `where reads ${DEPLOYMENT_NAME}`);
    } else if (where !== undefined) {
      report.whereChecked += 1;
      try {
        const [a, b] = await Promise.all([originalOver(filtered, []), rewritten([], where.sql)]);
        whereRows.push({ where: `${declared.table}: ${where.sql}`, kept: a.length });
        if (JSON.stringify(a) !== JSON.stringify(b)) {
          report.whereMismatched.push(`${declared.table} ${where.sql}`);
        }
      } catch (error) {
        report.whereMismatched.push(`${declared.table}: ${String(error).slice(0, 200)}`);
      }
    }

    const compare = async (batch: Case[]): Promise<void> => {
      const [a, b] = await Promise.all([
        original(batch.map((c) => c.name)).catch((error: unknown) => error as Error),
        rewritten(batch.map((c) => c.expanded)).catch((error: unknown) => error as Error),
      ]);
      if ((a instanceof Error || b instanceof Error) && batch.length > 1) {
        for (const single of batch) {
          await compare([single]);
        }
        return;
      }
      if (a instanceof Error || b instanceof Error) {
        const [only] = batch;
        if (a instanceof Error && b instanceof Error) {
          report.evaluationErrors.both += 1;
          if (report.evaluationErrors.bothExamples.length < 8) {
            report.evaluationErrors.bothExamples.push(
              `${declared.table}.${only!.name}: ${String(a).slice(0, 160)}`,
            );
          }
        } else if (a instanceof Error) {
          report.evaluationErrors.original.push(
            `${declared.table}.${only!.name}: ${String(a).slice(0, 200)}`,
          );
        } else {
          report.evaluationErrors.expanded.push(
            `${declared.table}.${only!.name}: ${String(b).slice(0, 200)}`,
          );
        }
        return;
      }
      for (const [i, c] of batch.entries()) {
        report.checked += 1;
        const left = a.map((row) => [row[ROW], row[`c${i}`]]);
        const right = b.map((row) => [row[ROW], row[`c${i}`]]);
        if (JSON.stringify(left) === JSON.stringify(right)) {
          report.equal += 1;
          const values = new Set(left.map(([, value]) => JSON.stringify(value)));
          if (values.size > 1) {
            report.varying += 1;
          }
        } else {
          const at = left.findIndex((pair, k) => JSON.stringify(pair) !== JSON.stringify(right[k]));
          report.mismatched.push({
            table: declared.table,
            ...c,
            first: JSON.stringify([left[at], right[at], left.length, right.length]),
          });
        }
      }
    };
    for (let i = 0; i < cases.length; i += 40) {
      await compare(cases.slice(i, i + 40));
    }
    // The rows must tell the correct expansion apart from the mutant.
    for (const c of cases) {
      if (c.mutant === undefined) {
        continue;
      }
      report.mutants += 1;
      const [correct, mutant] = await Promise.all([
        rewritten([c.expanded]),
        rewritten([c.mutant]).catch((error: unknown) => error as Error),
      ]);
      if (!(mutant instanceof Error) && JSON.stringify(correct) === JSON.stringify(mutant)) {
        report.survivingMutants.push(`${declared.table}.${c.name}`);
      }
    }
  }
  report.whereRows = {
    ...spread(whereRows.map((entry) => entry.kept)),
    fewest: [...whereRows]
      .sort((a, b) => a.kept - b.kept)
      .slice(0, 10)
      .map((entry) => `${entry.kept} rows: ${entry.where.slice(0, 240)}`),
  };

  expect(report.checked).toBeGreaterThan(0);
  expect(report.mismatched).toEqual([]);
  expect(report.whereMismatched).toEqual([]);
  expect(report.evaluationErrors.original).toEqual([]);
  expect(report.evaluationErrors.expanded).toEqual([]);
  // Require varied scalar results and at least one row per checked filter.
  expect(report.varying / report.checked).toBeGreaterThan(0.95);
  expect(report.whereRows.min).toBeGreaterThan(0);
  // A scalar named like a physical column has a mutant that reads the column instead; the rows
  // must tell the two apart. The shipped packs currently declare no such scalar.
  expect(report.survivingMutants).toEqual([]);
}, 600_000);

/** Returns ClickHouse's structural key for an expression. */
function formOf(sql: string): string {
  return structuralKey(
    clickhouseDialect.canonicalExpression(
      clickhouseDialect.parseExpressionOrThrow(q.uncached, sql),
    ),
  );
}

function quote(name: string): string {
  return /^[A-Za-z_][A-Za-z0-9_]*$/.test(name) ? name : `\`${name.replaceAll('`', '\\`')}\``;
}
