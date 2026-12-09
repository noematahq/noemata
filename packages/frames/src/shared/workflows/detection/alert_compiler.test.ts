import { of } from 'rxjs';
import { describe, expect, test, vi } from 'vitest';
import { list, timestamp, TimeUnit, utf8 } from '@uwdata/flechette';
import { Table } from '@noemata/table/table.ts';
import type { Expression } from '@noemata/frames-schema/blocks/nodes/expressions/index.ts';
import { materializeEmitBatch } from '../../effects/emit_records.ts';
import type { EffectEmitRecord } from '../../effects/trigger_context.ts';
import { decodeStepValue, encodeStepValue } from '../runtime/step_value_codec.ts';
import { createMockDBEngine } from '../../blocks/nodes/testing/create_mock_db_runtime.ts';
import { evaluateRunBothWays } from '../runtime/testing/evaluate_run_both_ways.ts';
import {
  ALERT_KEY_COLUMN,
  ALERT_STATE_KEY,
  emptyAlertState,
  readAlertState,
} from './alert_state.ts';
import { groupTypesOf } from './detection_state.ts';
import {
  alertTestFlags,
  alertTestKey,
  carriedState,
  requireCarriedState,
  completedOutputs,
  alertTestEvaluation,
  alertTestStep,
  configCause,
  runAlertPipeline,
} from './alert_test_pipeline.ts';

const step = alertTestStep(
  alertTestEvaluation([{ service: 'checkout', value: 20, evaluated: 'critical' }]),
  { levels: { critical: 'value > 10' } },
);

