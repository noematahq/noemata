import { beforeEach, describe, expect, it, vi } from 'vitest';
import { isPromise } from '@noemata/std/is_promise.ts';
import { createMockDBEngine } from '@noemata/frames/shared/blocks/nodes/testing/create_mock_db_runtime.ts';
import { unavailableHTTPService } from '@noemata/frames/shared/effects/http_service.ts';
import { unavailableAgentSessionService } from '@noemata/frames/shared/effects/agent_session_service.ts';
import { workflowWorkspace } from '@noemata/frames/shared/testing/workflow_workspace.ts';
import { emptyViewInstance } from '@noemata/frames/shared/view/model/view_instance_node.ts';
import { WorkflowNode } from '@noemata/frames/shared/workflows/workflow_node.ts';
import type {
  createWorkflowRegistries,
  WorkflowRegistries,
} from '@noemata/frames/shared/workflows/runtime/workflow_registries.ts';
import {
  fixedWorkflowRuntimeHost,
  workflowInstanceOf,
} from '@noemata/frames/shared/testing/workflow_instance.ts';
import { TEST_NODE_HOST } from '@noemata/frames/shared/testing/test_node_host.ts';
import { unavailableCommandRunner } from '@noemata/frames/shared/commands/unavailable_command_runner.ts';
import { InProcessWorkflowExecutorPool } from './in_process_workflow_executor_pool.ts';
import type { WorkflowExecutionRequest } from './workflow_executor_pool.ts';

/**
 * Every pool's registry also registers the compiler type `probe.type`. Its
 * module load waits for `probe.load`, so a test counts the loads and decides
 * when and how one ends. `probe.registries` lists the registries the pools
 * created.
 */
const probe = vi.hoisted(() => ({
  type: '@expr/warmup_probe',
  load: vi.fn(async (): Promise<void> => {}),
  registries: [] as WorkflowRegistries[],
}));

vi.mock(
  '@noemata/frames/shared/workflows/runtime/workflow_registries.ts',
  async (importOriginal) => {
    const original = await importOriginal<{
      createWorkflowRegistries: typeof createWorkflowRegistries;
    }>();
    return {
      ...original,
      createWorkflowRegistries: () => {
        const registries = original.createWorkflowRegistries();
        const { compiler } = registries;
        compiler.register(probe.type, async () => {
          await probe.load();
          const literal = await compiler.getAsync('@expr/literal');
          return () => literal;
        });
        probe.registries.push(registries);
        return registries;
      },
    };
  },
);

const UNHOSTED = emptyViewInstance(TEST_NODE_HOST);

function createPool(): InProcessWorkflowExecutorPool {
  return new InProcessWorkflowExecutorPool({
    host: fixedWorkflowRuntimeHost(createMockDBEngine()),
    workspace: workflowWorkspace({}),
    services: {
      log: () => {},
      emit: { send: () => {}, available: true },
      http: unavailableHTTPService,
      agentSessions: unavailableAgentSessionService,
      commands: unavailableCommandRunner,
    },
  });
}

function executionRequest(signal: AbortSignal, runId: string): WorkflowExecutionRequest {
  const ref = '@frames/test.workflows.json#one';
  return {
    runId,
    workflowRef: ref,
    instance: workflowInstanceOf(
      WorkflowNode.of(
        {
          enabled: true,
          title: 'One',
          schedule: false,
          execute: { steps: [{ '@expr/literal': 1 }] },
        },
        { ref, contextDocuments: [] },
        TEST_NODE_HOST,
      ),
      UNHOSTED,
    ),
    trigger: { schedule: { occurrence: '2026-09-10T00:00:00.000Z', phaseMs: 0 } },
    window: null,
    state: null,
    completed: [],
    progress: null,
    signal,
    onStepCompleted: async () => {},
    onProgress: async () => {},
  };
}

/** The rejections no handler received, collected until the test finishes. */
function unhandledRejections(onTestFinished: (cleanup: () => void) => void): unknown[] {
  const reasons: unknown[] = [];
  const listener = (reason: unknown) => {
    reasons.push(reason);
  };
  process.on('unhandledRejection', listener);
  onTestFinished(() => {
    process.off('unhandledRejection', listener);
  });
  return reasons;
}

/** Resolves after the pending promise reactions and the unhandled rejection check have run. */
const nextTask = () => new Promise<void>((resolve) => setImmediate(resolve));

/** Starts a run and resolves with its outcome promise once the run preloads `registries`. */
async function startRun<T>(
  registries: WorkflowRegistries,
  start: () => Promise<T>,
): Promise<{ outcome: Promise<T> }> {
  // Only a run calls `preloadAll`; the pool's warmup does not.
  const preloadAll = vi.spyOn(registries.compiler, 'preloadAll');
  try {
    const outcome = start();
    await vi.waitFor(() => expect(preloadAll).toHaveBeenCalled());
    return { outcome };
  } finally {
    preloadAll.mockRestore();
  }
}

