import { defer, of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import type {
  Expression,
  ExpressionOperator,
} from '@noemata/frames-schema/blocks/nodes/expressions/index.ts';
import type { ExprEmitProps } from '@noemata/frames-schema/effects/emit_schema.ts';
import { someError } from '@noemata/std/error.ts';
import { Table } from '@noemata/table/table.ts';
import type {
  ResolvedWorkflowTemplate,
  WorkflowExecute,
  WorkflowStepsInput,
} from '@noemata/frames-schema/workflows/workflow_definition.ts';
import { testDialect } from '@noemata/test-dialect/dialect.ts';
import type { CommandRunner } from '../../commands/command_runner.ts';
import { prepareEmit } from '../../effects/prepared_emit.ts';
import { unavailableHTTPService } from '../../effects/http_service.ts';
import { unavailableAgentSessionService } from '../../effects/agent_session_service.ts';
import { ViewInstanceNode, type ViewInstanceRoute } from '../../view/model/view_instance_node.ts';
import { hostRouteOf, testWorkflowView } from '../../testing/workflow_view.ts';
import {
  detectionNode,
  expectNode,
  IdentityDetectionNode,
  valueChangeDetectionNode,
} from '../detection/detection_node.ts';
import { emptyParameterizedView } from '../../view/model/parameterized_view_node.ts';
import { materializeEmitBatch } from '../../effects/emit_records.ts';
import { createMockDBEngine } from '../../blocks/nodes/testing/create_mock_db_runtime.ts';
import { createExpressionRegistry } from '../../blocks/registry/create_expression_registry.ts';
import { EmptyExpression } from '../../blocks/nodes/testing/empty_expression.ts';
import { RuntimeError } from '../../blocks/runtime/engine_errors.ts';
import { CompletedWithoutValueError } from '../../blocks/runtime/expressions/expression_source_errors.ts';
import { RegistryTypeNotRegisteredError } from '../../blocks/runtime/registry_errors.ts';
import { EffectOutsideTriggerError } from '../../effects/effect_errors.ts';
import type {
  EffectEmitMetricRecord,
  EffectEmitRecord,
  EffectLogRecord,
} from '../../effects/trigger_context.ts';
import { isEmitLogRecord } from '../../effects/trigger_context.ts';
import type { DBEngine } from '../../db/db_engine.ts';
import { computeWorkflowHash } from '../workflow_hash.ts';
import { VALUE_CHANGE_COLUMNS } from '../detection/value_change_state.ts';
import { workflowWorkspace } from '../../testing/workflow_workspace.ts';
import { LocalDependencyError } from '../../store/local_dependency_errors.ts';
import { SeenInstanceNode } from '../detection/detection_instance_node.ts';
import { seenParts } from '../detection/detection_parts.ts';
import type { SeenStatements } from '../detection/seen_query.ts';
import { valueChangeObservations } from '../detection/value_change_compiler.ts';
import { WorkflowNode } from '../workflow_node.ts';
import { frameRuntime } from '../../db/frame_runtime.ts';
import { workflowInstanceOf } from '../../testing/workflow_instance.ts';
import { TEST_NODE_HOST } from '../../testing/test_node_host.ts';
import { unavailableCommandRunner } from '../../commands/unavailable_command_runner.ts';
import type { WorkflowRunWindow } from './run_window.ts';
import type { WorkflowWorkspace } from './workflow_workspace.ts';
import type { EncodedStepValue } from './step_value_codec.ts';
import { decodeStepValue } from './step_value_codec.ts';
import type { WorkflowStepResult } from './run_pipeline.ts';
import { exportedRunState, runWorkflowPipeline } from './run_pipeline.ts';
import { standaloneWorkflowRuntime } from './testing/standalone_workflow_runtime.ts';
import { createWorkflowRegistries, type WorkflowRegistries } from './workflow_registries.ts';
import { WorkflowYield } from './workflow_yield.ts';
import {
  WorkflowExpressionOutsideRunError,
  WorkflowRunTimeoutError,
} from './workflow_runtime_errors.ts';

const registries = createWorkflowRegistries();

/** A host without tables, whose host route a harness replaces. */
const EMPTY_HOST = await testWorkflowView('wf', {
  '@frames/wf.frame.json': { view: { tables: {} } },
});

it('recognizes a cooperative yield through expression and step wrappers', async () => {
  const h = makeHarness({
    log: () => {
      throw new WorkflowYield();
    },
  });
  const outcome = await h.run([{ '@expr/literal': 1 }, { '@expr/log': { message: 'yield' } }]);
  expect(outcome).toMatchObject({ yielded: { outputs: [{ value: 1 }] } });
});

const STEPS: WorkflowStepsInput = [
  {
    '@expr/data_table': {
      '@expr/literal': [
        { service: 'checkout', value: 0.12 },
        { service: 'cart', value: 0.01 },
      ],
    },
  },
  { '@expr/filter': { where: 'value > 0.05' } },
  { '@expr/log': { message: 'detector evaluated', level: 'warn' } },
];

interface HarnessOptions {
  /** The host route over a host without tables, or `null` for a run without a host frame. */
  view?: ViewInstanceRoute | null;
  log?: (record: EffectLogRecord) => void;
  db?: DBEngine;
  timeoutMs?: number;
  startedAt?: number;
  /** The workspace the run reads. */
  workspace?: WorkflowWorkspace;
  workflowRef?: string;
  /** Overrides the checkpoint callback; the default records each step and resolves. */
  onStepCompleted?: (step: WorkflowStepResult) => Promise<void>;
  registries?: WorkflowRegistries;
  /** The command service of the run; the default runs no commands. */
  commands?: CommandRunner;
}

function makeHarness(options: HarnessOptions = {}) {
  const {
    log,
    db = createMockDBEngine(),
    timeoutMs = 5_000,
    view = null,
    workspace = workflowWorkspace({}),
    workflowRef = '@frames/wf.workflows.json#detector',
  } = options;
  const logs: EffectLogRecord[] = [];
  const emits: EffectEmitRecord[][] = [];
  const emissionFailures: Error[] = [];
  const checkpoints: WorkflowStepResult[] = [];
  const progress: EncodedStepValue[] = [];
  const controller = new AbortController();
  const run = (
    steps: WorkflowStepsInput,
    completed: readonly EncodedStepValue[] = [],
    state: { entries: Record<string, EncodedStepValue> } | null = null,
  ) => runExecute({ steps }, completed, state);
  const host =
    view === null ? null : new ViewInstanceNode(EMPTY_HOST.invocation, view, TEST_NODE_HOST);
  const runExecute = async (
    execute: WorkflowExecute,
    completed: readonly EncodedStepValue[] = [],
    state: { entries: Record<string, EncodedStepValue> } | null = null,
    window: WorkflowRunWindow | null = null,
    template: ResolvedWorkflowTemplate | undefined = undefined,
  ) => {
    const workflow = WorkflowNode.of(
      {
        enabled: true,
        title: 'Test detector',
        schedule: false,
        execute,
        ...(template && { template }),
      },
      { ref: workflowRef, contextDocuments: [] },
      TEST_NODE_HOST,
    );
    return runWorkflowPipeline({
      workspace,
      runtime: await frameRuntime(db, workflowInstanceOf(workflow, host ?? undefined)),
      runId: 'run-1',
      window,
      lookbackLimitMs: null,
      state,
      services: {
        log:
          log ??
          ((record) => {
            logs.push(record);
          }),
        emit: {
          send: (batch) => {
            const { records, failures } = materializeEmitBatch(batch);
            emissionFailures.push(...failures);
            if (records.length > 0) {
              emits.push(records);
            }
          },
          available: true,
        },
        http: unavailableHTTPService,
        agentSessions: unavailableAgentSessionService,
        commands: options.commands ?? unavailableCommandRunner,
      },
      signal: controller.signal,
      completed,
      progress: null,
      onStepCompleted: async (step) => {
        checkpoints.push(step);
        await options.onStepCompleted?.(step);
      },
      onProgress: async (value) => {
        progress.push(value);
      },
      registries: options.registries ?? registries,
      timeoutMs,
      startedAt: options.startedAt,
    });
  };
  return { run, runExecute, logs, emits, emissionFailures, checkpoints, progress, controller };
}

it.each(['appears', 'disappears', 'value_change'] as const)(
  'slices %s initialization using the frame default and explicit overrides',
  async (kind) => {
    const h = makeHarness({
      view: hostRouteOf(
        { frameDocumentId: 'wf', routeId: 'wf', matchedPath: 'wf', frameId: 'wf' },
        EMPTY_HOST.invocation,
        { default_timerange: { from: 'now-10m' } },
      ),
      db: createMockDBEngine({
        query: async () =>
          Table.fromArrays({
            host: ['a'],
            [VALUE_CHANGE_COLUMNS.value]: ['A'],
            [VALUE_CHANGE_COLUMNS.time]: [1],
            first_seen: [1],
            last_seen: [1],
            'noemata.internal.seen.present': [1],
          }),
      }),
    });
    try {
      const seenType: string = '@expr/seen';
      const valueChangeType: string = '@expr/value_change';
      const outcomes = [];
      for (const initialization of [
        undefined,
        { max_source_range: '5m' },
        { max_source_range: '7d' },
        { batch: false },
      ]) {
        outcomes.push(
          await h.runExecute(
            {
              steps: [
                {
                  ...(kind === 'value_change'
                    ? {
                        [valueChangeType]: valueChangeNode({
                          from: 'events',
                          group_by: 'host',
                          value: 'status',
                          ...(initialization && { initialization }),
                        } as Parameters<typeof valueChangeNode>[0]),
                      }
                    : {
                        [seenType]: seenNode({
                          [kind]: {
                            from: 'events',
                            group_by: 'host',
                            ...(initialization && { initialization }),
                          },
                        } as Parameters<typeof seenNode>[0]),
                      }),
                } as Expression,
              ],
            },
            [],
            null,
            { from: '2026-09-12T00:00:00Z', to: '2026-09-12T00:05:00Z', interval_ms: 300_000 },
          ),
        );
      }
      for (const outcome of outcomes) {
        if ('failed' in outcome) {
          throw outcome.failed.error;
        }
      }
      expect(outcomes.map((outcome) => ('yielded' in outcome ? 'yielded' : 'completed'))).toEqual([
        'yielded',
        'yielded',
        'completed',
        'completed',
      ]);
      expect(h.progress).toMatchObject([
        {
          entries: {
            'noemata.identity.initialization': { value: { max_source_range_ms: 600_000 } },
          },
        },
        {
          entries: {
            'noemata.identity.initialization': { value: { max_source_range_ms: 300_000 } },
          },
        },
      ]);
      expect(h.emits).toEqual([]);
    } finally {
      h.controller.abort();
    }
  },
);

/** Encoded outputs as `{ rows }` / `{ value }` for readable equality. */
function serializeOutputs(outputs: readonly EncodedStepValue[]) {
  return outputs.map((output) => {
    if ('table' in output) {
      return { rows: (decodeStepValue(output) as Table).toRecords() };
    }
    return output;
  });
}

describe('runWorkflowPipeline', () => {
  it.each([
    ['a local workflow reads', '@frames/.local/wf.workflows.json#detector', 'completed'],
    ['a shared workflow cannot read', '@frames/wf.workflows.json#detector', 'failed'],
  ])('%s a local file without a local host frame', async (_, workflowRef, expected) => {
    const outcome = await makeHarness({
      workflowRef,
      workspace: workflowWorkspace({}, { '@frames/.local/data.json': { string: '1' } }),
    }).run([{ '@expr/from_json': '@frames/.local/data.json' }]);

    expect('completed' in outcome ? 'completed' : 'failed').toBe(expected);
    if ('failed' in outcome) {
      const causes: unknown[] = [];
      for (let error: unknown = outcome.failed.error; error instanceof Error; error = error.cause) {
        causes.push(error);
      }
      expect(causes.some((cause) => LocalDependencyError.is(cause))).toBe(true);
    }
  });

  it('reads a workspace file in a step', async () => {
    const h = makeHarness({
      workspace: workflowWorkspace(
        {},
        { '@frames/prices.json': { string: '{"family":"e2","price_usd":0.02}' } },
      ),
    });
    const outcome = await h.run([{ '@expr/from_json': '@frames/prices.json' }]);

    if (!('completed' in outcome)) {
      throw new Error(`expected completion, got ${JSON.stringify(outcome)}`);
    }
    expect(serializeOutputs(outcome.completed.outputs)).toEqual([
      { rows: [{ value: { family: 'e2', price_usd: 0.02 } }] },
    ]);
  });

  it('runs @expr/command with the command service of the run', async () => {
    const started: { command: string; args: Record<string, unknown> }[] = [];
    const h = makeHarness({
      commands: {
        run: (command, args) => {
          started.push({ command, args });
          return of({ log: 'Pruned.' }, { outcome: { dry_run: true } });
        },
      },
    });
    const outcome = await h.run([{ '@expr/command': { 'resource/prune': { dry_run: true } } }]);

    if (!('completed' in outcome)) {
      throw new Error(`expected completion, got ${JSON.stringify(outcome)}`);
    }
    expect({
      started,
      rows: outcome.completed.outputs.map((output) =>
        (decodeStepValue(output) as Table)
          .toRecords()
          .map(({ Kind, Message }) => ({ Kind, Message })),
      ),
    }).toEqual({
      started: [{ command: 'resource/prune', args: { dry_run: true } }],
      rows: [
        [
          { Kind: 'log', Message: 'Pruned.' },
          { Kind: 'outcome', Message: '{"dry_run":true}' },
        ],
      ],
    });
  });

  it('fails a step whose @expr/command runs on a host without commands', async () => {
    const outcome = await makeHarness().run([{ '@expr/command': { 'resource/prune': {} } }]);

    expect(outcome).toMatchObject({
      failed: {
        stepIndex: 0,
        error: {
          message:
            'Workflow step 0 failed: @expr/command cannot run "resource/prune": this host runs no commands',
        },
      },
    });
  });

  it('evaluates, filters, logs, and checkpoints every step', async () => {
    const { run, logs, checkpoints } = makeHarness();
    const outcome = await run(STEPS);

    if (!('completed' in outcome)) {
      throw new Error(`expected completion, got ${JSON.stringify(outcome)}`);
    }
    // @expr/log is a tap: its output is its (filtered) input.
    expect(serializeOutputs(outcome.completed.outputs)).toEqual([
      {
        rows: [
          { service: 'checkout', value: 0.12 },
          { service: 'cart', value: 0.01 },
        ],
      },
      { rows: [{ service: 'checkout', value: 0.12 }] },
      { rows: [{ service: 'checkout', value: 0.12 }] },
    ]);
    expect(checkpoints.map((step) => step.index)).toEqual([0, 1, 2]);
    expect(logs).toEqual([
      {
        level: 'warn',
        message: 'detector evaluated',
        input: [{ service: 'checkout', value: 0.12 }],
        runId: 'run-1',
        stepIndex: 2,
      },
    ]);
  });

  it('binds template params as literal context values', async () => {
    const { runExecute } = makeHarness();
    const value = { '@expr/get_context': 'secret' };
    const outcome = await runExecute(
      { steps: [{ '@expr/get_context': 'payload' }] },
      [],
      null,
      null,
      {
        ref: '@frames/template.templates.json#/workflow/check',
        params: { payload: value },
      },
    );
    expect(outcome).toEqual({
      workflowHash: expect.any(String),
      completed: { outputs: [{ value }] },
    });
  });

  it('collapses an opaque composition into one checkpoint', async () => {
    const { run, checkpoints } = makeHarness();
    // The whole evaluate half is one step: a full @expr/pipeline in head
    // position journals nothing between its operators.
    const outcome = await run([
      {
        '@expr/pipeline': [
          { '@expr/data_table': { '@expr/literal': [{ value: 1 }, { value: 2 }] } },
          { '@expr/pipeline': { steps: [{ '@expr/filter': { where: 'value > 1' } }] } },
        ],
      },
      { '@expr/log': {} },
    ]);
    if (!('completed' in outcome)) {
      throw new Error(`expected completion, got ${JSON.stringify(outcome)}`);
    }
    expect(outcome.completed.outputs).toHaveLength(2);
    expect(serializeOutputs(outcome.completed.outputs)[0]).toEqual({ rows: [{ value: 2 }] });
    expect(checkpoints.map((step) => step.index)).toEqual([0, 1]);
  });

  it('resumes from checkpoints without re-running the effect', async () => {
    const first = makeHarness();
    const outcome = await first.run(STEPS);
    if (!('completed' in outcome)) {
      throw new Error('expected first run to complete');
    }

    // Resume after the effect already checkpointed: nothing re-executes.
    const afterEffect = makeHarness();
    const resumed = await afterEffect.run(STEPS, outcome.completed.outputs);
    expect(resumed).toEqual({
      workflowHash: outcome.workflowHash,
      completed: { outputs: outcome.completed.outputs },
    });
    expect(afterEffect.logs).toHaveLength(0);
    expect(afterEffect.checkpoints).toHaveLength(0);

    // Resume before the effect: only the effect runs, once.
    const beforeEffect = makeHarness();
    await beforeEffect.run(STEPS, outcome.completed.outputs.slice(0, 2));
    expect(beforeEffect.logs).toHaveLength(1);
    expect(beforeEffect.checkpoints.map((step) => step.index)).toEqual([2]);
  });

  it('fails the erroring step and keeps prior checkpoints', async () => {
    const { run } = makeHarness();
    const outcome = await run([{ '@expr/literal': 1 }, { '@expr/filter': { where: 'value > 0' } }]);
    if (!('failed' in outcome)) {
      throw new Error(`expected failure, got ${JSON.stringify(outcome)}`);
    }
    expect(outcome.failed.stepIndex).toBe(1);
    expect(outcome.failed.outputs).toEqual([{ value: 1 }]);
    expect(causeChain(outcome.failed.error).some((e) => String(e).includes('table'))).toBe(true);
  });

  it('fails the step when the log sink throws', async () => {
    const { run } = makeHarness({
      log: () => {
        throw new Error('sink unavailable');
      },
    });
    const outcome = await run(STEPS);
    if (!('failed' in outcome)) {
      throw new Error(`expected failure, got ${JSON.stringify(outcome)}`);
    }
    expect(outcome.failed.stepIndex).toBe(2);
    expect(
      causeChain(outcome.failed.error).some((e) => String(e).includes('sink unavailable')),
    ).toBe(true);
  });

  it('runs the effect exactly once across suspension-retry resubscription', async () => {
    // Fresh (cold) registries force the retry path deterministically: every
    // compiler lazy-loads on first use, each load suspends its node
    // (BlockSuspendSignal), and each retry unsubscribes and resubscribes the
    // step chain. Without the step node's non-refcounted share (and the
    // single-flight store behind it), a retry would restart an
    // already-running step — re-firing its effect and double-writing its
    // checkpoint. Fresh registries per run keep this independent of what
    // earlier tests have warmed.
    const logs: EffectLogRecord[] = [];
    const checkpoints: WorkflowStepResult[] = [];
    const outcome = await runWorkflowPipeline({
      workspace: workflowWorkspace({}),
      runtime: await standaloneWorkflowRuntime(
        createMockDBEngine(),
        WorkflowNode.of(
          {
            enabled: true,
            title: 'Test detector',
            schedule: false,
            execute: { steps: STEPS },
          },
          { ref: '@frames/wf.workflows.json#detector', contextDocuments: [] },
          TEST_NODE_HOST,
        ),
      ),
      runId: 'run-1',
      window: null,
      lookbackLimitMs: null,
      state: null,
      services: {
        log: (record) => {
          logs.push(record);
        },
        emit: { send: () => {}, available: true },
        http: unavailableHTTPService,
        agentSessions: unavailableAgentSessionService,
        commands: unavailableCommandRunner,
      },
      signal: new AbortController().signal,
      completed: [],
      progress: null,
      onStepCompleted: async (step) => {
        checkpoints.push(step);
      },
      onProgress: async () => {},
      registries: createWorkflowRegistries(),
      timeoutMs: 5_000,
    });
    if (!('completed' in outcome)) {
      throw new Error(`expected completion, got ${JSON.stringify(outcome)}`);
    }
    expect(checkpoints.map((step) => step.index)).toEqual([0, 1, 2]);
    expect(logs).toHaveLength(1);
  });

  it('waits for a checkpoint write in flight before returning an aborted run', async () => {
    const write = Promise.withResolvers<void>();
    const { run, controller } = makeHarness({
      onStepCompleted: async () => {
        controller.abort();
        await write.promise;
      },
    });
    const events: string[] = [];
    const outcome = run(STEPS).then((result) => {
      events.push('returned');
      return result;
    });
    await new Promise((resolve) => setTimeout(resolve, 10));
    events.push('write settled');
    write.resolve();
    expect({ outcome: await outcome, events }).toEqual({
      outcome: { workflowHash: expect.any(String), aborted: { outputs: [expect.anything()] } },
      events: ['write settled', 'returned'],
    });
  });

  it('returns an aborted run at the deadline when a write does not settle', async () => {
    const { run, controller } = makeHarness({
      timeoutMs: 50,
      onStepCompleted: async () => {
        controller.abort();
        await new Promise<void>(() => {});
      },
    });
    expect(await run(STEPS)).toEqual({
      workflowHash: expect.any(String),
      aborted: { outputs: [] },
    });
  });

  it('evaluates no later step once a run that timed out during a checkpoint write has returned', async () => {
    const probed = createWorkflowRegistries();
    const probeType: string = '@expr/probe';
    const evaluated: string[] = [];
    probed.compiler.registerValue(
      probeType,
      class extends EmptyExpression {
        override next(): void {
          evaluated.push('probe');
          super.next();
        }
      },
    );
    const write = Promise.withResolvers<void>();
    const { run, checkpoints } = makeHarness({
      registries: probed,
      // Long enough for the first step to reach its checkpoint on a cold start.
      timeoutMs: 1_000,
      onStepCompleted: async (step) => {
        if (step.index === 0) {
          await write.promise;
        }
      },
    });
    const outcome = await run([{ '@expr/literal': 1 }, { [probeType]: {} } as ExpressionOperator]);
    write.resolve();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect({
      timedOut: 'failed' in outcome,
      checkpoints: checkpoints.map((step) => step.index),
      evaluated,
    }).toEqual({ timedOut: true, checkpoints: [0], evaluated: [] });
  });

  it('reports an already-aborted run as aborted, running nothing', async () => {
    const { run, logs, controller } = makeHarness();
    controller.abort();
    const outcome = await run(STEPS);
    expect(outcome).toEqual({ workflowHash: expect.any(String), aborted: { outputs: [] } });
    expect(logs).toHaveLength(0);
  });

  it('fails a step that completes without a value at once, with the run error', async () => {
    const withEmpty = createWorkflowRegistries();
    const emptyType: string = '@expr/empty';
    withEmpty.compiler.registerValue(emptyType, EmptyExpression);
    const { run } = makeHarness({ registries: withEmpty, timeoutMs: 60_000 });
    const outcome = await run([{ '@expr/literal': 1 }, { [emptyType]: {} } as ExpressionOperator]);
    if (!('failed' in outcome)) {
      throw new Error(`expected failure, got ${JSON.stringify(outcome)}`);
    }
    expect({
      stepIndex: outcome.failed.stepIndex,
      runError: RuntimeError.is(outcome.failed.error),
      empty: someError(outcome.failed.error, CompletedWithoutValueError.is),
      outputs: outcome.failed.outputs,
    }).toEqual({ stepIndex: 1, runError: true, empty: true, outputs: [{ value: 1 }] });
  });

  it('aborts in-flight work when the execution deadline expires', async () => {
    const observed: { signal: AbortSignal | null } = { signal: null };
    const db = createMockDBEngine({
      query: async (_query, queryOptions) => {
        if (queryOptions === undefined) {
          throw new Error('Expected query options');
        }
        observed.signal = queryOptions.signal;
        await new Promise<void>((_resolve, reject) => {
          queryOptions.signal.addEventListener('abort', () => reject(queryOptions.signal.reason), {
            once: true,
          });
        });
      },
    });
    const { run } = makeHarness({ db, timeoutMs: 20 });

    const outcome = await run([{ '@expr/query': { sql: 'SELECT 1' } }]);

    if (!('failed' in outcome)) {
      throw new Error(`expected failure, got ${JSON.stringify(outcome)}`);
    }
    expect(outcome.failed.error).toBeInstanceOf(WorkflowRunTimeoutError);
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    expect(observed.signal?.aborted).toBe(true);
    expect(outcome.failed.error).toMatchObject({
      pendingNodes: expect.arrayContaining(['Checkpoint 0 (@expr/query) has not completed']),
    });
  });

  it('runs no steps when preparation has consumed the execution budget', async () => {
    const { run, logs, checkpoints } = makeHarness({
      timeoutMs: 10,
      startedAt: performance.now() - 100,
    });
    const outcome = await run(STEPS);
    expect(outcome).toEqual({
      workflowHash: expect.any(String),
      failed: { stepIndex: 0, error: expect.any(WorkflowRunTimeoutError), outputs: [] },
    });
    expect({ logs, checkpoints }).toEqual({ logs: [], checkpoints: [] });
  });

  it('bounds module loading with the execution deadline', async ({ onTestFinished }) => {
    const preload = vi
      .spyOn(registries.compiler, 'preloadAll')
      .mockImplementationOnce(() => new Promise<void>(() => {}));
    onTestFinished(() => preload.mockRestore());
    const { run, logs, checkpoints } = makeHarness({ timeoutMs: 20 });
    const outcome = await run(STEPS);
    expect(outcome).toEqual({
      workflowHash: expect.any(String),
      failed: { stepIndex: 0, error: expect.any(WorkflowRunTimeoutError), outputs: [] },
    });
    expect({ logs, checkpoints }).toEqual({ logs: [], checkpoints: [] });
  });

  it('allows shutdown to interrupt module loading', async ({ onTestFinished }) => {
    const { run, controller } = makeHarness();
    onTestFinished(() => controller.abort());
    const preload = vi.spyOn(registries.compiler, 'preloadAll').mockImplementationOnce(() => {
      controller.abort();
      return new Promise<void>(() => {});
    });
    onTestFinished(() => preload.mockRestore());
    expect(await run(STEPS)).toEqual({
      workflowHash: expect.any(String),
      aborted: { outputs: [] },
    });
  });

  it('fails completion after the deadline even before the timer callback runs', async ({
    onTestFinished,
  }) => {
    let now = 0;
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => now);
    onTestFinished(() => clock.mockRestore());
    const { run } = makeHarness({
      timeoutMs: 50,
      log: () => {
        now = 100;
      },
    });
    const outcome = await run(STEPS);
    expect(outcome).toMatchObject({
      failed: { error: expect.any(WorkflowRunTimeoutError) },
    });
  });
});