describe('@expr/alert', () => {
  test('a failed transition emit does not discard the sibling metric or checkpoint', async () => {
    const records: EffectEmitRecord[] = [];
    const log = vi.fn();
    const result = await runAlertPipeline({
      steps: [
        alertTestStep(
          alertTestEvaluation([{ service: 'checkout', value: 20, evaluated: 'critical' }]),
          { levels: { critical: 'value > 10' } },
          { alertGauge: true },
        ),
      ],
      services: {
        log,
        emit: {
          available: true,
          send(batch) {
            if (
              'projection' in batch &&
              batch.projection.children.some((child) => 'log' in child)
            ) {
              throw new Error('Transition delivery failed');
            }
            records.push(...materializeEmitBatch(batch).records);
          },
        },
      },
    });
    completedOutputs(result.outcome);
    expect(requireCarriedState(result.outcome)).toBeDefined();
    expect(
      records.map((record) => ({ signal: record.signal, timestamp: record.timestamp })),
    ).toEqual([{ signal: 'metric_gauge', timestamp: Date.parse('2026-08-30T12:00:00.000Z') }]);
    expect(log).toHaveBeenCalledTimes(1);
  });
  test.each([
    { name: 'no instance transitions', evaluated: null, batches: [['metric_gauge']] },
    { name: 'an instance fires', evaluated: 'critical', batches: [['log'], ['metric_gauge']] },
  ] as const)(
    'sends the transition record batch only when $name',
    async ({ evaluated, batches }) => {
      const sent: string[][] = [];
      const result = await runAlertPipeline({
        steps: [
          alertTestStep(
            alertTestEvaluation([{ service: 'checkout', value: 20, evaluated }]),
            { levels: { critical: 'value > 10' } },
            { alertGauge: true },
          ),
        ],
        services: {
          emit: {
            available: true,
            send(batch) {
              if ('projection' in batch) {
                sent.push(
                  batch.projection.children.map((child) =>
                    'log' in child ? 'log' : child.metric.signal,
                  ),
                );
              }
            },
          },
        },
      });
      completedOutputs(result.outcome);
      expect(sent.sort()).toEqual(batches);
    },
  );
  test('reports emission failures while checkpointing alert state', async () => {
    const log = vi.fn();
    const result = await runAlertPipeline({
      steps: [step],
      services: {
        log,
        emit: {
          available: true,
          send: () => {
            throw new Error('private record body');
          },
        },
      },
    });
    completedOutputs(result.outcome);
    expect(log.mock.calls.map(([record]) => record)).toEqual([
      {
        level: 'error',
        message: 'Failed to prepare emitted records. Detector state will still advance.',
        input: null,
        runId: 'run-1',
        stepIndex: 0,
      },
    ]);
    const next = await runAlertPipeline({
      steps: [step],
      state: carriedState(result.outcome, null),
    });
    completedOutputs(next.outcome);
    expect(next.emits.flat()).toEqual([]);
  });

  test('advances and stages state without emitting when the record stage is absent', async () => {
    const result = await runAlertPipeline({
      steps: [
        alertTestStep(
          alertTestEvaluation([{ service: 'checkout', value: 20, evaluated: 'critical' }]),
          { levels: { critical: 'value > 10' } },
          { emitRecords: false },
        ),
      ],
    });
    completedOutputs(result.outcome);
    expect(result.emits).toEqual([]);
    const next = await runAlertPipeline({
      steps: [step],
      state: carriedState(result.outcome, null),
    });
    completedOutputs(next.outcome);
    expect(next.emits.flat()).toEqual([]);
  });
  test.each([{ groupBy: ['service'] }, { groupBy: [] }])(
    'holds present partial rows with grouping $groupBy',
    async ({ groupBy }) => {
      const makeStep = (held: boolean, value: number, evaluated: 'critical' | null) =>
        alertTestStep(
          alertTestEvaluation([{ service: 'checkout', value, evaluated }], groupBy),
          { levels: { critical: 'value > 10' }, no_data: 'resolve' },
          { groupBy, holdWhen: () => held },
        );
      const cold = await runAlertPipeline({ steps: [makeStep(true, 20, 'critical')] });
      completedOutputs(cold.outcome);
      expect(cold.emits.flat()).toEqual([]);
      const fired = await runAlertPipeline({ steps: [makeStep(false, 20, 'critical')] });
      expect(fired.emits.flat()).toHaveLength(1);
      const firedState = carriedState(fired.outcome, null);
      const held = await runAlertPipeline({
        steps: [makeStep(true, 0, null)],
        state: firedState,
      });
      completedOutputs(held.outcome);
      expect(held.emits.flat()).toEqual([]);
      const stillFiring = await runAlertPipeline({
        steps: [makeStep(false, 20, 'critical')],
        state: carriedState(held.outcome, firedState),
      });
      completedOutputs(stillFiring.outcome);
      expect(stillFiring.emits.flat()).toEqual([]);
    },
  );

  test('reads the coverage hold before an ordering query can replace table metadata', async () => {
    const table = Table.fromDocuments([
      {
        service: 'checkout',
        value: 20,
        ...Object.fromEntries(
          Object.entries(alertTestFlags(['critical'])).map(([name, [flag]]) => [name, flag]),
        ),
        [ALERT_KEY_COLUMN]: alertTestKey(['checkout']),
      },
    ]).withMeta({ incomplete: true });
    const result = await runAlertPipeline({
      steps: [
        alertTestStep(
          { '@expr/raw': of(table) },
          { levels: { critical: 'value > 10' }, limit: 1, order_by: { by: { value: 'DESC' } } },
          { holdWhen: (value) => value.meta.incomplete === true },
        ),
      ],
    });
    completedOutputs(result.outcome);
    expect(result.emits.flat()).toEqual([]);
  });

  test('a limit breaks a tie between candidates by the group value in its own type', async () => {
    // An empty string sorts before a letter as a value; its encoded key does not.
    const result = await runAlertPipeline({
      steps: [
        alertTestStep(
          alertTestEvaluation([
            { service: 'b', value: 20, evaluated: 'critical' },
            { service: '', value: 20, evaluated: 'critical' },
          ]),
          { levels: { critical: 'value > 10' }, limit: 1 },
        ),
      ],
    });
    const [output] = completedOutputs(result.outcome);
    expect(
      (decodeStepValue(output as never) as Table).toRecords().map((row) => [row.service, row.kind]),
    ).toEqual([
      ['b', null],
      ['', 'fired'],
    ]);
  });

  test('a carried state table without the key column was written by an earlier layout and is discarded', async () => {
    const stale = Table.fromArrays(
      { service: ['checkout'], level: ['critical'], gate: [null], history: [[]] },
      { types: { service: utf8(), level: utf8(), gate: utf8(), history: list(utf8()) } },
    );
    const { outcome, emits } = await runAlertPipeline({
      steps: [step],
      state: { entries: { [ALERT_STATE_KEY]: encodeStepValue(stale) } },
    });
    const [output] = completedOutputs(outcome);
    // The run starts without state, so the firing instance fires again.
    expect(
      (decodeStepValue(output as never) as Table).toRecords().map((row) => [row.level, row.kind]),
    ).toEqual([['critical', 'fired']]);
    expect(emits.flat()).toHaveLength(1);
  });

  test('a carried state table of this layout without a machine column fails, naming the remedy', async () => {
    const fired = await runAlertPipeline({ steps: [step] });
    const carried = decodeStepValue(
      requireCarriedState(fired.outcome).entries[ALERT_STATE_KEY]!,
    ) as Table;
    const { outcome, emits } = await runAlertPipeline({
      steps: [step],
      state: { entries: { [ALERT_STATE_KEY]: encodeStepValue(carried.drop(['level_since'])) } },
    });
    if (!('failed' in outcome)) {
      throw new Error('expected the run to fail');
    }
    expect(configCause(outcome.failed.error)?.message).toContain('bump the workflow');
    expect(emits).toEqual([]);
  });

  test('a run without a window fails before evaluating', async () => {
    const { outcome, emits } = await runAlertPipeline({
      steps: [step],
      window: null,
    });
    if (!('failed' in outcome)) {
      throw new Error('expected the run to fail');
    }
    expect(configCause(outcome.failed.error)).not.toBeNull();
    expect(outcome.failed.stepIndex).toBe(0);
    expect(emits).toEqual([]);
  });

  test("the first occurrence's empty state has the schema of a carried state", async () => {
    const { outcome } = await runAlertPipeline({ steps: [step] });
    const carried = readAlertState(requireCarriedState(outcome).entries, ['service']);
    if (carried === null) {
      throw new Error('expected a carried alert state table');
    }
    const empty = emptyAlertState(groupTypesOf(carried, ['service']));
    const types = (table: Table) => Object.fromEntries(table.getSchema().scalar_types);
    expect(types(empty)).toEqual(types(carried));
  });
});

