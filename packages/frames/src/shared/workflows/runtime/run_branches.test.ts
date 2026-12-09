import { afterEach, assert, expect, it, vi } from 'vitest';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import { withAbort } from '@noemata/std/abort.ts';
import type {
  WorkflowBranches,
  WorkflowThen,
} from '@noemata/frames-schema/workflows/workflow_then.ts';
import { Table } from '@noemata/table/table.ts';
import type { WorkflowDefinition } from '@noemata/frames-schema/workflows/workflow_definition.ts';
import {
  createHTTPService,
  createPreviewHTTPService,
  unavailableHTTPService,
} from '../../effects/http_service.ts';
import { unavailableAgentSessionService } from '../../effects/agent_session_service.ts';
import { createMockDBEngine } from '../../blocks/nodes/testing/create_mock_db_runtime.ts';
import type { EffectLogRecord, TriggerContextValue } from '../../effects/trigger_context.ts';
import type { HTTPTransport } from '../../effects/http_transport.ts';
import { MergedDocument } from '../../document/merged_document.ts';
import { templatesDocumentKind } from '../../templates/templates_document_kind.ts';
import { workflowWorkspace } from '../../testing/workflow_workspace.ts';
import { WorkflowNode } from '../workflow_node.ts';
import { Context } from '../../blocks/runtime/context/context.ts';
import { compilingNodeContext } from '../../blocks/runtime/expressions/compiling_node_context.ts';
import { untrackedExecutions } from '../../blocks/runtime/expressions/execution_tracker.ts';
import { createExpressionEnvironment } from '../../blocks/runtime/expressions/expression_environment.ts';
import { evaluateBothWays } from '../../blocks/nodes/testing/evaluate_both_ways.ts';
import { KeyedSlots } from '../../blocks/util/keyed_slots.ts';
import { standaloneStages } from '../../blocks/nodes/testing/standalone_stages.ts';
import { UpdateBatch } from '../../blocks/runtime/expressions/update_batch.ts';
import { TEST_NODE_HOST } from '../../testing/test_node_host.ts';
import { unavailableCommandRunner } from '../../commands/unavailable_command_runner.ts';
import { createWorkflowRegistries } from './workflow_registries.ts';
import {
  exportedRunState,
  runWorkflowPipeline,
  type RunWorkflowPipelineOptions,
} from './run_pipeline.ts';
import { runBranches } from './run_branches.ts';
import { standaloneWorkflowRuntime } from './testing/standalone_workflow_runtime.ts';

const registries = createWorkflowRegistries();
const controllers: AbortController[] = [];
afterEach(() => {
  controllers.splice(0).forEach((controller) => controller.abort());
});