describe('effect containment', () => {
  it('the standard expression registry rejects effect and step ids', () => {
    const standard = createExpressionRegistry();
    expect(() => standard.get('@expr/log')).toThrow(RegistryTypeNotRegisteredError);
    expect(() => standard.get('@expr/step')).toThrow(RegistryTypeNotRegisteredError);
  });

  it('names the guarantee per tier when compiled without its context', () => {
    // Reachable only by wiring the effect/workflow registries into a foreign
    // engine by hand — each error message is the breadcrumb back to the host
    // the expression's tier requires.
    expect(String(new EffectOutsideTriggerError('@expr/log'))).toContain('inside a triggered run');
    expect(String(new WorkflowExpressionOutsideRunError('@expr/step'))).toContain(
      'inside a workflow run',
    );
  });
});

function causeChain(error: unknown): unknown[] {
  const chain: unknown[] = [];
  let current = error;
  while (current !== undefined && current !== null && chain.length < 8) {
    chain.push(current);
    current = (current as Error).cause;
  }
  return chain;
}

describe('@expr/set_context steps', () => {
  it('scopes entries over the rest, journals nothing, and passes the flow through', async () => {
    const { run, logs, checkpoints } = makeHarness();
    const outcome = await run([
      {
        '@expr/data_table': {
          '@expr/literal': [
            { service: 'checkout', value: 0.12 },
            { service: 'cart', value: 0.01 },
          ],
        },
      },
      {
        '@expr/set_context': {
          entries: {
            // An operator-shaped entry captures the flow; a literal is a name.
            breaching: { '@expr/filter': { where: 'value > 0.05' } },
            label: { '@expr/pipeline': { from: { '@expr/literal': 'error-rate' }, steps: [] } },
          },
        },
      },
      { '@expr/filter': { where: 'value > 0.001' } },
      { '@expr/log': { message: { '@expr/get_context': 'label' } } },
    ]);
    if (!('completed' in outcome)) {
      throw new Error(`expected completion, got ${JSON.stringify(outcome)}`);
    }
    // The scope step consumed no checkpoint index: three checkpoints for a
    // four-position pipeline, and the filter after the scope received the
    // full two-row table (the scope step is a tap).
    expect(checkpoints.map((step) => step.index)).toEqual([0, 1, 2]);
    expect((decodeStepValue(outcome.completed.outputs[1]) as Table).toRecords()).toEqual([
      { service: 'checkout', value: 0.12 },
      { service: 'cart', value: 0.01 },
    ]);
    // The published name reached a later step's expressible prop.
    expect(logs[0]?.message).toBe('error-rate');
  });

  it('resumes across a scope step by recomputing its entries from checkpoints', async () => {
    const steps: WorkflowStepsInput = [
      {
        '@expr/data_table': {
          '@expr/literal': [{ service: 'checkout', value: 0.12 }],
        },
      },
      {
        '@expr/set_context': {
          entries: {
            label: { '@expr/pipeline': { from: { '@expr/literal': 'resumed' }, steps: [] } },
          },
        },
      },
      { '@expr/log': { message: { '@expr/get_context': 'label' } } },
    ];
    const first = makeHarness();
    const outcome = await first.run(steps);
    if (!('completed' in outcome)) {
      throw new Error('expected completion');
    }
    // Resume with only step 0 checkpointed: the scope re-renders (entries are
    // derived, not journaled) and the effect still fires exactly once.
    const resumed = makeHarness();
    await resumed.run(steps, outcome.completed.outputs.slice(0, 1));
    expect(resumed.logs).toHaveLength(1);
    expect(resumed.logs[0]?.message).toBe('resumed');
  });
});

