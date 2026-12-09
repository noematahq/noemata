import { afterEach, assert, expect, it, vi } from 'vitest';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import type { PinnedConnector } from '@noemata/frames-schema/connectors/pinned_connector.ts';
import type { WorkflowDefinition } from '@noemata/frames-schema/workflows/workflow_definition.ts';
import { Table } from '@noemata/table/table.ts';
import { createMockDBEngine } from '../blocks/nodes/testing/create_mock_db_runtime.ts';
import { runWorkflowPipeline } from '../workflows/runtime/run_pipeline.ts';
import { standaloneWorkflowRuntime } from '../workflows/runtime/testing/standalone_workflow_runtime.ts';
import { createWorkflowRegistries } from '../workflows/runtime/workflow_registries.ts';
import { contextDocument, type ContextDocument } from '../templates/template_registry.ts';
import { MergedDocument } from '../document/merged_document.ts';
import { workflowsDocumentKind } from '../workflows/workflows_document_kind.ts';
import { templatesDocumentKind } from '../templates/templates_document_kind.ts';
import { workflowWorkspace } from '../testing/workflow_workspace.ts';
import { workflowNodeWithConnectors } from '../connectors/testing/pinned_connector_entries.ts';
import { unavailableCommandRunner } from '../commands/unavailable_command_runner.ts';
import { createHTTPService } from './http_service.ts';
import { unavailableAgentSessionService } from './agent_session_service.ts';
import type { HTTPTransport } from './http_transport.ts';
import type { EffectLogRecord } from './trigger_context.ts';

const registries = createWorkflowRegistries();
const controllers: AbortController[] = [];
afterEach(() => {
  controllers.splice(0).forEach((controller) => controller.abort());
});

const REF = '@frames/team.connectors.json#ops';

const post: PinnedConnector = {
  path: '@frames/team.connectors.json',
  source_path: '@frames/team.connectors.json',
  enabled: true,
  parameters: {
    type: 'object',
    properties: { credential: { type: 'string', format: 'secret' }, channel: { type: 'string' } },
    required: ['credential'],
    additionalProperties: false,
  },
  params: { credential: { '@expr/secret': '@frames/token.secret.json' }, channel: 'C1' },
  input: {
    type: 'object',
    properties: { text: { type: 'string' } },
    required: ['text'],
    additionalProperties: false,
  },
  execute: {
    '@expr/http': {
      from: { '@expr/from_rows': [{}] },
      method: 'POST',
      url: 'https://example.com/post',
      authentication: { bearer: { '@expr/get': 'credential' } },
      body: { text: { '@expr/handlebars': '{{channel}}:{{text}}' } },
    },
  },
};

/** An operator connector: logs its input. */
const record: PinnedConnector = {
  path: '@frames/team.connectors.json',
  source_path: '@frames/team.connectors.json',
  enabled: true,
  parameters: { type: 'object', properties: {}, additionalProperties: false },
  params: {},
  execute: { '@expr/log': { message: 'delivered' } },
};

