import { expect, test } from 'vitest';
import { createValidatorFromSchema } from '@noemata/tinyschema';
import {
  isStatefulWorkflow,
  normalizeWorkflowExecute,
} from '@noemata/frames-schema/workflows/workflow_definition.ts';
import { detectionDefinitionSchema } from '@noemata/frames-schema/workflows/detection/detection_schema.ts';
import {
  applyDetectionRuntimeSettings,
  detectionRuntimeSettings,
} from './detection_runtime_settings.ts';

test('validates exact-value detection and resolves only runtime settings', () => {
  const input = {
    value_change: {
      from: 'observations',
      group_by: 'Host',
      value: 'tuple(Cores, Memory)',
      remember: { '@expr/get_context': 'history' },
    },
  } as const;
  const validator = createValidatorFromSchema(detectionDefinitionSchema);
  expect(validator.validate(input).valid).toBe(true);
  expect(validator.validate({ value_change: { ...input.value_change, group_by: [] } }).valid).toBe(
    false,
  );
  expect(detectionRuntimeSettings(input)).toEqual({
    value_change: { remember: input.value_change.remember },
  });
  expect(applyDetectionRuntimeSettings(input, { value_change: { remember: '1d' } })).toEqual({
    value_change: { ...input.value_change, remember: '1d' },
  });
  expect(normalizeWorkflowExecute(input)).toEqual({ detect: input });
  expect(
    isStatefulWorkflow({ enabled: true, title: 'Host size', schedule: false, execute: input }),
  ).toBe(true);
});