async function harness() {
  const controller = new AbortController();
  controllers.push(controller);
  const document = MergedDocument.fromText(
    templatesDocumentKind,
    JSON.stringify({
      templates: {
        expressions: {
          record: { reference: { '@expr/log': { message: 'delivered' } } },
          scoped: {
            reference: {
              '@expr/context': {
                extend: {},
                expression: { '@expr/use': '@frames/actions.templates.json#record' },
              },
            },
          },
          send: {
            reference: {
              '@expr/http': {
                url: 'https://example.com',
                authentication: { bearer: { '@expr/secret': './token.secret.json' } },
              },
            },
          },
          fail: { reference: { '@expr/assert': { error: "'private provider response'" } } },
        },
      },
    }),
    { path: '@frames/actions.templates.json', cached: testInterning.cached },
  );
  const logs: EffectLogRecord[] = [];
  const http = vi.fn<HTTPTransport>(async () => new Response(null, { status: 204 }));
  const resolve = vi.fn(async () => 'private-token');
  let evaluation = Table.fromDocuments([]);
  const contextDocuments = [
    { fileId: document.path, templates: document.definition.templates, document },
  ];
  const engine = createMockDBEngine({ query: async () => evaluation });
  const options: RunWorkflowPipelineOptions = {
    runtime: await standaloneWorkflowRuntime(
      engine,
      WorkflowNode.of(
        {
          enabled: true,
          title: 'Test',
          schedule: false,
          execute: { steps: [{ '@expr/from_rows': [{ id: 1 }, { id: 2 }] }] },
        },
        { ref: '@frames/test.workflows.json#test', contextDocuments },
        TEST_NODE_HOST,
      ),
    ),
    runId: 'test',
    services: {
      http: createHTTPService(http, { resolve }),
      agentSessions: unavailableAgentSessionService,
      commands: unavailableCommandRunner,
      log: (record) => logs.push(record),
      emit: { send: () => {}, available: true },
    },
    window: null,
    lookbackLimitMs: null,
    workspace: workflowWorkspace({}),
    signal: controller.signal,
    completed: [],
    progress: null,
    state: null,
    onStepCompleted: async () => {},
    onProgress: async () => {},
    registries,
    timeoutMs: 5000,
  };
  return {
    logs,
    http,
    resolve,
    options,
    controller,
    contextDocuments,
    run: async (workflow: WorkflowNode = options.runtime.frame.workflow) =>
      runWorkflowPipeline({
        ...options,
        runtime: await standaloneWorkflowRuntime(engine, workflow),
      }),
    evaluate: (table: Table) => {
      evaluation = table;
    },
  };
}

it('isolates failed destinations, filters batches, and skips checkpointed deliveries', async () => {
  const h = await harness();
  h.options.runtime.frame.workflow.definition.then = {
    broken: {
      '@expr/pipeline': { steps: [{ '@expr/use': '@frames/actions.templates.json#fail' }] },
    },
    selected: {
      '@expr/pipeline': {
        steps: [
          { '@expr/query': { where: 'id = 2' } },
          { '@expr/use': { ref: '@frames/actions.templates.json#record' } },
        ],
      },
    },
    empty: {
      '@expr/pipeline': {
        steps: [
          { '@expr/query': { where: 'id > 2' } },
          { '@expr/use': { ref: '@frames/actions.templates.json#send' } },
        ],
      },
    },
  };
  const outcome = await h.run();
  assert('completed' in outcome, JSON.stringify(outcome));
  expect(h.logs.map(({ message, input }) => ({ message, input }))).toEqual(
    expect.arrayContaining([
      { message: 'delivered', input: [{ id: 2 }] },
      {
        message: 'Branch "broken": failed (2 input rows).',
        input: { branch: 'broken', status: 'failed', rows: 2 },
      },
    ]),
  );
  expect(JSON.stringify(h.logs)).not.toContain('private provider response');
  expect(h.http).not.toHaveBeenCalled();
  h.options.completed = outcome.completed.outputs;
  const count = h.logs.length;
  assert('completed' in (await h.run()));
  expect(h.logs).toHaveLength(count);
});

it('previews a filtered branch without resolving secrets', async () => {
  const h = await harness();
  h.options.services.http = createPreviewHTTPService(() => {});
  h.options.runtime.frame.workflow.definition.then = {
    notify: {
      '@expr/pipeline': {
        steps: [
          { '@expr/query': { where: 'id = 1' } },
          {
            '@expr/use': {
              ref: '@frames/actions.templates.json#send',
            },
          },
        ],
      },
    },
  };
  assert('completed' in (await h.run()));
  expect(h.logs.map(({ input }) => input)).toEqual([
    { branch: 'notify', status: 'preview', rows: 2 },
  ]);
  expect(h.http).not.toHaveBeenCalled();
  expect(h.resolve).not.toHaveBeenCalled();
});