describe('@expr/emit', () => {
  const ROWS = [
    { service: 'checkout', value: 0.12 },
    { service: 'cart', value: 0.01 },
  ];

  it('emits one record per input row, stamped with run identity, passing the flow through', async () => {
    const { run, emits } = makeHarness();
    const steps: WorkflowStepsInput = [
      { '@expr/data_table': { '@expr/literal': ROWS } },
      { '@expr/filter': { where: 'value > 0.05' } },
      {
        '@expr/emit': {
          log: {
            event_name: 'acme.error_rate.breach',
            severity: 'warn',
            attributes: {
              'alert.subject.service.name': { sql: 'service' },
              'alert.value': { sql: 'value' },
              'alert.kind': { literal: 'fired' },
            },
          },
        },
      },
      { '@expr/log': {} },
    ];
    const outcome = await run(steps);
    if (!('completed' in outcome)) {
      throw new Error(`expected completion, got ${JSON.stringify(outcome)}`);
    }
    expect(emits).toHaveLength(1);
    const [record] = emits[0]!;
    expect(record).toMatchObject({
      eventName: 'acme.error_rate.breach',
      severity: 'warn',
      body: null,
      attributes: {
        'alert.subject.service.name': 'checkout',
        'alert.value': 0.12,
        'alert.kind': 'fired',
      },
      resourceAttributes: null,
      occurrence: null,
      runId: 'run-1',
      stepIndex: 2,
      workflowRef: '@frames/wf.workflows.json#detector',
      workflowHash: computeWorkflowHash({ execute: { steps }, schedule: false }),
    });
    expect(typeof record!.timestamp).toBe('number');
    if (!isEmitLogRecord(record!)) {
      throw new Error('expected a log record');
    }
    expect(record.eventId).toMatch(/^[0-9a-f]{64}$/);
    // The emit is a tap: the next step received the filtered flow.
    expect((decodeStepValue(outcome.completed.outputs[3]) as Table).toRecords()).toEqual([
      { service: 'checkout', value: 0.12 },
    ]);
  });

  it("includes the host's frame and route on emitted records", async () => {
    const { run, emits } = makeHarness({
      view: hostRouteOf(
        {
          frameDocumentId: '@otel/services/{ServiceName}',
          routeId: '@otel/services/{ServiceName}',
          matchedPath: '@otel/services/{ServiceName}',
          frameId: '@otel/services/redis',
        },
        EMPTY_HOST.invocation,
      ),
    });
    await run([{ '@expr/data_table': { '@expr/literal': ROWS } }, { '@expr/emit': { log: {} } }]);
    expect(emits[0]!.map((record) => record.workflowFrame)).toEqual([
      { frameId: '@otel/services/redis', routeId: '@otel/services/{ServiceName}' },
      { frameId: '@otel/services/redis', routeId: '@otel/services/{ServiceName}' },
    ]);
    const standalone = makeHarness();
    await standalone.run([
      { '@expr/data_table': { '@expr/literal': ROWS } },
      { '@expr/emit': { log: {} } },
    ]);
    expect(standalone.emits[0]![0]!.workflowFrame).toBeNull();
  });

  it('emits nothing for zero rows, and defaults event name and severity', async () => {
    const { run, emits } = makeHarness();
    const outcome = await run([
      { '@expr/data_table': { '@expr/literal': ROWS } },
      { '@expr/filter': { where: 'value > 1' } },
      { '@expr/emit': { log: {} } },
    ]);
    if (!('completed' in outcome)) {
      throw new Error(`expected completion, got ${JSON.stringify(outcome)}`);
    }
    expect(emits).toHaveLength(0);

    const defaults = makeHarness();
    await defaults.run([
      { '@expr/data_table': { '@expr/literal': [{ value: 1 }] } },
      { '@expr/emit': { log: {} } },
    ]);
    // A free-standing emit lands in the shipped extractions view by default.
    expect(defaults.emits[0]![0]).toMatchObject({
      eventName: 'noemata.extract',
      severity: 'info',
      attributes: {},
    });
  });

  it('emits the same records from a prepared projection as from its authored props', async () => {
    const props: ExprEmitProps = {
      multi: {
        order_by: { by: { value: 'DESC' } },
        limit: 2,
        events: [
          {
            log: {
              event_name: 'acme.error_rate.breach',
              where: 'value > 0.05',
              body: { handlebars: '{{service}} at {{value}}' },
              attributes: { 'alert.value': { sql: 'value * 100' }, kind: { literal: 'fired' } },
            },
          },
          {
            metric_gauge: {
              name: 'acme.error_rate',
              value: 'value',
              attributes: { 'service.name': { sql: 'service' } },
            },
          },
        ],
      },
    };
    // One pipeline step, so both runs stamp the records with the same step index;
    // the prepared form is internal, and only the runtime composes it.
    const pipelineType: string = '@expr/pipeline';
    const emitting = (emit: object): WorkflowStepsInput => [
      {
        [pipelineType]: [{ '@expr/data_table': { '@expr/literal': ROWS } }, { '@expr/emit': emit }],
      } as Expression,
    ];
    const authored = makeHarness();
    await authored.run(emitting(props));
    const prepared = makeHarness();
    await prepared.run(emitting({ prepared: prepareEmit(props) }));
    // The workflow hash fingerprints the step definitions, which differ by form,
    // and log event ids hash it; a run without a window stamps the current time.
    const records = (emits: EffectEmitRecord[][]) =>
      emits.flat().map(({ workflowHash: _hash, timestamp: _time, ...record }) => ({
        ...record,
        ...('eventId' in record && { eventId: null }),
      }));
    expect(records(authored.emits)).toHaveLength(3);
    expect(records(prepared.emits)).toEqual(records(authored.emits));
  });

  it('applies order_by and limit as the shared row controls', async () => {
    const { run, emits } = makeHarness();
    await run([
      { '@expr/data_table': { '@expr/literal': ROWS } },
      {
        '@expr/emit': {
          log: {
            order_by: { by: { value: 'ASC' } },
            limit: 1,
            attributes: { svc: { sql: 'service' } },
          },
        },
      },
    ]);
    expect(emits[0]!.map((record) => record.attributes.svc)).toEqual(['cart']);
  });

  it('carries authored per-row resource identity, with service_name as sugar', async () => {
    const { run, emits } = makeHarness();
    await run([
      { '@expr/data_table': { '@expr/literal': [{ service: 'checkout', value: 1 }] } },
      {
        '@expr/emit': {
          log: {
            service_name: { sql: 'service' },
            attributes: { val: { sql: 'value' } },
          },
        },
      },
    ]);
    expect(emits[0]![0]).toMatchObject({
      resourceAttributes: { 'service.name': 'checkout' },
      attributes: { val: 1 },
    });
  });

  it('literal values never touch the query: bare scalars land verbatim on every record', async () => {
    const { run, emits } = makeHarness();
    await run([
      { '@expr/data_table': { '@expr/literal': ROWS } },
      {
        '@expr/emit': {
          log: {
            time: 1_700_000_000_000,
            body: { literal: 'over threshold' },
            service_name: { literal: 'watchdog' },
            attributes: { kind: { literal: 'fired' }, threshold: 0.05, provisional: true },
          },
        },
      },
    ]);
    expect(emits[0]).toHaveLength(2);
    expect(emits[0]![0]).toMatchObject({
      timestamp: 1_700_000_000_000,
      body: 'over threshold',
      resourceAttributes: { 'service.name': 'watchdog' },
      attributes: { kind: 'fired', threshold: 0.05, provisional: true },
    });
  });

  it('renders a handlebars body per row over the columns it references', async () => {
    const { run, emits } = makeHarness();
    await run([
      { '@expr/data_table': { '@expr/literal': ROWS } },
      {
        '@expr/emit': {
          log: { body: { handlebars: '{{service}} at {{value}}' } },
        },
      },
    ]);
    expect(emits[0]!.filter(isEmitLogRecord).map((record) => record.body)).toEqual([
      'checkout at 0.12',
      'cart at 0.01',
    ]);
  });

  it('a handlebars body with a block helper projects the argument, not the helper name', async () => {
    const { run, emits } = makeHarness();
    await run([
      { '@expr/data_table': { '@expr/literal': ROWS } },
      {
        '@expr/emit': {
          log: { body: { handlebars: '{{service}}{{#if value}} responded{{/if}}' } },
        },
      },
    ]);
    expect(emits[0]!.filter(isEmitLogRecord).map((record) => record.body)).toEqual([
      'checkout responded',
      'cart responded',
    ]);
  });

  it('multi shares one row set: every child emits under its own name and overlay', async () => {
    const { run, emits } = makeHarness();
    await run([
      { '@expr/data_table': { '@expr/literal': ROWS } },
      {
        '@expr/emit': {
          multi: {
            attributes: { svc: { sql: 'service' } },
            events: [
              { log: { event_name: 'acme.first' } },
              { log: { event_name: 'acme.second', attributes: { val: { sql: 'value' } } } },
            ],
          },
        },
      },
    ]);
    const records = emits.flat().filter(isEmitLogRecord);
    expect(records.filter((r) => r.eventName === 'acme.first')).toHaveLength(2);
    const second = records.filter((r) => r.eventName === 'acme.second');
    expect(second.map((r) => r.attributes)).toEqual([
      { svc: 'checkout', val: 0.12 },
      { svc: 'cart', val: 0.01 },
    ]);
  });

  it('default ids are deterministic across replay and distinct for identical rows', async () => {
    const steps: WorkflowStepsInput = [
      {
        '@expr/data_table': {
          '@expr/literal': [
            { service: 'checkout', value: 1, at: 1_700_000_000_000 },
            { service: 'checkout', value: 1, at: 1_700_000_000_000 },
          ],
        },
      },
      { '@expr/emit': { log: { time: { sql: 'at' }, attributes: { svc: { sql: 'service' } } } } },
    ];
    const first = makeHarness();
    await first.run(steps);
    const second = makeHarness();
    await second.run(steps);
    const firstIds = first.emits[0]!.filter(isEmitLogRecord).map((record) => record.eventId);
    const secondIds = second.emits[0]!.filter(isEmitLogRecord).map((record) => record.eventId);
    // Identical rows stay distinct records; a re-run reproduces the same ids.
    expect(new Set(firstIds).size).toBe(2);
    expect(secondIds).toEqual(firstIds);

    // Ids are content-based, so a reordered input yields the same id set.
    const distinctRows: WorkflowStepsInput = [
      {
        '@expr/data_table': {
          '@expr/literal': [
            { service: 'checkout', value: 1, at: 1_700_000_000_000 },
            { service: 'cart', value: 2, at: 1_700_000_000_000 },
          ],
        },
      },
      { '@expr/emit': { log: { time: { sql: 'at' }, attributes: { svc: { sql: 'service' } } } } },
    ];
    const reversedRows: WorkflowStepsInput = [
      {
        '@expr/data_table': {
          '@expr/literal': [
            { service: 'cart', value: 2, at: 1_700_000_000_000 },
            { service: 'checkout', value: 1, at: 1_700_000_000_000 },
          ],
        },
      },
      { '@expr/emit': { log: { time: { sql: 'at' }, attributes: { svc: { sql: 'service' } } } } },
    ];
    const forward = makeHarness();
    await forward.run(distinctRows);
    const reversed = makeHarness();
    await reversed.run(reversedRows);
    expect(
      new Set(reversed.emits[0]!.filter(isEmitLogRecord).map((record) => record.eventId)),
    ).toEqual(new Set(forward.emits[0]!.filter(isEmitLogRecord).map((record) => record.eventId)));
  });

  it('emits metric data points defaulting to the occurrence bucket bounds', async () => {
    const { runExecute, emits } = makeHarness();
    const outcome = await runExecute(
      {
        steps: [
          { '@expr/data_table': { '@expr/literal': [{ service: 'checkout', n: 3, total: 0.75 }] } },
          {
            '@expr/emit': {
              multi: {
                attributes: { svc: { sql: 'service' } },
                events: [
                  { metric_sum: { name: 'acme.count', unit: '1', value: 'n' } },
                  { metric_gauge: { name: 'acme.reading', value: 'total' } },
                  { metric_histogram: { name: 'acme.dist', count: 'n', sum: 'total' } },
                ],
              },
            },
          },
        ],
      },
      [],
      null,
      { from: '2026-08-31T12:00:00.000Z', to: '2026-08-31T12:05:00.000Z', interval_ms: 300_000 },
    );
    expect('completed' in outcome, JSON.stringify(outcome)).toBe(true);
    const metrics = emits
      .flat()
      .filter((record): record is EffectEmitMetricRecord => record.signal !== 'log');
    expect(metrics).toMatchObject([
      {
        signal: 'metric_sum',
        name: 'acme.count',
        unit: '1',
        value: 3,
        startTimestamp: Date.parse('2026-08-31T12:00:00.000Z'),
        timestamp: Date.parse('2026-08-31T12:05:00.000Z'),
        attributes: { svc: 'checkout' },
        occurrence: '2026-08-31T12:05:00.000Z',
      },
      {
        signal: 'metric_gauge',
        name: 'acme.reading',
        value: 0.75,
        timestamp: Date.parse('2026-08-31T12:05:00.000Z'),
      },
      {
        signal: 'metric_histogram',
        name: 'acme.dist',
        count: 3,
        sum: 0.75,
        startTimestamp: Date.parse('2026-08-31T12:00:00.000Z'),
      },
    ]);
  });

  it('metric points with authored per-row times carry the row’s own bucket bounds', async () => {
    const { runExecute, emits } = makeHarness();
    const outcome = await runExecute(
      {
        steps: [
          {
            '@expr/data_table': {
              '@expr/literal': [
                { n: 1, bucket_start: 1_700_000_000_000, bucket_end: 1_700_000_060_000 },
                { n: 2, bucket_start: 1_700_000_060_000, bucket_end: 1_700_000_120_000 },
              ],
            },
          },
          {
            '@expr/emit': {
              metric_sum: {
                name: 'acme.backfill',
                value: 'n',
                time: { sql: 'bucket_end' },
                start_time: 'bucket_start',
              },
            },
          },
        ],
      },
      [],
      null,
      { from: '2026-08-31T12:00:00.000Z', to: '2026-08-31T12:05:00.000Z', interval_ms: 300_000 },
    );
    expect('completed' in outcome, JSON.stringify(outcome)).toBe(true);
    const points = emits
      .flat()
      .filter((record): record is EffectEmitMetricRecord => record.signal === 'metric_sum');
    // Each backfilled point describes its own bucket — consecutive intervals,
    // never the occurrence window, so no two delta intervals overlap.
    expect(
      points.map((point) => [
        'startTimestamp' in point ? point.startTimestamp : null,
        point.timestamp,
      ]),
    ).toEqual([
      [1_700_000_000_000, 1_700_000_060_000],
      [1_700_000_060_000, 1_700_000_120_000],
    ]);
  });

  it('reports a non-numeric metric projection without failing the workflow, and siblings still emit', async () => {
    const { run, emits, emissionFailures } = makeHarness();
    const outcome = await run([
      { '@expr/data_table': { '@expr/literal': ROWS } },
      {
        '@expr/emit': {
          multi: {
            events: [
              { log: { event_name: 'acme.ok' } },
              { metric_gauge: { name: 'acme.bad', value: 'service' } },
            ],
          },
        },
      },
    ]);
    expect('completed' in outcome).toBe(true);
    expect(emissionFailures).toHaveLength(1);
    expect(
      emits
        .flat()
        .filter(isEmitLogRecord)
        .map((record) => record.eventName),
    ).toEqual(['acme.ok', 'acme.ok']);
  });

  it('rejects invalid metric readings at projection time, before they can poison a wire batch', async () => {
    const failure = async (emit: ExprEmitProps): Promise<string> => {
      const { run, emissionFailures } = makeHarness();
      const outcome = await run([
        {
          '@expr/data_table': {
            '@expr/literal': [
              { n: 2.5, delta: -1, early: 1_700_000_000_000, late: 1_700_000_060_000 },
            ],
          },
        },
        { '@expr/emit': emit },
      ]);
      expect('completed' in outcome).toBe(true);
      expect(emissionFailures).toHaveLength(1);
      return emissionFailures.flatMap(causeChain).map(String).join(' | ');
    };
    // A fractional count would encode into a uint64 wire field and fail the
    // whole request at the collector; a negative sum value contradicts the
    // monotonic flag; an inverted interval is a delta that ends before it
    // starts. Each fails its own projection with the row named.
    await expect(
      failure({ metric_histogram: { name: 'acme.h', count: 'n', sum: 'n' } }),
    ).resolves.toContain('non-negative integer');
    await expect(failure({ metric_sum: { name: 'acme.s', value: 'delta' } })).resolves.toContain(
      'monotonic',
    );
    await expect(
      failure({
        metric_sum: { name: 'acme.b', value: 'n', time: { sql: 'early' }, start_time: 'late' },
      }),
    ).resolves.toContain('start_time is after time');
  });

  it('re-sends nothing when its checkpoint already exists', async () => {
    const steps: WorkflowStepsInput = [
      { '@expr/data_table': { '@expr/literal': ROWS } },
      { '@expr/emit': { log: {} } },
    ];
    const first = makeHarness();
    const outcome = await first.run(steps);
    if (!('completed' in outcome)) {
      throw new Error('expected completion');
    }
    expect(first.emits).toHaveLength(1);
    const resumed = makeHarness();
    await resumed.run(steps, outcome.completed.outputs);
    expect(resumed.emits).toHaveLength(0);
  });
});

