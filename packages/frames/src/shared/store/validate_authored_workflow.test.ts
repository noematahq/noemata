import { describe, expect, it } from 'vitest';
import { ValidationError } from '@noemata/tinyschema';
import { assertAuthoredWorkflowDefinition } from './validate_authored_workflow.ts';

describe('authored workflow validation', () => {
  it('accepts a workflow definition', () => {
    const workflow = {
      title: 'Example',
      enabled: true,
      schedule: { every: '1m' },
      execute: { steps: [{ '@expr/literal': 1 }] },
    };
    expect(() => assertAuthoredWorkflowDefinition(workflow)).not.toThrow();
  });

  it('rejects a value that is not a workflow definition', () => {
    expect(() => assertAuthoredWorkflowDefinition('not a workflow')).toThrow(ValidationError);
  });
});
