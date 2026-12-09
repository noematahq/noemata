import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FramesIntegrationContext } from '@noemata/frames/shared/testing/integration/frames_integration_context.ts';
import type { Table } from '@noemata/table/table.ts';
import { ALERT_STATE_KEY } from '@noemata/frames/shared/workflows/detection/alert_state.ts';
import type { DetectionThreshold } from '@noemata/frames-schema/workflows/detection/detection_schema.ts';
import type { EncodedStepValue } from '@noemata/frames/shared/workflows/runtime/step_value_codec.ts';
import { decodeStepValue } from '@noemata/frames/shared/workflows/runtime/step_value_codec.ts';
import { createClickHouseFramesDB } from '../frames/clickhouse_frames_db.ts';
import type { Played } from './detection_scenario.ts';
import { playOccurrences } from './detection_scenario.ts';

// The threshold variant end to end on chDB: the lowered evaluation, the alert
// machine's queries, the transition records, and the authored emit.

let ctx: FramesIntegrationContext;

beforeAll(async () => {
  ctx = await createClickHouseFramesDB({ engine: 'Memory' });
});

afterAll(async () => {
  await ctx?.dispose();
});

/** Spans per service, `count()` being the reading: more than two spans breaches `above: 2`. */
const DETECTION: DetectionThreshold = {
  from: 'traces',
  group_by: 'ServiceName',
  value: 'count()',
  alert: { levels: { warning: { enter: { above: 2 }, leave: { below: 2 } } } },
  attributes: { 'subject.type': { literal: 'service' } },
};

/** Play span counts per service occurrence by occurrence, each occurrence's spans inside its window. */
function play(options: {
  detection: DetectionThreshold;
  counts: ReadonlyArray<Record<string, number>>;
}): Promise<Played> {
  return playOccurrences({
    ctx,
    name: 'threshold',
    execute: { threshold: options.detection },
    script: options.counts,
    spans: (counts, window) =>
      Object.entries(counts).flatMap(([service, count]) =>
        Array.from({ length: count }, (_, at) => ({
          service,
          name: `op-${at}`,
          kind: 'server' as const,
          startMs: Date.parse(window.from) + 1000 * (at + 1),
          durationMs: 5,
          status: 'ok' as const,
        })),
      ),
  });
}

function stagedState(checkpoint: unknown): Table {
  const entries = (checkpoint as { entries: Record<string, EncodedStepValue> }).entries;
  return decodeStepValue(entries[ALERT_STATE_KEY]!) as Table;
}

