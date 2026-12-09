import { describe, expect, test } from 'vitest';
import type { Expression } from '@noemata/frames-schema/blocks/nodes/expressions/index.ts';
import { Context } from '../../blocks/runtime/context/context.ts';
import { compilingNodeContext } from '../../blocks/runtime/expressions/compiling_node_context.ts';
import { untrackedExecutions } from '../../blocks/runtime/expressions/execution_tracker.ts';
import { createExpressionEnvironment } from '../../blocks/runtime/expressions/expression_environment.ts';
import { constantSource } from '../../blocks/runtime/expressions/expression_source.ts';
import { evaluateSlotBothWays } from '../../blocks/nodes/testing/evaluate_both_ways.ts';
import { UpdateBatch } from '../../blocks/runtime/expressions/update_batch.ts';
import { WorkflowRunContext } from './run_context.ts';
import type { EncodedStepValue } from './step_value_codec.ts';
import { workflowStepNode } from './step_compiler.ts';
import { SET_STEP_STATE_TYPE } from './set_step_state_compiler.ts';
import { workflowRunFixture } from './testing/workflow_run_fixture.ts';
import { createWorkflowRegistries } from './workflow_registries.ts';

/** Evaluates `step` both ways in a run whose store records each checkpoint. */
async function evaluateStep(step: Expression) {
  const { compiler } = createWorkflowRegistries();
  await Promise.all(
    ['@expr/step', SET_STEP_STATE_TYPE, '@expr/literal', '@expr/data_table'].map((type) =>
      compiler.get(type),
    ),
  );
  const persisted: EncodedStepValue[] = [];
  const context = new Context();
  context.set(
    WorkflowRunContext,
    constantSource(
      workflowRunFixture({
        store: {
          get: () => undefined,
          persist: async (_index, output) => {
            persisted.push(output);
          },
        },
      }),
    ),
  );
  const env = createExpressionEnvironment({
    batch: new UpdateBatch(),
    context,
    registry: compiler,
    executions: untrackedExecutions,
    telemetry: compilingNodeContext('test'),
  });
  const outcome = await evaluateSlotBothWays(env, step);
  return { outcome, persisted };
}

describe('@expr/step evaluation', () => {
  test('evaluate() checkpoints and gives the first value of the stream', async () => {
    const step = workflowStepNode(0, {
      [SET_STEP_STATE_TYPE]: [
        { '@expr/literal': 5 },
        { state: () => ({ count: { set: 1 } }), output: (value: unknown) => value },
      ],
    } as unknown as Expression);
    const { outcome, persisted } = await evaluateStep(step);
    expect({ outcome, persisted }).toEqual({
      outcome: { value: 5 },
      // One checkpoint for the stream and one for `evaluate()`.
      persisted: [
        { entries: { count: { value: 1 } }, value: { value: 5 } },
        { entries: { count: { value: 1 } }, value: { value: 5 } },
      ],
    });
  });

  test('evaluate() fails with the tagged error of the stream', async () => {
    const step = workflowStepNode(0, {
      '@expr/data_table': { '@expr/literal': Symbol('x') },
    } as unknown as Expression);
    const { outcome, persisted } = await evaluateStep(step);
    expect({ failed: 'error' in outcome, persisted }).toEqual({ failed: true, persisted: [] });
  });
});