describe('@expr/workflow_state', () => {
  it('reads the frozen seed, with defaults for an absent key', async () => {
    const fresh = makeHarness();
    const first = await fresh.run([{ '@expr/workflow_state': { key: 'watermark', defaults: 7 } }]);
    if (!('completed' in first)) {
      throw new Error(`expected completion, got ${JSON.stringify(first)}`);
    }
    expect(first.completed.outputs).toEqual([{ value: 7 }]);

    const seeded = makeHarness();
    const second = await seeded.run(
      [{ '@expr/workflow_state': { key: 'watermark', defaults: 7 } }],
      [],
      { entries: { watermark: { value: 9 } } },
    );
    if (!('completed' in second)) {
      throw new Error(`expected completion, got ${JSON.stringify(second)}`);
    }
    expect(second.completed.outputs).toEqual([{ value: 9 }]);
  });

  it('fails a read of an absent key with no defaults', async () => {
    const { run } = makeHarness();
    const outcome = await run([{ '@expr/workflow_state': 'watermark' }]);
    if (!('failed' in outcome)) {
      throw new Error(`expected failure, got ${JSON.stringify(outcome)}`);
    }
    expect(outcome.failed.stepIndex).toBe(0);
    expect(
      causeChain(outcome.failed.error).some((e) => String(e).includes('no stored value')),
    ).toBe(true);
  });

  it('stages a write as a state checkpoint and passes the flow through', async () => {
    const { run, logs } = makeHarness();
    const outcome = await run([
      {
        '@expr/data_table': {
          '@expr/literal': [
            { service: 'checkout', value: 0.12 },
            { service: 'cart', value: 0.01 },
          ],
        },
      },
      { '@expr/filter': { where: 'value > 0.05' } },
      { '@expr/set_workflow_state': 'breaching' },
      { '@expr/log': {} },
    ]);
    if (!('completed' in outcome)) {
      throw new Error(`expected completion, got ${JSON.stringify(outcome)}`);
    }
    const outputs = outcome.completed.outputs;
    const write = outputs[2];
    if (!('entries' in write)) {
      throw new Error(`expected a state checkpoint, got ${JSON.stringify(write)}`);
    }
    expect((decodeStepValue(write.entries.breaching) as Table).toRecords()).toEqual([
      { service: 'checkout', value: 0.12 },
    ]);
    // The write is a tap: the effect after it received the filtered flow.
    expect(logs[0]?.input).toEqual([{ service: 'checkout', value: 0.12 }]);
    // The run's export is derived from the checkpoints alone.
    const exported = exportedRunState(null, outputs);
    expect(exported && Object.keys(exported.entries)).toEqual(['breaching']);
  });

  it('keeps reads frozen for the whole run — a write never feeds back', async () => {
    const { run, logs } = makeHarness();
    const seed = { entries: { label: { value: 'seeded' } as EncodedStepValue } };
    const outcome = await run(
      [
        { '@expr/literal': 'fresh' },
        { '@expr/set_workflow_state': 'label' },
        // Reads after the write still see the seed — the run is a pure
        // function from the stored map to the stored map.
        {
          '@expr/log': {
            message: { '@expr/workflow_state': { key: 'label', defaults: 'absent' } },
          },
        },
      ],
      [],
      seed,
    );
    if (!('completed' in outcome)) {
      throw new Error(`expected completion, got ${JSON.stringify(outcome)}`);
    }
    expect(logs[0]?.message).toBe('seeded');
    expect(exportedRunState(seed, outcome.completed.outputs)).toEqual({
      entries: { label: { value: 'fresh' } },
    });
  });

  it('resumes from a write checkpoint without recomputing, frozen seed intact', async () => {
    const seed = { entries: { label: { value: 'seeded' } as EncodedStepValue } };
    const steps: WorkflowStepsInput = [
      { '@expr/literal': 'fresh' },
      { '@expr/set_workflow_state': 'label' },
      {
        '@expr/log': { message: { '@expr/workflow_state': { key: 'label', defaults: 'absent' } } },
      },
    ];
    const first = makeHarness();
    const outcome = await first.run(steps, [], seed);
    if (!('completed' in outcome)) {
      throw new Error('expected completion');
    }
    const resumed = makeHarness();
    await resumed.run(steps, outcome.completed.outputs.slice(0, 2), seed);
    expect(resumed.checkpoints.map((step) => step.index)).toEqual([2]);
    expect(resumed.logs).toHaveLength(1);
    expect(resumed.logs[0]?.message).toBe('seeded');
    expect(resumed.logs[0]?.input).toBe('fresh');
  });

  it('sources a typed zero-row table from @expr/empty_table defaults material', async () => {
    const { run } = makeHarness();
    const outcome = await run([
      { '@expr/empty_table': { ServiceName: 'string', firing: 'number' } },
    ]);
    if (!('completed' in outcome)) {
      throw new Error(`expected completion, got ${JSON.stringify(outcome)}`);
    }
    // Columns (and their types) survive the checkpoint round-trip with no rows.
    const table = decodeStepValue(outcome.completed.outputs[0]) as Table;
    expect(table.names).toEqual(['ServiceName', 'firing']);
    expect(table.toRecords()).toEqual([]);
  });

  it('derives exported state as seed overlaid with write checkpoints, last write per key', () => {
    expect(exportedRunState(null, [{ value: 1 }])).toBeNull();
    expect(
      exportedRunState({ entries: { a: { value: 1 }, b: { value: 2 } } }, [
        { value: 0 },
        { entries: { b: { value: 3 } } },
        { entries: { b: { value: 4 }, c: { value: 5 } } },
      ]),
    ).toEqual({ entries: { a: { value: 1 }, b: { value: 4 }, c: { value: 5 } } });
  });
});

