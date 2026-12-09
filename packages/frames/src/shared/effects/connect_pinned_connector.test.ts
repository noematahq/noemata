import { describe, expect, it } from 'vitest';
import type { PinnedConnector } from '@noemata/frames-schema/connectors/pinned_connector.ts';
import type { ConnectorsFileDefinition } from '@noemata/frames-schema/connectors/connectors_file_definition.ts';
import type { TemplatesFileDefinition } from '@noemata/frames-schema/templates/templates_file_definition.ts';
import type { WorkflowStepsInput } from '@noemata/frames-schema/workflows/workflow_definition.ts';
import type { WorkflowsFileDefinition } from '@noemata/frames-schema/workflows/workflows_file_definition.ts';
import { disableNodeAccounting, enableNodeAccounting } from '@noemata/sql/node_accounting.ts';
import { createMockDBEngine } from '../blocks/nodes/testing/create_mock_db_runtime.ts';
import { createFrameFixture } from '../testing/frame_fixture.ts';
import { workflowWorkspace } from '../testing/workflow_workspace.ts';
import { runWorkflow } from '../workflows/runtime/run_workflow.ts';
import { createWorkflowRegistries } from '../workflows/runtime/workflow_registries.ts';
import type { WorkflowEntry } from '../workflows/workflow_entry.ts';
import { hostViewInstance, workflowInstanceOf } from '../testing/workflow_instance.ts';
import type { ViewInstanceNode } from '../view/model/view_instance_node.ts';
import { unavailableCommandRunner } from '../commands/unavailable_command_runner.ts';
import { unavailableHTTPService } from './http_service.ts';
import { unavailableAgentSessionService } from './agent_session_service.ts';
import { effectHarness } from './testing/effect_harness.ts';
import type { EffectLogRecord } from './trigger_context.ts';

const PARAMETERS = {
  type: 'object' as const,
  properties: {
    channel: { type: 'string' as const },
    prefix: { type: 'string' as const, default: 'ops' },
  },
  required: ['channel'],
  additionalProperties: false,
};

const INPUT = {
  type: 'object' as const,
  properties: { text: { type: 'string' as const } },
  required: ['text'],
  additionalProperties: false,
};

/** Logs the configuration values and the call input the body is bound to. */
const EXECUTE = {
  '@expr/log': { message: { '@expr/handlebars': '{{prefix}}/{{channel}}/{{text}}' } },
};

