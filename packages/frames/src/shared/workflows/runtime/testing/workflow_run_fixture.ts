import { unavailableHTTPService } from '../../../effects/http_service.ts';
import { unavailableAgentSessionService } from '../../../effects/agent_session_service.ts';
import { emptyViewInstance } from '../../../view/model/view_instance_node.ts';
import { WorkflowNode } from '../../workflow_node.ts';
import type { WorkflowRunContextValue } from '../run_context.ts';
import { workflowInstanceOf } from '../../../testing/workflow_instance.ts';
import { TEST_NODE_HOST } from '../../../testing/test_node_host.ts';
import { unavailableCommandRunner } from '../../../commands/unavailable_command_runner.ts';

/**
 * A workflow run for tests: the values a run seeds at the engine root, with
 * in-memory stores, discarded log and emit services, no HTTP, and no stored
 * state. The workflow is `@frames/wf.workflows.json#detector` with one step
 * and no host frame. `signal` is never aborted; the run ends with the test's
 * engine.
 */
export function workflowRunFixture(
  overrides: Partial<WorkflowRunContextValue> = {},
): WorkflowRunContextValue {
  return {
    instance: workflowInstanceOf(
      WorkflowNode.of(
        {
          enabled: true,
          title: 'Test workflow',
          schedule: false,
          execute: { steps: [{ '@expr/literal': 1 }] },
        },
        { ref: '@frames/wf.workflows.json#detector', contextDocuments: [] },
        TEST_NODE_HOST,
      ),
      emptyViewInstance(TEST_NODE_HOST),
    ),
    runId: 'run-1',
    intervalMs: 300_000,
    lookbackLimitMs: null,
    store: { get: () => undefined, persist: async () => {} },
    progress: { get: () => null, persist: async () => {} },
    services: {
      log: () => {},
      emit: { send: () => {}, available: true },
      http: unavailableHTTPService,
      agentSessions: unavailableAgentSessionService,
      commands: unavailableCommandRunner,
    },
    state: null,
    signal: new AbortController().signal,
    ...overrides,
  };
}
