import { afterAll, beforeAll, expect, test } from 'vitest';
import type { FramesIntegrationContext } from '@noemata/frames/shared/testing/integration/frames_integration_context.ts';
import type { WorkflowExecute } from '@noemata/frames-schema/workflows/workflow_definition.ts';
import { TIMESTAMP } from '@noemata/frames/shared/db/frame_runtime.ts';
import { createClickHouseFramesDB } from '../frames/clickhouse_frames_db.ts';
import {
  runOccurrence,
  occurrenceRuntime,
  scenarioDefinition,
  tracesHost,
  T0,
  MINUTE,
  occurrenceWindow,
  type ScenarioState,
} from './detection_scenario.ts';

let ctx: FramesIntegrationContext;
beforeAll(async () => {
  ctx = await createClickHouseFramesDB({ engine: 'Memory' });
});

test('frame-sized value initialization matches a whole-horizon baseline', async () => {
  const dataset = await ctx.createDataset();
  try {
    await dataset.ingest({
      spans: ['A', 'B', 'A', 'B'].map((name, index) => ({
        service: 'api',
        name,
        kind: 'server' as const,
        status: 'ok' as const,
        startMs: T0 + index * MINUTE + 1000,
        durationMs: 1,
      })),
    });
    using host = await tracesHost(ctx, dataset, 'value-batches', {
      default_timerange: { from: 'now-1m' },
    });
    const outcomes = [];
    for (const initialization of [undefined, { batch: false } as const]) {
      const execute: WorkflowExecute = {
        value_change: {
          from: 'traces',
          group_by: 'ServiceName',
          value: 'SpanName',
          remember: '3m',
          ...(initialization === undefined ? {} : { initialization }),
        },
      };
      const seed = await runOccurrence({
        runtime: await occurrenceRuntime(host, scenarioDefinition('value-batches', execute)),
        runId: 'seed',
        window: occurrenceWindow(3),
        state: null,
      });
      const next = await runOccurrence({
        runtime: await occurrenceRuntime(host, scenarioDefinition('value-batches', execute)),
        runId: 'next',
        window: occurrenceWindow(4),
        state: seed.state,
      });
      outcomes.push({ slices: seed.slices, baseline: seed.records, records: next.records });
    }
    expect(
      outcomes.map((outcome) => ({ slices: outcome.slices, baseline: outcome.baseline })),
    ).toEqual([
      { slices: 3, baseline: [] },
      { slices: 1, baseline: [] },
    ]);
    const records = outcomes.map((outcome) =>
      outcome.records.map(({ attributes, eventName, timestamp }) => ({
        attributes,
        eventName,
        timestamp,
      })),
    );
    expect(records[0]).toEqual(records[1]);
    expect(outcomes[0]!.records[0]!.attributes).toMatchObject({
      'noemata.value_change.from': 'A',
      'noemata.value_change.to': 'B',
    });
  } finally {
    await dataset.dispose();
  }
});
afterAll(async () => {
  await ctx.dispose();
});

test.each([
  { alert: false, tuple: false, seconds: false },
  { alert: true, tuple: false, seconds: false },
  { alert: false, tuple: true, seconds: false },
  { alert: false, tuple: false, seconds: true },
])('records exact transitions and stable replay IDs (%j)', async ({ alert, tuple, seconds }) => {
  const dataset = await ctx.createDataset();
  try {
    using host = await tracesHost(ctx, dataset, 'value-change');
    const execute: WorkflowExecute = {
      value_change: {
        from: seconds
          ? {
              from: 'traces',
              select: ['ServiceName', 'SpanName', { as: { [TIMESTAMP]: 'toDateTime(Timestamp)' } }],
            }
          : 'traces',
        group_by: 'ServiceName',
        value: tuple ? 'tuple(SpanName, ServiceName)' : 'SpanName',
        remember: '1h',
        initialization: { max_source_range: '15m' },
        ...(alert ? { alert: { levels: { info: '1' } } } : {}),
      },
    };
    const definition = scenarioDefinition('value-change', execute);
    let state: ScenarioState = null;
    const transitions = [];
    for (const [index, value] of ['A', 'B', null, 'A'].entries()) {
      if (value !== null) {
        await dataset.ingest({
          spans: [
            {
              service: 'api',
              name: value,
              kind: 'server',
              status: 'ok',
              startMs: T0 + index * MINUTE + 1000,
              durationMs: 1,
            },
          ],
        });
      }
      const options = {
        runtime: await occurrenceRuntime(host, definition),
        runId: `run-${index}`,
        window: occurrenceWindow(index + 1),
        state,
      };
      const result = await runOccurrence(options);
      const changes = result.records.filter(
        (record) => record.attributes['noemata.detection.kind'] !== undefined,
      );
      transitions.push(
        changes.map((record) => [
          record.attributes['noemata.value_change.from'],
          record.attributes['noemata.value_change.to'],
        ]),
      );
      if (changes.length > 0) {
        const replay = await runOccurrence(options);
        expect(replay.records).toEqual(result.records);
      }
      state = result.state;
    }
    const a = tuple ? { '1': 'A', '2': 'api' } : 'A';
    const b = tuple ? { '1': 'B', '2': 'api' } : 'B';
    expect(transitions).toEqual([[], [[a, b]], [], [[b, a]]]);
  } finally {
    await dataset.dispose();
  }
});

test('preserves source columns whose names match value-change working fields', async () => {
  const dataset = await ctx.createDataset();
  try {
    await dataset.ingest({
      spans: ['A', 'B'].map((name, index) => ({
        service: 'api',
        name,
        kind: 'server' as const,
        status: 'ok' as const,
        startMs: T0 + index * MINUTE + 1000,
        durationMs: 1,
      })),
    });
    using host = await tracesHost(ctx, dataset, 'value-column-collisions');
    const execute: WorkflowExecute = {
      value_change: {
        from: {
          from: 'traces',
          select: [
            { as: { value_before: 'ServiceName' } },
            { as: { value_after: 'SpanName' } },
            { as: { last_seen: 'SpanName' } },
            TIMESTAMP,
          ],
        },
        group_by: 'value_before',
        value: 'value_after',
        require: "last_seen != ''",
        remember: '3m',
        alert: { levels: { info: '"noemata.internal.value_change.value_after" = \'B\'' } },
      },
    };
    const seed = await runOccurrence({
      runtime: await occurrenceRuntime(host, scenarioDefinition('collisions', execute)),
      runId: 'seed',
      window: occurrenceWindow(1),
      state: null,
    });
    const next = await runOccurrence({
      runtime: await occurrenceRuntime(host, scenarioDefinition('collisions', execute)),
      runId: 'next',
      window: occurrenceWindow(2),
      state: seed.state,
    });
    expect(seed.records).toEqual([]);
    expect(
      next.records
        .filter((record) => record.attributes['noemata.detection.kind'] !== undefined)
        .map(({ attributes }) => [
          attributes['noemata.value_change.from'],
          attributes['noemata.value_change.to'],
        ]),
    ).toEqual([['A', 'B']]);
  } finally {
    await dataset.dispose();
  }
});