describe('execute: { detect }', () => {
  const WINDOW = {
    from: '2026-08-31T12:00:00.000Z',
    to: '2026-08-31T12:05:00.000Z',
    interval_ms: 300_000,
  };

  /** A source the mock engine can serve: a query over an in-memory table. */
  const source = {
    '@expr/query': {
      from: {
        '@expr/data_table': {
          '@expr/literal': [
            { service: 'checkout', value: 0.12, 'k8s.pod.name': 'checkout-1' },
            { service: 'cart', value: 0.01, 'k8s.pod.name': 'cart-1' },
          ],
        },
      },
    },
  };

  // The variant sugar spelling; the mock engine serves only the in-memory
  // planner, so completing at all proves the default emit adds no database
  // query — the dotted column included, which no SQL identifier could read
  // there.
  const execute: WorkflowExecute = {
    extract: {
      from: source,
      order_by: { by: { value: 'DESC' } },
      limit: 1,
      emit: { log: { event_name: 'e2e.copy' } },
    },
  };

  it('folds into one checkpointed step: evaluate, cap, emit, journal', async () => {
    const { runExecute, emits, checkpoints } = makeHarness();
    const outcome = await runExecute(execute, [], null, WINDOW);
    if (!('completed' in outcome)) {
      throw new Error(`expected completion, got ${JSON.stringify(outcome)}`);
    }

    // One checkpoint — the whole detection is a single step, and its value is
    // the evaluation's capped output.
    expect(checkpoints.map((step) => step.index)).toEqual([0]);
    expect(outcome.completed.outputs).toHaveLength(1);
    const output = decodeStepValue(outcome.completed.outputs[0]) as Table;
    expect(output.toRecords()).toEqual([
      { service: 'checkout', value: 0.12, 'k8s.pod.name': 'checkout-1' },
    ]);

    // The copied row became one record: selected columns as attributes, the
    // occurrence window end as the default time, and the workflow identity from
    // the definition's content hash.
    expect(emits).toHaveLength(1);
    expect(emits[0]![0]).toMatchObject({
      eventName: 'e2e.copy',
      severity: 'info',
      timestamp: Date.parse(WINDOW.to),
      occurrence: WINDOW.to,
      attributes: { service: 'checkout', value: 0.12, 'k8s.pod.name': 'checkout-1' },
      workflowHash: computeWorkflowHash({
        execute: { detect: { extract: execute.extract } },
        schedule: false,
      }),
      stepIndex: 0,
    });
  });

  it('answers a resumed run from the checkpoint without re-emitting', async () => {
    const first = makeHarness();
    const outcome = await first.runExecute(execute, [], null, WINDOW);
    if (!('completed' in outcome)) {
      throw new Error(`expected completion, got ${JSON.stringify(outcome)}`);
    }
    const resumed = makeHarness();
    const replay = await resumed.runExecute(execute, outcome.completed.outputs, null, WINDOW);
    expect('completed' in replay).toBe(true);
    expect(resumed.emits).toHaveLength(0);
    expect(resumed.checkpoints).toHaveLength(0);
  });

  it('fails before evaluation when the host has no collector', async () => {
    const emits: EffectEmitRecord[][] = [];
    const checkpoints: WorkflowStepResult[] = [];
    const outcome = await runWorkflowPipeline({
      workspace: workflowWorkspace({}),
      runtime: await standaloneWorkflowRuntime(
        createMockDBEngine(),
        WorkflowNode.of(
          {
            enabled: true,
            title: 'Test detector',
            schedule: false,
            execute,
          },
          { ref: '@frames/wf.workflows.json#detector', contextDocuments: [] },
          TEST_NODE_HOST,
        ),
      ),
      runId: 'run-1',
      window: WINDOW,
      lookbackLimitMs: null,
      state: null,
      services: {
        log: () => {},
        emit: {
          send: (batch) => {
            const { records } = materializeEmitBatch(batch);
            emits.push(records);
          },
          available: false,
        },
        http: unavailableHTTPService,
        agentSessions: unavailableAgentSessionService,
        commands: unavailableCommandRunner,
      },
      signal: new AbortController().signal,
      completed: [],
      progress: null,
      onStepCompleted: async (step) => {
        checkpoints.push(step);
      },
      onProgress: async () => {},
      registries,
      timeoutMs: 5_000,
    });
    if (!('failed' in outcome)) {
      throw new Error(`expected failure, got ${JSON.stringify(outcome)}`);
    }
    expect(outcome.failed.stepIndex).toBe(0);
    expect(outcome.failed.error.message).toContain('collector');
    expect(emits).toHaveLength(0);
    expect(checkpoints).toHaveLength(0);
  });

  it('fails before evaluation when the run has no occurrence window', async () => {
    const { runExecute, emits, checkpoints } = makeHarness();
    const outcome = await runExecute(execute);
    if (!('failed' in outcome)) {
      throw new Error(`expected failure, got ${JSON.stringify(outcome)}`);
    }
    expect(outcome.failed.stepIndex).toBe(0);
    expect(outcome.failed.error.message).toContain('schedule');
    expect(emits).toHaveLength(0);
    expect(checkpoints).toHaveLength(0);
  });
});

