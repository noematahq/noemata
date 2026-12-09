import type { Expression } from '@noemata/frames-schema/blocks/nodes/expressions/index.ts';
import { compilingNodeContext } from '../../../blocks/runtime/expressions/compiling_node_context.ts';
import { CountedExecutions } from '../../../blocks/runtime/expressions/counted_executions.ts';
import { createExpressionEnvironment } from '../../../blocks/runtime/expressions/expression_environment.ts';
import { ExpressionSlot } from '../../../blocks/runtime/expressions/expression_slot.ts';
import {
  evaluateBothWays,
  type FirstOutcome,
} from '../../../blocks/nodes/testing/evaluate_both_ways.ts';
import type { DBEngine } from '../../../db/db_engine.ts';
import { materializeEmitBatch } from '../../../effects/emit_records.ts';
import { unavailableHTTPService } from '../../../effects/http_service.ts';
import { unavailableAgentSessionService } from '../../../effects/agent_session_service.ts';
import type {
  EffectEmitRecord,
  EffectLogRecord,
  EffectServices,
} from '../../../effects/trigger_context.ts';
import { createTemplateRegistry } from '../../../templates/template_registry.ts';
import { workflowWorkspace } from '../../../testing/workflow_workspace.ts';
import { WorkflowNode } from '../../workflow_node.ts';
import { workflowFilePath } from '../../workflow_ref.ts';
import { preloadWorkflowModules } from '../preload_workflow_modules.ts';
import { createRunContext, workflowFrameResolver } from '../run_pipeline.ts';
import type { WorkflowRunWindow } from '../run_window.ts';
import type { EncodedStepValue } from '../step_value_codec.ts';
import { workflowStepNode } from '../step_compiler.ts';
import { createWorkflowRegistries } from '../workflow_registries.ts';
import { UpdateBatch } from '../../../blocks/runtime/expressions/update_batch.ts';
import { TEST_NODE_HOST } from '../../../testing/test_node_host.ts';
import { frameRuntime } from '../../../db/frame_runtime.ts';
import { workflowInstanceOf } from '../../../testing/workflow_instance.ts';
import type { ViewInstanceNode } from '../../../view/model/view_instance_node.ts';
import { unavailableCommandRunner } from '../../../commands/unavailable_command_runner.ts';
import { standaloneWorkflowRuntime } from './standalone_workflow_runtime.ts';
import { workflowRunFixture } from './workflow_run_fixture.ts';

/** The effects of one read of a run expression. */
export interface RunReadEffects {
  logs: EffectLogRecord[];
  /** The records of each emitted batch. */
  emits: EffectEmitRecord[][];
  /** The checkpoints the run's store received. */
  persisted: EncodedStepValue[];
}

const WORKFLOW_REF = '@frames/wf.workflows.json#detector';

const registries = createWorkflowRegistries();

/**
 * The workflow whose run context the reads evaluate in. A read evaluates its
 * own expression and not the workflow's step.
 */
const WORKFLOW = WorkflowNode.of(
  {
    enabled: true,
    title: 'Test workflow',
    schedule: false,
    execute: { steps: [{ '@expr/literal': null }] },
  },
  { ref: WORKFLOW_REF, contextDocuments: [] },
  TEST_NODE_HOST,
);

/**
 * Evaluates `expression` as checkpoint 0 of a workflow run, once through the
 * stream and once with `evaluate()`, each in a fresh run context like the one
 * `runWorkflowPipeline` creates on `engine` for a workflow without a host
 * frame, or on the host frame whose view instance is `options.view`. Asserts that both outcomes are equal (see {@link evaluateBothWays})
 * and returns the outcome and the effects of each read: the stream's first,
 * then `evaluate()`'s. Effects are recorded until no execution of the read is
 * in flight.
 */
export async function evaluateRunBothWays<S = unknown>(options: {
  expression: Expression;
  engine: DBEngine;
  /** The view instance of the run's host frame; the empty view of a workflow without one by default. */
  view?: ViewInstanceNode;
  window?: WorkflowRunWindow | null;
  state?: Record<string, EncodedStepValue> | null;
  services?: Partial<EffectServices>;
  serialize?: (value: unknown) => S;
}): Promise<{ outcome: FirstOutcome<S>; reads: RunReadEffects[] }> {
  await preloadWorkflowModules(registries);
  const runtime =
    options.view === undefined
      ? await standaloneWorkflowRuntime(options.engine, WORKFLOW)
      : await frameRuntime(options.engine, workflowInstanceOf(WORKFLOW, options.view));
  const reads: RunReadEffects[] = [];
  const idle: Promise<void>[] = [];
  const outcome = await evaluateBothWays(() => {
    const effects: RunReadEffects = { logs: [], emits: [], persisted: [] };
    reads.push(effects);
    const lifetime = new AbortController();
    const executions = new CountedExecutions();
    const context = createRunContext({
      registries,
      frameResolver: workflowFrameResolver(WORKFLOW_REF, workflowWorkspace({})),
      runtime,
      templates: createTemplateRegistry(
        runtime.frame.document,
        runtime.frame.contextDocuments,
      ).forFile(workflowFilePath(WORKFLOW_REF)),
      window:
        options.window === undefined
          ? {
              from: '2026-08-30T11:59:00.000Z',
              to: '2026-08-30T12:00:00.000Z',
              interval_ms: 60_000,
            }
          : options.window,
      params: undefined,
      run: workflowRunFixture({
        instance: runtime.frame,
        state: options.state ?? null,
        signal: lifetime.signal,
        store: {
          get: () => undefined,
          persist: async (_index, output) => {
            effects.persisted.push(output);
          },
        },
        services: {
          log: (record) => effects.logs.push(record),
          emit: {
            available: true,
            send: (batch) => effects.emits.push(materializeEmitBatch(batch).records),
          },
          http: unavailableHTTPService,
          agentSessions: unavailableAgentSessionService,
          commands: unavailableCommandRunner,
          ...options.services,
        },
      }),
    });
    const slot = new ExpressionSlot<unknown>(
      createExpressionEnvironment({
        batch: new UpdateBatch(),
        context,
        registry: registries.compiler,
        executions,
        telemetry: compilingNodeContext('test'),
      }),
    );
    slot.set(workflowStepNode(0, options.expression));
    return {
      source: slot,
      dispose: () => {
        // Effects that start after the first value are part of the read.
        idle.push(
          executions.idle().then(() => {
            slot.dispose();
            context.dispose();
            lifetime.abort();
          }),
        );
      },
    };
  }, options.serialize);
  await Promise.all(idle);
  return { outcome, reads };
}
