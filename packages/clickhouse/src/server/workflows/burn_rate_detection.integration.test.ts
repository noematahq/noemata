import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { EffectEmitLogRecord } from '@noemata/frames/shared/effects/trigger_context.ts';
import type { FramesIntegrationContext } from '@noemata/frames/shared/testing/integration/frames_integration_context.ts';
import type { Table } from '@noemata/table/table.ts';
import type { DetectionBurnRate } from '@noemata/frames-schema/workflows/detection/detection_schema.ts';
import type { AlertRetireReason } from '@noemata/frames/shared/workflows/detection/alert_config.ts';
import { decodeStepValue } from '@noemata/frames/shared/workflows/runtime/step_value_codec.ts';
import { createClickHouseFramesDB } from '../frames/clickhouse_frames_db.ts';
import type { Played } from './detection_scenario.ts';
import {
  occurrenceWindow,
  playOccurrences,
  runOccurrence,
  occurrenceRuntime,
  scenarioDefinition,
  tracesHost,
  T0,
  MINUTE,
} from './detection_scenario.ts';

// The burn_rate variant end to end on chDB: the nested window readings in one
// statement, the synthesized burn columns, the default lattice and an authored
// predicate through the alert machine, and the budget on the transition record.

let ctx: FramesIntegrationContext;

beforeAll(async () => {
  ctx = await createClickHouseFramesDB({ engine: 'Memory' });
});

afterAll(async () => {
  await ctx?.dispose();
});

/**
 * A one-day SLO at 99%, so the budget is 1% and the default lattice's first
 * pair is the trailing 2 minutes and 10 seconds (30 days scale to one day).
 * `bad` counts error spans, `total` every span.
 */
const DETECTION: DetectionBurnRate = {
  from: 'traces',
  group_by: 'ServiceName',
  sli: 'Availability',
  objective: 99,
  window: '1d',
  attributes: { 'subject.type': { literal: 'service' } },
  alert: true,
};

/** Spans of one service in one occurrence: `ok` spans early in the window, `errors` in its last five seconds. */
interface Load {
  ok: number;
  errors: number;
}

/** Play the loads occurrence by occurrence, each occurrence's spans inside its window. */
function play(options: {
  detection: DetectionBurnRate;
  loads: ReadonlyArray<Record<string, Load>>;
  retire?: AlertRetireReason;
}): Promise<Played> {
  return playOccurrences({
    ctx,
    name: 'burn_rate',
    execute: { burn_rate: options.detection },
    script: options.loads,
    ...(options.retire !== undefined && { retire: options.retire }),
    spans: (loads, window) => {
      const start = Date.parse(window.from);
      const end = Date.parse(window.to);
      return Object.entries(loads).flatMap(([service, load]) => [
        ...Array.from({ length: load.ok }, (_, at) => ({
          service,
          name: `ok-${at}`,
          kind: 'server' as const,
          startMs: start + 1000 * (at + 1),
          durationMs: 5,
          status: 'ok' as const,
        })),
        ...Array.from({ length: load.errors }, (_, at) => ({
          service,
          name: `error-${at}`,
          kind: 'server' as const,
          startMs: end - 5000 + 100 * at,
          durationMs: 5,
          status: 'error' as const,
        })),
      ]);
    },
  });
}

function transitions(played: Played, occurrence: number): EffectEmitLogRecord[] {
  return played.records[occurrence - 1]!.filter(
    (record) => record.attributes['noemata.alert.transition'] !== undefined,
  );
}

function output(played: Played, occurrence: number): Table {
  return decodeStepValue(played.checkpoints[occurrence - 1] as never) as Table;
}

