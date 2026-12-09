import { describe, expect, test } from 'vitest';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import { testDialect } from '@noemata/test-dialect/dialect.ts';
import type {
  ResolvedDetectionBurnRate,
  ResolvedDetectionThreshold,
} from '@noemata/frames-schema/workflows/detection/detection_schema.ts';
import { testMeasure } from '../../testing/test_measure.ts';
import { parameterizedViewOf } from '../../testing/view_fixtures.ts';
import type { ScalarFixture } from '../../testing/view_fixtures.ts';
import { burnRateDetectionNode, thresholdDetectionNode } from './detection_node.ts';
import { BURN_RATE_EVALUATION_TYPE } from './burn_rate_evaluation_compiler.ts';
import {
  BurnRateInstanceNode,
  detectionInstanceNode,
  thresholdRetainedAlert,
} from './detection_instance_node.ts';
import { burnRateParts, thresholdParts } from './detection_parts.ts';

const base: ResolvedDetectionBurnRate = {
  from: 'traces',
  sli: 'Availability',
  objective: 99.9,
  window: '30d',
};
const scalars = new Map<string, ScalarFixture>([
  [
    'Good',
    {
      title: 'Good',
      measure: testMeasure({
        counter: { value: '1', where: 'NOT IsError', temporality: 'delta' },
      }),
    },
  ],
  [
    'Total',
    {
      title: 'Total',
      measure: testMeasure({ counter: { value: '1', temporality: 'delta' } }),
    },
  ],
  [
    'Availability',
    {
      title: 'Availability',
      measure: testMeasure({ sli: { good: 'Good', total: 'Total' } }),
    },
  ],
]);
const view = parameterizedViewOf({ traces: { table: 'events', scalars } });

/** The burn-rate instance node of `detection` on the host view `host`. */
function instance(detection: ResolvedDetectionBurnRate, host = view): BurnRateInstanceNode {
  const node = burnRateDetectionNode(testInterning.cached, base);
  return new BurnRateInstanceNode({
    build: testInterning.cached,
    node,
    detection: { burn_rate: detection },
    parts: burnRateParts(testInterning.cached, detection, node),
    dialect: testDialect,
    view: host,
    observedRoute: null,
    stepIndex: 0,
    kept: false,
  });
}

describe('BurnRateInstanceNode', () => {
  test('uses one query evaluation without a component store', () => {
    const expression = instance(base).stages(null);
    expect(expression).toHaveProperty('@expr/pipeline.0');
    expect(JSON.stringify(expression)).toContain(BURN_RATE_EVALUATION_TYPE);
    expect(JSON.stringify(expression)).not.toContain('materialize');
  });

  test.each(['Missing', 'Good', 'Total', 'Good / Total'])(
    'rejects non-SLI reference %s before evaluation',
    (sli) => {
      expect(() => instance({ ...base, sli })).toThrow(/must name an SLI measure/);
    },
  );

  test('rejects an unavailable component', () => {
    const broken = parameterizedViewOf({
      traces: {
        table: 'events',
        scalars: new Map([['Availability', scalars.get('Availability')!]]),
      },
    });
    expect(() => instance(base, broken)).toThrow(/cannot be evaluated/);
  });
});

describe('threshold detections over aggregate view scalars', () => {
  const hooks = parameterizedViewOf({
    hook_executions: {
      table: 'events',
      scalars: new Map<string, ScalarFixture>([
        ['HookName', { title: 'HookName', expression: "Attributes['hook_name']" }],
        ['HookDurationMs', { title: 'HookDurationMs', expression: 'toFloat64(Duration)' }],
        [
          'HookDurationP95',
          { title: 'HookDurationP95', expression: 'quantileOrNull(0.95)(HookDurationMs)' },
        ],
      ]),
    },
  });
  const detection: ResolvedDetectionThreshold = {
    from: 'hook_executions',
    group_by: 'HookName',
    value: 'HookDurationP95',
    attributes: { estimated_impact: { sql: 'HookDurationP95 / 1000' } },
    alert: { levels: { info: { above: 5000 } } },
  };
  const node = thresholdDetectionNode(testInterning.cached, detection);

  test('projects an aggregate scalar that an attribute reads by name', () => {
    const instance = detectionInstanceNode(
      testInterning.cached,
      node,
      { threshold: detection },
      { threshold: thresholdParts(testInterning.cached, detection, node) },
      { dialect: testDialect, view: hooks, observedRoute: null, stepIndex: 0 },
      false,
    );
    expect(JSON.stringify(instance.stages(null))).toContain('noemata.internal.source.0');
  });

  test('lowers the stored detection in a retirement with the stored scalar names', () => {
    expect(
      thresholdRetainedAlert(testInterning.cached, detection, node, testDialect, null, [
        'HookDurationP95',
      ]),
    ).not.toBeNull();
    expect(() =>
      thresholdRetainedAlert(testInterning.cached, detection, node, testDialect, null, []),
    ).toThrow('reads source column "HookDurationP95"');
  });
});
