import { expect, test } from 'vitest';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import { ALERT_ATTRIBUTES } from '../records/record_attributes.ts';
import { ALERT_TRANSITION_ROW, alertEmitProps } from './alert_emit.ts';
import { DetectionGroupIdentity } from './detection_record.ts';

test('advice enriches the detector transition without replacing its event name, body, or severity', () => {
  const props = alertEmitProps(testInterning.cached, {
    kind: 'threshold',
    observedRoute: null,
    persistent: true,
    columns: ['service', 'value', 'level', 'kind', ...Object.values(ALERT_ATTRIBUTES)],
    identity: new DetectionGroupIdentity(testInterning.cached, ['service']),
    body: { literal: 'Threshold crossed' },
    attributes: { owner: { literal: 'original' } },
    resourceAttributes: null,
    recommend: {
      title: { literal: 'Review' },
      name: 'Upgrade SDK',
      body: { handlebars: 'Upgrade {{service}}' },
      where: "kind = 'fired'",
      attributes: { owner: { literal: 'advice' } },
    },
  });
  expect(props).toMatchObject({
    log: {
      event_name: 'noemata.detection.threshold',
      body: { literal: 'Threshold crossed' },
      severity: { identifier: 'noemata.internal.alert.severity' },
      where: { expression: ALERT_TRANSITION_ROW.node },
      attributes: {
        'noemata.detection.kind': { literal: 'threshold' },
        'noemata.threshold.value': { identifier: 'value' },
        'noemata.alert.transition': { identifier: 'kind' },
        'noemata.alert.level': { identifier: 'level' },
        owner: {
          conditional: {
            where: "kind = 'fired'",
            value: { literal: 'advice' },
            otherwise: { literal: 'original' },
          },
        },
      },
    },
  });
  expect(structuredClone(props)).toEqual(props);
});

test('one-shot findings carry no persistent state or firing timestamp', () => {
  const props = alertEmitProps(testInterning.cached, {
    kind: 'value_change',
    observedRoute: null,
    persistent: false,
    columns: Object.values(ALERT_ATTRIBUTES),
    identity: new DetectionGroupIdentity(testInterning.cached, []),
    body: null,
    attributes: null,
    resourceAttributes: null,
  });
  if (!('log' in props)) {
    throw new Error('expected log');
  }
  expect(
    Object.keys(props.log.attributes ?? {})
      .filter((key) => key.startsWith('noemata.alert.'))
      .sort(),
  ).toEqual([
    'noemata.alert.condition',
    'noemata.alert.evaluated_level',
    'noemata.alert.evaluated_levels',
    'noemata.alert.level',
    'noemata.alert.previous_level',
    'noemata.alert.reason',
    'noemata.alert.transition',
  ]);
});
