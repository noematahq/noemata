import { describe, expect, test } from 'vitest';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import { q, type QueryAliasedSelectItemNode } from '@noemata/sql/query_node.ts';
import { Table } from '@noemata/table/table.ts';
import { planInMemoryQuery } from '@noemata/sql/testing/plan_in_memory_query.ts';
import { testDialect } from '@noemata/test-dialect/dialect.ts';
import type { QueryInvocationNode } from '@noemata/sql/query_invocation_node.ts';
import { QueryListNode } from '@noemata/sql/query_list_node.ts';
import { executeInMemoryPlan } from '../../db/execute_in_memory_plan.ts';
import { inMemorySchemas } from '../../db/in_memory_schema.ts';
import { MOCK_COMPILER } from '../../blocks/nodes/testing/create_mock_db_runtime.ts';
import { emptyParameterizedView } from '../../view/model/parameterized_view_node.ts';
import { unroutedInstance } from '../../testing/compile_view.ts';
import { lowerNodeQuery, nodeQuerySQL, stepStatement } from '../../testing/node_query_sql.ts';
import { compileStatement } from '../../db/compile_statement.ts';
import type { NodeQueryStep } from '../../blocks/nodes/expressions/query/node_query.ts';
import { SEEN_INTERNAL_COLUMNS } from './seen_state.ts';
import type { SourceProjection } from './detection_source_values.ts';
import {
  identityOutputRun,
  seenAdvanceColumns,
  seenAdvanceRun,
  seenAdvanceStatement,
  seenAdvanceTemplate,
  seenGateThreshold,
  seenGroupParts,
  seenSeedColumns,
  seenSeedRows,
  seenSeedRun,
  SEEN_GATE_PARAMETERS,
  SEEN_OCCURRENCE_PARAMETER,
  type SeenAdvanceConfig,
  type SeenStatements,
} from './seen_query.ts';

const MINUTE = 60_000;
const OCCURRENCE = Date.UTC(2026, 7, 30, 12, 5);
const PRIOR = { '@expr/literal': 'prior' } as never;

/** The seed and advance statements a seen instance node builds over `HostName`. */
function queries(
  config: SeenAdvanceConfig,
  variant: 'appears' | 'disappears' = 'appears',
  projections: readonly SourceProjection[] = [],
) {
  const group = seenGroupParts(testInterning.cached, ['HostName']);
  const seedColumns = seenSeedColumns(testInterning.cached, group, projections);
  const advance = seenAdvanceStatement(
    testInterning.cached,
    seenAdvanceTemplate(variant, config),
    { columns: seenAdvanceColumns(testInterning.cached, group, projections), on: group.advanceOn },
    false,
  );
  const thresholds = {
    debounce: seenGateThreshold(config.debounce),
    horizon: seenGateThreshold(config.horizon),
  };
  return {
    seed: (occurrenceMs: number) => seenSeedRun(seedColumns, occurrenceMs),
    advance: (occurrenceMs: number, carried: typeof PRIOR) =>
      seenAdvanceRun(advance, thresholds, occurrenceMs, carried),
  } satisfies SeenStatements;
}

/** The parameter values that `run` passes, as its lowered root context carries them. */
function runValues(run: NodeQueryStep, occurrenceMs: number) {
  return lowerNodeQuery(
    run,
    { timezone: 'UTC', roundTimerange: false, timerange: { start: 0, end: occurrenceMs } },
    testDialect,
  ).context.values;
}

const advanceSQL = (seen: SeenStatements) => nodeQuerySQL(seen.advance(OCCURRENCE, PRIOR)).sql;

describe('seenSeedRun', () => {
  test('remembers every sighted identity as recorded and outputs none', () => {
    const seen = queries({
      horizon: { occurrences: 3 },
      debounce: { occurrences: 1 },
      noData: 'resolve',
    });
    expect(nodeQuerySQL(seen.seed(OCCURRENCE)).sql).toMatchInlineSnapshot(
      `"SELECT HostName AS HostName, first_seen AS first_seen, last_seen AS last_seen, {_seen_occurrence_ms:Float64} AS last_present_occurrence_ms, CAST(1 AS Float64) AS present_count, CAST(0 AS Float64) AS present_elapsed_ms, CAST(0 AS Float64) AS misses, true AS recorded, false AS \`noemata.internal.seen.output\` FROM __inline_from"`,
    );
  });

  test('seeds equal definitions with the same column items', () => {
    const config = {
      horizon: { occurrences: 3 },
      debounce: { occurrences: 1 },
      noData: 'resolve',
    } as const;
    const columns = (seen: ReturnType<typeof queries>) =>
      (stepStatement(seen.seed(OCCURRENCE), [undefined]) as QueryInvocationNode).arguments.find(
        (value) => QueryListNode.is(value),
      ) as QueryListNode;
    const [first, second] = [queries(config), queries(config)].map(columns);
    expect(first!.elements.every((item, index) => item === second!.elements[index])).toBe(true);
  });
});