describe('identity detector cadence', () => {
  const window: WorkflowRunWindow = {
    from: '2026-08-31T12:00:00.000Z',
    to: '2026-08-31T12:05:00.000Z',
    interval_ms: 60_000,
  };
  const source = {
    '@expr/query': {
      from: {
        '@expr/data_table': { '@expr/literal': [{ host: 'a', _ts: '2026-08-31T12:04:00.000Z' }] },
      },
    },
  };

  it('rejects a duration grace that outlasts an occurrence-count horizon', async () => {
    const { runExecute, controller } = makeHarness();
    try {
      const outcome = await runExecute(
        {
          disappears: {
            from: source,
            group_by: 'host',
            forget: 5,
            alert: { for: '5m', levels: { warning: 'true' }, emit: { log: {} } },
          },
        },
        [],
        null,
        window,
      );
      expect(outcome).toHaveProperty('failed');
      if (!('failed' in outcome)) {
        throw new Error('Expected invalid disappearance grace');
      }
      const messages: string[] = [];
      let error: unknown = outcome.failed.error;
      while (error instanceof Error) {
        messages.push(error.message);
        error = error.cause;
      }
      expect(messages.join(' ')).toContain(
        'forgotten at miss 5, before the grace satisfies at miss 6',
      );
    } finally {
      controller.abort();
    }
  });

  it('accepts an occurrence-count grace within a duration horizon', async () => {
    const seenType: string = '@expr/seen';
    const { runExecute, controller } = makeHarness({
      db: createMockDBEngine({
        query: async () =>
          Table.fromArrays({
            host: ['a'],
            first_seen: [1],
            last_seen: [1],
            'noemata.internal.seen.present': [1],
          }),
      }),
    });
    try {
      const outcome = await runExecute(
        {
          steps: [
            {
              [seenType]: seenNode({
                disappears: {
                  from: source,
                  group_by: 'host',
                  forget: '10m',
                  alert: { for: 3, levels: { warning: 'true' }, emit: { log: {} } },
                },
              }),
            } as Expression,
          ],
        },
        [],
        null,
        window,
      );
      if ('failed' in outcome) {
        throw outcome.failed.error;
      }
      expect(outcome).toHaveProperty('completed');
    } finally {
      controller.abort();
    }
  });
});