it('resolves pinned secrets for attachments and discards their response values', async () => {
  const h = await harness();
  h.options.runtime.frame.workflow.definition.then = {
    notify: {
      '@expr/pipeline': { steps: [{ '@expr/use': '@frames/actions.templates.json#send' }] },
    },
  };
  h.options.runtime.frame.workflow.definition.secret_sources = {
    '@frames/token.secret.json': { source: { env: { name: 'NOEMATA_SECRET_TOKEN' } } },
  };
  const outcome = await h.run();
  assert('completed' in outcome);
  expect(h.http).toHaveBeenCalledTimes(1);
  expect(h.http.mock.calls[0]![0].headers.get('authorization')).toBe('Bearer private-token');
  expect(JSON.stringify(outcome)).not.toContain('private-token');
});

it('uses detector attachments over same-name workflow attachments', async () => {
  const h = await harness();
  h.options.window = {
    from: '2026-08-30T11:59:00Z',
    to: '2026-08-30T12:00:00Z',
    interval_ms: 60000,
  };
  h.evaluate(Table.fromDocuments([{ id: 1 }]));
  const outcome = await h.run(
    WorkflowNode.of(
      {
        enabled: true,
        title: 'Extract',
        schedule: false,
        then: {
          notify: {
            '@expr/pipeline': { steps: [{ '@expr/use': '@frames/actions.templates.json#fail' }] },
          },
        },
        execute: {
          extract: {
            from: 'events',
            emit: false,
            then: {
              notify: {
                '@expr/pipeline': {
                  steps: [{ '@expr/use': '@frames/actions.templates.json#record' }],
                },
              },
            },
          },
        },
      },
      { ref: '@frames/test.workflows.json#test', contextDocuments: h.contextDocuments },
      TEST_NODE_HOST,
    ),
  );
  assert('completed' in outcome);
  expect(h.logs.map(({ message }) => message)).toEqual([
    'delivered',
    'Branch "notify": completed (1 input rows).',
  ]);
});

it('propagates cancellation to in-flight delivery and does not checkpoint the dispatch', async () => {
  const h = await harness();
  h.options.runtime.frame.workflow.definition.then = {
    notify: {
      '@expr/pipeline': { steps: [{ '@expr/use': '@frames/actions.templates.json#send' }] },
    },
  };
  h.options.runtime.frame.workflow.definition.secret_sources = {
    '@frames/token.secret.json': { source: { env: { name: 'NOEMATA_SECRET_TOKEN' } } },
  };
  const started = Promise.withResolvers<AbortSignal>();
  h.options.services.http = createHTTPService(
    async (_request, signal) => {
      started.resolve(signal);
      return withAbort(new Promise<Response>(() => {}), signal);
    },
    { resolve: h.resolve },
  );
  const pending = h.run();
  const signal = await started.promise;
  h.controller.abort();
  const outcome = await pending;
  assert('aborted' in outcome);
  expect({
    cancelled: signal.aborted,
    checkpoints: outcome.aborted.outputs.length,
    reports: h.logs,
  }).toEqual({ cancelled: true, checkpoints: 1, reports: [] });
});

it('starts detector emit alongside then and waits for the branch without awaiting emit delivery', async () => {
  const h = await harness();
  h.options.window = {
    from: '2026-08-30T11:59:00Z',
    to: '2026-08-30T12:00:00Z',
    interval_ms: 60000,
  };
  h.evaluate(Table.fromDocuments([{ id: 1 }]));
  const started = Promise.withResolvers<void>();
  const response = Promise.withResolvers<Response>();
  const emitted = vi.fn();
  h.options.services.emit.send = emitted;
  h.options.services.http = createHTTPService(async (_request, signal) => {
    started.resolve();
    return withAbort(response.promise, signal);
  }, null);
  let completed = false;
  const run = h
    .run(
      WorkflowNode.of(
        {
          enabled: true,
          title: 'Extract',
          schedule: false,
          execute: {
            extract: {
              from: 'events',
              emit: { log: { body: { literal: 'finding' } } },
              then: {
                notify: {
                  '@expr/pipeline': { steps: [{ '@expr/http': { url: 'https://example.com' } }] },
                },
              },
            },
          },
        },
        { ref: '@frames/test.workflows.json#test', contextDocuments: h.contextDocuments },
        TEST_NODE_HOST,
      ),
    )
    .then((result) => {
      completed = true;
      return result;
    });
  await started.promise;
  expect({ emitted: emitted.mock.calls.length, completed }).toEqual({
    emitted: 1,
    completed: false,
  });
  response.resolve(new Response(null, { status: 204 }));
  assert('completed' in (await run));
});