describe('seenAdvanceRun', () => {
  test('full-joins the sightings to the carried set null-safely under an occurrence horizon', () => {
    const seen = queries({
      horizon: { occurrences: 3 },
      debounce: { occurrences: 1 },
      noData: 'resolve',
    });
    const advance = seen.advance(OCCURRENCE, PRIOR);
    expect({
      ...nodeQuerySQL(advance),
      settings: advance.query.settings,
    }).toMatchInlineSnapshot(`
      {
        "settings": {
          "clickhouse": {
            "join_use_nulls": 1,
          },
        },
        "sql": "SELECT coalesce(s.HostName, p.HostName) AS HostName, CASE WHEN p.last_present_occurrence_ms IS NOT NULL THEN toDateTime64(p.first_seen, 3) ELSE s.first_seen END AS first_seen, CASE WHEN s.\`noemata.internal.seen.present\` IS NOT NULL THEN s.last_seen ELSE toDateTime64(p.last_seen, 3) END AS last_seen, CAST(CASE WHEN s.\`noemata.internal.seen.present\` IS NOT NULL THEN {_seen_occurrence_ms:Float64} ELSE p.last_present_occurrence_ms END AS Float64) AS last_present_occurrence_ms, CAST(CASE WHEN s.\`noemata.internal.seen.present\` IS NOT NULL THEN coalesce(p.present_count, 0) + 1 WHEN false THEN coalesce(p.present_count, 0) ELSE 0 END AS Float64) AS present_count, CAST(CASE WHEN s.\`noemata.internal.seen.present\` IS NOT NULL THEN coalesce(p.present_elapsed_ms, 0) + CASE WHEN p.last_present_occurrence_ms IS NOT NULL AND p.misses = 0 THEN {_seen_occurrence_ms:Float64} - p.last_present_occurrence_ms ELSE 0 END WHEN false THEN coalesce(p.present_elapsed_ms, 0) ELSE 0 END AS Float64) AS present_elapsed_ms, CAST(CASE WHEN s.\`noemata.internal.seen.present\` IS NOT NULL THEN 0 ELSE coalesce(p.misses, 0) + 1 END AS Float64) AS misses, coalesce(p.recorded, false) OR s.\`noemata.internal.seen.present\` IS NOT NULL AND NOT coalesce(p.recorded, false) AND CASE WHEN false THEN CASE WHEN s.\`noemata.internal.seen.present\` IS NOT NULL THEN coalesce(p.present_elapsed_ms, 0) + CASE WHEN p.last_present_occurrence_ms IS NOT NULL AND p.misses = 0 THEN {_seen_occurrence_ms:Float64} - p.last_present_occurrence_ms ELSE 0 END WHEN false THEN coalesce(p.present_elapsed_ms, 0) ELSE 0 END ELSE CASE WHEN s.\`noemata.internal.seen.present\` IS NOT NULL THEN coalesce(p.present_count, 0) + 1 WHEN false THEN coalesce(p.present_count, 0) ELSE 0 END END >= {_seen_debounce:Float64} AS recorded, s.\`noemata.internal.seen.present\` IS NOT NULL AND NOT coalesce(p.recorded, false) AND CASE WHEN false THEN CASE WHEN s.\`noemata.internal.seen.present\` IS NOT NULL THEN coalesce(p.present_elapsed_ms, 0) + CASE WHEN p.last_present_occurrence_ms IS NOT NULL AND p.misses = 0 THEN {_seen_occurrence_ms:Float64} - p.last_present_occurrence_ms ELSE 0 END WHEN false THEN coalesce(p.present_elapsed_ms, 0) ELSE 0 END ELSE CASE WHEN s.\`noemata.internal.seen.present\` IS NOT NULL THEN coalesce(p.present_count, 0) + 1 WHEN false THEN coalesce(p.present_count, 0) ELSE 0 END END >= {_seen_debounce:Float64} AS \`noemata.internal.seen.output\` FROM __inline_from AS s FULL JOIN __inline_full_join_from AS p ON s.HostName IS NOT DISTINCT FROM p.HostName WHERE s.\`noemata.internal.seen.present\` IS NOT NULL OR NOT CASE WHEN false THEN {_seen_occurrence_ms:Float64} - CASE WHEN s.\`noemata.internal.seen.present\` IS NOT NULL THEN {_seen_occurrence_ms:Float64} ELSE p.last_present_occurrence_ms END ELSE CASE WHEN s.\`noemata.internal.seen.present\` IS NOT NULL THEN 0 ELSE coalesce(p.misses, 0) + 1 END END >= {_seen_horizon:Float64}",
        "tables": [
          "__inline_full_join_from",
        ],
      }
    `);
  });

  test('a duration horizon and a duration debounce read the occurrence end', () => {
    expect(
      advanceSQL(
        queries({
          horizon: { durationMs: 30 * MINUTE },
          debounce: { durationMs: 10 * MINUTE },
          noData: 'resolve',
        }),
      ),
    ).toMatchInlineSnapshot(
      `"SELECT coalesce(s.HostName, p.HostName) AS HostName, CASE WHEN p.last_present_occurrence_ms IS NOT NULL THEN toDateTime64(p.first_seen, 3) ELSE s.first_seen END AS first_seen, CASE WHEN s.\`noemata.internal.seen.present\` IS NOT NULL THEN s.last_seen ELSE toDateTime64(p.last_seen, 3) END AS last_seen, CAST(CASE WHEN s.\`noemata.internal.seen.present\` IS NOT NULL THEN {_seen_occurrence_ms:Float64} ELSE p.last_present_occurrence_ms END AS Float64) AS last_present_occurrence_ms, CAST(CASE WHEN s.\`noemata.internal.seen.present\` IS NOT NULL THEN coalesce(p.present_count, 0) + 1 WHEN false THEN coalesce(p.present_count, 0) ELSE 0 END AS Float64) AS present_count, CAST(CASE WHEN s.\`noemata.internal.seen.present\` IS NOT NULL THEN coalesce(p.present_elapsed_ms, 0) + CASE WHEN p.last_present_occurrence_ms IS NOT NULL AND p.misses = 0 THEN {_seen_occurrence_ms:Float64} - p.last_present_occurrence_ms ELSE 0 END WHEN false THEN coalesce(p.present_elapsed_ms, 0) ELSE 0 END AS Float64) AS present_elapsed_ms, CAST(CASE WHEN s.\`noemata.internal.seen.present\` IS NOT NULL THEN 0 ELSE coalesce(p.misses, 0) + 1 END AS Float64) AS misses, coalesce(p.recorded, false) OR s.\`noemata.internal.seen.present\` IS NOT NULL AND NOT coalesce(p.recorded, false) AND CASE WHEN true THEN CASE WHEN s.\`noemata.internal.seen.present\` IS NOT NULL THEN coalesce(p.present_elapsed_ms, 0) + CASE WHEN p.last_present_occurrence_ms IS NOT NULL AND p.misses = 0 THEN {_seen_occurrence_ms:Float64} - p.last_present_occurrence_ms ELSE 0 END WHEN false THEN coalesce(p.present_elapsed_ms, 0) ELSE 0 END ELSE CASE WHEN s.\`noemata.internal.seen.present\` IS NOT NULL THEN coalesce(p.present_count, 0) + 1 WHEN false THEN coalesce(p.present_count, 0) ELSE 0 END END >= {_seen_debounce:Float64} AS recorded, s.\`noemata.internal.seen.present\` IS NOT NULL AND NOT coalesce(p.recorded, false) AND CASE WHEN true THEN CASE WHEN s.\`noemata.internal.seen.present\` IS NOT NULL THEN coalesce(p.present_elapsed_ms, 0) + CASE WHEN p.last_present_occurrence_ms IS NOT NULL AND p.misses = 0 THEN {_seen_occurrence_ms:Float64} - p.last_present_occurrence_ms ELSE 0 END WHEN false THEN coalesce(p.present_elapsed_ms, 0) ELSE 0 END ELSE CASE WHEN s.\`noemata.internal.seen.present\` IS NOT NULL THEN coalesce(p.present_count, 0) + 1 WHEN false THEN coalesce(p.present_count, 0) ELSE 0 END END >= {_seen_debounce:Float64} AS \`noemata.internal.seen.output\` FROM __inline_from AS s FULL JOIN __inline_full_join_from AS p ON s.HostName IS NOT DISTINCT FROM p.HostName WHERE s.\`noemata.internal.seen.present\` IS NOT NULL OR NOT CASE WHEN true THEN {_seen_occurrence_ms:Float64} - CASE WHEN s.\`noemata.internal.seen.present\` IS NOT NULL THEN {_seen_occurrence_ms:Float64} ELSE p.last_present_occurrence_ms END ELSE CASE WHEN s.\`noemata.internal.seen.present\` IS NOT NULL THEN 0 ELSE coalesce(p.misses, 0) + 1 END END >= {_seen_horizon:Float64}"`,
    );
  });

  test('a miss freezes the counters under hold', () => {
    expect(
      advanceSQL(
        queries({ horizon: { occurrences: 3 }, debounce: { occurrences: 2 }, noData: 'hold' }),
      ),
    ).toMatchInlineSnapshot(
      `"SELECT coalesce(s.HostName, p.HostName) AS HostName, CASE WHEN p.last_present_occurrence_ms IS NOT NULL THEN toDateTime64(p.first_seen, 3) ELSE s.first_seen END AS first_seen, CASE WHEN s.\`noemata.internal.seen.present\` IS NOT NULL THEN s.last_seen ELSE toDateTime64(p.last_seen, 3) END AS last_seen, CAST(CASE WHEN s.\`noemata.internal.seen.present\` IS NOT NULL THEN {_seen_occurrence_ms:Float64} ELSE p.last_present_occurrence_ms END AS Float64) AS last_present_occurrence_ms, CAST(CASE WHEN s.\`noemata.internal.seen.present\` IS NOT NULL THEN coalesce(p.present_count, 0) + 1 WHEN true THEN coalesce(p.present_count, 0) ELSE 0 END AS Float64) AS present_count, CAST(CASE WHEN s.\`noemata.internal.seen.present\` IS NOT NULL THEN coalesce(p.present_elapsed_ms, 0) + CASE WHEN p.last_present_occurrence_ms IS NOT NULL AND p.misses = 0 THEN {_seen_occurrence_ms:Float64} - p.last_present_occurrence_ms ELSE 0 END WHEN true THEN coalesce(p.present_elapsed_ms, 0) ELSE 0 END AS Float64) AS present_elapsed_ms, CAST(CASE WHEN s.\`noemata.internal.seen.present\` IS NOT NULL THEN 0 ELSE coalesce(p.misses, 0) + 1 END AS Float64) AS misses, coalesce(p.recorded, false) OR s.\`noemata.internal.seen.present\` IS NOT NULL AND NOT coalesce(p.recorded, false) AND CASE WHEN false THEN CASE WHEN s.\`noemata.internal.seen.present\` IS NOT NULL THEN coalesce(p.present_elapsed_ms, 0) + CASE WHEN p.last_present_occurrence_ms IS NOT NULL AND p.misses = 0 THEN {_seen_occurrence_ms:Float64} - p.last_present_occurrence_ms ELSE 0 END WHEN true THEN coalesce(p.present_elapsed_ms, 0) ELSE 0 END ELSE CASE WHEN s.\`noemata.internal.seen.present\` IS NOT NULL THEN coalesce(p.present_count, 0) + 1 WHEN true THEN coalesce(p.present_count, 0) ELSE 0 END END >= {_seen_debounce:Float64} AS recorded, s.\`noemata.internal.seen.present\` IS NOT NULL AND NOT coalesce(p.recorded, false) AND CASE WHEN false THEN CASE WHEN s.\`noemata.internal.seen.present\` IS NOT NULL THEN coalesce(p.present_elapsed_ms, 0) + CASE WHEN p.last_present_occurrence_ms IS NOT NULL AND p.misses = 0 THEN {_seen_occurrence_ms:Float64} - p.last_present_occurrence_ms ELSE 0 END WHEN true THEN coalesce(p.present_elapsed_ms, 0) ELSE 0 END ELSE CASE WHEN s.\`noemata.internal.seen.present\` IS NOT NULL THEN coalesce(p.present_count, 0) + 1 WHEN true THEN coalesce(p.present_count, 0) ELSE 0 END END >= {_seen_debounce:Float64} AS \`noemata.internal.seen.output\` FROM __inline_from AS s FULL JOIN __inline_full_join_from AS p ON s.HostName IS NOT DISTINCT FROM p.HostName WHERE s.\`noemata.internal.seen.present\` IS NOT NULL OR NOT CASE WHEN false THEN {_seen_occurrence_ms:Float64} - CASE WHEN s.\`noemata.internal.seen.present\` IS NOT NULL THEN {_seen_occurrence_ms:Float64} ELSE p.last_present_occurrence_ms END ELSE CASE WHEN s.\`noemata.internal.seen.present\` IS NOT NULL THEN 0 ELSE coalesce(p.misses, 0) + 1 END END >= {_seen_horizon:Float64}"`,
    );
  });

  test('disappears flags every row and carries projected columns', () => {
    const projections: SourceProjection[] = [
      { name: 'Region', select: projectionItem('Region', 'any(Region)'), carried: true },
      { name: 'Load', select: projectionItem('Load', 'avg(Load)'), carried: false },
    ];
    const seen = queries(
      { horizon: { occurrences: 3 }, debounce: { occurrences: 1 }, noData: 'resolve' },
      'disappears',
      projections,
    );
    expect({
      seed: nodeQuerySQL(seen.seed(OCCURRENCE)).sql,
      advance: advanceSQL(seen),
    }).toMatchInlineSnapshot(`
      {
        "advance": "SELECT coalesce(s.HostName, p.HostName) AS HostName, coalesce(s.Region, p.Region) AS Region, s.Load AS Load, CASE WHEN p.last_present_occurrence_ms IS NOT NULL THEN toDateTime64(p.first_seen, 3) ELSE s.first_seen END AS first_seen, CASE WHEN s.\`noemata.internal.seen.present\` IS NOT NULL THEN s.last_seen ELSE toDateTime64(p.last_seen, 3) END AS last_seen, CAST(CASE WHEN s.\`noemata.internal.seen.present\` IS NOT NULL THEN {_seen_occurrence_ms:Float64} ELSE p.last_present_occurrence_ms END AS Float64) AS last_present_occurrence_ms, CAST(CASE WHEN s.\`noemata.internal.seen.present\` IS NOT NULL THEN coalesce(p.present_count, 0) + 1 WHEN false THEN coalesce(p.present_count, 0) ELSE 0 END AS Float64) AS present_count, CAST(CASE WHEN s.\`noemata.internal.seen.present\` IS NOT NULL THEN coalesce(p.present_elapsed_ms, 0) + CASE WHEN p.last_present_occurrence_ms IS NOT NULL AND p.misses = 0 THEN {_seen_occurrence_ms:Float64} - p.last_present_occurrence_ms ELSE 0 END WHEN false THEN coalesce(p.present_elapsed_ms, 0) ELSE 0 END AS Float64) AS present_elapsed_ms, CAST(CASE WHEN s.\`noemata.internal.seen.present\` IS NOT NULL THEN 0 ELSE coalesce(p.misses, 0) + 1 END AS Float64) AS misses, coalesce(p.recorded, false) OR s.\`noemata.internal.seen.present\` IS NOT NULL AND NOT coalesce(p.recorded, false) AND CASE WHEN false THEN CASE WHEN s.\`noemata.internal.seen.present\` IS NOT NULL THEN coalesce(p.present_elapsed_ms, 0) + CASE WHEN p.last_present_occurrence_ms IS NOT NULL AND p.misses = 0 THEN {_seen_occurrence_ms:Float64} - p.last_present_occurrence_ms ELSE 0 END WHEN false THEN coalesce(p.present_elapsed_ms, 0) ELSE 0 END ELSE CASE WHEN s.\`noemata.internal.seen.present\` IS NOT NULL THEN coalesce(p.present_count, 0) + 1 WHEN false THEN coalesce(p.present_count, 0) ELSE 0 END END >= {_seen_debounce:Float64} AS recorded, true AS \`noemata.internal.seen.output\` FROM __inline_from AS s FULL JOIN __inline_full_join_from AS p ON s.HostName IS NOT DISTINCT FROM p.HostName WHERE s.\`noemata.internal.seen.present\` IS NOT NULL OR NOT CASE WHEN false THEN {_seen_occurrence_ms:Float64} - CASE WHEN s.\`noemata.internal.seen.present\` IS NOT NULL THEN {_seen_occurrence_ms:Float64} ELSE p.last_present_occurrence_ms END ELSE CASE WHEN s.\`noemata.internal.seen.present\` IS NOT NULL THEN 0 ELSE coalesce(p.misses, 0) + 1 END END >= {_seen_horizon:Float64}",
        "seed": "SELECT HostName AS HostName, Region AS Region, Load AS Load, first_seen AS first_seen, last_seen AS last_seen, {_seen_occurrence_ms:Float64} AS last_present_occurrence_ms, CAST(1 AS Float64) AS present_count, CAST(0 AS Float64) AS present_elapsed_ms, CAST(0 AS Float64) AS misses, true AS recorded, false AS \`noemata.internal.seen.output\` FROM __inline_from",
      }
    `);
  });

  test('two occurrences share one statement, which reads the occurrence end as a parameter', () => {
    const seen = queries({
      horizon: { occurrences: 3 },
      debounce: { occurrences: 1 },
      noData: 'resolve',
    });
    const lowered = (occurrenceMs: number) =>
      lowerNodeQuery(
        seen.advance(occurrenceMs, PRIOR),
        { timezone: 'UTC', roundTimerange: false, timerange: { start: 0, end: occurrenceMs } },
        testDialect,
      );
    const first = lowered(OCCURRENCE);
    const second = lowered(OCCURRENCE + MINUTE);
    const gates = { [SEEN_GATE_PARAMETERS.debounce]: 1, [SEEN_GATE_PARAMETERS.horizon]: 3 };
    expect({
      statement: second.node === first.node,
      values: [first.context.values, second.context.values],
    }).toEqual({
      statement: true,
      values: [
        { [SEEN_OCCURRENCE_PARAMETER]: OCCURRENCE, ...gates },
        { [SEEN_OCCURRENCE_PARAMETER]: OCCURRENCE + MINUTE, ...gates },
      ],
    });
  });

  test('gates of every kind and threshold share one statement', () => {
    const configs: readonly SeenAdvanceConfig[] = [
      { horizon: { occurrences: 3 }, debounce: { occurrences: 1 }, noData: 'resolve' },
      { horizon: { occurrences: 48 }, debounce: { occurrences: 2 }, noData: 'resolve' },
    ];
    const durations: readonly SeenAdvanceConfig[] = [
      { horizon: { durationMs: 2 * 86_400_000 }, debounce: { durationMs: MINUTE }, noData: 'hold' },
      { horizon: { durationMs: 30 * MINUTE }, debounce: { durationMs: 5 }, noData: 'hold' },
    ];
    const statements = (group: readonly SeenAdvanceConfig[]) =>
      group.map((config) => stepStatement(queries(config).advance(OCCURRENCE, PRIOR), [undefined]));
    const [first, second] = statements(configs);
    const [long, short] = statements(durations);
    expect({ occurrences: first === second, durations: long === short }).toEqual({
      occurrences: true,
      durations: true,
    });
  });
});

