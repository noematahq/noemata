import { expect, test } from 'vitest';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import type { ExprEmitProps } from '@noemata/frames-schema/effects/emit_schema.ts';
import { DetectionConfigError } from '@noemata/frames-schema/workflows/detection/detection_errors.ts';
import { secondBuildConstructions } from '../../testing/second_build_constructions.ts';
import {
  ALERT_STATE_METRIC_NAME,
  DEFAULT_ALERT_EMIT,
  resolveDetectionEmits,
  resolveAlertEmit,
} from './resolve_alert_emit.ts';

test('`undefined` and `true` both resolve to the default log + sparse gauge', () => {
  const fromUndefined = resolveAlertEmit(undefined);
  const fromTrue = resolveAlertEmit(true);
  const expected = DEFAULT_ALERT_EMIT;
  expect(fromUndefined).toEqual(expected);
  expect(fromTrue).toEqual(expected);
  const multi = expected as Extract<typeof expected, { multi: unknown }>;
  expect(multi.multi.events[0]).toEqual({ log: {} });
  const gaugeChild = multi.multi.events[1] as {
    metric_gauge: { name: string; where: string; attributes: unknown };
  };
  expect(gaugeChild.metric_gauge.attributes).toEqual({
    'noemata.alert.fired_at': { identifier: 'fired_at' },
    'noemata.alert.level_since': { identifier: 'level_since' },
  });
  expect(gaugeChild.metric_gauge.name).toBe(ALERT_STATE_METRIC_NAME);
  expect(gaugeChild.metric_gauge.where).toBe(
    "level IS NOT NULL OR kind IN ('resolved', 'retired')",
  );
});

test('`false` and `[]` opt out — no emit at all', () => {
  expect(resolveAlertEmit(false)).toBeUndefined();
  expect(resolveAlertEmit([])).toBeUndefined();
});

test('a single-object emit passes through unchanged', () => {
  const authored: ExprEmitProps = { log: { body: { literal: 'hi' } } };
  expect(resolveAlertEmit(authored)).toBe(authored);
});

test('an array of leaf emits wraps into `multi.events`', () => {
  const resolved = resolveAlertEmit([
    { log: {} },
    { metric_gauge: { name: 'x', value: '1' } },
    { metric_sum: { name: 'y', value: '2' } },
  ]);
  expect(resolved).toEqual({
    multi: {
      events: [
        { log: {} },
        { metric_gauge: { name: 'x', value: '1' } },
        { metric_sum: { name: 'y', value: '2' } },
      ],
    },
  });
});

test('resolveAlertEmit refuses a multi wrapper with row-set context', () => {
  expect(() =>
    resolveAlertEmit({
      multi: { where: 'value > 10', events: [{ log: {} }] },
    }),
  ).toThrow(DetectionConfigError);
});

test('resolveDetectionEmits composes the default alert metric branch with the top-level emit', () => {
  const emits = resolveDetectionEmits(testInterning.cached, {
    kind: 'threshold',
    alert: {},
    detectionEmit: { metric_sum: { name: 'top.count', value: 'count()' } },
  });
  expect(emits.transitionLogEmit).toEqual([{ multi: { events: [{ log: {} }] } }]);
  expect(emits.alertMetricEmit).toEqual({
    multi: {
      events: [{ metric_gauge: expect.objectContaining({ name: 'noemata.alert.level' }) }],
    },
  });
  expect(emits.settledEmit).toEqual([{ metric_sum: { name: 'top.count', value: 'count()' } }]);
  expect(emits.requiresCollector).toBe(true);
});

test('resolveDetectionEmits: a one-shot alert defaults to transition logs without the gauge', () => {
  const emits = resolveDetectionEmits(testInterning.cached, {
    kind: 'appears',
    alert: {},
    detectionEmit: false,
  });
  expect(emits.transitionLogEmit).toEqual([{ log: {} }]);
  expect(emits.alertMetricEmit).toBeNull();
});

test('resolveDetectionEmits: no alert defaults to detector events', () => {
  const emits = resolveDetectionEmits(testInterning.cached, { kind: 'appears', alert: undefined });
  expect(emits.transitionLogEmit).toEqual([]);
  expect(emits.alertMetricEmit).toBeNull();
  expect(emits.settledEmit).toEqual([{ multi: { events: [{ log: {} }] } }]);
  expect(emits.requiresCollector).toBe(true);
});

test('resolveDetectionEmits: log-only alert.emit still requires a collector', () => {
  const emits = resolveDetectionEmits(testInterning.cached, {
    kind: 'appears',
    alert: { emit: { log: {} } },
  });
  expect(emits.transitionLogEmit).toEqual([{ log: {} }]);
  expect(emits.alertMetricEmit).toBeNull();
  expect(emits.settledEmit).toEqual([{ log: { where: 'kind IS NULL' } }]);
  expect(emits.requiresCollector).toBe(true);
});

test.each(['appears', 'changes', 'value_change'] as const)(
  '%s respects disabling both emission locations',
  (kind) => {
    expect(
      resolveDetectionEmits(testInterning.cached, {
        kind,
        alert: { emit: false },
        detectionEmit: false,
      }),
    ).toEqual({
      transitionLogEmit: [],
      alertMetricEmit: null,
      settledEmit: [],
      requiresCollector: false,
    });
  },
);

test.each([
  ['threshold', {}],
  ['threshold', undefined],
  ['appears', {}],
  ['appears', undefined],
] as const)('resolves the default emits of a %s detection to shared constants', (kind, alert) => {
  const resolve = () => resolveDetectionEmits(testInterning.cached, { kind, alert });
  const first = resolve();
  const second = resolve();
  expect(
    second.transitionLogEmit.map((emit, index) => emit === first.transitionLogEmit[index]),
  ).not.toContain(false);
  expect(second.settledEmit.map((emit, index) => emit === first.settledEmit[index])).not.toContain(
    false,
  );
  expect(second.alertMetricEmit).toBe(first.alertMetricEmit);
  expect(Object.isFrozen(first.settledEmit[0])).toBe(true);
});

test('builds the default threshold emits without new query nodes', () => {
  expect(
    secondBuildConstructions(() =>
      resolveDetectionEmits(testInterning.cached, { kind: 'threshold', alert: {} }),
    ),
  ).toEqual([]);
});
