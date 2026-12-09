import { describe, expect, test } from 'vitest';
import { q } from '@noemata/sql/query_node.ts';
import { testDialect } from '@noemata/test-dialect/dialect.ts';
import type { ResolvedDetectionBurnRate } from '@noemata/frames-schema/workflows/detection/detection_schema.ts';
import { createPreparingMockDBEngine } from '../../blocks/nodes/testing/create_mock_db_runtime.ts';
import { CLOSED_PLAN } from '../../db/compiled_plan.ts';
import type { InstanceStatementEngine } from '../../db/instance_statement.ts';
import { PreparedStatement, type OccurrencePlan } from '../../db/prepared_statement.ts';
import { ViewCompiler } from '../../db/view_compiler.ts';
import type { ViewCompileOptions } from '../../db/view_compile_options.ts';
import { discovered, TEST_COMPILER_DRIVER, unroutedInstance } from '../../testing/compile_view.ts';
import { testMeasure } from '../../testing/test_measure.ts';
import { parameterizedViewOf, type ScalarFixture } from '../../testing/view_fixtures.ts';
import {
  BURN_RATE_READING_COUNT,
  burnRateAlertDefinition,
  burnRateLattice,
} from './burn_rate_lattice.ts';
import { BurnRateInstanceNode } from './detection_instance_node.ts';
import { instanceOf, keptShapes, stageStatements } from './testing/statement_shapes.ts';

const MINUTE = 60_000;
const END = Date.UTC(2026, 8, 17, 12);
/** The options of a compile without filters or inline tables. */
const NO_OPTIONS: ViewCompileOptions = {};

const SCALARS = new Map<string, ScalarFixture>([
  [
    'Good',
    {
      title: 'Good',
      measure: testMeasure({ counter: { value: '1', where: 'NOT IsError', temporality: 'delta' } }),
    },
  ],
  [
    'Total',
    { title: 'Total', measure: testMeasure({ counter: { value: '1', temporality: 'delta' } }) },
  ],
  [
    'Availability',
    { title: 'Availability', measure: testMeasure({ sli: { good: 'Good', total: 'Total' } }) },
  ],
]);
const VIEW = parameterizedViewOf({ traces: { table: 'events', scalars: SCALARS } });

/**
 * The statements of the burn-rate detection `detection`, with the default
 * alert when it authors none: the evaluation, the alert machine, the
 * transition record and the settled gauges.
 */
function statements(detection: ResolvedDetectionBurnRate) {
  const alert = detection.alert ?? burnRateAlertDefinition(burnRateLattice(detection));
  const instance = instanceOf({ burn_rate: { ...detection, alert } }, VIEW);
  return {
    ...stageStatements(instance.stages(null)),
    ...(instance.emits !== null && stageStatements({ emits: instance.emits }, 'settled ')),
  };
}

/** The number of distinct kept statements of each family over `detections`. */
function shapes(detections: readonly ResolvedDetectionBurnRate[]): Record<string, number> {
  return keptShapes(detections, statements);
}

/** The authored structure every detection of a test shares. */
const AUTHORED = {
  from: 'traces',
  where: "ServiceName != ''",
  group_by: 'ServiceName',
  sli: 'Availability',
} as const satisfies Partial<ResolvedDetectionBurnRate>;

/** The default alert of the lattice, which is equal for every objective and window. */
const DEFAULT_ALERT = burnRateAlertDefinition(
  burnRateLattice({ ...AUTHORED, objective: 99.9, window: '30d' }),
);

/** Configurations that differ in the objective, the window, the gates and `no_data`. */
const CONFIGURATIONS: ReadonlyArray<
  Pick<ResolvedDetectionBurnRate, 'objective' | 'window' | 'alert'>
> = [
  { objective: 99.9, window: '30d' },
  { objective: 99.5, window: '28d' },
  { objective: 99, window: '7d', alert: { ...DEFAULT_ALERT, for: 3 } },
  { objective: 99.95, window: '90d', alert: { ...DEFAULT_ALERT, for: '10m', no_data: 'hold' } },
  { objective: 95, window: '36h', alert: { ...DEFAULT_ALERT, for: { up: '2m', down: 2 } } },
];

