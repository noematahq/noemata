import { describe, expect, it } from 'vitest';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import type { WorkflowDefinition } from '@noemata/frames-schema/workflows/workflow_definition.ts';
import { unavailableHTTPService } from '../../effects/http_service.ts';
import { unavailableAgentSessionService } from '../../effects/agent_session_service.ts';
import type { EffectLogRecord } from '../../effects/trigger_context.ts';
import { materializeEmitBatch } from '../../effects/emit_records.ts';
import { contextDocument } from '../../templates/template_registry.ts';
import { MergedDocument } from '../../document/merged_document.ts';
import { templatesDocumentKind } from '../../templates/templates_document_kind.ts';
import { createFrameFixture } from '../../testing/frame_fixture.ts';
import { testWorkflowView } from '../../testing/workflow_view.ts';
import { createMockDBEngine } from '../../blocks/nodes/testing/create_mock_db_runtime.ts';
import { workflowWorkspace } from '../../testing/workflow_workspace.ts';
import { WorkflowNode } from '../workflow_node.ts';
import { emptyViewInstance, type ViewInstanceNode } from '../../view/model/view_instance_node.ts';
import { frameRuntime } from '../../db/frame_runtime.ts';
import { hostViewInstance, workflowInstanceOf } from '../../testing/workflow_instance.ts';
import { TEST_NODE_HOST } from '../../testing/test_node_host.ts';
import { unavailableCommandRunner } from '../../commands/unavailable_command_runner.ts';
import { runWorkflowPipeline } from './run_pipeline.ts';
import { createWorkflowRegistries } from './workflow_registries.ts';

const REF = '@frames/pack/detectors.workflows.json#detector';

const registries = createWorkflowRegistries();

/** The view instance of the runs without a host frame. */
const EMPTY_VIEW = emptyViewInstance(TEST_NODE_HOST);