describe('a call of a pinned connector', () => {
  const REF = '@frames/team.connectors.json#ops';
  const post: PinnedConnector = {
    path: '@frames/team.connectors.json',
    source_path: '@frames/providers.templates.json',
    enabled: true,
    parameters: PARAMETERS,
    params: { channel: 'C1' },
    input: INPUT,
    execute: EXECUTE,
  };

  /** The outcome of one run whose second step calls `REF` with `params`, as its status or error message. */
  async function call(
    connectors: Record<string, PinnedConnector>,
    params: Record<string, unknown>,
  ) {
    const logs: EffectLogRecord[] = [];
    const harness = effectHarness(
      null,
      createMockDBEngine(),
      [],
      null,
      {},
      {
        http: unavailableHTTPService,
        agentSessions: unavailableAgentSessionService,
        commands: unavailableCommandRunner,
        log: (record) => logs.push(record),
        emit: { send: () => {}, available: true },
      },
      connectors,
    );
    const steps = [
      { '@expr/from_rows': [{ id: 1 }] },
      { '@expr/connect': { ref: REF, params } },
    ] as unknown as WorkflowStepsInput;
    const outcome = await harness.run(steps);
    harness.controller.abort();
    return {
      outcome:
        'failed' in outcome
          ? outcome.failed.error.message
          : 'completed' in outcome
            ? 'completed'
            : 'other',
      logs: logs.map(({ message }) => message),
    };
  }

  it('binds the configuration parameters with their defaults and the call input', async () => {
    expect(await call({ [REF]: post }, { text: 'hello' })).toEqual({
      outcome: 'completed',
      logs: ['ops/C1/hello'],
    });
  });

  it('reports invalid parameter values and call input when the run binds them', async () => {
    expect({
      configuration: await call(
        { [REF]: { ...post, params: { channel: { '@expr/literal': 5 } } } },
        { text: 'hello' },
      ),
      missingConfiguration: await call({ [REF]: { ...post, params: {} } }, { text: 'hello' }),
      input: await call({ [REF]: post }, { text: 5 }),
      undeclaredInput: await call({ [REF]: post }, { text: 'hello', extra: 1 }),
      missingInput: await call({ [REF]: post }, {}),
      noInputDeclared: await call(
        { [REF]: { ...post, input: undefined, execute: { '@expr/log': { message: 'sent' } } } },
        { text: 'hello' },
      ),
      parameterName: await call(
        {
          [REF]: {
            ...post,
            parameters: {
              type: 'object',
              properties: { _channel: { type: 'string' } },
              additionalProperties: false,
            },
            params: {},
          },
        },
        { text: 'hello' },
      ),
    }).toMatchInlineSnapshot(`
      {
        "configuration": {
          "logs": [],
          "outcome": "Workflow step 1 failed: Input does not match schema:
      	- Property "channel" does not match schema.
      	- Instance type "number" is invalid. Expected "string".",
        },
        "input": {
          "logs": [],
          "outcome": "Workflow step 1 failed: Input does not match schema:
      	- Property "text" does not match schema.
      	- Instance type "number" is invalid. Expected "string".",
        },
        "missingConfiguration": {
          "logs": [],
          "outcome": "Workflow step 1 failed: Input does not match schema:
      	- Instance does not have required property "channel".",
        },
        "missingInput": {
          "logs": [],
          "outcome": "Workflow step 1 failed: Input does not match schema:
      	- Instance does not have required property "text".",
        },
        "noInputDeclared": {
          "logs": [],
          "outcome": "Workflow step 1 failed: Input does not match schema:
      	- Property "text" does not match additional properties schema.
      	- False boolean schema.",
        },
        "parameterName": {
          "logs": [],
          "outcome": "Workflow step 1 failed: Connector template parameter "_channel" must start with a letter and contain only letters, numbers, underscores, or hyphens. Names beginning with "_" are reserved for runtime context.",
        },
        "undeclaredInput": {
          "logs": [],
          "outcome": "Workflow step 1 failed: Input does not match schema:
      	- Property "extra" does not match additional properties schema.
      	- False boolean schema.",
        },
      }
    `);
  });

  it('fails a call of a disabled connector and of a connector that is not pinned', async () => {
    expect({
      disabled: await call({ [REF]: { ...post, enabled: false } }, { text: 'hello' }),
      notPinned: await call({}, { text: 'hello' }),
    }).toMatchInlineSnapshot(`
      {
        "disabled": {
          "logs": [],
          "outcome": "Workflow step 1 failed: Connector "@frames/team.connectors.json#ops": is disabled. Enable it, or remove the call.",
        },
        "notPinned": {
          "logs": [],
          "outcome": "Workflow step 1 failed: Connector "@frames/team.connectors.json#ops": is not pinned with this workflow.",
        },
      }
    `);
  });
});