it('continues independent branches when HTTP preview stops a dependent pipeline', async () => {
  const h = await harness();
  const requests = vi.fn();
  h.options.services.http = createPreviewHTTPService(requests);
  h.options.runtime.frame.workflow.definition.then = {
    send: {
      '@expr/pipeline': {
        steps: [
          { '@expr/http': { url: 'https://example.com' } },
          { '@expr/log': { message: 'requires response' } },
        ],
      },
    },
    sibling: { '@expr/pipeline': { steps: [{ '@expr/log': { message: 'independent' } }] } },
  };
  assert('completed' in (await h.run()));
  expect({ requests: requests.mock.calls.length, messages: h.logs.map((x) => x.message) }).toEqual({
    requests: 1,
    messages: expect.arrayContaining(['independent', 'Branch "send": preview (2 input rows).']),
  });
  expect(h.logs.some((x) => x.message === 'requires response')).toBe(false);
});

it('advances alert state after branch failure and runs then again without requiring a transition', async () => {
  const h = await harness();
  h.options.window = {
    from: '2026-08-30T11:59:00Z',
    to: '2026-08-30T12:00:00Z',
    interval_ms: 60000,
  };
  h.evaluate(
    Table.fromDocuments([
      {
        service: 'checkout',
        value: 2,
        'noemata.internal.alert.key': 'checkout',
      },
    ]),
  );
  const definition: WorkflowDefinition = {
    enabled: true,
    title: 'Alert',
    schedule: false,
    execute: {
      threshold: {
        from: 'readings',
        value: 'value',
        group_by: 'service',
        emit: false,
        alert: { levels: { warning: { above: 1 } }, emit: false },
      },
    },
    then: {
      notify: {
        '@expr/pipeline': { steps: [{ '@expr/use': '@frames/actions.templates.json#send' }] },
      },
    },
  };
  const first = await h.run(
    WorkflowNode.of(
      definition,
      {
        ref: '@frames/actions.templates.json#send',
        contextDocuments: h.contextDocuments,
      },
      TEST_NODE_HOST,
    ),
  );
  assert('completed' in first);
  h.options.state = exportedRunState(null, first.completed.outputs);
  expect(h.options.state).not.toBeNull();
  expect(h.logs.map((x) => x.input)).toEqual([{ branch: 'notify', status: 'failed', rows: 1 }]);
  definition.then = {
    notify: {
      '@expr/pipeline': { steps: [{ '@expr/use': '@frames/actions.templates.json#record' }] },
    },
  };
  const second = await h.run(
    WorkflowNode.of(
      definition,
      {
        ref: '@frames/actions.templates.json#record',
        contextDocuments: h.contextDocuments,
      },
      TEST_NODE_HOST,
    ),
  );
  assert('completed' in second);
  expect(second.workflowHash).toBe(first.workflowHash);
  expect(h.logs.filter((x) => x.message === 'delivered').map((x) => x.input)).toEqual([
    [expect.objectContaining({ service: 'checkout', detection_kind: 'threshold' })],
  ]);
});

it.each([
  '@frames/actions.templates.json#record',
  '@frames/actions.templates.json#scoped',
  { ref: '@frames/actions.templates.json#record' },
  { '@expr/use': '@frames/actions.templates.json#record' },
  { '@expr/log': { message: 'delivered' } },
] satisfies WorkflowThen[])(
  'runs a single connection over the preceding value: %j',
  async (then) => {
    const h = await harness();
    h.options.runtime.frame.workflow.definition.then = then;
    const outcome = await h.run();
    assert('completed' in outcome);
    expect(h.logs.map(({ message, input }) => ({ message, input }))).toEqual([
      { message: 'delivered', input: [{ id: 1 }, { id: 2 }] },
      {
        message: 'Branch "default": completed (2 input rows).',
        input: { branch: 'default', status: 'completed', rows: 2 },
      },
    ]);
  },
);