describe('a run of a workflow instance', () => {
  it('keeps a workflow attachment private when execution comes from a shared template', async ({
    onTestFinished,
  }) => {
    const lifetime = new AbortController();
    onTestFinished(() => lifetime.abort());
    const workspace = await createFrameFixture({
      '@frames/checks.workflows.json': {
        workflows: {
          check: {
            title: 'Check',
            enabled: true,
            schedule: false,
            use: './checks.templates.json#check',
            then: { '@expr/log': { message: { '@expr/use': '#label' } } },
          },
        },
        templates: { expressions: { label: { reference: { '@expr/literal': 'private' } } } },
      },
      '@frames/checks.templates.json': {
        templates: {
          expressions: { rows: { reference: { '@expr/from_rows': [{ id: 7 }] } } },
          workflows: { check: { reference: { execute: { steps: [{ '@expr/use': '#rows' }] } } } },
        },
      },
    });
    const store = workspace.store();
    onTestFinished(() => store.dispose());
    const { entries, errors } = await store.listWorkflows();
    expect([...errors]).toEqual([]);
    const entry = entries[0]!;
    const instance = workflowInstanceOf(entry.resolved, EMPTY_VIEW);
    const logs: EffectLogRecord[] = [];
    const outcome = await runWorkflowPipeline({
      runtime: await frameRuntime(createMockDBEngine(), instance),
      runId: 'private-branch',
      workspace: workflowWorkspace({}),
      window: null,
      lookbackLimitMs: null,
      state: null,
      completed: [],
      progress: null,
      services: {
        log: (entry) => logs.push(entry),
        emit: { send: () => {}, available: true },
        http: unavailableHTTPService,
        agentSessions: unavailableAgentSessionService,
        commands: unavailableCommandRunner,
      },
      signal: lifetime.signal,
      onStepCompleted: async () => {},
      onProgress: async () => {},
      registries,
      timeoutMs: 5_000,
    });
    expect(outcome).toHaveProperty('completed');
    expect(logs.map(({ message, input }) => ({ message, input }))).toEqual([
      { message: 'private', input: [{ id: 7 }] },
      {
        message: 'Branch "default": completed (1 input rows).',
        input: { branch: 'default', status: 'completed', rows: 1 },
      },
    ]);
  });

  it('runs private workflow templates against the pinned helpers with or without a view', async ({
    onTestFinished,
  }) => {
    const lifetime = new AbortController();
    onTestFinished(() => lifetime.abort());
    const workspace = await createFrameFixture({
      '@frames/source.frame.json': { view: { tables: {} } },
      '@frames/source.workflows.json': {
        workflows: {
          check: { title: 'Check', enabled: true, schedule: false, use: { ref: '#check' } },
        },
        templates: {
          expressions: { value: { reference: { '@expr/literal': 'pinned' } } },
          blocks: { label: { reference: { '@block/text': 'Pinned label' } } },
          workflows: { check: { reference: { execute: { steps: [{ '@expr/use': '#value' }] } } } },
        },
      },
    });
    const store = workspace.store();
    onTestFinished(() => store.dispose());
    const { entries, errors } = await store.listWorkflows();
    expect([...errors]).toEqual([]);
    const entry = entries[0]!;
    const view = await hostViewInstance(store, entry.path);
    await workspace.write(entry.path, { workflows: {}, templates: {} });
    const outcomes = await Promise.all(
      [
        { value: 'pinned', currentView: view },
        { value: 'standalone', currentView: EMPTY_VIEW },
      ].map(async ({ value, currentView }) => {
        const instance = workflowInstanceOf(entry.resolved, currentView);
        return runWorkflowPipeline({
          workspace: workflowWorkspace({}),
          runtime: await frameRuntime(createMockDBEngine(), instance),
          runId: value,
          window: null,
          lookbackLimitMs: null,
          state: null,
          services: {
            log: () => {},
            emit: { send: () => {}, available: true },
            http: unavailableHTTPService,
            agentSessions: unavailableAgentSessionService,
            commands: unavailableCommandRunner,
          },
          signal: lifetime.signal,
          completed: [],
          progress: null,
          onStepCompleted: async () => {},
          onProgress: async () => {},
          registries,
          timeoutMs: 5_000,
        });
      }),
    );
    expect(outcomes).toEqual([
      { workflowHash: expect.any(String), completed: { outputs: [{ value: 'pinned' }] } },
      { workflowHash: expect.any(String), completed: { outputs: [{ value: 'pinned' }] } },
    ]);
  });

  it('executes pinned inline helpers after edits while a fresh load uses the edit', async ({
    onTestFinished,
  }) => {
    const lifetime = new AbortController();
    onTestFinished(() => lifetime.abort());
    const helperPath = '@frames/helpers.templates.json';
    const files = await createFrameFixture({
      '@frames/detectors.workflows.json': {
        workflows: {
          check: {
            title: 'Check',
            enabled: true,
            schedule: false,
            execute: { steps: [{ '@expr/use': './helpers.templates.json#value' }] },
          },
        },
      },
      [helperPath]: {
        templates: {
          expressions: { value: { reference: { '@expr/literal': 'pinned' } } },
        },
      },
    });
    const pinnedStore = files.store();
    onTestFinished(() => pinnedStore.dispose());
    const pinned = (await pinnedStore.listWorkflows()).entries[0]!;
    await files.write(helperPath, {
      templates: {
        expressions: { value: { reference: { '@expr/literal': 'edited' } } },
      },
    });
    const freshStore = files.store();
    onTestFinished(() => freshStore.dispose());
    const fresh = (await freshStore.listWorkflows()).entries[0]!;

    const execute = async (entry: typeof pinned) => {
      const instance = workflowInstanceOf(entry.resolved, EMPTY_VIEW);
      return runWorkflowPipeline({
        workspace: workflowWorkspace({}),
        runtime: await frameRuntime(createMockDBEngine(), instance),
        runId: entry.resolved.definition.title,
        window: null,
        lookbackLimitMs: null,
        state: null,
        services: {
          log: () => {},
          emit: { send: () => {}, available: true },
          http: unavailableHTTPService,
          agentSessions: unavailableAgentSessionService,
          commands: unavailableCommandRunner,
        },
        signal: lifetime.signal,
        completed: [],
        progress: null,
        onStepCompleted: async () => {},
        onProgress: async () => {},
        registries,
        timeoutMs: 5_000,
      });
    };

    const outcomes = await Promise.all([execute(pinned), execute(fresh)]);
    expect(outcomes).toEqual([
      { workflowHash: expect.any(String), completed: { outputs: [{ value: 'pinned' }] } },
      { workflowHash: expect.any(String), completed: { outputs: [{ value: 'edited' }] } },
    ]);
  });

  it('pairs the engine with the instance once the engine has discovered the host view', async () => {
    const view = await testWorkflowView('pack', {
      '@frames/pack/index.frame.json': {
        view: { imports: { 'lib/base': { tables: ['spans'] } }, tables: {} },
      },
      '@frames/lib/base.frame.json': {
        view: { tables: { spans: { table: { from: 'physical_spans' } } } },
      },
    });
    const discovered: ViewInstanceNode[] = [];
    const engine = createMockDBEngine({
      discover: async (instance) => {
        // A discovery reads the database, so it settles in a later task.
        await new Promise((resolve) => setTimeout(resolve, 0));
        discovered.push(instance);
        return instance;
      },
    });
    const instance = workflowInstanceOf(
      WorkflowNode.of(
        {
          enabled: true,
          title: 'Check',
          schedule: false,
          execute: { steps: [{ '@expr/literal': 1 }] },
        },
        { ref: REF, contextDocuments: [] },
        TEST_NODE_HOST,
      ),
      view,
    );

    const runtime = await frameRuntime(engine, instance);

    // The runtime adds no object of its own to the instance: its route, state
    // key and documents are the instance's.
    expect({
      engine: runtime.engine === engine,
      frame: runtime.frame === instance,
      discovered: discovered.map((seen) => seen === view),
      relations: [...runtime.frame.view.lowered.relations.keys()],
      stateKey: runtime.frame.stateKey,
    }).toEqual({
      engine: true,
      frame: true,
      discovered: [true],
      relations: ['spans'],
      stateKey: REF,
    });
  });

  it('resolves nested expression uses from the pinned template sources', async ({
    onTestFinished,
  }) => {
    const lifetime = new AbortController();
    onTestFinished(() => lifetime.abort());
    const templateSources: NonNullable<WorkflowDefinition['template_sources']> = [
      {
        file_id: '@frames/values.templates.json',
        templates: {
          expressions: {
            payload: { reference: { '@expr/literal': { status: 'pinned' } } },
          },
        },
      },
    ];
    const contextDocuments = templateSources.map(({ file_id, templates }) => {
      const document = MergedDocument.fromText(
        templatesDocumentKind,
        JSON.stringify({ templates }),
        { path: file_id, cached: testInterning.cached },
      );
      return contextDocument(file_id, document.definition.templates, document);
    });
    const instance = workflowInstanceOf(
      WorkflowNode.of(
        {
          enabled: true,
          title: 'Pinned nested template',
          schedule: false,
          execute: {
            steps: [{ '@expr/use': '@frames/values.templates.json#payload' }],
          },
          template_sources: templateSources,
        },
        { ref: REF, contextDocuments },
        TEST_NODE_HOST,
      ),
      EMPTY_VIEW,
    );
    const outcome = await runWorkflowPipeline({
      workspace: workflowWorkspace({}),
      runtime: await frameRuntime(createMockDBEngine(), instance),
      runId: 'run-1',
      window: null,
      lookbackLimitMs: null,
      state: null,
      services: {
        log: () => {},
        emit: { send: () => {}, available: true },
        http: unavailableHTTPService,
        agentSessions: unavailableAgentSessionService,
        commands: unavailableCommandRunner,
      },
      signal: lifetime.signal,
      completed: [],
      progress: null,
      onStepCompleted: async () => {},
      onProgress: async () => {},
      registries,
      timeoutMs: 5_000,
    });

    expect(outcome).toEqual({
      workflowHash: expect.any(String),
      completed: { outputs: [{ value: { status: 'pinned' } }] },
    });
  });
});