it('executes predecessors before explicit sources and resumes without repeating effects', async () => {
  const steps: WorkflowStepsInput = [
    { '@expr/literal': 'initial' },
    { '@expr/log': { message: 'before' } },
    { '@expr/log': { from: { '@expr/literal': 'replacement' }, message: 'after' } },
    { '@expr/set_workflow_state': { key: 'selected', from: { '@expr/literal': 'stored' } } },
  ];
  const first = makeHarness();
  const resumed = makeHarness();
  try {
    const outcome = await first.run(steps);
    expect(outcome).toMatchObject({
      completed: {
        outputs: [
          { value: 'initial' },
          { value: 'initial' },
          { value: 'replacement' },
          { entries: { selected: { value: 'stored' } } },
        ],
      },
    });
    expect(first.logs.map(({ message }) => message)).toEqual(['before', 'after']);
    expect(first.checkpoints.map(({ index }) => index)).toEqual([0, 1, 2, 3]);
    if (!('completed' in outcome)) {
      throw new Error('Expected completed run');
    }
    const result = await resumed.run(steps, outcome.completed.outputs.slice(0, 2));
    expect(result).toEqual(outcome);
    expect(resumed.logs.map(({ message }) => message)).toEqual(['after']);
    expect(resumed.checkpoints.map(({ index }) => index)).toEqual([2, 3]);
  } finally {
    first.controller.abort();
    resumed.controller.abort();
  }
});