describe('connectors that the store pins', () => {
  const PROVIDERS: TemplatesFileDefinition = {
    templates: {
      connectors: {
        post: {
          partial: {
            parameters: PARAMETERS,
            template: { description: 'Logs a message.', input: INPUT, execute: EXECUTE },
          },
        },
      },
    },
  };
  const use = (channel: unknown) => ({
    ref: './providers.templates.json#post',
    params: { channel },
  });
  const TEAM: ConnectorsFileDefinition = {
    connectors: {
      ops: { enabled: true, use: use('C1') },
      dev: { enabled: true, use: use('C2') },
      muted: { enabled: false, use: use('C3') },
    },
  };
  const workflow = (connector: string, text: unknown) => ({
    title: connector,
    enabled: true,
    schedule: false as const,
    execute: {
      steps: [
        { '@expr/from_rows': [{ id: 1 }] },
        { '@expr/connect': { ref: `./team.connectors.json#${connector}`, params: { text } } },
      ],
    },
  });
  const files = (workflows: Record<string, ReturnType<typeof workflow>>) =>
    createFrameFixture({
      '@frames/providers.templates.json': PROVIDERS,
      '@frames/team.connectors.json': TEAM,
      '@frames/checks.workflows.json': { workflows } as unknown as WorkflowsFileDefinition,
    });

  /** Runs `entry` once on the mock engine and returns its status or error message, and its logs. */
  async function run(entry: WorkflowEntry, view: ViewInstanceNode) {
    const logs: (string | null)[] = [];
    const lifetime = new AbortController();
    const outcome = await runWorkflow(workflowInstanceOf(entry.resolved, view), {
      runId: `run-${entry.name}`,
      window: null,
      state: null,
      completed: [],
      progress: null,
      onStepCompleted: async () => {},
      onProgress: async () => {},
      signal: lifetime.signal,
      timeoutMs: 5_000,
      lookbackLimitMs: null,
      engine: createMockDBEngine(),
      services: {
        http: unavailableHTTPService,
        agentSessions: unavailableAgentSessionService,
        commands: unavailableCommandRunner,
        log: (record) => logs.push(record.message),
        emit: { send: () => {}, available: true },
      },
      workspace: workflowWorkspace({}),
      registries: createWorkflowRegistries(),
    });
    lifetime.abort();
    return {
      outcome:
        'failed' in outcome
          ? outcome.failed.error.message
          : 'completed' in outcome
            ? 'completed'
            : 'other',
      logs,
    };
  }

  it('reports a disabled connector when the workflows file loads and invalid input when the run binds it', async () => {
    const fixture = await files({
      sends: workflow('ops', 'hello'),
      invalid: workflow('ops', 5),
      disabled: workflow('muted', 'hello'),
      missing: workflow('absent', 'hello'),
    });
    const store = fixture.store({ schemaValidation: false });
    try {
      const listing = await store.listWorkflows();
      const view = await hostViewInstance(store, '@frames/checks.workflows.json');
      const byName = new Map(listing.entries.map((entry) => [entry.name, entry]));
      expect({
        loaded: [...byName.keys()].sort(),
        loadErrors: [...listing.errors].map(([path, errors]) => [
          path,
          errors.map((error) => error.message).sort(),
        ]),
        sends: await run(byName.get('sends')!, view),
        invalid: await run(byName.get('invalid')!, view),
      }).toMatchInlineSnapshot(`
        {
          "invalid": {
            "logs": [],
            "outcome": "Workflow step 1 failed: Input does not match schema:
        	- Property "text" does not match schema.
        	- Instance type "number" is invalid. Expected "string".",
          },
          "loadErrors": [
            [
              "@frames/checks.workflows.json",
              [
                "Connector "@frames/team.connectors.json#absent": connectors file "@frames/team.connectors.json" has no entry "absent".",
                "Connector "@frames/team.connectors.json#muted": is disabled. Enable it, or remove the call.",
              ],
            ],
          ],
          "loaded": [
            "invalid",
            "sends",
          ],
          "sends": {
            "logs": [
              "ops/C1/hello",
            ],
            "outcome": "completed",
          },
        }
      `);
    } finally {
      store.dispose();
    }
  });

  it('prepares the validators of a connector template once for two workflows and two runs of each', async ({
    onTestFinished,
  }) => {
    const fixture = await files({
      first: workflow('ops', 'one'),
      second: workflow('dev', 'two'),
    });
    const store = fixture.store({ schemaValidation: false });
    onTestFinished(() => store.dispose());
    const { entries, errors } = await store.listWorkflows();
    expect([...errors]).toEqual([]);
    const view = await hostViewInstance(store, '@frames/checks.workflows.json');
    const [first, second] = ['first', 'second'].map((name) =>
      entries.find((entry) => entry.name === name)!,
    );
    const pinned = (entry: WorkflowEntry, connector: string) =>
      entry.resolved.connectors.get(`@frames/team.connectors.json#${connector}`)!;
    const accounting = enableNodeAccounting();
    onTestFinished(disableNodeAccounting);

    const runs = [];
    for (const entry of [first!, second!, first!, second!]) {
      runs.push(await run(entry, view));
    }
    const prepared = Object.fromEntries(
      accounting
        .report()
        .methods.filter(
          ({ method }) => method === 'preparedParameters' || method === 'preparedInput',
        )
        .map(({ className, method, calls, computed }) => [
          `${className}.${method}`,
          { calls, computed },
        ]),
    );
    expect({
      runs,
      template: pinned(first!, 'ops').parameterized === pinned(second!, 'dev').parameterized,
      body: pinned(first!, 'ops').body === pinned(second!, 'dev').body,
      prepared,
    }).toEqual({
      runs: [
        { outcome: 'completed', logs: ['ops/C1/one'] },
        { outcome: 'completed', logs: ['ops/C2/two'] },
        { outcome: 'completed', logs: ['ops/C1/one'] },
        { outcome: 'completed', logs: ['ops/C2/two'] },
      ],
      template: true,
      body: true,
      prepared: {
        'ConnectorDefinitionNode.preparedInput': { calls: 4, computed: 1 },
        'ParameterizedConnectorDefinitionNode.preparedParameters': { calls: 4, computed: 1 },
      },
    });
  });
});