it('emits the hash of pinned transitive helpers and ignores unused template edits', async ({
  onTestFinished,
}) => {
  const lifetime = new AbortController();
  onTestFinished(() => lifetime.abort());
  const load = async (value: number, unused: number) => {
    const workspace = await createFrameFixture({
      '@frames/check.workflows.json': {
        workflows: {
          check: {
            title: 'Check',
            enabled: true,
            schedule: { every: '1m' },
            use: { ref: './library.templates.json#check' },
          },
        },
      },
      '@frames/library.templates.json': {
        templates: {
          workflows: {
            check: {
              reference: {
                execute: {
                  extract: {
                    from: { '@expr/query': { from: { '@expr/use': '#rows' } } },
                    emit: { log: {} },
                  },
                },
              },
            },
          },
          expressions: {
            rows: { reference: { '@expr/use': './values.templates.json#rows' } },
            unused: { reference: { '@expr/literal': unused } },
          },
        },
      },
      '@frames/values.templates.json': {
        templates: {
          expressions: {
            rows: {
              reference: {
                '@expr/data_table': {
                  '@expr/literal': [{ value, Timestamp: '2026-09-07T12:00:00Z' }],
                },
              },
            },
          },
        },
      },
    });
    const store = workspace.store();
    onTestFinished(() => store.dispose());
    const { entries, errors } = await store.listWorkflows();
    expect([...errors]).toEqual([]);
    return entries[0]!;
  };
  const execute = async (entry: Awaited<ReturnType<typeof load>>) => {
    const hashes: string[] = [];
    const instance = workflowInstanceOf(entry.resolved, EMPTY_VIEW);
    const outcome = await runWorkflowPipeline({
      workspace: workflowWorkspace({}),
      runtime: await frameRuntime(createMockDBEngine(), instance),
      runId: 'run-1',
      window: { from: '2026-09-07T11:59:00Z', to: '2026-09-07T12:00:00Z', interval_ms: 60_000 },
      lookbackLimitMs: null,
      state: null,
      completed: [],
      progress: null,
      signal: lifetime.signal,
      services: {
        log: () => {},
        emit: {
          send: (batch) => {
            const { records } = materializeEmitBatch(batch);
            hashes.push(...records.map((record) => record.workflowHash));
          },
          available: true,
        },
        http: unavailableHTTPService,
        agentSessions: unavailableAgentSessionService,
        commands: unavailableCommandRunner,
      },
      onStepCompleted: async () => {},
      onProgress: async () => {},
      registries,
      timeoutMs: 5_000,
    });
    if ('failed' in outcome) {
      throw outcome.failed.error;
    }
    expect(hashes).toHaveLength(1);
    return hashes[0]!;
  };
  const pinned = await load(1, 9);
  const originalHash = await execute(pinned);
  expect(await execute(await load(2, 9))).not.toBe(originalHash);
  expect(await execute(await load(1, 10))).toBe(originalHash);
  expect(await execute(pinned)).toBe(originalHash);
});