describe('identityOutputRun', () => {
  test('projects the flagged rows to the variant columns', () => {
    expect({
      appears: nodeQuerySQL(
        identityOutputRun(testInterning.cached, 'appears', hostColumns([]), false),
      ).sql,
      disappears: nodeQuerySQL(
        identityOutputRun(
          testInterning.cached,
          'disappears',
          hostColumns([
            { name: 'Region', select: projectionItem('Region', 'any(Region)'), carried: true },
          ]),
          false,
        ),
      ).sql,
    }).toMatchInlineSnapshot(`
      {
        "appears": "SELECT HostName AS HostName, first_seen AS first_seen, last_seen AS last_seen FROM __inline_from WHERE \`noemata.internal.seen.output\` = true",
        "disappears": "SELECT HostName AS HostName, Region AS Region, misses AS misses, last_seen AS last_seen_at FROM __inline_from WHERE \`noemata.internal.seen.output\` = true",
      }
    `);
  });

  test('binds one interned statement for equal items, which every occurrence passes', () => {
    const run = () => identityOutputRun(testInterning.cached, 'appears', hostColumns([]), false);
    const first = run();
    expect(stepStatement(first, [undefined])).toBe(stepStatement(first, [undefined]));
    expect(run().arguments).toBe(first.arguments);
  });
});

