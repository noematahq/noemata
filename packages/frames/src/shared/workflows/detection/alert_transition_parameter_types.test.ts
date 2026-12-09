import { describe, expect, test } from 'vitest';
import { ClickHouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import { CLICKHOUSE_PINNED_SETTINGS } from '@noemata/clickhouse-sql/pinned_settings.ts';
import type { QueryDialect } from '@noemata/sql/query_dialect.ts';
import { planInMemory } from '@noemata/sql/testing/plan_in_memory_query.ts';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import { expr } from '@noemata/frames-schema/blocks/expression.ts';
import type { AlertStateDefinition } from '@noemata/frames-schema/workflows/detection/alert_schema.ts';
import { constantSource } from '../../blocks/runtime/expressions/expression_source.ts';
import { statementQuery } from '../../db/instance_statement.ts';
import type { AlertFlagSource } from './alert_config.ts';
import { AlertGroupsNode } from './alert_groups_node.ts';
import { AlertMachine } from './alert_machine.ts';
import { alertTransitionParameters, alertTransitionStatement } from './alert_transition_query.ts';
import { ALERT_TEST_COLUMNS, ALERT_TEST_READING_COLUMNS } from './alert_test_pipeline.ts';
import { NULL_EXTENDED_JOIN_SETTINGS } from './detection_query.ts';

/** The input table of a transition, which its statement reads by name only. */
const INPUT = expr('@expr/raw', constantSource(null));

const RUN = {
  occurrence: { ms: Date.UTC(2026, 7, 30, 12), iso: '2026-08-30T12:00:00.000Z' },
  workflowRef: '@frames/wf.workflows.json#detector',
};

/** The ClickHouse dialect under the pinned settings and the settings of a transition query. */
function transitionDialect(): QueryDialect {
  const dialect = new ClickHouseDialect(CLICKHOUSE_PINNED_SETTINGS).withQuerySettings(
    NULL_EXTENDED_JOIN_SETTINGS.settings?.clickhouse ?? {},
  );
  if (dialect === undefined) {
    throw new TypeError('The ClickHouse dialect plans a transition query in memory.');
  }
  return dialect;
}

const dialect = transitionDialect();

/**
 * Alert configurations whose comparator bounds, gate thresholds and
 * instance limits differ in magnitude, with the critical bound of each.
 */
const CONFIGURATIONS: readonly { above: number; alert: AlertStateDefinition<unknown> }[] = [
  { above: 12, alert: { levels: { critical: { above: 12 } }, for: 3, limit: 10 } },
  { above: 0.5, alert: { levels: { critical: { above: 0.5 } }, for: '10m', limit: 1000 } },
  {
    above: 5_000_000_000,
    alert: {
      levels: { critical: { above: 5_000_000_000 } },
      for: { up: 3, down: '10m' },
      limit: 10,
    },
  },
];

/**
 * The values of the parameters of a transition statement of each
 * configuration under `flags` that the in-memory planning types from the
 * execution's value, for a run that holds absent instances (`hold`) or not.
 */
function valueTypedParameters(flags: AlertFlagSource, hold: boolean): unknown[][] {
  return CONFIGURATIONS.map(({ above, alert }) => {
    const machine = new AlertMachine(testInterning.cached, {
      definition: alert,
      groups: testInterning.cached.object(AlertGroupsNode, { names: ['service'] }),
      carriedColumns: [],
      evaluationColumns: flags === 'transition' ? ALERT_TEST_READING_COLUMNS : ALERT_TEST_COLUMNS,
      valueColumn: 'value',
      conditions: { critical: { comparator: { above } } },
      flags,
      retire: null,
      stepIndex: 0,
      kept: false,
    });
    const { arguments: binding } = machine.transition({
      evaluation: INPUT,
      state: INPUT,
      hold,
      ...RUN,
    });
    const { plan, reads, values } = planInMemory(
      statementQuery(alertTransitionStatement(binding.machine, binding)),
      alertTransitionParameters(binding, binding.machine.parameters),
      dialect,
    );
    if ('remote' in plan) {
      throw new Error(JSON.stringify(plan.remote));
    }
    return reads.valueTypedPositions().map((position) => values[position]);
  });
}

describe('the in-memory planning of an alert transition under the ClickHouse dialect', () => {
  test.each([
    { flags: 'evaluation' as const, hold: false },
    { flags: 'evaluation' as const, hold: true },
    { flags: 'transition' as const, hold: false },
  ])(
    'types no number from its value with flags from the $flags (hold: $hold)',
    ({ flags, hold }) => {
      // A boolean has one type whatever its value is.
      const typed = valueTypedParameters(flags, hold).map((values) =>
        values.filter((value) => typeof value !== 'boolean'),
      );
      expect({
        numbers: typed.map((values) =>
          values.filter((value) => typeof value === 'number' || typeof value === 'bigint'),
        ),
        // Number text of a literal slot is a string: a configuration's numbers would differ here.
        configurations: typed,
      }).toEqual({
        numbers: CONFIGURATIONS.map(() => []),
        configurations: CONFIGURATIONS.map(() => typed[0]),
      });
    },
  );
});