const engine = createMockDBEngine({});

describe('@expr/alert and @expr/alert_record evaluation', () => {
  test('evaluate() gives the stream value with the same records and state, once per read', async () => {
    const { outcome, reads } = await evaluateRunBothWays({
      expression: step as Expression,
      engine,
      serialize: (value) => (value as Table).toRecords(),
    });
    const [streamed, evaluated] = reads;
    expect({
      outcome,
      same: evaluated,
      batches: streamed!.emits.length,
      checkpoints: streamed!.persisted.length,
    }).toEqual({
      outcome: { value: expect.any(Array) },
      same: streamed,
      batches: 1,
      checkpoints: 1,
    });
  });

  test('evaluate() fails like the stream for a duplicated instance and emits nothing', async () => {
    const duplicated = alertTestStep(
      alertTestEvaluation([
        { service: 'checkout', value: 20, evaluated: 'critical' },
        { service: 'checkout', value: 30, evaluated: 'critical' },
      ]),
      { levels: { critical: 'value > 10' } },
    );
    const { outcome, reads } = await evaluateRunBothWays({
      expression: duplicated as Expression,
      engine,
    });
    expect({
      cause: 'error' in outcome ? configCause(outcome.error)?.message : null,
      reads,
    }).toEqual({
      cause: expect.stringContaining('two rows for instance'),
      reads: [
        { logs: [], emits: [], persisted: [] },
        { logs: [], emits: [], persisted: [] },
      ],
    });
  });

  test('@expr/alert_record fails like the stream for an input that is not an alert result', async () => {
    const { outcome, reads } = await evaluateRunBothWays({
      expression: {
        '@expr/alert_record': [
          { '@expr/literal': 1 },
          { records: [], metrics: null, observedRoute: null, workflowFrame: null },
        ],
      } as unknown as Expression,
      engine,
    });
    expect({ failed: 'error' in outcome, reads: reads.map(({ emits }) => emits) }).toEqual({
      failed: true,
      reads: [[], []],
    });
  });
});

