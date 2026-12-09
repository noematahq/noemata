import { expect, test } from 'vitest';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import type { ComposedEmitKind } from '@noemata/frames-schema/effects/composed_emit.ts';
import { ATTR_NOEMATA_FRAME_ID, ATTR_NOEMATA_ROUTE } from '@noemata/telemetry/semconv';
import { parseObservedRoute } from './observed_route.ts';
import { prepareDetectionEmit } from './prepare_detection_emit.ts';
import { resolveDetectionEmits } from './resolve_alert_emit.ts';
import { DetectionGroupIdentity } from './detection_record.ts';

test('the alert level gauge carries its observed frame route and ID', () => {
  const { alertMetricEmit } = resolveDetectionEmits(testInterning.cached, {
    kind: 'threshold',
    alert: {},
  });
  const prepared = (alertMetricEmit === null ? [] : [alertMetricEmit]).map((emit) =>
    prepareDetectionEmit(testInterning.cached, {
      kind: 'threshold',
      detection: {},
      alerting: true,
      detectorMetrics: false,
      emit,
      columns: ['Server', 'value'],
      identity: new DetectionGroupIdentity(testInterning.cached, ['Server']),
      observedRoute: parseObservedRoute('@opentelemetry/services/clickhouse'),
    }),
  );
  const children = prepared.flatMap((emit): ComposedEmitKind[] =>
    'multi' in emit ? emit.multi.events : [emit],
  );
  const level = children.flatMap((child) =>
    'metric_gauge' in child && child.metric_gauge.name === 'noemata.alert.level'
      ? [child.metric_gauge]
      : [],
  );

  expect(level).toHaveLength(1);
  expect(level[0]?.attributes).toMatchObject({
    [ATTR_NOEMATA_ROUTE]: { literal: '@opentelemetry/services/clickhouse' },
  });
  expect(level[0]?.attributes).toHaveProperty(ATTR_NOEMATA_FRAME_ID);
});
