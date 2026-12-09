import { logs } from '@opentelemetry/api-logs';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  emptyViewInstance,
  ViewInstanceNode,
} from '@noemata/frames/shared/view/model/view_instance_node.ts';
import { hostRouteOf, testWorkflowView } from '@noemata/frames/shared/testing/workflow_view.ts';
import { Table } from '@noemata/table/table.ts';
import { encodeStepValue } from '@noemata/frames/shared/workflows/runtime/step_value_codec.ts';
import { initializeIdentity } from '@noemata/frames/shared/workflows/detection/identity_initialization.ts';
import { WorkflowYield } from '@noemata/frames/shared/workflows/runtime/workflow_yield.ts';
import { WorkflowNode } from '@noemata/frames/shared/workflows/workflow_node.ts';
import { workflowInstanceOf } from '@noemata/frames/shared/testing/workflow_instance.ts';
import { TEST_NODE_HOST } from '@noemata/frames/shared/testing/test_node_host.ts';
import {
  captureSpans,
  schedulerTestContext,
  TEST_STATEFUL,
} from '../scheduler/scheduler_test_context.ts';
import { workflowStoreValue, type WorkflowSavedState } from '../store/workflow_store.ts';
import { executeAdmittedWorkflow } from './execute_admitted_workflow.ts';

/** The view instance of the runs without a host frame. */
const EMPTY_VIEW = emptyViewInstance(TEST_NODE_HOST);

let context: Awaited<ReturnType<typeof schedulerTestContext>>;
const emit = vi.fn();
beforeEach(async () => {
  context = await schedulerTestContext();
  emit.mockReset();
  vi.spyOn(logs, 'getLogger').mockReturnValue({ emit, enabled: () => true });
});
afterEach(async () => {
  await context.dispose();
  vi.restoreAllMocks();
});

async function options() {
  const position = workflowStoreValue(
    (
      await context.store.admit([
        {
          position: await context.position(),
          occurrence: '2026-09-14T10:00:00.000Z',
          version: 1,
        },
      ])
    )[0]!,
  );
  return {
    admittedAt: performance.now(),
    runId: 'test-run',
    phaseMs: 0,
    position,
    saved: { state: null, continuation: null, catchUpFrom: null } satisfies WorkflowSavedState,
    instance: workflowInstanceOf(
      WorkflowNode.of(
        TEST_STATEFUL,
        {
          ref: '@frames/test.workflows.json#test',
          contextDocuments: [],
        },
        TEST_NODE_HOST,
      ),
      EMPTY_VIEW,
    ),
    contextDocuments: [],
    window: {
      from: '2026-09-14T09:55:00.000Z',
      to: '2026-09-14T10:00:00.000Z',
      interval_ms: 300000,
    },
    pool: context.pool,
    launchedBy: null,
    signal: context.lifetime.signal,
    commit: vi.fn(async (write: Parameters<typeof context.store.commit>[0][number]) =>
      workflowStoreValue((await context.store.commit([write]))[0]!),
    ),
  };
}

it('keeps intermediate progress in memory and publishes successful state once', async () => {
  const run = await options();
  const bulk = vi.spyOn(context.wd, 'bulk');
  vi.spyOn(context.pool, 'execute').mockImplementation(async (request) => {
    for (let index = 0; index < 100; index++) {
      await request.onProgress({ value: index });
    }
    await request.onStepCompleted({ index: 0, output: { value: 1 } });
    await request.onProgress({ value: 'intermediate' });
    expect(bulk).not.toHaveBeenCalled();
    return {
      workflowHash: 'test',
      completed: { outputs: [{ entries: { value: { value: 42 } } }] },
    };
  });
  expect(await executeAdmittedWorkflow(run)).toEqual({ completed: {} });
  expect(run.commit).toHaveBeenCalledOnce();
  const saved = workflowStoreValue((await context.store.load([await context.position()]))[0]!);
  expect(saved).toEqual({
    state: { entries: { value: { value: 42 } } },
    continuation: null,
    catchUpFrom: null,
  });
  expect(emit).toHaveBeenCalledWith(
    expect.objectContaining({
      attributes: expect.objectContaining({ 'run.outcome': 'completed', 'run.steps': 1 }),
    }),
  );
});

it('reports publication failure without advancing committed state or requiring telemetry export', async () => {
  const run = await options();
  run.commit.mockRejectedValue(new Error('publication unavailable'));
  expect(await executeAdmittedWorkflow(run)).toEqual({
    failed: { stepIndex: 1, message: 'publication unavailable' },
  });
  expect((await context.position()).state).toBeNull();
  expect(emit).toHaveBeenCalledWith(
    expect.objectContaining({
      severityText: 'ERROR',
      attributes: expect.objectContaining({
        'run.outcome': 'failed',
        'run.error': 'publication unavailable',
      }),
    }),
  );
});

