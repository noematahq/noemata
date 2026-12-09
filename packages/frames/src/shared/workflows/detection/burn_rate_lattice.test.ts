import { describe, expect, test } from 'vitest';
import type { ResolvedDetectionBurnRate } from '@noemata/frames-schema/workflows/detection/detection_schema.ts';
import { BURN_RATE_SYNTHESIZED_COLUMNS } from './burn_rate_columns.ts';
import {
  burnRateAlertDefinition,
  burnRateEvaluationWindows,
  burnRateLattice,
} from './burn_rate_lattice.ts';

const HOUR = 3_600_000;

function detection(overrides: Partial<ResolvedDetectionBurnRate> = {}): ResolvedDetectionBurnRate {
  return {
    from: 'traces',
    sli: 'Availability',
    objective: 99.9,
    window: '30d',
    ...overrides,
  };
}

describe('burnRateLattice', () => {
  test('a 30d window is the SRE workbook lattice', () => {
    const lattice = burnRateLattice(detection());
    expect(
      lattice.pairs.map((pair) => [
        pair.level,
        pair.factor,
        pair.longMs / HOUR,
        pair.shortMs / 60_000,
      ]),
    ).toEqual([
      ['critical', 14.4, 1, 5],
      ['critical', 6, 6, 30],
      ['warning', 3, 24, 120],
      ['warning', 1, 72, 360],
    ]);
  });

  test('windows scale linearly and shorts stay a twelfth of their long', () => {
    const lattice = burnRateLattice(detection({ window: '15d' }));
    expect(lattice.pairs.map((pair) => pair.longMs)).toEqual([
      HOUR / 2,
      3 * HOUR,
      12 * HOUR,
      36 * HOUR,
    ]);
    for (const pair of lattice.pairs) {
      expect(pair.shortMs).toBe(Math.round(pair.longMs / 12));
    }
  });

  test('rejects an objective outside (0, 100), a window under a day, and reserved group names', () => {
    expect(() => burnRateLattice(detection({ objective: 100 }))).toThrow(/strictly between/);
    expect(() => burnRateLattice(detection({ objective: 0 }))).toThrow(/strictly between/);
    expect(() => burnRateLattice(detection({ window: '6h' }))).toThrow(/at least one day/);
    expect(() => burnRateLattice(detection({ group_by: 'budget_remaining' }))).toThrow(/reserved/);
    expect(() => burnRateLattice(detection({ group_by: 'burn_long_1' }))).toThrow(/reserved/);
    expect(() => burnRateLattice(detection({ group_by: 'value' }))).toThrow(/reserved/);
    expect(() =>
      burnRateLattice(detection({ group_by: 'noemata.internal.burn_rate.burn_slo' })),
    ).toThrow(/reserved/);
  });

  test('the evaluation windows are every distinct duration plus the SLO window, ascending', () => {
    expect(burnRateEvaluationWindows(burnRateLattice(detection()))).toEqual([
      5 * 60_000,
      30 * 60_000,
      HOUR,
      2 * HOUR,
      6 * HOUR,
      24 * HOUR,
      72 * HOUR,
      720 * HOUR,
    ]);
  });

  test('the default definition enters a level while any of its pairs holds both windows', () => {
    const definition = burnRateAlertDefinition(burnRateLattice(detection()));
    expect(definition.levels.critical).toBe(
      '(burn_long_1 >= 14.4 AND burn_short_1 >= 14.4) OR (burn_long_2 >= 6 AND burn_short_2 >= 6)',
    );
    expect(definition.levels.warning).toBe(
      '(burn_long_3 >= 3 AND burn_short_3 >= 3) OR (burn_long_4 >= 1 AND burn_short_4 >= 1)',
    );
  });

  test('the synthesized columns are the pairs, the value, the remaining budget and the exhaustion instant', () => {
    expect(BURN_RATE_SYNTHESIZED_COLUMNS).toEqual([
      'burn_long_1',
      'burn_short_1',
      'burn_long_2',
      'burn_short_2',
      'burn_long_3',
      'burn_short_3',
      'burn_long_4',
      'burn_short_4',
      'value',
      'budget_remaining',
      'exhausts_at',
    ]);
  });
});