it('runs standalone expressions and scoped operators without replacing the workflow result', async () => {
  const h = await harness();
  h.options.runtime.frame.workflow.definition.then = {
    standalone: { '@expr/literal': 'independent' },
    scope: {
      '@expr/set_context': { entries: { selected: { '@expr/query': { where: 'id = 1' } } } },
    },
  };
  const outcome = await h.run();
  assert('completed' in outcome);
  expect(outcome.completed.outputs.at(-1)).toEqual(outcome.completed.outputs[0]);
  expect(h.logs.map(({ input }) => input)).toEqual([
    { branch: 'standalone', status: 'completed', rows: 2 },
    { branch: 'scope', status: 'completed', rows: 2 },
  ]);
});

it('assigns each branch a distinct idempotency key', async () => {
  const h = await harness();
  const keys: string[] = [];
  h.options.services.agentSessions = async ({ sessions }, context) => {
    keys.push(context.idempotencyKey);
    return sessions.map((_, row) => `session-${row}`);
  };
  const start = { '@expr/agent_session': { claude_code: { prompt: 'Investigate.' } } };
  h.options.runtime.frame.workflow.definition.then = { first: start, second: start };
  assert('completed' in (await h.run()));
  expect(keys.sort()).toEqual(['test/1/then:first', 'test/1/then:second']);
});

it('runBranches gives the same value and branch logs through the stream and evaluate()', async () => {
  await Promise.all(
    ['@expr/literal', '@expr/data_table'].map((type) => registries.compiler.get(type)),
  );
  const env = createExpressionEnvironment({
    batch: new UpdateBatch(),
    context: new Context(),
    registry: registries.compiler,
    executions: untrackedExecutions,
    telemetry: compilingNodeContext('test'),
  });
  const reads: unknown[][] = [];
  const value = Table.fromDocuments([{ id: 1 }]);
  const outcome = await evaluateBothWays(
    () => {
      const logs: unknown[] = [];
      reads.push(logs);
      const lifetime = new AbortController();
      const trigger: TriggerContextValue = {
        log: (record) => logs.push(record.input),
        emit: { send: () => {}, available: true },
        http: unavailableHTTPService,
        agentSessions: unavailableAgentSessionService,
        commands: unavailableCommandRunner,
        secretDefinitions: new Map(),
        connectors: new Map(),
        runId: 'run-1',
        stepIndex: 0,
        workflowRef: '@frames/test.workflows.json#test',
        workflowTitle: 'Test',
        intervalMs: null,
        workflowHash: 'h'.repeat(64),
        workflowFrame: null,
        idempotencyKey: 'run-1/0',
        signal: lifetime.signal,
      };
      const stages = standaloneStages();
      const slots = new KeyedSlots(env);
      return {
        source: runBranches(
          stages,
          {
            ok: { '@expr/literal': 1 },
            broken: { '@expr/data_table': { '@expr/literal': Symbol('not a table') } },
          } as unknown as WorkflowBranches,
          value,
          { '@expr/literal': value },
          slots,
          env,
          trigger,
        ),
        dispose: () => {
          slots.dispose();
          stages.dispose();
          lifetime.abort();
        },
      };
    },
    (result) => result === value,
  );
  expect({ outcome, reads }).toEqual({
    outcome: { value: true },
    reads: [
      [
        { branch: 'ok', status: 'completed', rows: 1 },
        { branch: 'broken', status: 'failed', rows: 1 },
      ],
      [
        { branch: 'ok', status: 'completed', rows: 1 },
        { branch: 'broken', status: 'failed', rows: 1 },
      ],
    ],
  });
});