it('does not publish after cancellation', async () => {
  const run = await options();
  vi.spyOn(context.pool, 'execute').mockImplementation(async () => {
    context.lifetime.abort();
    return { workflowHash: 'test', completed: { outputs: [] } };
  });
  expect(await executeAdmittedWorkflow(run)).toEqual({ aborted: {} });
  expect(run.commit).not.toHaveBeenCalled();
});

it('excludes state publication from the execution deadline', async () => {
  const run = await options();
  const original = run.commit.getMockImplementation()!;
  run.commit.mockImplementation(async (write) => {
    const result = await original(write);
    vi.spyOn(performance, 'now').mockReturnValue(run.admittedAt + 60001);
    return result;
  });
  expect(await executeAdmittedWorkflow(run)).toEqual({ completed: {} });
  expect((await context.position()).state).not.toBeNull();
});

it('retains the initialization horizon, scopes progress to its step, and rejects changed definitions', async () => {
  const run = await options();
  const execute = vi.spyOn(context.pool, 'execute').mockImplementationOnce(async (request) => {
    await request.onStepCompleted({ index: 0, output: { value: 'earlier step' } });
    await request.onProgress({ value: 'completed batch' });
    return { workflowHash: 'test', yielded: { outputs: [{ value: 'earlier step' }] } };
  });
  expect(await executeAdmittedWorkflow(run)).toEqual({ yielded: {} });
  const position = await context.position();
  const saved = workflowStoreValue((await context.store.load([position]))[0]!);
  const window = {
    from: '2026-09-14T10:00:00.000Z',
    to: '2026-09-14T10:05:00.000Z',
    interval_ms: 300000,
  };
  await executeAdmittedWorkflow({ ...run, position, saved, window });
  expect(execute.mock.calls[1]![0]).toMatchObject({
    window: run.window,
    completed: [{ value: 'earlier step' }],
    progress: { value: 'completed batch' },
  });
  const completed = await context.position();
  expect(workflowStoreValue((await context.store.load([completed]))[0]!).catchUpFrom).toBe(
    run.window.to,
  );
  await executeAdmittedWorkflow({
    ...run,
    position: completed,
    saved,
    window,
    instance: workflowInstanceOf(
      WorkflowNode.of(
        { ...TEST_STATEFUL, title: 'Changed' },
        { ref: '@frames/test.workflows.json#test', contextDocuments: [] },
        TEST_NODE_HOST,
      ),
      EMPTY_VIEW,
    ),
  });
  expect(execute.mock.calls[2]![0]).toMatchObject({ window });
  expect(execute.mock.calls[2]![0]).toMatchObject({ completed: [], progress: null });
});

it('keeps initialization progress when only the schedule phase changes', async () => {
  const run = await options();
  const execute = vi.spyOn(context.pool, 'execute').mockImplementationOnce(async (request) => {
    await request.onStepCompleted({ index: 0, output: { value: 'earlier step' } });
    await request.onProgress({ value: 'completed batch' });
    return { workflowHash: 'test', yielded: { outputs: [{ value: 'earlier step' }] } };
  });
  expect(await executeAdmittedWorkflow(run)).toEqual({ yielded: {} });
  const position = await context.position();
  const saved = workflowStoreValue((await context.store.load([position]))[0]!);
  await executeAdmittedWorkflow({
    ...run,
    position,
    saved,
    instance: workflowInstanceOf(
      WorkflowNode.of(
        {
          ...TEST_STATEFUL,
          schedule: { every: '5m', phase: { fixed: '0s' } },
        },
        { ref: '@frames/test.workflows.json#test', contextDocuments: [] },
        TEST_NODE_HOST,
      ),
      EMPTY_VIEW,
    ),
  });
  expect(execute.mock.calls[1]![0]).toMatchObject({
    completed: [{ value: 'earlier step' }],
    progress: { value: 'completed batch' },
  });
});

it('counts every table output for a completed detection', async () => {
  const run = await options();
  vi.spyOn(context.pool, 'execute').mockResolvedValue({
    workflowHash: 'test',
    completed: {
      outputs: [
        encodeStepValue(Table.fromArrays({ x: [1, 2] })),
        encodeStepValue(Table.fromArrays({ x: [3] })),
      ],
    },
  });
  await executeAdmittedWorkflow({
    ...run,
    instance: workflowInstanceOf(
      WorkflowNode.of(
        {
          ...TEST_STATEFUL,
          execute: {
            detect: {
              threshold: {
                from: 'SELECT 1 AS x',
                value: 'x',
                alert: { levels: { info: { above: 0 } } },
              },
            },
          },
        },
        { ref: '@frames/test.workflows.json#test', contextDocuments: [] },
        TEST_NODE_HOST,
      ),
      EMPTY_VIEW,
    ),
  });
  expect(emit).toHaveBeenCalledWith(
    expect.objectContaining({ attributes: expect.objectContaining({ 'run.evaluated_rows': 3 }) }),
  );
});

