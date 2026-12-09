import { float64, int64, uint64, utf8 } from '@uwdata/flechette';
import { describe, expect, test } from 'vitest';
import { clickhouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import { q } from '@noemata/sql/query_node.ts';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import { QueryInvocationNode } from '@noemata/sql/query_invocation_node.ts';
import { testDialect } from '@noemata/test-dialect/dialect.ts';
import { Table } from '@noemata/table/table.ts';
import { expr } from '@noemata/frames-schema/blocks/expression.ts';
import type { AlertLevel } from '@noemata/frames-schema/workflows/records/record_severity.ts';
import type {
  AlertLevelCondition,
  AlertStateDefinition,
} from '@noemata/frames-schema/workflows/detection/alert_schema.ts';
import { constantSource } from '../../blocks/runtime/expressions/expression_source.ts';
import { statementQuery } from '../../db/instance_statement.ts';
import { bindMockStatement } from '../../blocks/nodes/testing/create_mock_db_runtime.ts';
import type { PlanDriver } from '../../db/engine_plan.ts';
import { ExecutionRegions } from '../../db/execution_regions.ts';
import type { PreparedStatement } from '../../db/prepared_statement.ts';
import { compiledStatementOf } from '../../db/testing/compiled_statement.ts';
import { preparedStatementOf } from '../../db/testing/prepared_statement.ts';
import { isEmitLogRecord } from '../../effects/trigger_context.ts';
import { decodeStepValue } from '../runtime/step_value_codec.ts';
import { secondBuildConstructions } from '../../testing/second_build_constructions.ts';
import { alertMachineConfig, type AlertFlagSource } from './alert_config.ts';
import { AlertGroupsNode } from './alert_groups_node.ts';
import { alertJoinArguments } from './alert_query.ts';
import { ALERT_KEY_COLUMN, ALERT_STATE_KEY } from './alert_state.ts';
import {
  alertTransitionArguments,
  alertTransitionParameters,
  alertTransitionStatement,
  TRANSITION_PARAMETERS,
  type AlertTransitionArguments,
} from './alert_transition_query.ts';
import {
  ALERT_TEST_READING_COLUMNS,
  ALERT_TEST_REF,
  alertTestEvaluation,
  alertTestKeys,
  alertTestReadings,
  alertTestStep,
  carriedState,
  completedOutputs,
  configCause,
  runAlertPipeline,
  type AlertTestRow,
} from './alert_test_pipeline.ts';
import { DetectionGroupIdentity } from './detection_record.ts';

/** The alert join parts of the group dimensions `names`. */
function alertGroups(names: readonly string[]): AlertGroupsNode {
  return testInterning.cached.object(AlertGroupsNode, { names });
}

const T0 = Date.parse('2026-08-30T12:00:00.000Z');
const iso = (offsetMs: number) => new Date(T0 + offsetMs).toISOString();

interface Occurrence {
  /** Milliseconds after `T0`; the occurrence window ends here. */
  at: number;
  rows: AlertTestRow[];
}

interface Played {
  records: Array<Record<string, unknown>>;
  /** `[service, level, kind]` per output row. */
  output: unknown[][];
  /** `[fired_at, level_since]` per output row, in the order of `output`. */
  since: unknown[][];
  /** `[service, level, gate_occurrences, gate_elapsed_ms, held, history_values, history_levels]` per state row. */
  state: unknown[][];
}

/** Play the occurrences in sequence through `@expr/alert`, carrying the state between them. */
async function play(
  definition: AlertStateDefinition<unknown>,
  occurrences: Occurrence[],
  options: {
    groupBy?: readonly string[];
    conditions?: Partial<Record<AlertLevel, AlertLevelCondition>>;
    /** With `transition`, the evaluation holds no flag columns, and the rows' `evaluated` is unread. */
    flags?: AlertFlagSource;
  } = {},
): Promise<Played[]> {
  const played: Played[] = [];
  let state: ReturnType<typeof carriedState> = null;
  for (const occurrence of occurrences) {
    const step =
      options.flags === 'transition'
        ? alertTestStep(alertTestReadings(occurrence.rows, options.groupBy), definition, {
            ...options,
            columns: ALERT_TEST_READING_COLUMNS,
          })
        : alertTestStep(alertTestEvaluation(occurrence.rows, options.groupBy), definition, options);
    const { outcome, emits } = await runAlertPipeline({
      steps: [step],
      window: {
        from: iso(occurrence.at - 60_000),
        to: iso(occurrence.at),
        interval_ms: 60_000,
      },
      state,
    });
    const outputs = completedOutputs(outcome);
    state = carriedState(outcome, state);
    const output = decodeStepValue(outputs[0] as never) as Table;
    const carried =
      state === null
        ? output.slice(0, 0)
        : (decodeStepValue(state.entries[ALERT_STATE_KEY]!) as Table);
    const by = (rows: Record<string, unknown>[]) =>
      rows.sort((a, b) => String(a.service ?? '').localeCompare(String(b.service ?? '')));
    played.push({
      records: emits
        .flat()
        .filter(isEmitLogRecord)
        .map((record) => ({
          severity: record.severity,
          body: record.body,
          eventId: record.eventId,
          ...record.attributes,
        })),
      output: by(output.toRecords()).map((row) => [row.service ?? '', row.level, row.kind]),
      since: by(output.toRecords()).map((row) => [row.fired_at, row.level_since]),
      state: by(carried.toRecords()).map((row) => [
        row.service ?? '',
        row.level,
        row.gate_occurrences,
        row.gate_elapsed_ms,
        row.held,
        Array.from(row.history_values as ArrayLike<unknown>),
        Array.from(row.history_levels as ArrayLike<unknown>),
      ]),
    });
  }
  return played;
}

const row = (
  service: string,
  evaluated: AlertLevel | null,
  value: number | null = 1,
): AlertTestRow => ({
  service,
  value,
  evaluated,
});
const kinds = (played: Played[]) =>
  played.map((occurrence) =>
    occurrence.records.map((record) => [
      record['noemata.detection.group.service'] ?? '',
      record['noemata.alert.transition'],
      record['noemata.alert.level'] ?? record['noemata.alert.previous_level'],
    ]),
  );
const levels = (played: Played[]) => played.map((occurrence) => occurrence.output);

describe('the transition queries', () => {
  test('fire immediately under the default gates and resolve on the first clear', async () => {
    const played = await play({ levels: { critical: 'c', warning: 'w' } }, [
      { at: 0, rows: [row('checkout', 'warning', 7)] },
      { at: 60_000, rows: [row('checkout', null, 2)] },
    ]);
    expect(kinds(played)).toEqual([
      [['checkout', 'fired', 'warning']],
      [['checkout', 'resolved', 'warning']],
    ]);
    expect(levels(played)).toEqual([
      [['checkout', 'warning', 'fired']],
      [['checkout', null, 'resolved']],
    ]);
    expect(played[1]!.records[0]).toMatchObject({
      severity: 'info',
      body: `${ALERT_TEST_REF}: service="checkout" resolved from warning (value 2)`,
      'noemata.alert.previous_level': 'warning',
      'noemata.alert.fired_at': iso(0),
      'noemata.threshold.value': 2,
      'noemata.threshold.values': [7, 2],
      'noemata.alert.evaluated_levels': ['warning', ''],
    });
    expect(played[1]!.records[0]!['noemata.alert.evaluated_level']).toBeUndefined();
    // A resolved present instance stays in the state without machine state.
    expect(played[1]!.state).toEqual([
      ['checkout', null, null, null, false, [7, 2], ['warning', '']],
    ]);
  });

  test('resolves an absent instance once and clears the state after the last instance leaves', async () => {
    const played = await play({ levels: { critical: 'c', warning: 'w' } }, [
      { at: 0, rows: [row('checkout', 'warning')] },
      { at: 60_000, rows: [] },
      { at: 120_000, rows: [] },
      { at: 180_000, rows: [] },
    ]);
    expect(kinds(played)).toEqual([
      [['checkout', 'fired', 'warning']],
      [['checkout', 'resolved', 'warning']],
      [],
      [],
    ]);
    expect(played.map((occurrence) => occurrence.state)).toEqual([
      [['checkout', 'warning', null, null, false, [1], ['warning']]],
      [],
      [],
      [],
    ]);
  });

  test('an occurrence-count up gate fires on the Nth consecutive breach and resets on a gap', async () => {
    const played = await play({ levels: { critical: 'c', warning: 'w' }, for: 3 }, [
      { at: 0, rows: [row('checkout', 'warning')] },
      { at: 60_000, rows: [row('checkout', 'warning')] },
      { at: 120_000, rows: [row('checkout', null)] },
      { at: 180_000, rows: [row('checkout', 'warning')] },
      { at: 240_000, rows: [row('checkout', 'warning')] },
      { at: 300_000, rows: [row('checkout', 'warning')] },
    ]);
    expect(kinds(played)).toEqual([[], [], [], [], [], [['checkout', 'fired', 'warning']]]);
    // Elapsed occurrence time accrues beside the count, whichever gate reads it.
    expect(played.map((occurrence) => occurrence.state[0]!.slice(1, 4))).toEqual([
      [null, 1, 0],
      [null, 2, 60_000],
      [null, null, null],
      [null, 1, 0],
      [null, 2, 60_000],
      ['warning', null, null],
    ]);
  });

  test('a duration up gate accrues elapsed occurrence time, not occurrence count', async () => {
    const played = await play({ levels: { critical: 'c', warning: 'w' }, for: '2m' }, [
      { at: 0, rows: [row('checkout', 'warning')] },
      { at: 60_000, rows: [row('checkout', 'warning')] },
      { at: 120_000, rows: [row('checkout', 'warning')] },
    ]);
    expect(kinds(played)).toEqual([[], [], [['checkout', 'fired', 'warning']]]);
    expect(played.map((occurrence) => occurrence.state[0]!.slice(1, 4))).toEqual([
      [null, 1, 0],
      [null, 2, 60_000],
      ['warning', null, null],
    ]);
  });

  test('level changes of a firing instance are immediate in both directions', async () => {
    const played = await play({ levels: { critical: 'c', warning: 'w' }, for: 3 }, [
      { at: 0, rows: [row('checkout', 'warning')] },
      { at: 60_000, rows: [row('checkout', 'warning')] },
      { at: 120_000, rows: [row('checkout', 'warning')] },
      { at: 180_000, rows: [row('checkout', 'critical')] },
      { at: 240_000, rows: [row('checkout', 'warning')] },
    ]);
    expect(kinds(played).slice(2)).toEqual([
      [['checkout', 'fired', 'warning']],
      [['checkout', 'escalated', 'critical']],
      [['checkout', 'de-escalated', 'warning']],
    ]);
    expect(played[3]!.records[0]).toMatchObject({
      severity: 'error',
      'noemata.alert.previous_level': 'warning',
      'noemata.alert.fired_at': iso(120_000),
    });
    expect(played[4]!.records[0]).toMatchObject({
      severity: 'warn',
      'noemata.alert.previous_level': 'critical',
      'noemata.alert.fired_at': iso(120_000),
    });
  });

  test('level_since restarts on each level change and fired_at keeps the episode start', async () => {
    const played = await play({ levels: { critical: 'c', warning: 'w' }, for: { down: 2 } }, [
      { at: 0, rows: [row('checkout', 'warning')] },
      { at: 60_000, rows: [row('checkout', 'warning')] },
      { at: 120_000, rows: [row('checkout', 'critical')] },
      { at: 180_000, rows: [row('checkout', 'critical')] },
      { at: 240_000, rows: [row('checkout', null)] },
      { at: 300_000, rows: [row('checkout', null)] },
    ]);
    expect(levels(played).map(([output]) => output!.slice(1))).toEqual([
      ['warning', 'fired'],
      ['warning', null],
      ['critical', 'escalated'],
      ['critical', null],
      ['critical', null],
      [null, 'resolved'],
    ]);
    expect(played.map((occurrence) => occurrence.since[0])).toEqual([
      [iso(0), iso(0)],
      [iso(0), iso(0)],
      [iso(0), iso(120_000)],
      [iso(0), iso(120_000)],
      [iso(0), iso(120_000)],
      [iso(0), iso(300_000)],
    ]);
  });

  test('a down gate holds the level until it is satisfied, and a breach resets it', async () => {
    const played = await play({ levels: { critical: 'c', warning: 'w' }, for: { down: 2 } }, [
      { at: 0, rows: [row('checkout', 'warning')] },
      { at: 60_000, rows: [row('checkout', null)] },
      { at: 120_000, rows: [row('checkout', 'warning')] },
      { at: 180_000, rows: [row('checkout', null)] },
      { at: 240_000, rows: [row('checkout', null)] },
    ]);
    expect(kinds(played)).toEqual([
      [['checkout', 'fired', 'warning']],
      [],
      [],
      [],
      [['checkout', 'resolved', 'warning']],
    ]);
    expect(levels(played).map((rows) => rows[0]![1])).toEqual([
      'warning',
      'warning',
      'warning',
      'warning',
      null,
    ]);
    expect(played.map((occurrence) => occurrence.state[0]!.slice(1, 4))).toEqual([
      ['warning', null, null],
      ['warning', 1, 0],
      ['warning', null, null],
      ['warning', 1, 0],
      [null, null, null],
    ]);
  });

  test('no_data: resolve treats absence as clear and drops the instance', async () => {
    const played = await play({ levels: { critical: 'c', warning: 'w' } }, [
      { at: 0, rows: [row('checkout', 'warning', 7)] },
      { at: 60_000, rows: [] },
    ]);
    expect(kinds(played)).toEqual([
      [['checkout', 'fired', 'warning']],
      [['checkout', 'resolved', 'warning']],
    ]);
    expect(played[1]!.records[0]).toMatchObject({
      'noemata.threshold.values': [7, null],
      'noemata.alert.evaluated_levels': ['warning', null],
    });
    expect(played[1]!.records[0]!['noemata.threshold.value']).toBeUndefined();
    expect(played[1]!.output).toEqual([['checkout', null, 'resolved']]);
    expect(played[1]!.state).toEqual([]);
  });

  test('no_data: hold freezes the level and appends a null reading', async () => {
    const played = await play({ levels: { critical: 'c', warning: 'w' }, no_data: 'hold' }, [
      { at: 0, rows: [row('checkout', 'warning', 7)] },
      { at: 60_000, rows: [] },
      { at: 120_000, rows: [row('checkout', null, 1)] },
    ]);
    expect(kinds(played)).toEqual([
      [['checkout', 'fired', 'warning']],
      [],
      [['checkout', 'resolved', 'warning']],
    ]);
    expect(played[1]!.state).toEqual([
      ['checkout', 'warning', null, null, true, [7, null], ['warning', null]],
    ]);
    expect(played[2]!.state).toEqual([
      ['checkout', null, null, null, false, [7, null, 1], ['warning', null, '']],
    ]);
  });

  test('no_data: hold freezes a duration up gate — held spans add no elapsed time', async () => {
    const played = await play(
      { levels: { critical: 'c', warning: 'w' }, for: '2m', no_data: 'hold' },
      [
        { at: 0, rows: [row('checkout', 'warning')] },
        { at: 60_000, rows: [] },
        { at: 120_000, rows: [row('checkout', 'warning')] },
        { at: 180_000, rows: [row('checkout', 'warning')] },
        { at: 240_000, rows: [row('checkout', 'warning')] },
      ],
    );
    expect(played.map((occurrence) => occurrence.state[0]!.slice(1, 5))).toEqual([
      [null, 1, 0, false],
      [null, 1, 0, true],
      [null, 2, 0, false],
      [null, 3, 60_000, false],
      ['warning', null, null, false],
    ]);
    expect(kinds(played)[4]).toEqual([['checkout', 'fired', 'warning']]);
  });

  test('quiet readings of a tracked instance accrue into the fired history', async () => {
    const played = await play({ levels: { critical: 'c', warning: 'w' } }, [
      { at: 0, rows: [row('checkout', null, 1)] },
      { at: 60_000, rows: [row('checkout', null, 2)] },
      { at: 120_000, rows: [row('checkout', 'warning', 9)] },
    ]);
    expect(kinds(played)).toEqual([[], [], [['checkout', 'fired', 'warning']]]);
    expect(played[2]!.records[0]).toMatchObject({
      'noemata.threshold.values': [1, 2, 9],
      'noemata.alert.evaluated_levels': ['', '', 'warning'],
      'noemata.alert.evaluated_level': 'warning',
    });
  });

  test('the ring buffer keeps the last ten readings', async () => {
    const played = await play(
      { levels: { critical: 'c', warning: 'w' } },
      Array.from({ length: 12 }, (_, index) => ({
        at: index * 60_000,
        rows: [row('checkout', null, index + 1)],
      })),
    );
    expect(played[11]!.state[0]!.slice(5)).toEqual([
      [3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
      ['', '', '', '', '', '', '', '', '', ''],
    ]);
  });

  test('an unadmitted candidate keeps its history but starts no machine state', async () => {
    const played = await play({ levels: { critical: 'c', warning: 'w' }, limit: 1 }, [
      { at: 0, rows: [row('ads', 'warning', 5), row('checkout', 'warning', 9)] },
    ]);
    expect(kinds(played)).toEqual([[['checkout', 'fired', 'warning']]]);
    expect(played[0]!.state).toEqual([
      ['ads', null, null, null, false, [5], ['warning']],
      ['checkout', 'warning', null, null, false, [9], ['warning']],
    ]);
  });

  test('a vanished instance with nothing to say drops from the carried state', async () => {
    const played = await play({ levels: { critical: 'c', warning: 'w' } }, [
      { at: 0, rows: [row('checkout', null, 1)] },
      { at: 60_000, rows: [] },
    ]);
    expect(kinds(played)).toEqual([[], []]);
    expect(played[0]!.state).toEqual([['checkout', null, null, null, false, [1], ['']]]);
    expect(played[1]!.state).toEqual([]);
  });

  test('an ungrouped detection is one instance with an empty label', async () => {
    const played = await play(
      { levels: { critical: 'c', warning: 'w' } },
      [
        { at: 0, rows: [{ service: '', value: 3, evaluated: 'critical' }] },
        { at: 60_000, rows: [{ service: '', value: 1, evaluated: null }] },
      ],
      { groupBy: [] },
    );
    expect(kinds(played)).toEqual([[['', 'fired', 'critical']], [['', 'resolved', 'critical']]]);
    expect(played[0]!.records[0]).toMatchObject({
      body: `${ALERT_TEST_REF}:  fired at critical (value 3)`,
    });
  });

  test("a fired record carries the entered level's condition, its severity, body and a stable id", async () => {
    const conditions: Partial<Record<AlertLevel, AlertLevelCondition>> = {
      critical: { comparator: { between: [5, 10] } },
      warning: { comparator: { above: 2 } },
    };
    const play2 = () =>
      play(
        { levels: { critical: 'c', warning: 'w' } },
        [
          { at: 0, rows: [row('checkout', 'warning', 3), row('cart', 'critical', 7)] },
          { at: 60_000, rows: [row('checkout', null, 1), row('cart', 'critical', 8)] },
        ],
        { conditions },
      );
    const played = await play2();
    const fired = played[0]!.records.sort((a, b) =>
      String(a['noemata.detection.group.service']).localeCompare(
        String(b['noemata.detection.group.service']),
      ),
    );
    expect(fired[0]).toMatchObject({
      severity: 'error',
      body: `${ALERT_TEST_REF}: service="cart" fired at critical (value 7)`,
      'noemata.alert.transition': 'fired',
      'noemata.detection.group.service': 'cart',
      'noemata.alert.condition.between': [5, 10],
      'noemata.threshold.value': 7,
    });
    expect(fired[0]!['noemata.alert.condition.above']).toBeUndefined();
    expect(fired[1]).toMatchObject({
      severity: 'warn',
      'noemata.detection.group.service': 'checkout',
      'noemata.alert.condition.above': 2,
    });
    // A resolve carries no condition.
    expect(played[1]!.records).toHaveLength(1);
    expect(played[1]!.records[0]!['noemata.alert.condition.above']).toBeUndefined();
    // The id is a hash over (workflow, step, instance, kind, occurrence), the same on a replay.
    const again = await play2();
    const ids = (occurrence: Played) => occurrence.records.map((record) => record.eventId).sort();
    expect(ids(played[0]!)).toEqual(ids(again[0]!));
    expect(new Set([...ids(played[0]!), ...ids(played[1]!)]).size).toBe(3);
    expect(String(ids(played[0]!)[0])).toMatch(/^[0-9a-f]{64}$/);
  });

  test('a fired record carries each condition bound as a number whatever its magnitude', async () => {
    const played = await play(
      { levels: { critical: 'c', warning: 'w' } },
      [{ at: 0, rows: [row('checkout', 'warning', 3), row('cart', 'critical', 7)] }],
      {
        conditions: {
          critical: { comparator: { above: 5_000_000_000 } },
          warning: { comparator: { between: [12, 5_000_000_000] } },
        },
      },
    );
    expect(
      played[0]!.records
        .map((record) => [
          record['noemata.detection.group.service'],
          record['noemata.alert.condition.above'] ?? record['noemata.alert.condition.between'],
        ])
        .sort(),
    ).toEqual([
      ['cart', 5_000_000_000],
      ['checkout', [12, 5_000_000_000]],
    ]);
  });

  test('two rows for one instance fail before any state advances', async () => {
    const { outcome } = await runAlertPipeline({
      steps: [
        alertTestStep(alertTestEvaluation([row('checkout', null), row('checkout', 'warning')]), {
          levels: { critical: 'c', warning: 'w' },
        }),
      ],
    });
    if (!('failed' in outcome)) {
      throw new Error('expected the run to fail');
    }
    expect(configCause(outcome.failed.error)?.message).toContain(
      'two rows for instance service="checkout"',
    );
  });
});

describe('a transition that computes the flags', () => {
  const definition = {
    levels: {
      critical: { outside: [-10, 10] },
      warning: { above: 5 },
      info: { between: [2, 3] },
    },
    for: { up: 1, down: 2 },
  } satisfies AlertStateDefinition<unknown>;
  const conditions: Partial<Record<AlertLevel, AlertLevelCondition>> = {
    critical: { comparator: { outside: [-10, 10] } },
    warning: { comparator: { above: 5 } },
    info: { comparator: { between: [2, 3] } },
  };
  /** A reading of `service` with the level the flags of the comparators enter. */
  const reading = (service: string, value: number | null): AlertTestRow => ({
    service,
    value,
    evaluated:
      value === null
        ? null
        : value < -10 || value > 10
          ? 'critical'
          : value > 5
            ? 'warning'
            : value >= 2 && value <= 3
              ? 'info'
              : null,
  });

  test('plays the transitions of an evaluation that selects the flags', async () => {
    const occurrences: Occurrence[] = [
      { at: 0, rows: [reading('a', 12), reading('b', 2), reading('c', -11), reading('d', 0)] },
      { at: 60_000, rows: [reading('a', 7), reading('b', null), reading('c', 5)] },
      { at: 120_000, rows: [reading('a', 3), reading('b', 2.5), reading('c', 3)] },
      { at: 180_000, rows: [reading('a', null), reading('b', 4), reading('d', 10.5)] },
      { at: 240_000, rows: [reading('a', 1), reading('b', 4), reading('d', 2)] },
    ];
    const [selected, computed] = await Promise.all([
      play(definition, occurrences, { conditions }),
      play(definition, occurrences, { conditions, flags: 'transition' }),
    ]);
    expect(computed).toEqual(selected);
    expect(kinds(computed)).toMatchInlineSnapshot(`
      [
        [
          [
            "a",
            "fired",
            "critical",
          ],
          [
            "b",
            "fired",
            "info",
          ],
          [
            "c",
            "fired",
            "critical",
          ],
        ],
        [
          [
            "a",
            "de-escalated",
            "warning",
          ],
        ],
        [
          [
            "a",
            "de-escalated",
            "info",
          ],
          [
            "c",
            "de-escalated",
            "info",
          ],
        ],
        [
          [
            "d",
            "fired",
            "critical",
          ],
        ],
        [
          [
            "a",
            "resolved",
            "info",
          ],
          [
            "b",
            "resolved",
            "info",
          ],
          [
            "d",
            "de-escalated",
            "info",
          ],
          [
            "c",
            "resolved",
            "info",
          ],
        ],
      ]
    `);
  });

  // ClickHouse compares an integer reading with a number bound exactly, and
  // the in-memory engine compares a 64-bit integer with a `Float64` bound as
  // JavaScript compares a bigint with a number, which is exact as well.
  test.each([
    { type: 'Float64', arrow: float64(), values: [-10.5, 2.5, 3.5, 5.5, 10, null] },
    { type: 'Int64', arrow: int64(), values: [-11, 2, 3, 6, 10, null] },
    { type: 'UInt64', arrow: uint64(), values: [0, 2, 3, 6, 11, null] },
  ])('enters the levels of $type readings by the comparators', async ({ arrow, values }) => {
    const rows = values.map((value, index) => reading(`s${index}`, value));
    const evaluation = Table.fromArrays(
      {
        service: rows.map((row) => row.service),
        value: values,
        ...alertTestKeys(rows.map((row) => [row.service])),
      },
      { types: { service: utf8(), value: arrow, [ALERT_KEY_COLUMN]: utf8() } },
    );
    const step = alertTestStep(expr('@expr/raw', constantSource(evaluation)), definition, {
      conditions,
      flags: 'transition',
      columns: ALERT_TEST_READING_COLUMNS,
      emitRecords: false,
    });
    const { outcome } = await runAlertPipeline({ steps: [step] });
    const output = decodeStepValue(completedOutputs(outcome)[0] as never) as Table;
    expect(
      output
        .toRecords()
        .map((record) => [record.service, record.level])
        .sort(),
    ).toEqual(rows.map((row) => [row.service, row.evaluated]).sort());
  });
});

describe('alertTransitionStatement', () => {
  const machineConfig = alertMachineConfig({
    definition: { levels: { critical: { above: 10 } }, for: '2m' },
    valueColumn: 'value',
    conditions: {},
    retire: null,
    flags: 'evaluation',
  });
  const joined = alertJoinArguments(
    testInterning.cached,
    { groups: alertGroups(['service']), carried: [], config: machineConfig },
    ['service', 'value', 'noemata.internal.alert.present'],
  );
  const transitionArguments = (config: typeof machineConfig, stepIndex: number) =>
    alertTransitionArguments(
      testInterning.cached,
      config,
      joined,
      new DetectionGroupIdentity(testInterning.cached, ['service']),
      stepIndex,
      false,
    );
  const transitions = transitionArguments(machineConfig, 0);
  const run = (at: number, workflowRef = ALERT_TEST_REF) => ({
    occurrence: { ms: T0 + at, iso: iso(at) },
    workflowRef,
    hold: false,
  });
  const bind = (built: AlertTransitionArguments, at: number, workflowRef = ALERT_TEST_REF) =>
    statementQuery(alertTransitionStatement(built, run(at, workflowRef)));

  test('binds one module-level body across occurrences and record identities', () => {
    const first = bind(transitions, 0);
    const second = bind(transitions, 60_000);
    const otherStep = bind(transitionArguments(machineConfig, 1), 0);
    if (
      !QueryInvocationNode.is(first) ||
      !QueryInvocationNode.is(second) ||
      !QueryInvocationNode.is(otherStep)
    ) {
      throw new TypeError('expected template invocations');
    }
    expect({
      occurrences: first === second,
      identities: first.prepared === otherStep.prepared,
      identityArguments: first.exactKey === otherStep.exactKey,
    }).toEqual({ occurrences: true, identities: true, identityArguments: false });
  });

  test("reads the run's values as parameters", () => {
    const { sql } = testDialect.render(bind(transitions, 0));
    expect({
      placeholders: Object.values(TRANSITION_PARAMETERS).map((name) => sql.includes(`{${name}:`)),
      literal: sql.includes(String(T0)) || sql.includes(iso(0)) || sql.includes(ALERT_TEST_REF),
      values: alertTransitionParameters(run(60_000), transitions.parameters),
    }).toEqual({
      placeholders: [true, true, true, true],
      literal: false,
      values: {
        _alert_critical_kind: 'none',
        _alert_critical_low: 0,
        _alert_critical_high: 0,
        _alert_warning_kind: 'none',
        _alert_warning_low: 0,
        _alert_warning_high: 0,
        _alert_info_kind: 'none',
        _alert_info_low: 0,
        _alert_info_high: 0,
        // The `for: '2m'` gate fires after 120000 ms and resolves after one occurrence.
        _alert_up_threshold: 120_000,
        _alert_down_threshold: 1,
        [TRANSITION_PARAMETERS.ms]: T0 + 60_000,
        [TRANSITION_PARAMETERS.iso]: iso(60_000),
        [TRANSITION_PARAMETERS.workflowRef]: ALERT_TEST_REF,
        [TRANSITION_PARAMETERS.bodyPrefix]: `${ALERT_TEST_REF}: `,
      },
    });
  });

  const config = alertMachineConfig({
    definition: { levels: { critical: { above: 10 } }, for: '2m' },
    valueColumn: 'value',
    conditions: {},
    retire: null,
    flags: 'evaluation',
  });

  test('builds no node on a second run', () => {
    const built = transitionArguments(config, 0);
    expect(secondBuildConstructions((index) => bind(built, index * 60_000))).toEqual([]);
  });

  test('shares one kept statement among machines that differ only in their thresholds', () => {
    using table = q.table();
    const regions = new ExecutionRegions();
    const driver: PlanDriver = {
      queryDialect: clickhouseDialect,
      render: (node, options) => clickhouseDialect.render(node, options),
      bind: bindMockStatement,
    };
    const machine = (above: number, duration: string) =>
      alertMachineConfig({
        definition: { levels: { critical: { above } }, for: duration },
        valueColumn: 'value',
        conditions: {},
        retire: null,
        flags: 'evaluation',
      });
    const planned = [machine(10, '2m'), machine(250, '5m')].map((built) => {
      const args = transitionArguments(built, 0);
      return preparedStatementOf(
        driver,
        compiledStatementOf(
          bind(args, 0),
          alertTransitionParameters(run(0), args.parameters),
          table,
        ),
        regions,
      );
    });
    const [two, five] = planned as [PreparedStatement, PreparedStatement];
    expect({
      shared: two.kept === five.kept,
      // The gate thresholds in milliseconds are values of each plan.
      values: [two.values.includes(120_000), five.values.includes(300_000)],
      // Both read the text of the kept statement, which holds placeholders for the values.
      text: two.text() === five.text(),
    }).toEqual({ shared: true, values: [true, true], text: true });
    regions[Symbol.dispose]();
  });
});