describe('InProcessWorkflowExecutorPool module warmup', () => {
  beforeEach(() => {
    probe.load.mockReset();
    probe.registries.length = 0;
  });

  it('loads every compiler module once when the pool is created', async ({ onTestFinished }) => {
    const lifetime = new AbortController();
    onTestFinished(() => lifetime.abort());
    const pool = createPool();
    const loadsAtCreation = probe.load.mock.calls.length;
    await pool.dispose();

    const [{ compiler }] = probe.registries;
    const lazy = compiler
      .types()
      .map((type) => [type, compiler.get(type)] as const)
      .filter(([, result]) => isPromise(result));
    // A load this check started ends before the test does.
    await Promise.all(lazy.map(([, result]) => result));
    const outcomes = [
      await pool.execute(executionRequest(lifetime.signal, 'first')),
      await pool.execute(executionRequest(lifetime.signal, 'second')),
    ];

    expect({
      loadsAtCreation,
      lazyAfterWarmup: lazy.map(([type]) => type),
      outcomes: outcomes.map((outcome) => Object.keys(outcome).sort()),
      loadsAfterTwoRuns: probe.load.mock.calls.length,
    }).toEqual({
      loadsAtCreation: 1,
      lazyAfterWarmup: [],
      outcomes: [
        ['completed', 'workflowHash'],
        ['completed', 'workflowHash'],
      ],
      loadsAfterTwoRuns: 1,
    });
  });

  it('a run that starts during the load waits for it and loads nothing again', async ({
    onTestFinished,
  }) => {
    const lifetime = new AbortController();
    onTestFinished(() => lifetime.abort());
    const loading = Promise.withResolvers<void>();
    probe.load.mockReturnValueOnce(loading.promise);
    const pool = createPool();
    onTestFinished(() => pool.dispose());

    const { outcome } = await startRun(probe.registries[0], () =>
      pool.execute(executionRequest(lifetime.signal, 'first')),
    );
    let settled = false;
    void outcome.then(() => {
      settled = true;
    });
    await nextTask();
    const settledDuringLoad = settled;
    loading.resolve();

    expect({
      settledDuringLoad,
      outcome: Object.keys(await outcome).sort(),
      loads: probe.load.mock.calls.length,
    }).toEqual({ settledDuringLoad: false, outcome: ['completed', 'workflowHash'], loads: 1 });
  });

  it('a load that fails at creation is loaded again by each run until it succeeds', async ({
    onTestFinished,
  }) => {
    const lifetime = new AbortController();
    onTestFinished(() => lifetime.abort());
    const unhandled = unhandledRejections(onTestFinished);
    probe.load
      .mockRejectedValueOnce(new Error('load failed at creation'))
      .mockRejectedValueOnce(new Error('load failed in the first run'));
    const pool = createPool();
    onTestFinished(() => pool.dispose());
    await nextTask();

    const first = await pool.execute(executionRequest(lifetime.signal, 'first')).catch(String);
    const second = await pool.execute(executionRequest(lifetime.signal, 'second'));
    await nextTask();

    expect({
      first,
      second: Object.keys(second).sort(),
      loads: probe.load.mock.calls.length,
      unhandled,
    }).toEqual({
      first: 'Error: load failed in the first run',
      second: ['completed', 'workflowHash'],
      loads: 3,
      unhandled: [],
    });
  });

  it('a run that waits for the load at creation fails when that load fails', async ({
    onTestFinished,
  }) => {
    const lifetime = new AbortController();
    onTestFinished(() => lifetime.abort());
    const unhandled = unhandledRejections(onTestFinished);
    const loading = Promise.withResolvers<void>();
    probe.load.mockReturnValueOnce(loading.promise);
    const pool = createPool();
    onTestFinished(() => pool.dispose());

    const { outcome } = await startRun(probe.registries[0], () =>
      pool.execute(executionRequest(lifetime.signal, 'first')).catch(String),
    );
    loading.reject(new Error('load failed'));
    const first = await outcome;
    const second = await pool.execute(executionRequest(lifetime.signal, 'second'));
    await nextTask();

    expect({
      first,
      second: Object.keys(second).sort(),
      loads: probe.load.mock.calls.length,
      unhandled,
    }).toEqual({
      first: 'Error: load failed',
      second: ['completed', 'workflowHash'],
      loads: 2,
      unhandled: [],
    });
  });

  it('disposal waits for a pending load, and a load that then fails rejects nowhere', async ({
    onTestFinished,
  }) => {
    const unhandled = unhandledRejections(onTestFinished);
    const loading = Promise.withResolvers<void>();
    probe.load.mockReturnValueOnce(loading.promise);
    const pool = createPool();

    let disposed = false;
    const disposal = pool.dispose().then(() => {
      disposed = true;
    });
    await nextTask();
    const disposedDuringLoad = disposed;
    loading.reject(new Error('load failed'));
    await disposal;
    await nextTask();

    expect({ disposedDuringLoad, unhandled }).toEqual({ disposedDuringLoad: false, unhandled: [] });
  });

  it('starts no load for a pool whose options are rejected', () => {
    expect(
      () =>
        new InProcessWorkflowExecutorPool({
          host: fixedWorkflowRuntimeHost(createMockDBEngine()),
          workspace: workflowWorkspace({}),
          services: {
            log: () => {},
            emit: { send: () => {}, available: true },
            http: unavailableHTTPService,
            agentSessions: unavailableAgentSessionService,
            commands: unavailableCommandRunner,
          },
          concurrency: 0,
        }),
    ).toThrow('positive integer');
    expect(probe.load).not.toHaveBeenCalled();
  });
});