it('records the trigger, due time, and resumption on the workflow.run span', async () => {
  const run = await options();
  vi.spyOn(context.pool, 'execute').mockResolvedValue({
    workflowHash: 'test',
    completed: { outputs: [] },
  });
  const spans = captureSpans();
  await executeAdmittedWorkflow({ ...run, phaseMs: 42_000 });
  await executeAdmittedWorkflow({
    ...run,
    saved: {
      ...run.saved,
      continuation: {
        definitionHash: 'other',
        window: run.window,
        completed: [],
        progress: { value: 0 },
      },
    },
  });
  spans.dispose();
  expect(spans.attributes('workflow.run')).toEqual([
    expect.objectContaining({
      'run.trigger': 'schedule',
      'noemata.workflow.occurrence': '2026-09-14T10:00:00.000Z',
      'run.phase_ms': 42_000,
      'noemata.workflow.resumed': false,
    }),
    expect.objectContaining({ 'run.trigger': 'schedule', 'noemata.workflow.resumed': true }),
  ]);
});

it('adds frame attributes to the workflow.run span when the run has a view', async () => {
  const run = await options();
  vi.spyOn(context.pool, 'execute').mockResolvedValue({
    workflowHash: 'test',
    completed: { outputs: [] },
  });
  const host = await testWorkflowView('@opentelemetry/services/{ServiceName}', {
    '@frames/@opentelemetry/services/{ServiceName}/index.frame.json': { view: { tables: {} } },
  });
  const spans = captureSpans();
  await executeAdmittedWorkflow({
    ...run,
    instance: workflowInstanceOf(
      run.instance.workflow,
      new ViewInstanceNode(
        host.invocation,
        hostRouteOf(
          {
            frameDocumentId: '@opentelemetry/services/{ServiceName}',
            routeId: '@opentelemetry/services/{ServiceName}',
            matchedPath: '@opentelemetry/services/{ServiceName}',
            frameId: '@opentelemetry/services/redis',
          },
          host.invocation,
        ),
        TEST_NODE_HOST,
      ),
    ),
  });
  spans.dispose();
  expect(spans.attributes('workflow.run')).toEqual([
    expect.objectContaining({
      'noemata.workflow.frame_id': '@opentelemetry/services/redis',
      'noemata.workflow.route': '@opentelemetry/services/{ServiceName}',
    }),
  ]);
});

it('completes two batching steps across state reloads without repeating completed effects', async () => {
  const run = await options();
  const queried: Array<{ step: number; start: number; end: number }> = [];
  let failFinalBatch = true;
  const effect = vi.fn();
  const execute = vi.spyOn(context.pool, 'execute').mockImplementation(async (request) => {
    const outputs = [...request.completed];
    let progress = request.progress;
    try {
      for (let step = outputs.length; step < 3; step++) {
        const output =
          step === 0
            ? { value: effect() ?? null }
            : encodeStepValue(
                await initializeIdentity({
                  range: { start: 0, end: 2 },
                  maxSourceRangeMs: 1,
                  identity: String(step),
                  signal: request.signal,
                  progress: { get: () => progress, persist: request.onProgress },
                  merge: (_prior, batch) => batch,
                  query: async (range) => {
                    queried.push({ step, ...range });
                    if (step === 2 && range.start === 1 && failFinalBatch) {
                      failFinalBatch = false;
                      throw new Error('final batch failed');
                    }
                    return Table.fromArrays({ end: [range.end] });
                  },
                }),
              );
        await request.onStepCompleted({ index: step, output });
        outputs.push(output);
        progress = null;
      }
      return { workflowHash: 'test', completed: { outputs } };
    } catch (error) {
      if (WorkflowYield.is(error)) {
        return { workflowHash: 'test', yielded: { outputs } };
      }
      throw error;
    }
  });
  const statuses = [];
  let position = run.position;
  for (let slice = 0; slice < 4; slice++) {
    if (slice > 0) {
      position = workflowStoreValue(
        (
          await context.store.admit([
            {
              position: await context.position(),
              occurrence: new Date(
                Date.parse(run.position.lastAttempted!) + slice * 300000,
              ).toISOString(),
              version: 1,
            },
          ])
        )[0]!,
      );
    }
    const saved = workflowStoreValue((await context.store.load([position]))[0]!);
    statuses.push(
      await executeAdmittedWorkflow({ ...run, position, saved, runId: `slice-${slice}` }),
    );
  }
  expect({
    statuses,
    queried,
    prefixes: execute.mock.calls.map(([request]) => request.completed.length),
  }).toEqual({
    statuses: [
      { yielded: {} },
      { yielded: {} },
      { failed: { stepIndex: 2, message: 'final batch failed' } },
      { completed: {} },
    ],
    queried: [
      { step: 1, start: 0, end: 1 },
      { step: 1, start: 1, end: 2 },
      { step: 2, start: 0, end: 1 },
      { step: 2, start: 1, end: 2 },
      { step: 2, start: 1, end: 2 },
    ],
    prefixes: [0, 1, 2, 2],
  });
  expect(effect).toHaveBeenCalledOnce();
  expect(
    workflowStoreValue((await context.store.load([await context.position()]))[0]!).continuation,
  ).toBeNull();
});
