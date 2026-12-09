import { afterEach, expect, test, vi } from 'vitest';
import { Table } from '@noemata/table/table.ts';
import type { DetectionThreshold } from '@noemata/frames-schema/workflows/detection/detection_schema.ts';
import { inMemoryPlannerObserver } from '../../db/in_memory_planner_observer.ts';
import { materializeEmitBatch } from '../../effects/emit_records.ts';
import type { EffectEmitRecord } from '../../effects/trigger_context.ts';
import {
  alertTestKeys,
  completedOutputs,
  requireCarriedState,
  runAlertPipeline,
} from './alert_test_pipeline.ts';

const threshold: DetectionThreshold = {
  from: 'traces',
  group_by: 'service',
  value: 'count()',
  alert: { levels: { critical: { above: 2 } } },
};
const evaluation = Table.fromArrays({
  service: ['checkout', 'cart'],
  value: [3, 1],
  ...alertTestKeys([['checkout'], ['cart']]),
});

test.each([
  { controls: { where: 'value > 2' }, value: 'toInt64(1 / (value - 1))' },
  { controls: { order_by: { by: { value: 'DESC' as const } }, limit: 1 }, value: 'value' },
  { controls: { limit: 1 }, value: 'value' },
])('keeps SQL row controls at their original boundary: %j', async ({ controls, value }) => {
  const executions = countExecutions();
  const log = vi.fn();
  const result = await runAlertPipeline({
    execute: {
      threshold: {
        ...threshold,
        emit: {
          multi: {
            ...controls,
            events: [{ metric_gauge: { name: 'selected', value } }],
          },
        },
      },
    },
    evaluation,
    services: { log },
  });
  completedOutputs(result.outcome);
  expect({
    executions: executions(),
    reports: log.mock.calls.length,
    selected: result.emits
      .flat()
      .filter((record) => record.signal === 'metric_gauge' && record.name === 'selected')
      .map((record) => record.attributes['noemata.detection.group.service']),
  }).toEqual({ executions: 6, reports: 0, selected: ['checkout'] });
});

test('keeps metric times and child overrides within each original emit', async () => {
  const executions = countExecutions();
  const result = await runAlertPipeline({
    execute: {
      threshold: {
        ...threshold,
        emit: {
          multi: {
            time: { literal: '2026-08-30T11:59:30.000Z' },
            attributes: { scope: { literal: 'base' } },
            resource_attributes: { region: { literal: 'west' } },
            service_name: { literal: 'base-service' },
            events: [
              {
                metric_gauge: {
                  name: 'custom',
                  value: 'value * 2',
                  attributes: { scope: { literal: 'child' } },
                  service_name: { literal: 'child-service' },
                },
              },
            ],
          },
        },
      },
    },
    evaluation,
  });
  completedOutputs(result.outcome);
  expect(executions()).toBe(5);
  expect(
    result.emits
      .flat()
      .filter((record) => record.signal === 'metric_gauge')
      .map((record) => ({
        name: record.name,
        value: record.value,
        timestamp: new Date(record.timestamp).toISOString(),
        scope: record.attributes.scope ?? null,
        resource: record.resourceAttributes ?? null,
      })),
  ).toEqual([
    {
      name: 'noemata.alert.level',
      value: 3,
      timestamp: '2026-08-30T12:00:00.000Z',
      scope: null,
      resource: null,
    },
    {
      name: 'custom',
      value: 6,
      timestamp: '2026-08-30T11:59:30.000Z',
      scope: 'child',
      resource: { region: 'west', 'service.name': 'child-service' },
    },
    {
      name: 'custom',
      value: 2,
      timestamp: '2026-08-30T11:59:30.000Z',
      scope: 'child',
      resource: { region: 'west', 'service.name': 'child-service' },
    },
  ]);
});

afterEach(() => {
  inMemoryPlannerObserver.current = null;
});

function countExecutions(): () => number {
  let count = 0;
  inMemoryPlannerObserver.current = (decision) => {
    if (decision.in_memory === 'accepted') {
      count++;
    }
  };
  return () => count;
}

test('combines metric projections while keeping each metric predicate and delivery', async () => {
  const executions = countExecutions();
  const result = await runAlertPipeline({ execute: { threshold }, evaluation });
  completedOutputs(result.outcome);
  expect(executions()).toBe(5);
  expect(
    result.emits.map((records) =>
      records.map((record) =>
        record.signal === 'log'
          ? 'log'
          : [
              record.name,
              record.attributes['noemata.detection.group.service'],
              record.signal === 'metric_gauge' ? record.value : null,
            ],
      ),
    ),
  ).toEqual([
    ['log'],
    [['noemata.alert.level', 'checkout', 3]],
    [
      ['noemata.threshold.value', 'checkout', 3],
      ['noemata.threshold.value', 'cart', 1],
    ],
  ]);
  expect(requireCarriedState(result.outcome).entries).toHaveProperty('noemata.alert');
});

test('retries projections separately after a SQL error and still checkpoints and emits the good metric', async () => {
  const executions = countExecutions();
  const log = vi.fn();
  const result = await runAlertPipeline({
    execute: {
      threshold: {
        ...threshold,
        emit: {
          multi: { events: [{ metric_gauge: { name: 'broken', value: 'toInt64(value / 0)' } }] },
        },
      },
    },
    evaluation,
    services: { log },
  });
  completedOutputs(result.outcome);
  expect({
    executions: executions(),
    metrics: result.emits
      .flat()
      .filter((record) => record.signal === 'metric_gauge')
      .map((record) => record.name),
    reports: log.mock.calls.length,
  }).toEqual({ executions: 7, metrics: ['noemata.alert.level'], reports: 1 });
  expect(requireCarriedState(result.outcome).entries).toHaveProperty('noemata.alert');
});

test('does not retry SQL or suppress the sibling when delivery fails', async () => {
  const executions = countExecutions();
  const log = vi.fn();
  const records: EffectEmitRecord[] = [];
  const result = await runAlertPipeline({
    execute: { threshold },
    evaluation,
    services: {
      log,
      emit: {
        available: true,
        send(batch) {
          const materialized = materializeEmitBatch(batch);
          if (
            materialized.records.some(
              (record) => record.signal === 'metric_gauge' && record.name === 'noemata.alert.level',
            )
          ) {
            throw new Error('Delivery failed');
          }
          records.push(...materialized.records);
        },
      },
    },
  });
  completedOutputs(result.outcome);
  expect({
    executions: executions(),
    reports: log.mock.calls.length,
    gauges: records
      .filter((record) => record.signal === 'metric_gauge')
      .map((record) => record.name),
  }).toEqual({
    executions: 5,
    reports: 1,
    gauges: ['noemata.threshold.value', 'noemata.threshold.value'],
  });
  expect(requireCarriedState(result.outcome).entries).toHaveProperty('noemata.alert');
});