describe('burn-rate statement shapes', () => {
  test('detections that differ only in their objective, window and alert gates share every kept statement', () => {
    const detections = CONFIGURATIONS.map((configuration) => ({ ...AUTHORED, ...configuration }));
    expect(shapes(detections)).toEqual({
      // The evaluation, the alert machine, the transition record, and the
      // settled gauges and alert metrics.
      'query 0': 1,
      'machine 0 held': 1,
      'machine 0 output': 1,
      'machine 0 state': 1,
      'machine 0 transition': 1,
      'emit 0.0': 1,
      'settled emit 0.0': 1,
      'settled emit 0.1': 1,
    });
  });

  test('a kept node prepares its evaluation once and binds the windows of each occurrence', () => {
    const detection = { ...AUTHORED, ...CONFIGURATIONS[0]! };
    const kept = instanceOf(
      { burn_rate: { ...detection, alert: burnRateAlertDefinition(burnRateLattice(detection)) } },
      VIEW,
      true,
    );
    if (!(kept instanceof BurnRateInstanceNode)) {
      throw new TypeError('expected a burn-rate instance node');
    }
    // The fixture's measures have no lowering, so the evaluation compiles
    // against a timed view whose SLI counts are aggregate expressions.
    const instance = unroutedInstance(
      parameterizedViewOf({
        traces: {
          table: 'events',
          timestamp: q.cached.ident('Timestamp'),
          scalars: new Map<string, ScalarFixture>([
            ['Good', { title: 'Good', expression: 'countIf(NOT IsError)' }],
            ['Total', { title: 'Total', expression: 'count()' }],
          ]),
        },
      }),
    );
    const engine = createPreparingMockDBEngine(
      new ViewCompiler(
        TEST_COMPILER_DRIVER,
        discovered(() => undefined),
      ),
    );
    let compiles = 0;
    const counting: InstanceStatementEngine = {
      compiler: engine.compiler,
      compileStatement: (...args) => {
        compiles += 1;
        return engine.compileStatement(...args);
      },
      plan: (...args) => engine.plan(...args),
      prepare: (...args) => engine.prepare(...args),
      planDemandTime: () => engine.planDemandTime(),
    };
    const run = kept.evaluation;
    /** The evaluation's statement and root context at the occurrence that ends at `end`. */
    const at = (end: number) => {
      const { instanceStatement, context } = run.query.lower(
        run,
        {
          timezone: 'UTC',
          timerange: { start: end - MINUTE, end },
          now: end,
          roundTimerange: false,
        },
        testDialect,
      );
      if (instanceStatement === null) {
        throw new TypeError('A kept burn-rate node binds its evaluation as an instance statement.');
      }
      return { statement: instanceStatement, context };
    };
    const ends = [END, END + MINUTE, END + 60 * MINUTE];
    const occurrences = ends.map(at);
    const plans = occurrences.map(({ statement, context }) =>
      statement.plan(counting, instance, context, NO_OPTIONS),
    );
    /** The value of each lookup hole of `occurrence`, by name. */
    const byName = ({ plan, values }: OccurrencePlan) =>
      Object.fromEntries(
        plan.holes.flatMap((hole, position) =>
          'lookup' in hole ? [[hole.lookup.name, values[position]]] : [],
        ),
      );
    const fresh = occurrences.map(({ statement, context }) => {
      const plan = engine.plan(
        engine.compiler.compileStatement(instance, statement.query, context, NO_OPTIONS),
        CLOSED_PLAN,
      );
      return byName({ plan, values: plan.values, positions: null });
    });
    const values = plans.map(byName);
    // Each reading binds the start of its own window under a suffix of its own.
    const readingStarts = (bound: Record<string, unknown>) =>
      Object.keys(bound)
        .filter((name) => /^_window_start_\d+$/.test(name))
        .sort()
        .map((name) => bound[name]);
    expect({
      compiles,
      statements: occurrences.map(({ statement }) => statement === occurrences[0]!.statement),
      prepared: plans.map(({ plan }) => plan instanceof PreparedStatement),
      shared: plans.map(({ plan }) => plan === plans[0]!.plan),
      readings: readingStarts(values[0]!).length,
      moved: readingStarts(values[2]!).map(
        (start, index) => (start as number) - (readingStarts(values[0]!)[index] as number),
      ),
    }).toEqual({
      compiles: 1,
      statements: [true, true, true],
      prepared: [true, true, true],
      shared: [true, true, true],
      readings: BURN_RATE_READING_COUNT,
      moved: Array.from({ length: BURN_RATE_READING_COUNT }, () => 60 * MINUTE),
    });
    expect(values).toEqual(fresh);
  });

  test('the evaluation shapes follow the authored filter and grouping', () => {
    const { where: _where, group_by: _group, ...unfiltered } = AUTHORED;
    const authored = [
      unfiltered,
      { ...unfiltered, where: AUTHORED.where },
      { ...unfiltered, group_by: 'ServiceName' },
      AUTHORED,
      { ...AUTHORED, group_by: ['ServiceName', 'SpanName'] },
    ];
    const detections = authored.flatMap((structure) =>
      CONFIGURATIONS.map((configuration) => ({ ...structure, ...configuration })),
    );
    expect(shapes(detections)).toEqual({
      // The evaluation, the alert machine, the transition record, and the
      // settled gauges and alert metrics.
      'query 0': 5,
      'machine 0 held': 3,
      'machine 0 output': 3,
      'machine 0 state': 3,
      'machine 0 transition': 3,
      'emit 0.0': 3,
      'settled emit 0.0': 3,
      'settled emit 0.1': 3,
    });
  });
});
