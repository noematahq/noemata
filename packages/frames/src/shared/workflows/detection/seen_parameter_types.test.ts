import { describe, expect, test } from 'vitest';
import { ClickHouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import { CLICKHOUSE_PINNED_SETTINGS } from '@noemata/clickhouse-sql/pinned_settings.ts';
import type { QueryDialect } from '@noemata/sql/query_dialect.ts';
import { planInMemory } from '@noemata/sql/testing/plan_in_memory_query.ts';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import { expr } from '@noemata/frames-schema/blocks/expression.ts';
import { constantSource } from '../../blocks/runtime/expressions/expression_source.ts';
import type { NodeQueryStep } from '../../blocks/nodes/expressions/query/node_query.ts';
import { lowerNodeQuery } from '../../testing/node_query_sql.ts';
import { NULL_EXTENDED_JOIN_SETTINGS } from './detection_query.ts';
import {
  seenAdvanceColumns,
  seenAdvanceRun,
  seenAdvanceStatement,
  seenAdvanceTemplate,
  seenGateThreshold,
  seenGroupParts,
  seenSeedColumns,
  seenSeedRun,
  type SeenAdvanceConfig,
  type SeenVariant,
} from './seen_query.ts';

/** The carried set of an advance, which its statement reads by name only. */
const CARRIED = expr('@expr/raw', constantSource(null));

const OCCURRENCE_MS = Date.UTC(2026, 7, 30, 12);

/** The ClickHouse dialect under the pinned settings and the settings of a seen advance. */
function advanceDialect(): QueryDialect {
  const dialect = new ClickHouseDialect(CLICKHOUSE_PINNED_SETTINGS).withQuerySettings(
    NULL_EXTENDED_JOIN_SETTINGS.settings?.clickhouse ?? {},
  );
  if (dialect === undefined) {
    throw new TypeError('The ClickHouse dialect plans a seen advance in memory.');
  }
  return dialect;
}

const dialect = advanceDialect();

/** Seen configurations whose debounces and horizons differ in kind and magnitude. */
const CONFIGURATIONS: readonly SeenAdvanceConfig[] = [
  { horizon: { occurrences: 3 }, debounce: { occurrences: 1 }, noData: 'resolve' },
  { horizon: { occurrences: 48 }, debounce: { occurrences: 3 }, noData: 'resolve' },
  { horizon: { durationMs: 172_800_000 }, debounce: { durationMs: 600_000 }, noData: 'hold' },
  { horizon: { durationMs: 86_400_000 }, debounce: { occurrences: 1 }, noData: 'hold' },
];

/** The parameter values of `run`, as its lowered root context carries them. */
function runValues(run: NodeQueryStep): Readonly<Record<string, unknown>> {
  return (
    lowerNodeQuery(
      run,
      { timezone: 'UTC', roundTimerange: false, timerange: { start: 0, end: OCCURRENCE_MS } },
      dialect,
    ).context.values ?? {}
  );
}

/**
 * The values of the parameters of the `stage` statement of each
 * configuration of `variant` that the in-memory planning types from the
 * execution's value, without the Booleans, which have one type whatever
 * their value is.
 */
function valueTypedParameters(variant: SeenVariant, stage: 'seed' | 'advance'): unknown[][] {
  const build = testInterning.cached;
  const group = seenGroupParts(build, ['HostName']);
  return CONFIGURATIONS.map((config) => {
    const run =
      stage === 'seed'
        ? seenSeedRun(seenSeedColumns(build, group, []), OCCURRENCE_MS)
        : seenAdvanceRun(
            seenAdvanceStatement(
              build,
              seenAdvanceTemplate(variant, config),
              { columns: seenAdvanceColumns(build, group, []), on: group.advanceOn },
              false,
            ),
            {
              debounce: seenGateThreshold(config.debounce),
              horizon: seenGateThreshold(config.horizon),
            },
            OCCURRENCE_MS,
            CARRIED,
          );
    const { plan, reads, values } = planInMemory(
      lowerNodeQuery(
        run,
        { timezone: 'UTC', roundTimerange: false, timerange: { start: 0, end: OCCURRENCE_MS } },
        dialect,
      ).node,
      runValues(run),
      dialect,
    );
    if ('remote' in plan) {
      throw new Error(JSON.stringify(plan.remote));
    }
    return reads
      .valueTypedPositions()
      .map((position) => values[position])
      .filter((value) => typeof value !== 'boolean');
  });
}

describe('the in-memory planning of a seen set under the ClickHouse dialect', () => {
  test.each([
    { variant: 'appears' as const, stage: 'advance' as const },
    { variant: 'disappears' as const, stage: 'advance' as const },
    { variant: 'appears' as const, stage: 'seed' as const },
  ])('types no number of the $variant $stage from its value', ({ variant, stage }) => {
    const typed = valueTypedParameters(variant, stage);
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
  });
});
