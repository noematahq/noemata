import { expect, it } from 'vitest';
import { hasAbortCause } from '@noemata/std/abort.ts';
import { isWorkflowYield, yieldWorkflow } from './workflow_yield.ts';
import type { EncodedStepValue } from './step_value_codec.ts';

it('yields only after its progress is durable and is not error telemetry', async () => {
  let saved: EncodedStepValue | null = null;
  const progress = { value: { processed_through: 100 } };
  try {
    await yieldWorkflow(
      {
        get: () => saved,
        persist: async (value) => {
          saved = value;
        },
      },
      progress,
    );
  } catch (error) {
    expect(saved).toEqual(progress);
    expect(isWorkflowYield(new Error('step', { cause: error }))).toBe(true);
    expect(hasAbortCause(error)).toBe(true);
    return;
  }
  throw new Error('Expected a yield');
});

it('does not turn a failed checkpoint into a yield', async () => {
  const failure = new Error('checkpoint failed');
  await expect(
    yieldWorkflow(
      {
        get: () => null,
        persist: async () => {
          throw failure;
        },
      },
      { value: 1 },
    ),
  ).rejects.toBe(failure);
  expect(isWorkflowYield(new AggregateError([failure]))).toBe(false);
});
