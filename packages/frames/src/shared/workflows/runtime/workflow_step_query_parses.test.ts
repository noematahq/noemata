import { expect, it } from 'vitest';
import { disableNodeAccounting, enableNodeAccounting } from '@noemata/sql/node_accounting.ts';
import { Table } from '@noemata/table/table.ts';
import { createMockDBEngine } from '../../blocks/nodes/testing/create_mock_db_runtime.ts';
import { frameRuntime } from '../../db/frame_runtime.ts';
import { unavailableHTTPService } from '../../effects/http_service.ts';
import { unavailableAgentSessionService } from '../../effects/agent_session_service.ts';
import { createFrameFixture } from '../../testing/frame_fixture.ts';
import { hostViewInstance, workflowInstanceOf } from '../../testing/workflow_instance.ts';
import { workflowWorkspace } from '../../testing/workflow_workspace.ts';
import type { WorkflowInstanceNode } from '../workflow_instance_node.ts';
import { unavailableCommandRunner } from '../../commands/unavailable_command_runner.ts';
import { runWorkflowPipeline, type WorkflowPipelineOutcome } from './run_pipeline.ts';
import type { WorkflowRunWindow } from './run_window.ts';
import { createWorkflowRegistries } from './workflow_registries.ts';

const WORKFLOWS_FILE = '@frames/host/checks.workflows.json';

/** The evaluation the mock engine returns for the statement of the threshold detection. */
const EVALUATION = Table.fromDocuments([
  {
    service: 'checkout',
    value: 2,
    'noemata.internal.alert.key': 'checkout',
  },
]);

/** A workflow whose one step is `step`. */
function stepWorkflow(step: unknown) {
  return { title: 'Step', enabled: true, schedule: false, execute: { steps: [step] } };
}

/** The window of occurrence `index` of a workflow that runs every five minutes. */
function occurrenceWindow(index: number): WorkflowRunWindow {
  const from = Date.UTC(2026, 0, 1) + index * 300_000;
  return {
    from: new Date(from).toISOString(),
    to: new Date(from + 300_000).toISOString(),
    interval_ms: 300_000,
  };
}

it('parses the SQL text of a query in a workflows file in the first run of an instance only', async ({
  onTestFinished,
}) => {
  const lifetime = new AbortController();
  onTestFinished(() => lifetime.abort());
  const workspace = await createFrameFixture({
    '@frames/host.frame.json': { view: { tables: {} } },
    // The file declares no `templates` key.
    [WORKFLOWS_FILE]: JSON.stringify({
      workflows: {
        string: stepWorkflow({ '@expr/query': 'SELECT 1 AS step_query_string' }),
        sql: stepWorkflow({ '@expr/query': { sql: 'SELECT 2 AS step_query_sql' } }),
        structured: stepWorkflow({
          '@expr/query': {
            select: ['step_query_a + 1 AS b', { as: { c: 'step_query_a * 2' } }],
            from: { '@expr/from_rows': [{ step_query_a: 1 }, { step_query_a: 2 }] },
            where: 'step_query_a > 0',
          },
        }),
        detection: {
          title: 'Detection',
          enabled: true,
          schedule: { every: '5m' },
          execute: {
            threshold: {
              from: {
                '@expr/query': {
                  from: 'step_query_readings',
                  select: ['service', { as: { value: 'step_query_reading * 2' } }],
                  where: 'step_query_reading > 0',
                },
              },
              value: 'value',
              group_by: 'service',
              alert: { levels: { warning: { above: 1 } } },
            },
          },
        },
      },
    }),
  });
  const store = workspace.store();
  onTestFinished(() => store.dispose());
  const { entries, errors } = await store.listWorkflows();
  expect([...errors]).toEqual([]);
  const view = await hostViewInstance(store, WORKFLOWS_FILE);
  const registries = createWorkflowRegistries();
  const engine = createMockDBEngine();
  const detectionEngine = createMockDBEngine({ query: async () => EVALUATION });

  /** Runs occurrence `index` of `instance` and returns its outcome and the number of SQL texts it parsed. */
  const run = async (
    instance: WorkflowInstanceNode,
    index: number,
  ): Promise<{ outcome: WorkflowPipelineOutcome; parses: number }> => {
    const detects = 'detect' in instance.workflow.source.execute;
    const runtime = await frameRuntime(detects ? detectionEngine : engine, instance);
    const accounting = enableNodeAccounting();
    try {
      const outcome = await runWorkflowPipeline({
        runtime,
        runId: `${instance.workflow.ref}/${index}`,
        workspace: workflowWorkspace({}),
        window: detects ? occurrenceWindow(index) : null,
        lookbackLimitMs: null,
        state: null,
        completed: [],
        progress: null,
        services: {
          log: () => {},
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
      const parses = accounting.report().parses.reduce((sum, count) => sum + count.parses, 0);
      return { outcome, parses };
    } finally {
      disableNodeAccounting();
    }
  };

  const parsesByWorkflow: Record<string, { first: boolean; steady: number[] }> = {};
  const outcomes = new Set<string>();
  for (const entry of entries) {
    const instance = workflowInstanceOf(entry.resolved, view);
    const parses: number[] = [];
    for (let index = 0; index < 3; index++) {
      const result = await run(instance, index);
      parses.push(result.parses);
      for (const key of Object.keys(result.outcome)) {
        outcomes.add(key);
      }
    }
    const [first, ...steady] = parses;
    parsesByWorkflow[entry.resolved.ref.slice(WORKFLOWS_FILE.length + 1)] = {
      first: first! > 0,
      steady,
    };
  }

  expect({ outcomes: [...outcomes].sort(), parses: parsesByWorkflow }).toEqual({
    outcomes: ['completed', 'workflowHash'],
    parses: {
      detection: { first: true, steady: [0, 0] },
      sql: { first: true, steady: [0, 0] },
      string: { first: true, steady: [0, 0] },
      structured: { first: true, steady: [0, 0] },
    },
  });
});