describe('the instance key of an in-memory evaluation', () => {
  test('a disappears detection fires and resolves an instance with a NULL dimension value', async () => {
    const disappears = {
      from: 'hosts',
      group_by: ['host', 'zone'],
      forget: 5,
      alert: { levels: { warning: 'misses >= 1' }, emit: { log: {} } },
    };
    const sightings = (rows: Array<{ host: string; zone: string | null }>) =>
      Table.fromArrays(
        {
          host: rows.map((row) => row.host),
          zone: rows.map((row) => row.zone),
          first_seen: rows.map(() => Date.parse('2026-08-30T11:59:30.000Z')),
          last_seen: rows.map(() => Date.parse('2026-08-30T11:59:30.000Z')),
          'noemata.internal.seen.present': rows.map(() => 1),
        },
        {
          types: {
            host: utf8(),
            zone: utf8(),
            first_seen: timestamp(TimeUnit.MILLISECOND, 'UTC'),
            last_seen: timestamp(TimeUnit.MILLISECOND, 'UTC'),
          },
        },
      );
    const occurrence = (at: string) => ({
      from: new Date(Date.parse(at) - 60_000).toISOString(),
      to: at,
      interval_ms: 60_000,
    });
    const first = await runAlertPipeline({
      execute: { disappears },
      evaluation: sightings([
        { host: 'a', zone: null },
        { host: 'a', zone: 'eu' },
      ]),
      window: occurrence('2026-08-30T12:00:00.000Z'),
    });
    const firstState = carriedState(first.outcome, null);
    const missed = await runAlertPipeline({
      execute: { disappears },
      evaluation: sightings([{ host: 'a', zone: 'eu' }]),
      window: occurrence('2026-08-30T12:01:00.000Z'),
      state: firstState,
    });
    const back = await runAlertPipeline({
      execute: { disappears },
      evaluation: sightings([
        { host: 'a', zone: null },
        { host: 'a', zone: 'eu' },
      ]),
      window: occurrence('2026-08-30T12:02:00.000Z'),
      state: carriedState(missed.outcome, firstState),
    });
    const output = (outcome: object) =>
      decodeStepValue(completedOutputs(outcome)[0] as never) as Table;
    expect({
      columns: output(missed.outcome).names,
      rows: [first, missed, back].map(({ outcome }) =>
        output(outcome)
          .toRecords()
          .map((row) => [row.host, row.zone, row.misses, row.level, row.kind]),
      ),
    }).toMatchInlineSnapshot(`
      {
        "columns": [
          "host",
          "zone",
          "misses",
          "last_seen_at",
          "level",
          "kind",
          "fired_at",
          "level_since",
          "has_data",
        ],
        "rows": [
          [],
          [
            [
              "a",
              "eu",
              0,
              null,
              null,
            ],
            [
              "a",
              null,
              1,
              "warning",
              "fired",
            ],
          ],
          [
            [
              "a",
              null,
              0,
              null,
              "resolved",
            ],
            [
              "a",
              "eu",
              0,
              null,
              null,
            ],
          ],
        ],
      }
    `);
  });
});
