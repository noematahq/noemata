import { float64, utf8 } from '@uwdata/flechette';
import { describe, expect, it, vi } from 'vitest';
import { disableNodeAccounting, enableNodeAccounting } from '@noemata/sql/node_accounting.ts';
import { workflowWorkspace } from '@noemata/frames/shared/testing/workflow_workspace.ts';
import { unavailableHTTPService } from '@noemata/frames/shared/effects/http_service.ts';
import { unavailableAgentSessionService } from '@noemata/frames/shared/effects/agent_session_service.ts';
import { createMockDBEngine } from '@noemata/frames/shared/blocks/nodes/testing/create_mock_db_runtime.ts';
import { testWorkflowView } from '@noemata/frames/shared/testing/workflow_view.ts';
import { templateSourceDocuments } from '@noemata/frames/shared/testing/template_source_documents.ts';
import type { WorkflowDefinition } from '@noemata/frames-schema/workflows/workflow_definition.ts';
import {
  emptyViewInstance,
  ViewInstanceNode,
} from '@noemata/frames/shared/view/model/view_instance_node.ts';
import type { WorkflowInstanceNode } from '@noemata/frames/shared/workflows/workflow_instance_node.ts';
import type { ParameterizedViewNode } from '@noemata/frames/shared/view/model/parameterized_view_node.ts';
import type { WorkflowEntry } from '@noemata/frames/shared/workflows/workflow_entry.ts';
import { decodeStepValue } from '@noemata/frames/shared/workflows/runtime/step_value_codec.ts';
import { Table } from '@noemata/table/table.ts';
import { WorkflowRunTimeoutError } from '@noemata/frames/shared/workflows/runtime/workflow_runtime_errors.ts';
import { WorkflowNode } from '@noemata/frames/shared/workflows/workflow_node.ts';
import {
  fixedWorkflowRuntimeHost,
  workflowInstanceOf,
} from '@noemata/frames/shared/testing/workflow_instance.ts';
import { TEST_NODE_HOST } from '@noemata/frames/shared/testing/test_node_host.ts';
import { unavailableCommandRunner } from '@noemata/frames/shared/commands/unavailable_command_runner.ts';
import { InProcessWorkflowExecutorPool } from './in_process_workflow_executor_pool.ts';
import type { WorkflowExecutionRequest } from './workflow_executor_pool.ts';

const definition: WorkflowDefinition = {
  enabled: true,
  title: 'One',
  schedule: false,
  execute: { steps: [{ '@expr/literal': 1 }] },
};