describe('burn_rate detection on chDB', () => {
  it.each([
    { alerting: false, window: '1d', scale: 1 },
    { alerting: true, window: '1d', scale: 1 },
    { alerting: false, window: '30d', scale: 30 },
    { alerting: true, window: '30d', scale: 30 },
  ])(
    'emits distinct duration series and separate aggregates ($window, alerting: $alerting)',
    async ({ alerting, window, scale }) => {
      const played = await play({
        detection: { ...DETECTION, window, alert: alerting },
        loads: [{ checkout: { ok: 4, errors: 4 } }, { checkout: { ok: 8, errors: 0 } }],
      });
      const readings = played.metrics.map((rows) =>
        rows.filter((row) => row.name.startsWith('noemata.burn_rate')),
      );
      expect(
        readings[0]!.map((row) => ({
          name: row.name,
          window: row.attributes['noemata.burn_rate.window_seconds'],
          value: row.signal === 'metric_gauge' ? row.value : null,
          unit: row.unit,
        })),
      ).toEqual([
        ...[10, 60, 120, 240, 720, 2880, 8640].map((seconds) => ({
          name: 'noemata.burn_rate',
          window: seconds * scale,
          value: seconds === 10 && scale === 1 ? 100 : 50,
          unit: '1',
        })),
        { name: 'noemata.burn_rate.max', window: undefined, value: 50, unit: '1' },
        { name: 'noemata.burn_rate.budget_remaining', window: undefined, value: -49, unit: '1' },
      ]);
      const series = readings.map((rows) =>
        rows.map((row) => ({
          name: row.name,
          attributes: row.attributes,
          resource: row.resourceAttributes,
        })),
      );
      expect(series[1]).toEqual(series[0]);
      expect(
        new Set(readings.flat().map((row) => row.attributes['noemata.detection.instance'])).size,
      ).toBe(1);
      expect(played.records[0]![0]!.attributes['noemata.detection.instance']).toEqual(
        readings[0]![0]!.attributes['noemata.detection.instance'],
      );
    },
  );

  it('retires a firing instance from the stored detection', async () => {
    const played = await play({
      detection: DETECTION,
      loads: [{ checkout: { ok: 4, errors: 4 }, cart: { ok: 2, errors: 0 } }],
      retire: 'disabled',
    });
    const fired = transitions(played, 1)[0]!;
    const retirement = played.retirement!;
    expect(retirement.records).toMatchObject([
      {
        attributes: {
          'noemata.alert.transition': 'retired',
          'noemata.alert.previous_level': 'critical',
          'noemata.alert.reason': 'disabled',
          'noemata.detection.instance': fired.attributes['noemata.detection.instance'],
          'noemata.detection.group.ServiceName': 'checkout',
          'subject.type': 'service',
        },
      },
    ]);
    expect(
      retirement.metrics
        .filter((record) => record.name === 'noemata.alert.level')
        .map((record) => ({
          value: record.signal === 'metric_gauge' ? record.value : null,
          instance: record.attributes['noemata.detection.instance'],
        })),
    ).toEqual([{ value: 0, instance: fired.attributes['noemata.detection.instance'] }]);
  });

  it('fires critical under the default lattice with the burns and the budget on the record', async () => {
    // checkout: 4 of 8 spans fail, all in the last five seconds, so every
    // window holding the whole minute reads a 50% error fraction: burn 50
    // against a 1% budget. cart burns nothing.
    const played = await play({
      detection: DETECTION,
      loads: [{ checkout: { ok: 4, errors: 4 }, cart: { ok: 2, errors: 0 } }],
    });
    const fired = transitions(played, 1);
    expect(fired).toHaveLength(1);
    expect(fired[0]).toMatchObject({
      severity: 'error',
      attributes: {
        'noemata.alert.transition': 'fired',
        'noemata.alert.level': 'critical',
        'noemata.detection.instance': expect.stringMatching(/^[a-f0-9]{64}$/),
        'noemata.detection.group.ServiceName': 'checkout',
        'noemata.burn_rate.value': 50,
        'noemata.burn_rate.budget_remaining': -49,
        // The budget is overspent, so it exhausts at the occurrence end.
        'noemata.burn_rate.exhausts_at': occurrenceWindow(1).to,
        'noemata.alert.condition':
          '(burn_long_1 >= 14.4 AND burn_short_1 >= 14.4) OR (burn_long_2 >= 6 AND burn_short_2 >= 6)',
        'subject.type': 'service',
      },
    });
    const rows = output(played, 1)
      .toRecords()
      .sort((a, b) => String(a.ServiceName).localeCompare(String(b.ServiceName)));
    expect(rows).toMatchObject([
      {
        ServiceName: 'cart',
        burn_long_1: 0,
        burn_short_1: 0,
        value: 0,
        budget_remaining: 1,
        exhausts_at: null,
        level: null,
        kind: null,
      },
      {
        ServiceName: 'checkout',
        // The 10-second short window holds only the error spans.
        burn_long_1: 50,
        burn_short_1: 100,
        burn_long_4: 50,
        burn_short_4: 50,
        value: 50,
        budget_remaining: -49,
        exhausts_at: Date.parse(occurrenceWindow(1).to),
        level: 'critical',
        kind: 'fired',
      },
    ]);
  });

  it('projects the exhaustion instant from the burn while budget remains', async () => {
    // A 10% budget and 1 error in 16 spans: every window burns 0.625 of it,
    // leaving 0.375, which lasts 0.375 / 0.625 of the one-day window from
    // the occurrence end. The terms are exact binary fractions, so the
    // projection is exact on both paths.
    const played = await play({
      detection: { ...DETECTION, objective: 90, alert: { levels: { warning: 'value > 0.5' } } },
      loads: [{ checkout: { ok: 15, errors: 1 } }],
    });
    const end = Date.parse(occurrenceWindow(1).to);
    const exhaustsAt = end + (0.375 / 0.625) * 86_400_000;
    expect(transitions(played, 1)[0]).toMatchObject({
      attributes: {
        'noemata.alert.transition': 'fired',
        'noemata.burn_rate.value': 0.625,
        'noemata.burn_rate.budget_remaining': 0.375,
        'noemata.burn_rate.exhausts_at': new Date(exhaustsAt).toISOString(),
      },
    });
    expect(output(played, 1).toRecords()).toMatchObject([
      { ServiceName: 'checkout', value: 0.625, budget_remaining: 0.375, exhausts_at: exhaustsAt },
    ]);
  });

  it('de-escalates as the burst ages out of the short windows', async () => {
    // Occurrence 2 has no spans. The first pair's 10-second window is empty,
    // so critical leaves; the third pair's 4-minute short window still holds
    // the burst, so the instance de-escalates to warning.
    const played = await play({
      detection: DETECTION,
      loads: [{ checkout: { ok: 4, errors: 4 } }, {}],
    });
    expect(
      transitions(played, 1).map((record) => record.attributes['noemata.alert.transition']),
    ).toEqual(['fired']);
    const second = transitions(played, 2);
    expect(second).toHaveLength(1);
    expect(second[0]).toMatchObject({
      attributes: { 'noemata.alert.transition': 'de-escalated', 'noemata.alert.level': 'warning' },
    });
    expect(output(played, 2).toRecords()).toMatchObject([
      { ServiceName: 'checkout', burn_short_1: 0, burn_long_1: 50, burn_short_3: 50 },
    ]);
  });

  it('an authored predicate over a synthesized column fires and resolves an ungrouped instance', async () => {
    const { group_by: _grouped, ...ungrouped } = DETECTION;
    const played = await play({
      detection: { ...ungrouped, alert: { levels: { warning: 'burn_short_1 >= 14.4' } } },
      loads: [{ checkout: { ok: 4, errors: 4 } }, { checkout: { ok: 2, errors: 0 } }],
    });
    expect(transitions(played, 1)[0]).toMatchObject({
      attributes: {
        'noemata.alert.transition': 'fired',
        'noemata.detection.instance': expect.stringMatching(/^[a-f0-9]{64}$/),
        'noemata.alert.condition': 'burn_short_1 >= 14.4',
        'noemata.burn_rate.budget_remaining': -49,
      },
    });
    expect(transitions(played, 2)[0]).toMatchObject({
      attributes: { 'noemata.alert.transition': 'resolved' },
    });
    expect(output(played, 1).names.filter((name) => name.startsWith('noemata.'))).toEqual([]);
  });

  it('recording-only (`alert: false`) emits no noemata.alert records even while burning', async () => {
    const played = await play({
      detection: { ...DETECTION, alert: false },
      loads: [{ checkout: { ok: 4, errors: 4 } }],
    });
    expect(transitions(played, 1)).toEqual([]);
    expect(played.records[0]!.filter((r) => r.eventName === 'noemata.alert.level')).toEqual([]);
  });
});

