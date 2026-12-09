import { float64, int64, uint64, utf8 } from '@uwdata/flechette';
import { describe, expect, test } from 'vitest';
import { clickhouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import { isInMemoryPlan } from '@noemata/sql/plan/query_plan.ts';
import { planInMemoryQuery } from '@noemata/sql/testing/plan_in_memory_query.ts';
import { Table } from '@noemata/table/table.ts';
import { testDialect } from '@noemata/test-dialect/dialect.ts';
import { q, type QueryNode } from '@noemata/sql/query_node.ts';
import type { QueryInterningTable } from '@noemata/sql/query_interning_table.ts';
import type { KeptStatement } from '@noemata/sql/kept_statement.ts';
import { expr } from '@noemata/frames-schema/blocks/expression.ts';
import type { ResolvedDetectionThreshold } from '@noemata/frames-schema/workflows/detection/detection_schema.ts';
import { equalInMemorySchemas } from '@noemata/table/in_memory_schema.ts';
import { constantSource } from '../../blocks/runtime/expressions/expression_source.ts';
import { bindMockStatement } from '../../blocks/nodes/testing/create_mock_db_runtime.ts';
import type { PlanDriver } from '../../db/engine_plan.ts';
import { ExecutionRegions } from '../../db/execution_regions.ts';
import { statementQuery, type InstanceStatement } from '../../db/instance_statement.ts';
import { compiledStatementOf } from '../../db/testing/compiled_statement.ts';
import { preparedStatementOf } from '../../db/testing/prepared_statement.ts';
import { inMemorySchemas } from '../../db/in_memory_schema.ts';
import { executeInMemoryPlan } from '../../db/execute_in_memory_plan.ts';
import { NODE_QUERY_SOURCE } from '../../blocks/nodes/expressions/query/node_query.ts';
import { ALERT_JOIN_COLUMNS } from './alert_columns.ts';
import { AlertMachine } from './alert_machine.ts';
import { PRIOR_SOURCE } from './alert_query.ts';
import { ALERT_KEY_COLUMN, emptyAlertState } from './alert_state.ts';
import { alertTestFlags, alertTestKeys } from './alert_test_pipeline.ts';
import { alertRecordEmit } from './alert_record_emit.ts';
import { alertTransitionParameters, alertTransitionStatement } from './alert_transition_query.ts';
import type { DetectionEmits } from './detection_emit_projection.ts';
import { thresholdDetectionNode } from './detection_node.ts';
import {
  thresholdColumns,
  thresholdConditions,
  thresholdEvaluation,
  thresholdFlagSource,
  thresholdItems,
  thresholdLevels,
} from './threshold_evaluation.ts';

/** The input table of a projection, which a statement reads by name only. */
const INPUT = expr('@expr/raw', constantSource(null));

const DRIVER: PlanDriver = {
  queryDialect: clickhouseDialect,
  render: (node, options) => clickhouseDialect.render(node, options),
  bind: bindMockStatement,
};

const RUN = {
  occurrence: { ms: Date.UTC(2026, 7, 30, 12), iso: '2026-08-30T12:00:00.000Z' },
  workflowRef: '@frames/wf.workflows.json#detector',
};

/** The statements of one threshold detection, by family. */
type Statements = Record<string, QueryNode>;

/** The query of a statement that a machine or an emit binds. */
function query(statement: QueryNode | InstanceStatement): QueryNode {
  return statementQuery(statement);
}

/** The emit statement of a bound emit site. */
function emitStatement(emits: DetectionEmits): QueryNode {
  if (!('bound' in emits)) {
    throw new TypeError('expected a bound emit site');
  }
  return query(emits.bound.prepared[0]!.arguments);
}

/** The alert machine of the threshold detection `detection`, its node and its levels. */
function thresholdMachine(detection: ResolvedDetectionThreshold) {
  const build = q.uncached;
  const node = thresholdDetectionNode(build, detection);
  const alert = detection.alert!;
  const levels = thresholdLevels(build, alert, node);
  const machine = new AlertMachine(build, {
    definition: alert,
    groups: node.groupBy.alert,
    carriedColumns: [],
    evaluationColumns: thresholdColumns(node, [], levels),
    valueColumn: 'value',
    conditions: thresholdConditions(alert),
    flags: thresholdFlagSource(levels),
    retire: null,
    stepIndex: 0,
    kept: false,
  });
  return { build, node, levels, machine };
}

/** The parameter values of a transition run of {@link RUN} of the machine of `detection`. */
function runParameters(detection: ResolvedDetectionThreshold): Readonly<Record<string, unknown>> {
  const { machine } = thresholdMachine(detection);
  const run = machine.transition({ evaluation: INPUT, state: INPUT, hold: false, ...RUN });
  return alertTransitionParameters(run.arguments, run.arguments.machine.parameters);
}

/**
 * The statements of the threshold detection `detection`: the ClickHouse
 * evaluation, the transition of a run that does not hold and of one that
 * does, the state and output projections, and the transition record emit.
 */
function statements(detection: ResolvedDetectionThreshold): Statements {
  const { build, node, levels, machine } = thresholdMachine(detection);
  const transition = (hold: boolean) => {
    const run = machine.transition({ evaluation: INPUT, state: INPUT, hold, ...RUN });
    return query(alertTransitionStatement(run.arguments.machine, run.arguments));
  };
  const record = alertRecordEmit(
    build,
    {
      emissionIndex: 0,
      persistent: true,
      emit: { log: {} },
      body: null,
      attributes: null,
      resourceAttributes: null,
    },
    {
      kind: 'threshold',
      identity: node.groupBy.identity,
      observedRoute: null,
      columns: machine.transitionColumns,
    },
    false,
  );
  return {
    evaluation: query(
      thresholdEvaluation(
        build,
        node,
        thresholdItems(build, node, [], levels),
        null,
        clickhouseDialect,
        false,
      ).statement,
    ),
    transition: transition(false),
    held: transition(true),
    state: query(machine.stateProjection(INPUT).arguments),
    output: query(machine.outputProjection(INPUT).arguments),
    record: emitStatement(record.emits),
  };
}

/** The kept statement that `node` with `parameters` composes to in the kept region of `table`. */
function kept(
  node: QueryNode,
  parameters: Readonly<Record<string, unknown>>,
  table: QueryInterningTable,
  regions: ExecutionRegions,
): KeptStatement {
  return preparedStatementOf(DRIVER, compiledStatementOf(node, parameters, table), regions).kept;
}

/** The number of distinct kept statements of each family over the statements of `detections`. */
function shapes(detections: readonly ResolvedDetectionThreshold[]): Record<string, number> {
  using table = q.table();
  const regions = new ExecutionRegions();
  try {
    const families = new Map<string, Set<KeptStatement>>();
    for (const detection of detections) {
      const parameters = runParameters(detection);
      for (const [family, node] of Object.entries(statements(detection))) {
        const family$ = families.get(family) ?? new Set();
        family$.add(kept(node, parameters, table, regions));
        families.set(family, family$);
      }
    }
    return Object.fromEntries([...families].map(([family, kept$]) => [family, kept$.size]));
  } finally {
    regions[Symbol.dispose]();
  }
}

/** The authored structure every detection of a test shares. */
const AUTHORED = {
  emit: false,
  from: 'traces',
  where: "StatusCode != ''",
  value: 'countIf(StatusCode = 2) / count()',
  require: 'count() >= 20',
} as const satisfies Partial<ResolvedDetectionThreshold>;

/**
 * Alert configurations that differ in levels, comparator kinds, bounds, gates,
 * `no_data` and conditions. No two configure the same comparator kinds at the
 * same levels.
 */
const CONFIGURATIONS: ReadonlyArray<NonNullable<ResolvedDetectionThreshold['alert']>> = [
  { levels: { critical: { above: 0.2 } } },
  { levels: { warning: { enter: { above: 0.05 }, leave: { below: 0.03 } } }, for: 3 },
  {
    levels: { critical: { outside: [1, 5] }, info: { between: [0.5, 2] } },
    for: { up: '2m', down: 2 },
    no_data: 'hold',
  },
  {
    levels: {
      critical: { below: 10 },
      warning: { enter: { between: [10, 20] }, leave: { outside: [8, 22] } },
      info: { above: 30 },
    },
    for: { down: '5m' },
  },
  { levels: { info: { enter: { below: 7.5 }, leave: { above: 9 } } }, no_data: 'hold', for: '10m' },
];

/** The authored structure of detections whose levels are plain comparators: no `require` guard. */
const PLAIN = {
  emit: false,
  from: 'traces',
  where: "StatusCode != ''",
  value: 'countIf(StatusCode = 2) / count()',
} as const satisfies Partial<ResolvedDetectionThreshold>;

/**
 * Alert configurations of each comparator kind without an authored leave
 * comparator, which differ in levels, bounds, gates and `no_data`.
 */
const PLAIN_CONFIGURATIONS: Readonly<
  Record<string, NonNullable<ResolvedDetectionThreshold['alert']>>
> = {
  above: { levels: { critical: { above: 0.2 } } },
  below: { levels: { warning: { below: 12 } }, for: 3 },
  between: { levels: { info: { between: [0.5, 2] } }, for: { up: '2m', down: 2 } },
  outside: { levels: { critical: { outside: [-1, 300] } }, no_data: 'hold' },
  levels: {
    levels: { critical: { above: 30 }, warning: { between: [10, 20] }, info: { below: 1e-3 } },
    for: '10m',
  },
};

/** `configuration` with the instance limit `limit`, or without one for `null`. */
function limited(
  configuration: NonNullable<ResolvedDetectionThreshold['alert']>,
  limit: number | null,
): NonNullable<ResolvedDetectionThreshold['alert']> {
  return limit === null ? configuration : { ...configuration, limit };
}

describe('threshold statement shapes', () => {
  test('detections that differ only in their alert configuration share every in-memory statement', () => {
    const detections = CONFIGURATIONS.map((alert) => ({
      ...AUTHORED,
      group_by: 'ServiceName',
      alert,
    }));
    expect(shapes(detections)).toEqual({
      // One for each set of comparator kinds by level.
      evaluation: CONFIGURATIONS.length,
      transition: 1,
      held: 1,
      state: 1,
      output: 1,
      record: 1,
    });
  });

  test('detections with the same comparator kinds at the same levels share the evaluation', () => {
    const configurations: ReadonlyArray<NonNullable<ResolvedDetectionThreshold['alert']>> = [
      CONFIGURATIONS[3]!,
      {
        levels: {
          critical: { below: -1 },
          warning: { enter: { between: [-20.5, -0.25] }, leave: { outside: [-1e-7, 2.5e21] } },
          info: { above: 9007199254740992 },
        },
        limit: 3,
        for: { up: 4, down: '1m' },
      },
      {
        levels: {
          critical: { below: 1e-300 },
          warning: { enter: { between: [0.5, 2] }, leave: { outside: [-1e300, 7] } },
          info: { above: -0.001 },
        },
        limit: 7,
        no_data: 'hold',
      },
    ];
    const detections = configurations.map((alert) => ({
      ...AUTHORED,
      group_by: 'ServiceName',
      alert: alert.limit === undefined ? limited(alert, 3) : alert,
    }));
    expect(shapes(detections)).toEqual({
      evaluation: 1,
      transition: 1,
      held: 1,
      state: 1,
      output: 1,
      record: 1,
    });
  });

  test('the in-memory engine joins the evaluation and the carried state on the key column', () => {
    const detection = { ...AUTHORED, group_by: 'ServiceName', alert: CONFIGURATIONS[1]! };
    const { transition } = statements(detection);
    const flags = alertTestFlags(['warning']);
    const evaluation = Table.fromArrays(
      { ServiceName: ['checkout'], value: [0.1], ...flags, ...alertTestKeys([['checkout']]) },
      {
        types: {
          ServiceName: utf8(),
          ...Object.fromEntries(['value', ...Object.keys(flags)].map((name) => [name, float64()])),
          [ALERT_KEY_COLUMN]: utf8(),
        },
      },
    );
    const tables = new Map([
      [NODE_QUERY_SOURCE, evaluation],
      [PRIOR_SOURCE, emptyAlertState({ ServiceName: utf8() })],
    ]);
    const { plan } = planInMemoryQuery(
      transition,
      inMemorySchemas(tables),
      runParameters(detection),
      testDialect,
    );
    if (!isInMemoryPlan(plan)) {
      throw new Error(plan.remote.reason);
    }
    const joins: Array<{ keys: unknown[] }> = [];
    const visit = (value: unknown): void => {
      if (Array.isArray(value)) {
        value.forEach(visit);
      } else if (typeof value === 'object' && value !== null) {
        if ('join' in value && typeof value.join === 'object' && value.join !== null) {
          joins.push(value.join as { keys: unknown[] });
        }
        Object.values(value).forEach(visit);
      }
    };
    visit(plan.in_memory);
    // One hash key: the evaluation's key column and the carried key column.
    expect(joins.map(({ keys }) => keys.length)).toEqual([1]);
  });

  test('the transitions of machines with and without an instance limit produce one schema', () => {
    const flags = alertTestFlags(['warning']);
    const evaluation = Table.fromArrays(
      { ServiceName: ['checkout'], value: [0.1], ...flags, ...alertTestKeys([['checkout']]) },
      {
        types: {
          ServiceName: utf8(),
          ...Object.fromEntries(['value', ...Object.keys(flags)].map((name) => [name, float64()])),
          [ALERT_KEY_COLUMN]: utf8(),
        },
      },
    );
    const tables = new Map([
      [NODE_QUERY_SOURCE, evaluation],
      [PRIOR_SOURCE, emptyAlertState({ ServiceName: utf8() })],
    ]);
    const [unlimited, limitedTo] = [null, 5].map((limit) => {
      const detection = {
        ...AUTHORED,
        group_by: 'ServiceName',
        alert: limited(CONFIGURATIONS[1]!, limit),
      };
      const { plan, parameters } = planInMemoryQuery(
        statements(detection).transition,
        inMemorySchemas(tables),
        runParameters(detection),
        testDialect,
      );
      if (!isInMemoryPlan(plan)) {
        throw new Error(plan.remote.reason);
      }
      return executeInMemoryPlan(plan.in_memory, tables, { parameters, program: null });
    });
    expect({
      rejected: unlimited!.getSchema().scalar_types.get(ALERT_JOIN_COLUMNS.rejected),
      equal: equalInMemorySchemas(unlimited!.getSchema(), limitedTo!.getSchema()),
    }).toEqual({
      rejected: limitedTo!.getSchema().scalar_types.get(ALERT_JOIN_COLUMNS.rejected),
      equal: true,
    });
  });

  test('the shapes follow the groupings and whether an instance limit applies', () => {
    const groupings = [[], ['ServiceName'], ['ServiceName', 'SpanName']];
    const detections = groupings.flatMap((group_by) =>
      [null, 5, 100].flatMap((limit) =>
        CONFIGURATIONS.map((alert) => ({ ...AUTHORED, group_by, alert: limited(alert, limit) })),
      ),
    );
    expect(shapes(detections)).toEqual({
      // One for each grouping and set of comparator kinds by level.
      evaluation: groupings.length * CONFIGURATIONS.length,
      // With and without window ranks for each grouping.
      transition: 6,
      held: 6,
      state: 3,
      output: 3,
      record: 3,
    });
  });

  test('detections whose levels are plain comparators share the evaluation of each grouping', () => {
    const groupings = [[], ['ServiceName'], ['ServiceName', 'SpanName']];
    const detections = groupings.flatMap((group_by) =>
      [null, 5].flatMap((limit) =>
        Object.values(PLAIN_CONFIGURATIONS).map((alert) => ({
          ...PLAIN,
          group_by,
          alert: limited(alert, limit),
        })),
      ),
    );
    expect(shapes(detections)).toEqual({
      // One for each grouping, whatever the comparator kinds by level.
      evaluation: groupings.length,
      // With and without window ranks for each grouping.
      transition: 6,
      held: 6,
      state: 3,
      output: 3,
      record: 3,
    });
  });

  test('the in-memory engine plans the transition that computes the flags of each comparator kind', () => {
    const readings = { Float64: float64(), Int64: int64(), UInt64: uint64() };
    const refusals = Object.entries(PLAIN_CONFIGURATIONS).flatMap(([kind, configuration]) =>
      [null, 5].flatMap((limit) =>
        Object.entries(readings).flatMap(([type, reading]) => {
          const alert = limited(configuration, limit);
          const { transition, held } = statements({ ...PLAIN, group_by: 'ServiceName', alert });
          const evaluation = Table.fromArrays(
            { ServiceName: ['checkout'], value: [2], ...alertTestKeys([['checkout']]) },
            { types: { ServiceName: utf8(), value: reading, [ALERT_KEY_COLUMN]: utf8() } },
          );
          const tables = new Map([
            [NODE_QUERY_SOURCE, evaluation],
            [PRIOR_SOURCE, emptyAlertState({ ServiceName: utf8() })],
          ]);
          const parameters = runParameters({ ...PLAIN, group_by: 'ServiceName', alert });
          return [transition, held].flatMap((statement) => {
            const { plan } = planInMemoryQuery(
              statement,
              inMemorySchemas(tables),
              parameters,
              testDialect,
            );
            return isInMemoryPlan(plan) ? [] : [{ kind, limit, type, reason: plan.remote.reason }];
          });
        }),
      ),
    );
    expect(refusals).toEqual([]);
  });
});