it('preserves effect order inside a nested pipeline with a source override', async () => {
  const h = makeHarness();
  try {
    const result = await h.run([
      {
        '@expr/pipeline': {
          from: { '@expr/literal': 1 },
          steps: [
            { '@expr/log': { message: 'first' } },
            { '@expr/log': { from: { '@expr/literal': 2 }, message: 'second' } },
          ],
        },
      },
    ]);
    expect(result).toMatchObject({ completed: { outputs: [{ value: 2 }] } });
    expect(h.logs.map(({ message }) => message)).toEqual(['first', 'second']);
  } finally {
    h.controller.abort();
  }
});

it('rejects state writes nested inside an expression pipeline', async () => {
  const h = makeHarness();
  try {
    const result = await h.run([
      { '@expr/pipeline': [{ '@expr/literal': 1 }, { '@expr/set_workflow_state': 'count' }] },
    ]);
    expect(result).toMatchObject({ failed: { stepIndex: 0 } });
    if (!('failed' in result)) {
      throw new Error('Expected nested state write to fail');
    }
    expect(
      causeChain(result.failed.error).some((error) =>
        String(error).includes('top-level workflow step'),
      ),
    ).toBe(true);
    expect(h.checkpoints).toEqual([]);
  } finally {
    h.controller.abort();
  }
});

it('evaluates set_context.from once across workflow entries and subsequent steps', async () => {
  let calls = 0;
  const { run, logs } = makeHarness();
  const outcome = await run([
    { '@expr/literal': 0 },
    {
      '@expr/set_context': {
        from: { '@expr/raw': defer(() => of(++calls)) },
        entries: { a: { '@expr/pipeline': { steps: [] } }, b: { '@expr/pipeline': { steps: [] } } },
      },
    },
    { '@expr/log': { message: { '@expr/handlebars': '{{a}} / {{b}}' } } },
  ]);
  expect({ calls, messages: logs.map((log) => log.message), outcome }).toMatchObject({
    calls: 1,
    messages: ['1 / 1'],
    outcome: { completed: { outputs: [{ value: 0 }, { value: 1 }] } },
  });
});

/** The props of an `@expr/seen` step over `input` with no source projections. */
function seenNode(
  input: ConstructorParameters<typeof SeenInstanceNode>[0]['detection'],
): typeof input & Record<string, unknown> {
  const instance = new SeenInstanceNode({
    build: testInterning.cached,
    node: expectNode(detectionNode(testInterning.cached, input), IdentityDetectionNode),
    detection: input,
    parts: seenParts(testInterning.cached, input),
    dialect: testDialect,
    view: emptyParameterizedView(),
    observedRoute: null,
    stepIndex: 0,
    kept: false,
  });
  // The workflow hash stringifies these props, so the statements are the
  // instance's methods rather than the instance and its dialect.
  const statements: SeenStatements = {
    seed: (occurrenceMs) => instance.seed(occurrenceMs),
    advance: (occurrenceMs, carried) => instance.advance(occurrenceMs, carried),
  };
  return { ...input, projections: [], sightings: instance.sightings, statements };
}

/** The props of an `@expr/value_change` step over `detection` with no source projections. */
function valueChangeNode(detection: Parameters<typeof valueChangeDetectionNode>[1]) {
  return {
    value_change: detection,
    projections: [],
    observations: valueChangeObservations(
      testInterning.cached,
      valueChangeDetectionNode(testInterning.cached, detection),
      [],
      testDialect,
      false,
    ),
  };
}