it('excludes history beyond the validation cap from the full SLO reading', async () => {
  const dataset = await ctx.createDataset();
  try {
    await dataset.ingest({
      spans: [
        {
          service: 'checkout',
          name: 'old-error',
          kind: 'server',
          startMs: T0 + 1_000,
          durationMs: 5,
          status: 'error',
        },
        {
          service: 'checkout',
          name: 'recent-ok',
          kind: 'server',
          startMs: T0 + 3 * MINUTE - 5_000,
          durationMs: 5,
          status: 'ok',
        },
      ],
    });
    using host = await tracesHost(ctx, dataset, 'validation-cap');
    const budgetRemaining: number[] = [];
    for (const limit of [undefined, MINUTE]) {
      const result = await runOccurrence({
        runtime: await occurrenceRuntime(
          host,
          scenarioDefinition('validation-cap', {
            burn_rate: { ...DETECTION, window: '7d', alert: false },
          }),
        ),
        runId: `validation-${limit}`,
        window: occurrenceWindow(3),
        state: null,
        lookbackLimitMs: limit,
      });
      const metric = result.metrics.find(
        (record) => record.name === 'noemata.burn_rate.budget_remaining',
      );
      if (metric?.signal !== 'metric_gauge') {
        throw new Error('Expected a budget remaining gauge');
      }
      budgetRemaining.push(metric.value);
    }
    expect(budgetRemaining).toEqual([-49, 1]);
  } finally {
    await dataset.dispose();
  }
});