describe('InProcessWorkflowExecutorPool', () => {
  it('reads the current catalog and retains checkpointed catalog results on resume', async ({
    onTestFinished,
  }) => {
    const lifetime = new AbortController();
    onTestFinished(() => lifetime.abort());
    const candidate: WorkflowEntry = {
      ref: '@frames/test.workflows.json#candidate',
      name: 'candidate',
      path: '@frames/test.workflows.json',
      local: false,
      fileFrame: null,
      resolved: workflowNodeOf(definition, '@frames/test.workflows.json#candidate'),
    };
    const list = vi.fn(async () => ({ entries: [candidate], errors: new Map<string, Error[]>() }));
    const pool = new InProcessWorkflowExecutorPool({
      host: fixedWorkflowRuntimeHost(createMockDBEngine()),
      workspace: workflowWorkspace({ listWorkflows: list }),
      services: {
        log: () => {},
        emit: { send: () => {}, available: true },
        http: unavailableHTTPService,
        agentSessions: unavailableAgentSessionService,
        commands: unavailableCommandRunner,
      },
    });
    onTestFinished(() => pool.dispose());
    const request = executionRequest(lifetime.signal, {
      instance: instanceOf(
        {
          ...definition,
          execute: { steps: [{ '@expr/from_workflows': {} }] },
        },
        '@frames/test.workflows.json#candidate',
      ),
    });
    const first = await pool.execute(request);
    expect(first).toHaveProperty('completed');
    if (!('completed' in first)) {
      throw new Error('Expected the catalog step to complete');
    }
    const value = decodeStepValue(first.completed.outputs[0]);
    expect(value).toBeInstanceOf(Table);
    expect(value instanceof Table ? [...value] : value).toEqual([
      {
        Ref: candidate.ref,
        Error: null,
        Name: candidate.name,
        Path: candidate.path,
        FrameId: null,
        Route: null,
        OwnerFrameId: '',
        Local: false,
        Enabled: true,
        Change: null,
        Title: definition.title,
        Description: null,
        GuideBlock: null,
        Kind: 'pipeline',
        Detection: false,
        ObservedRoute: null,
        Stateful: false,
        Scheduled: false,
        Schedule: 'off',
        IntervalMs: null,
        Definition: { ...definition, enabled: true },
      },
    ]);
    candidate.resolved = workflowNodeOf(
      { ...definition, enabled: false },
      '@frames/test.workflows.json#candidate',
    );
    expect(await pool.execute({ ...request, completed: first.completed.outputs })).toEqual(first);
    expect(list).toHaveBeenCalledTimes(1);
    const next = await pool.execute({ ...request, runId: 'next' });
    expect(next).toHaveProperty('completed');
    if (!('completed' in next)) {
      throw new Error('Expected the next catalog step to complete');
    }
    const nextValue = decodeStepValue(next.completed.outputs[0]);
    expect(nextValue instanceof Table ? [...nextValue] : nextValue).toEqual([
      {
        Ref: candidate.ref,
        Error: null,
        Name: candidate.name,
        Path: candidate.path,
        FrameId: null,
        Route: null,
        OwnerFrameId: '',
        Local: false,
        Enabled: false,
        Change: null,
        Title: definition.title,
        Description: null,
        GuideBlock: null,
        Kind: 'pipeline',
        Detection: false,
        ObservedRoute: null,
        Stateful: false,
        Scheduled: false,
        Schedule: 'off',
        IntervalMs: null,
        Definition: { ...definition, enabled: false },
      },
    ]);
    expect(list).toHaveBeenCalledTimes(2);
  });

  it('reads the resource catalog in a workflow step', async ({ onTestFinished }) => {
    const lifetime = new AbortController();
    onTestFinished(() => lifetime.abort());
    const path = '@frames/logs/acceleration.resources.json';
    const pool = new InProcessWorkflowExecutorPool({
      host: fixedWorkflowRuntimeHost(createMockDBEngine()),
      workspace: workflowWorkspace({
        listResources: async () => ({
          entries: [
            {
              ref: `${path}#pod_name`,
              name: 'pod_name',
              path,
              fileFrame: {
                frameDocumentId: 'logs',
                routeId: 'logs',
                matchedPath: 'logs',
                frameId: 'logs',
              },
              local: false,
              kind: 'column',
              table: 'logs',
              enabled: false,
              async: false,
              importers: ['logs'],
              definition: {
                enabled: false,
                column: { table: 'logs', expression: "ResourceAttributes['k8s.pod.name']" },
              },
            },
          ],
          errors: new Map(),
        }),
      }),
      services: {
        log: () => {},
        emit: { send: () => {}, available: true },
        http: unavailableHTTPService,
        agentSessions: unavailableAgentSessionService,
        commands: unavailableCommandRunner,
      },
    });
    onTestFinished(() => pool.dispose());

    const result = await pool.execute(
      executionRequest(lifetime.signal, {
        instance: instanceOf(
          {
            ...definition,
            execute: { steps: [{ '@expr/from_resources': {} }] },
          },
          '@frames/test.workflows.json#candidate',
        ),
      }),
    );

    if (!('completed' in result)) {
      throw new Error('Expected the catalog step to complete');
    }
    const value = decodeStepValue(result.completed.outputs[0]);
    expect(value instanceof Table ? [...value] : value).toEqual([
      {
        Ref: `${path}#pod_name`,
        Error: null,
        Name: 'pod_name',
        Path: path,
        FrameId: 'logs',
        Route: 'logs',
        OwnerFrameId: 'logs',
        Local: false,
        Enabled: false,
        Change: null,
        Kind: 'column',
        Table: 'logs',
        Binding: 'logs#logs',
        Async: false,
        Importers: ['logs'],
        Definition: {
          enabled: false,
          column: { table: 'logs', expression: "ResourceAttributes['k8s.pod.name']" },
        },
      },
    ]);
  });

  it.for(['timeout', 'shutdown'] as const)(
    'releases a slot on %s while catalog discovery remains pending',
    async (interruption, { onTestFinished }) => {
      const lifetime = new AbortController();
      onTestFinished(() => lifetime.abort());
      const requested = Promise.withResolvers<void>();
      const listing = Promise.withResolvers<{
        entries: WorkflowEntry[];
        errors: Map<string, Error[]>;
      }>();
      onTestFinished(() => listing.resolve({ entries: [], errors: new Map() }));
      const pool = new InProcessWorkflowExecutorPool({
        host: fixedWorkflowRuntimeHost(createMockDBEngine()),
        workspace: workflowWorkspace({
          listWorkflows: () => {
            requested.resolve();
            return listing.promise;
          },
        }),
        services: {
          log: () => {},
          emit: { send: () => {}, available: true },
          http: unavailableHTTPService,
          agentSessions: unavailableAgentSessionService,
          commands: unavailableCommandRunner,
        },
        concurrency: 1,
      });
      onTestFinished(() => pool.dispose());
      const pending = pool.execute(
        executionRequest(lifetime.signal, {
          instance: instanceOf(
            {
              ...definition,
              timeout: interruption === 'timeout' ? '100ms' : '5s',
              execute: { steps: [{ '@expr/from_workflows': {} }] },
            },
            '@frames/test.workflows.json#candidate',
          ),
        }),
      );
      await requested.promise;
      if (interruption === 'shutdown') {
        lifetime.abort();
      }
      expect(await pending).toMatchObject(
        interruption === 'timeout'
          ? { failed: { stepIndex: 0, error: expect.any(WorkflowRunTimeoutError), outputs: [] } }
          : { aborted: { outputs: [] } },
      );
      const nextLifetime = new AbortController();
      onTestFinished(() => nextLifetime.abort());
      expect(await pool.execute(executionRequest(nextLifetime.signal))).toMatchObject({
        completed: { outputs: [{ value: 1 }] },
      });
    },
  );

  it.for(['delay', 'shutdown'] as const)(
    'excludes runtime binding from the timeout and handles %s',
    async (interruption, { onTestFinished }) => {
      const lifetime = new AbortController();
      onTestFinished(() => lifetime.abort());
      const bound = Promise.withResolvers<void>();
      const binding = Promise.withResolvers<void>();
      onTestFinished(() => binding.resolve());
      // Only the first run's binding waits; the run after it prepares at once.
      let preparations = 0;
      const pool = new InProcessWorkflowExecutorPool({
        workspace: workflowWorkspace({}),
        host: fixedWorkflowRuntimeHost(
          createMockDBEngine({
            discover: async (instance) => {
              if (preparations++ === 0) {
                bound.resolve();
                await binding.promise;
              }
              return instance;
            },
          }),
        ),
        services: {
          log: () => {},
          emit: { send: () => {}, available: true },
          http: unavailableHTTPService,
          agentSessions: unavailableAgentSessionService,
          commands: unavailableCommandRunner,
        },
        concurrency: 1,
      });
      onTestFinished(() => pool.dispose());
      const request = executionRequest(lifetime.signal, {
        instance: instanceOf(
          {
            ...definition,
            timeout: '20ms',
            execute: { steps: [{ '@expr/use': '#value' }] },
            template_sources: [
              {
                file_id: '@frames/test.workflows.json',
                templates: { expressions: { value: { reference: { '@expr/literal': 'pinned' } } } },
              },
            ],
          },
          '@frames/test.workflows.json#candidate',
          await testView(),
        ),
      });
      const pending = pool.execute(request);
      await bound.promise;
      if (interruption === 'shutdown') {
        lifetime.abort();
      } else {
        const clock = vi.spyOn(performance, 'now').mockReturnValue(performance.now() + 1000);
        onTestFinished(() => clock.mockRestore());
        binding.resolve();
      }
      const outcome = await pending;
      expect(outcome).toEqual({
        workflowHash: expect.any(String),
        ...(interruption === 'delay'
          ? { completed: { outputs: [{ value: 'pinned' }] } }
          : { aborted: { outputs: [] } }),
      });
      const nextLifetime = new AbortController();
      onTestFinished(() => nextLifetime.abort());
      expect(await pool.execute(executionRequest(nextLifetime.signal))).toMatchObject({
        completed: { outputs: [{ value: 1 }] },
      });
      binding.resolve();
      expect(
        await pool.execute({
          ...request,
          runId: 'binding-finished',
          signal: nextLifetime.signal,
          instance: instanceOf(
            { ...request.instance.workflow.definition, timeout: '5s' },
            '@frames/test.workflows.json#candidate',
            request.instance.view,
          ),
        }),
      ).toEqual({
        workflowHash: outcome.workflowHash,
        completed: { outputs: [{ value: 'pinned' }] },
      });
    },
  );

  it.for(['delay', 'shutdown'] as const)(
    'excludes pool admission from the timeout and handles %s',
    async (interruption, { onTestFinished }) => {
      const lifetime = new AbortController();
      const queuedLifetime = new AbortController();
      onTestFinished(() => lifetime.abort());
      onTestFinished(() => queuedLifetime.abort());
      const started = Promise.withResolvers<void>();
      const checkpoint = Promise.withResolvers<void>();
      onTestFinished(() => checkpoint.resolve());
      const pool = new InProcessWorkflowExecutorPool({
        workspace: workflowWorkspace({}),
        host: fixedWorkflowRuntimeHost(createMockDBEngine()),
        services: {
          log: () => {},
          emit: { send: () => {}, available: true },
          http: unavailableHTTPService,
          agentSessions: unavailableAgentSessionService,
          commands: unavailableCommandRunner,
        },
        concurrency: 1,
      });
      onTestFinished(() => pool.dispose());
      const first = pool.execute(
        executionRequest(lifetime.signal, {
          onStepCompleted: async () => {
            started.resolve();
            await checkpoint.promise;
          },
        }),
      );
      await started.promise;
      const queuedCheckpoint = vi.fn(async () => {});
      const queued = pool.execute(
        executionRequest(queuedLifetime.signal, {
          runId: 'queued',
          instance: instanceOf(
            {
              ...definition,
              timeout: '20ms',
            },
            '@frames/test.workflows.json#candidate',
          ),
          onStepCompleted: queuedCheckpoint,
        }),
      );
      if (interruption === 'shutdown') {
        queuedLifetime.abort();
      } else {
        const clock = vi.spyOn(performance, 'now').mockReturnValue(performance.now() + 1000);
        onTestFinished(() => clock.mockRestore());
        checkpoint.resolve();
      }
      expect(await queued).toEqual({
        workflowHash: expect.any(String),
        ...(interruption === 'delay'
          ? { completed: { outputs: [{ value: 1 }] } }
          : { aborted: { outputs: [] } }),
      });
      checkpoint.resolve();
      expect(await first).toMatchObject({ completed: { outputs: [{ value: 1 }] } });
      expect(
        await pool.execute(executionRequest(lifetime.signal, { runId: 'next' })),
      ).toMatchObject({
        completed: { outputs: [{ value: 1 }] },
      });
      expect(queuedCheckpoint).toHaveBeenCalledTimes(interruption === 'delay' ? 1 : 0);
    },
  );

  it('starts the execution budget after runtime preparation', async ({ onTestFinished }) => {
    const lifetime = new AbortController();
    onTestFinished(() => lifetime.abort());
    let now = 0;
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => now);
    onTestFinished(() => clock.mockRestore());
    const pool = new InProcessWorkflowExecutorPool({
      workspace: workflowWorkspace({}),
      host: fixedWorkflowRuntimeHost(
        createMockDBEngine({
          discover: async (instance) => {
            now = 100;
            return instance;
          },
        }),
      ),
      services: {
        log: () => {},
        emit: { send: () => {}, available: true },
        http: unavailableHTTPService,
        agentSessions: unavailableAgentSessionService,
        commands: unavailableCommandRunner,
      },
      timeoutMs: 50,
    });
    onTestFinished(() => pool.dispose());
    const checkpoint = vi.fn(async () => {});
    const outcome = await pool.execute({
      runId: 'slow-preparation',
      workflowRef: '@frames/test.workflows.json#one',
      instance: instanceOf(definition, '@frames/test.workflows.json#one', await testView()),
      trigger: { schedule: { occurrence: '2026-09-10T00:00:00.000Z', phaseMs: 0 } },
      window: null,
      state: null,
      completed: [],
      progress: null,
      signal: lifetime.signal,
      onStepCompleted: checkpoint,
      onProgress: async () => {},
    });
    expect(outcome).toEqual({
      workflowHash: expect.any(String),
      completed: { outputs: [{ value: 1 }] },
    });
    expect(checkpoint).toHaveBeenCalledOnce();
  });

  it('prepares one view instance per compilation and scope, and again after a rejection', async ({
    onTestFinished,
  }) => {
    const lifetime = new AbortController();
    onTestFinished(() => lifetime.abort());
    let rejectNext = false;
    const discover = vi.fn(async (instance: ViewInstanceNode) => {
      if (rejectNext) {
        rejectNext = false;
        throw new Error('Catalog unavailable');
      }
      return instance;
    });
    const pool = new InProcessWorkflowExecutorPool({
      workspace: workflowWorkspace({}),
      host: fixedWorkflowRuntimeHost(createMockDBEngine({ discover })),
      services: {
        log: () => {},
        emit: { send: () => {}, available: true },
        http: unavailableHTTPService,
        agentSessions: unavailableAgentSessionService,
        commands: unavailableCommandRunner,
      },
    });
    onTestFinished(() => pool.dispose());
    const [view, other, failing] = await Promise.all([testView(), testView(), testView()]);
    const instances: ParameterizedViewNode[] = [];
    const run = async (runId: string, snapshot: ViewInstanceNode) => {
      const outcome = await pool
        .execute(
          executionRequest(lifetime.signal, {
            runId,
            instance: instanceOf(definition, '@frames/test.workflows.json#one', snapshot),
          }),
        )
        .then(
          (result) => ('completed' in result ? 'completed' : 'not completed'),
          (error: Error) => error.message,
        );
      const bound = discover.mock.calls.at(-1)![0].parameterized;
      const instance = instances.indexOf(bound);
      if (instance === -1) {
        instances.push(bound);
      }
      return { runId, outcome, instance: instance === -1 ? instances.length - 1 : instance };
    };

    const runs = [await run('first', view)];
    // A store that rebuilds its host entry returns a new instance over the same compilation and scope.
    runs.push(
      await run('rebuilt host', new ViewInstanceNode(view.invocation, view.route, TEST_NODE_HOST)),
    );
    runs.push(await run('other compilation', other));
    rejectNext = true;
    runs.push(await run('rejected', failing));
    runs.push(await run('retried', failing));
    expect(runs).toEqual([
      { runId: 'first', outcome: 'completed', instance: 0 },
      { runId: 'rebuilt host', outcome: 'completed', instance: 0 },
      { runId: 'other compilation', outcome: 'completed', instance: 1 },
      { runId: 'rejected', outcome: 'Catalog unavailable', instance: 2 },
      { runId: 'retried', outcome: 'completed', instance: 2 },
    ]);
  });

  it('runs at most `concurrency` pipelines at once and admits the rest in arrival order', async () => {
    const pool = new InProcessWorkflowExecutorPool({
      workspace: workflowWorkspace({}),
      host: fixedWorkflowRuntimeHost(createMockDBEngine()),
      services: {
        log: () => {},
        emit: { send: () => {}, available: true },
        http: unavailableHTTPService,
        agentSessions: unavailableAgentSessionService,
        commands: unavailableCommandRunner,
      },
      concurrency: 2,
      timeoutMs: 5_000,
    });
    const started: string[] = [];
    const barriers = new Map<string, () => void>();
    const execute = (runId: string) =>
      pool.execute({
        runId,
        workflowRef: 'wf#one',
        instance: instanceOf(definition, '@frames/test.workflows.json#one'),
        trigger: { schedule: { occurrence: '2026-08-20T12:00:00.000Z', phaseMs: 0 } },
        window: null,
        state: null,
        completed: [],
        progress: null,
        signal: new AbortController().signal,
        onProgress: async () => {},
        // The callback records when a pipeline starts by checkpointing step 0.
        onStepCompleted: () => {
          started.push(runId);
          return new Promise<void>((resolve) => barriers.set(runId, resolve));
        },
      });

    const runs = ['a', 'b', 'c'].map(execute);
    // The first checkpoint confirms pipeline startup. Allow up to 15 seconds
    // because Vitest's 1-second default can time out on a busy CI machine.
    await vi.waitFor(() => expect(started).toEqual(['a', 'b']), { timeout: 15_000 });
    barriers.get('a')!();
    await vi.waitFor(() => expect(started).toEqual(['a', 'b', 'c']), { timeout: 15_000 });
    barriers.get('b')!();
    barriers.get('c')!();

    const outcomes = await Promise.all(runs);
    expect(outcomes.map((outcome) => 'completed' in outcome)).toEqual([true, true, true]);
    await pool.dispose();
  });

  it('executes trimmed serialized helpers with the same fingerprint as the full definition', async ({
    onTestFinished,
  }) => {
    const lifetime = new AbortController();
    onTestFinished(() => lifetime.abort());
    const pool = new InProcessWorkflowExecutorPool({
      workspace: workflowWorkspace({}),
      host: fixedWorkflowRuntimeHost(createMockDBEngine()),
      services: {
        log: () => {},
        emit: { send: () => {}, available: true },
        http: unavailableHTTPService,
        agentSessions: unavailableAgentSessionService,
        commands: unavailableCommandRunner,
      },
    });
    onTestFinished(() => pool.dispose());
    const pinned: WorkflowDefinition = {
      enabled: true,
      title: 'Pinned inline execution',
      schedule: false,
      execute: { steps: [{ '@expr/use': '@frames/values.templates.json#value' }] },
      template_sources: [
        {
          file_id: '@frames/values.templates.json',
          templates: {
            expressions: {
              value: { reference: { '@expr/use': '#inner' } },
              inner: { reference: { '@expr/literal': 'pinned' } },
              unused: { reference: { '@expr/literal': 'unused' } },
            },
          },
        },
      ],
    };
    const request: WorkflowExecutionRequest = {
      runId: 'pinned-inline',
      workflowRef: '@frames/check.workflows.json#check',
      instance: instanceOf(
        JSON.parse(JSON.stringify(pinned)),
        '@frames/check.workflows.json#check',
      ),
      trigger: { schedule: { occurrence: '2026-08-20T12:00:00.000Z', phaseMs: 0 } },
      window: null,
      state: null,
      completed: [],
      progress: null,
      signal: lifetime.signal,
      onStepCompleted: async () => {},
      onProgress: async () => {},
    };
    const outcome = await pool.execute(request);
    const trimmed = {
      ...pinned,
      template_sources: pinned.template_sources?.map((source) => ({
        ...source,
        templates: {
          expressions: {
            value: source.templates.expressions!.value,
            inner: source.templates.expressions!.inner,
          },
        },
      })),
    };
    expect(trimmed.template_sources?.[0]?.templates.expressions).not.toHaveProperty('unused');
    expect(
      await pool.execute({
        ...request,
        instance: instanceOf(
          JSON.parse(JSON.stringify(trimmed)),
          '@frames/check.workflows.json#check',
        ),
      }),
    ).toEqual(outcome);
    expect(outcome).toEqual({
      workflowHash: expect.any(String),
      completed: { outputs: [{ value: 'pinned' }] },
    });
  });

  it('gives the plan executions of a run a lifetime and disposes it when the run ends', async ({
    onTestFinished,
  }) => {
    const lifetime = new AbortController();
    onTestFinished(() => lifetime.abort());
    const dbEngine = createMockDBEngine();
    const execute = dbEngine.execute;
    const seen: { stack: DisposableStack; disposed: boolean }[] = [];
    dbEngine.execute = (plan, options) => {
      const stack = options!.lifetime!;
      seen.push({ stack, disposed: stack.disposed });
      return execute(plan, options);
    };
    const pool = new InProcessWorkflowExecutorPool({
      host: fixedWorkflowRuntimeHost(dbEngine),
      workspace: workflowWorkspace({}),
      services: {
        log: () => {},
        emit: { send: () => {}, available: true },
        http: unavailableHTTPService,
        agentSessions: unavailableAgentSessionService,
        commands: unavailableCommandRunner,
      },
    });
    onTestFinished(() => pool.dispose());
    const run = (runId: string) =>
      pool.execute(
        executionRequest(lifetime.signal, {
          runId,
          instance: instanceOf(
            {
              ...definition,
              execute: { steps: [{ '@expr/query': { sql: 'SELECT 1 AS x' } }] },
            },
            '@frames/check.workflows.json#check',
          ),
        }),
      );
    expect([await run('first'), await run('second')]).toMatchObject([
      { completed: {} },
      { completed: {} },
    ]);
    expect({
      duringRun: seen.map(({ disposed }) => disposed),
      afterRun: seen.map(({ stack }) => stack.disposed),
      distinct: new Set(seen.map(({ stack }) => stack)).size,
    }).toEqual({ duringRun: [false, false], afterRun: [true, true], distinct: 2 });
  });

  it('builds the detect step and computes the workflow hash once for the occurrences of an instance', async ({
    onTestFinished,
  }) => {
    const lifetime = new AbortController();
    onTestFinished(() => lifetime.abort());
    // The mock engine executes no SQL: the grouped evaluation statement of
    // each occurrence is served this table.
    const evaluation = Table.fromArrays(
      {
        ServiceName: ['checkout'],
        value: [0.2],
        'noemata.internal.alert.present': [1],
        'noemata.internal.alert.enter.critical': [0],
        'noemata.internal.alert.leave.critical': [1],
        'noemata.internal.alert.enter.warning': [1],
        'noemata.internal.alert.leave.warning': [0],
        'noemata.internal.alert.enter.info': [0],
        'noemata.internal.alert.leave.info': [1],
        'noemata.internal.alert.key': ['checkout'],
      },
      {
        types: {
          ServiceName: utf8(),
          value: float64(),
          'noemata.internal.alert.present': float64(),
          'noemata.internal.alert.enter.critical': float64(),
          'noemata.internal.alert.leave.critical': float64(),
          'noemata.internal.alert.enter.warning': float64(),
          'noemata.internal.alert.leave.warning': float64(),
          'noemata.internal.alert.enter.info': float64(),
          'noemata.internal.alert.leave.info': float64(),
          'noemata.internal.alert.key': utf8(),
        },
      },
    );
    const pool = new InProcessWorkflowExecutorPool({
      host: fixedWorkflowRuntimeHost(createMockDBEngine({ query: async () => evaluation })),
      workspace: workflowWorkspace({}),
      services: {
        log: () => {},
        emit: { send: () => {}, available: true },
        http: unavailableHTTPService,
        agentSessions: unavailableAgentSessionService,
        commands: unavailableCommandRunner,
      },
    });
    onTestFinished(() => pool.dispose());
    const instance = instanceOf(
      {
        ...definition,
        execute: {
          threshold: {
            from: 'traces',
            group_by: 'ServiceName',
            value: 'EntryErrorRate',
            alert: {
              levels: { warning: { enter: { above: 0.05 }, leave: { below: 0.03 } } },
              emit: { log: {} },
            },
          },
        },
      },
      '@frames/test.workflows.json#detector',
    );
    const requests = ['first', 'second', 'third'].map((runId, index) => {
      const to = Date.parse('2026-08-30T12:00:00.000Z') + index * 60_000;
      return executionRequest(lifetime.signal, {
        runId,
        workflowRef: instance.workflow.ref,
        instance,
        window: {
          from: new Date(to - 60_000).toISOString(),
          to: new Date(to).toISOString(),
          interval_ms: 60_000,
        },
      });
    });
    const accounting = enableNodeAccounting();
    onTestFinished(disableNodeAccounting);

    const outcomes: string[] = [];
    const hashes = new Set<string>();
    for (const request of requests) {
      const outcome = await pool.execute(request);
      outcomes.push('completed' in outcome ? 'completed' : JSON.stringify(outcome));
      hashes.add(outcome.workflowHash);
    }
    const report = accounting.report();
    expect({
      outcomes,
      hashes: hashes.size,
      constructed: Object.fromEntries(
        ['workflow_instance', 'detection_step'].map((kind) => [
          kind,
          report.totals
            .filter((total) => total.kind === kind)
            .reduce((sum, total) => sum + total.constructions, 0),
        ]),
      ),
      computed: Object.fromEntries(
        report.methods
          .filter(({ className }) => className === 'WorkflowInstanceNode')
          .map(({ method, computed }) => [method, computed] as const)
          .sort(([a], [b]) => a.localeCompare(b)),
      ),
    }).toEqual({
      outcomes: ['completed', 'completed', 'completed'],
      hashes: 1,
      constructed: { workflow_instance: 0, detection_step: 1 },
      computed: { detectStep: 1, workflowHash: 1 },
    });
  });

  it('rejects a non-positive concurrency', () => {
    expect(
      () =>
        new InProcessWorkflowExecutorPool({
          workspace: workflowWorkspace({}),
          host: fixedWorkflowRuntimeHost(createMockDBEngine()),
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
  });
});

/** Builds a workflow request with documents for its template sources. */
function executionRequest(
  signal: AbortSignal,
  overrides: Partial<WorkflowExecutionRequest> = {},
): WorkflowExecutionRequest {
  const request = {
    runId: 'one',
    workflowRef: '@frames/test.workflows.json#one',
    instance: instanceOf(definition, '@frames/test.workflows.json#one'),
    trigger: { schedule: { occurrence: '2026-09-10T00:00:00.000Z', phaseMs: 0 } },
    window: null,
    state: null,
    completed: [],
    progress: null,
    signal,
    onStepCompleted: async () => {},
    onProgress: async () => {},
    ...overrides,
  };
  return request;
}

/** A view instance of the empty view, for the requests of workflows without a host frame. */
const UNHOSTED = emptyViewInstance(TEST_NODE_HOST);

/** The instance on `view` of a workflow resolved as {@link workflowNodeOf} does. */
function instanceOf(
  definition: WorkflowDefinition,
  ref: string,
  view: ViewInstanceNode = UNHOSTED,
): WorkflowInstanceNode {
  return workflowInstanceOf(workflowNodeOf(definition, ref), view);
}

/** A resolved workflow with documents for the definition's template sources. */
function workflowNodeOf(definition: WorkflowDefinition, ref: string): WorkflowNode {
  return WorkflowNode.of(
    definition,
    {
      ref,
      contextDocuments: templateSourceDocuments(definition.template_sources),
    },
    TEST_NODE_HOST,
  );
}

/** Builds a view for the `test` frame, which has no tables. */
function testView(): Promise<ViewInstanceNode> {
  return testWorkflowView('test', { '@frames/test.frame.json': { view: { tables: {} } } });
}