describe('threshold detection on chDB', () => {
  it('emits only transitions while retaining all evaluated rows in the output', async () => {
    const played = await play({ detection: DETECTION, counts: [{ checkout: 3, cart: 1 }] });
    const records = played.records[0]!;
    const transitions = records.filter(
      (record) => record.attributes['noemata.alert.transition'] !== undefined,
    );
    expect(records).toEqual(transitions);
    expect(transitions).toHaveLength(1);
    expect(transitions[0]).toMatchObject({
      severity: 'warn',
      attributes: {
        'noemata.alert.transition': 'fired',
        'noemata.alert.level': 'warning',
        'noemata.detection.instance': expect.stringMatching(/^[a-f0-9]{64}$/),
        'noemata.detection.group.ServiceName': 'checkout',
        'noemata.threshold.value': 3,
        'noemata.alert.condition.above': 2,
        'subject.type': 'service',
      },
    });
    const output = decodeStepValue(played.checkpoints[0] as never) as Table;
    expect(output.names.filter((name) => name.startsWith('noemata.'))).toEqual([]);
    expect(
      output
        .toRecords()
        .map((record) => [record.ServiceName, record.level, record.kind])
        .sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
    ).toEqual([
      ['cart', null, null],
      ['checkout', 'warning', 'fired'],
    ]);
  });

  it('records the bound of a comparator as a number for a bound beyond 32 bits', async () => {
    const played = await play({
      detection: { ...DETECTION, alert: { levels: { warning: { below: 5_000_000_000 } } } },
      counts: [{ checkout: 3 }],
    });
    expect(played.records[0]!.map((record) => record.attributes)).toMatchObject([
      { 'noemata.alert.transition': 'fired', 'noemata.alert.condition.below': 5_000_000_000 },
    ]);
  });

  it('attributes read source aggregates at the evaluation grain', async () => {
    const played = await play({
      detection: {
        ...DETECTION,
        attributes: {
          ...DETECTION.attributes,
          last_operation: { sql: 'argMax(SpanName, Timestamp)' },
          'subject.service.name': { sql: 'ServiceName' },
        },
      },
      counts: [{ checkout: 3 }, {}],
    });
    expect(
      played.records.map((records) =>
        records.map((record) => ({
          transition: record.attributes['noemata.alert.transition'],
          lastOperation: record.attributes.last_operation,
          service: record.attributes['subject.service.name'],
        })),
      ),
    ).toEqual([
      [{ transition: 'fired', lastOperation: 'op-2', service: 'checkout' }],
      [{ transition: 'resolved', lastOperation: undefined, service: 'checkout' }],
    ]);
  });

  it('resource attributes keep the aggregated value of the last present occurrence on the resolve row', async () => {
    const played = await play({
      detection: {
        ...DETECTION,
        resource_attributes: {
          'service.name': { sql: 'ServiceName' },
          'service.instance.id': { sql: 'argMax(SpanName, Timestamp)' },
        },
      },
      counts: [{ checkout: 3 }, {}],
    });
    expect(
      played.records.map((records) =>
        records.map((record) => ({
          transition: record.attributes['noemata.alert.transition'],
          resource: record.resourceAttributes ?? {},
        })),
      ),
    ).toEqual([
      [
        {
          transition: 'fired',
          resource: { 'service.name': 'checkout', 'service.instance.id': 'op-2' },
        },
      ],
      [
        {
          transition: 'resolved',
          resource: { 'service.name': 'checkout', 'service.instance.id': 'op-2' },
        },
      ],
    ]);
  });

  it('an ungrouped threshold is one instance that fires and resolves', async () => {
    const { group_by: _grouped, ...ungrouped } = DETECTION;
    const played = await play({
      detection: ungrouped,
      counts: [{ checkout: 2, cart: 1 }, { checkout: 1 }],
    });
    const transitions = played.records.map((records) =>
      records.filter((record) => record.attributes['noemata.alert.transition'] !== undefined),
    );
    // Three spans in total breach `above: 2`; one span the next minute clears it.
    expect(transitions[0]).toHaveLength(1);
    expect(transitions[0]![0]).toMatchObject({
      attributes: {
        'noemata.alert.transition': 'fired',
        'noemata.detection.instance': expect.stringMatching(/^[a-f0-9]{64}$/),
        'noemata.threshold.value': 3,
      },
    });
    expect(transitions[1]).toHaveLength(1);
    expect(transitions[1]![0]).toMatchObject({
      attributes: { 'noemata.alert.transition': 'resolved' },
    });
    expect(stagedState(played.checkpoints[0]).toRecords()).toMatchObject([{ level: 'warning' }]);
  });

  it('an instance missing from the next evaluation reads as absence and resolves', async () => {
    const played = await play({ detection: DETECTION, counts: [{ checkout: 3 }, { cart: 1 }] });
    const transitions = played.records[1]!.filter(
      (record) => record.attributes['noemata.alert.transition'] !== undefined,
    );
    expect(transitions).toHaveLength(1);
    expect(transitions[0]).toMatchObject({
      severity: 'info',
      attributes: {
        'noemata.alert.transition': 'resolved',
        'noemata.alert.previous_level': 'warning',
        'noemata.detection.instance': expect.stringMatching(/^[a-f0-9]{64}$/),
      },
    });
    expect(transitions[0]!.attributes['noemata.alert.condition.above']).toBeUndefined();
  });

  it('under no_data: hold the missing instance freezes instead of resolving', async () => {
    const played = await play({
      detection: { ...DETECTION, alert: { ...DETECTION.alert!, no_data: 'hold' } },
      counts: [{ checkout: 3 }, {}],
    });
    expect(
      played.records[1]!.filter(
        (record) => record.attributes['noemata.alert.transition'] !== undefined,
      ),
    ).toEqual([]);
    expect(stagedState(played.checkpoints[1]).toRecords()).toMatchObject([
      { ServiceName: 'checkout', level: 'warning', held: true },
    ]);
  });
});