function harness(
  connectors: Record<string, PinnedConnector>,
  definition: Partial<WorkflowDefinition>,
  contextDocuments: readonly ContextDocument[] = [],
) {
  const controller = new AbortController();
  controllers.push(controller);
  const logs: EffectLogRecord[] = [];
  const requests: { url: string; body: unknown; authorization: string | null }[] = [];
  const http = vi.fn<HTTPTransport>(async (request) => {
    requests.push({
      url: request.url,
      body: request.body,
      authorization: request.headers.get('authorization'),
    });
    return new Response(null, { status: 204 });
  });
  const run = async () => {
    const engine = createMockDBEngine({ query: async () => Table.fromDocuments([]) });
    return runWorkflowPipeline({
      runtime: await standaloneWorkflowRuntime(
        engine,
        workflowNodeWithConnectors(
          {
            enabled: true,
            title: 'Test',
            schedule: false,
            execute: { steps: [{ '@expr/from_rows': [{ id: 1 }, { id: 2 }] }] },
            connector_sources: connectors,
            secret_sources: {
              '@frames/token.secret.json': { source: { env: { name: 'NOEMATA_SECRET_TOKEN' } } },
            },
            ...definition,
          },
          { ref: '@frames/test.workflows.json#test', contextDocuments },
        ),
      ),
      runId: 'test',
      services: {
        http: createHTTPService(http, { resolve: async () => 'private-token' }),
        agentSessions: unavailableAgentSessionService,
        commands: unavailableCommandRunner,
        log: (entry) => logs.push(entry),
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
    });
  };
  return { run, logs, requests };
}

it('binds configuration parameters and invocation input into the connector body', async () => {
  const h = harness({ [REF]: post }, { then: { ref: REF, params: { text: 'hello' } } });
  const outcome = await h.run();
  assert('completed' in outcome);
  expect(h.requests).toEqual([
    {
      url: 'https://example.com/post',
      body: 'C1:hello',
      authorization: 'Bearer private-token',
    },
  ]);
  expect(h.logs.map(({ input }) => input)).toEqual([
    { branch: 'default', status: 'completed', rows: 2 },
  ]);
});

it('runs an operator connector over the step value as a pipeline step', async () => {
  const h = harness(
    { [REF]: record },
    {
      execute: {
        steps: [{ '@expr/from_rows': [{ id: 1 }] }, { '@expr/connect': REF }],
      },
    },
  );
  const outcome = await h.run();
  assert('completed' in outcome);
  expect(h.logs.map(({ message, input }) => [message, input])).toEqual([
    ['delivered', [{ id: 1 }]],
  ]);
});

it('rejects invocation input the connector does not declare and keeps the branch isolated', async () => {
  const h = harness({ [REF]: post }, { then: { ref: REF, params: { text: 'hi', extra: 1 } } });
  const outcome = await h.run();
  assert('completed' in outcome);
  expect(h.requests).toEqual([]);
  expect(h.logs.map(({ input }) => input)).toEqual([
    { branch: 'default', status: 'failed', rows: 2 },
  ]);
});

it('fails a step that calls a disabled or unpinned connector', async () => {
  const disabled = harness(
    { [REF]: { ...record, enabled: false } },
    { execute: { steps: [{ '@expr/from_rows': [{}] }, { '@expr/connect': REF }] } },
  );
  const outcome = await disabled.run();
  assert('failed' in outcome);
  expect(outcome.failed.error.message).toContain('is disabled');
  const unpinned = harness(
    {},
    { execute: { steps: [{ '@expr/from_rows': [{}] }, { '@expr/connect': REF }] } },
  );
  const missing = await unpinned.run();
  assert('failed' in missing);
  expect(missing.failed.error.message).toContain('is not pinned');
});

it('keeps a connector source and input in the workflow scope while its body uses library helpers', async () => {
  const workflow = MergedDocument.fromText(
    workflowsDocumentKind,
    JSON.stringify({
      workflows: {},
      templates: {
        expressions: {
          rows: { reference: { '@expr/from_rows': [{ id: 42 }] } },
          label: { reference: { '@expr/literal': 'caller' } },
        },
      },
    }),
    { path: '@frames/test.workflows.json', cached: testInterning.cached },
  );
  const library = MergedDocument.fromText(
    templatesDocumentKind,
    JSON.stringify({
      templates: { expressions: { label: { reference: { '@expr/literal': 'library' } } } },
    }),
    { path: '@frames/shared.templates.json', cached: testInterning.cached },
  );
  const h = harness(
    {
      [REF]: {
        ...record,
        source_path: library.path,
        input: { type: 'object', properties: { label: { type: 'string' } }, required: ['label'] },
        execute: { '@expr/log': { message: { '@expr/use': '#label' } } },
      },
    },
    {
      execute: {
        steps: [
          {
            '@expr/connect': {
              from: { '@expr/use': '#rows' },
              ref: REF,
              params: { label: { '@expr/use': '#label' } },
            },
          },
        ],
      },
    },
    [
      contextDocument(workflow.path, workflow.definition.templates, workflow),
      contextDocument(library.path, library.definition.templates, library),
    ],
  );
  const outcome = await h.run();
  assert(
    'completed' in outcome,
    'failed' in outcome ? outcome.failed.error.stack : 'Run did not complete',
  );
  expect(h.logs.map(({ message, input }) => ({ message, input }))).toEqual([
    { message: 'library', input: [{ id: 42 }] },
  ]);
});

it('rejects a pinned connector reaching into the workflow private templates', async () => {
  const workflow = MergedDocument.fromText(
    workflowsDocumentKind,
    JSON.stringify({
      workflows: {},
      templates: { expressions: { secret: { reference: { '@expr/literal': 'private' } } } },
    }),
    { path: '@frames/test.workflows.json', cached: testInterning.cached },
  );
  const h = harness(
    {
      [REF]: {
        ...record,
        execute: { '@expr/use': `${workflow.path}#secret` },
      },
    },
    {
      execute: { steps: [{ '@expr/connect': REF }] },
    },
    [contextDocument(workflow.path, workflow.definition.templates, workflow)],
  );
  const outcome = await h.run();
  assert('failed' in outcome);
  expect(outcome.failed.error.message).toContain('are private to that file');
});