describe('seen statements occurrence parameters', () => {
  /** The sighting span's times, as the sightings statement returns them. */
  const SEEN_AT = {
    first_seen: new Date(OCCURRENCE - 90_000),
    last_seen: new Date(OCCURRENCE - 30_000),
  };
  const sightings = Table.fromDocuments([
    { HostName: 'a', ...SEEN_AT, [SEEN_INTERNAL_COLUMNS.present]: 1 },
  ]);
  const carried = Table.fromDocuments(
    ['a', 'b'].map((HostName) => ({
      HostName,
      ...SEEN_AT,
      last_present_occurrence_ms: OCCURRENCE,
      present_count: 1,
      present_elapsed_ms: 0,
      misses: 0,
      recorded: false,
    })),
  );
  const tables = new Map([
    ['__inline_from', sightings],
    ['__inline_full_join_from', carried],
  ]);
  const schemas = inMemorySchemas(tables);
  const dialect = testDialect.withQuerySettings({ join_use_nulls: 1 })!;
  const instance = unroutedInstance(emptyParameterizedView());

  /** The rows of `run` at the occurrence ending at `ms`, compiled and planned in memory. */
  const execute = (run: NodeQueryStep, ms: number): Table => {
    const compiled = compileStatement(
      MOCK_COMPILER,
      instance,
      stepStatement(run, [undefined]),
      { values: runValues(run, ms) },
      {},
    ).compiled;
    const { plan, parameters } = planInMemoryQuery(
      compiled.node,
      schemas,
      compiled.parameters,
      dialect,
    );
    if (!('in_memory' in plan)) {
      throw new TypeError(plan.remote.reason);
    }
    return executeInMemoryPlan(plan.in_memory, tables, { parameters, program: null });
  };

  test.each(['appears', 'disappears'] as const)(
    '%s seed rows have the schema of the advance rows',
    (variant) => {
      const seen = queries(
        { horizon: { occurrences: 3 }, debounce: { occurrences: 1 }, noData: 'resolve' },
        variant,
      );
      const types = (table: Table) => Object.fromEntries(table.getSchema().scalar_types);
      expect(types(seenSeedRows(execute(seen.seed(OCCURRENCE), OCCURRENCE), variant))).toEqual(
        types(execute(seen.advance(OCCURRENCE, PRIOR), OCCURRENCE)),
      );
    },
  );

  test.each(['appears', 'disappears'] as const)(
    '%s plans its seed and advance per occurrence without freezing elapsed time or expiration',
    (variant) => {
      const seen = queries(
        {
          horizon: { durationMs: 2 * MINUTE },
          debounce: { durationMs: 2 * MINUTE },
          noData: 'hold',
        },
        variant,
      );
      for (const stage of ['seed', 'advance'] as const) {
        const executions = [OCCURRENCE + MINUTE, OCCURRENCE + 2 * MINUTE].map((ms) => {
          const run = stage === 'seed' ? seen.seed(ms) : seen.advance(ms, PRIOR);
          return execute(run, ms)
            .toRecords()
            .map((row) => ({
              host: row.HostName,
              last: row.last_present_occurrence_ms,
              elapsed: row.present_elapsed_ms,
              output: row[SEEN_INTERNAL_COLUMNS.output],
            }));
        });
        // Every occurrence compiles, so each plans its own compiled statement.
        expect(executions).toEqual([
          [
            {
              host: 'a',
              last: OCCURRENCE + MINUTE,
              elapsed: stage === 'seed' ? 0 : MINUTE,
              output: stage === 'advance' && variant === 'disappears',
            },
            ...(stage === 'seed'
              ? []
              : [{ host: 'b', last: OCCURRENCE, elapsed: 0, output: variant === 'disappears' }]),
          ],
          [
            {
              host: 'a',
              last: OCCURRENCE + 2 * MINUTE,
              elapsed: stage === 'seed' ? 0 : 2 * MINUTE,
              output: stage === 'advance',
            },
          ],
        ]);
      }
    },
  );
});

/** The seed's items over `HostName` and `projections`. */
function hostColumns(projections: readonly SourceProjection[]) {
  return seenSeedColumns(
    testInterning.cached,
    seenGroupParts(testInterning.cached, ['HostName']),
    projections,
  );
}

/** `sql` aliased under `name`, as a source projection selects it. */
function projectionItem(name: string, sql: string): QueryAliasedSelectItemNode {
  return q.uncached.aliasedSelectItem(
    q.uncached.selectItem(q.uncached.syntax.expression(sql)),
    q.uncached.unqualifiedIdentifier(name),
  );
}
