import type { SecretDefinition } from '@noemata/frames-schema/secrets/secret_definition.ts';
import type { PinnedConnector } from '@noemata/frames-schema/connectors/pinned_connector.ts';
import type { WorkflowStepsInput } from '@noemata/frames-schema/workflows/workflow_definition.ts';
import type { SecretResolver } from '@noemata/secrets/shared/secret_resolver.ts';
import type { EffectServices } from '../trigger_context.ts';
import { createHTTPService } from '../http_service.ts';
import { unavailableAgentSessionService } from '../agent_session_service.ts';
import type { DBEngine } from '../../db/db_engine.ts';
import { createMockDBEngine } from '../../blocks/nodes/testing/create_mock_db_runtime.ts';
import { runWorkflowPipeline } from '../../workflows/runtime/run_pipeline.ts';
import { standaloneWorkflowRuntime } from '../../workflows/runtime/testing/standalone_workflow_runtime.ts';
import { createWorkflowRegistries } from '../../workflows/runtime/workflow_registries.ts';
import type { EncodedStepValue } from '../../workflows/runtime/step_value_codec.ts';
import type { HTTPTransport } from '../http_transport.ts';
import type { ContextDocument } from '../../templates/template_registry.ts';
import { workflowWorkspace } from '../../testing/workflow_workspace.ts';
import { workflowNodeWithConnectors } from '../../connectors/testing/pinned_connector_entries.ts';
import { unavailableCommandRunner } from '../../commands/unavailable_command_runner.ts';

export function effectHarness(
  http: HTTPTransport | null,
  db: DBEngine = createMockDBEngine(),
  documents: readonly ContextDocument[] = [],
  secrets: SecretResolver | null = null,
  secretSources: Record<string, SecretDefinition> = {},
  services: EffectServices = {
    http: createHTTPService(http, secrets),
    agentSessions: unavailableAgentSessionService,
    commands: unavailableCommandRunner,
    log: () => {},
    emit: { send: () => {}, available: true },
  },
  connectorSources: Record<string, PinnedConnector> = {},
) {
  const controller = new AbortController();
  const registries = createWorkflowRegistries();
  return {
    controller,
    async run(steps: WorkflowStepsInput, completed: readonly EncodedStepValue[] = []) {
      return runWorkflowPipeline({
        workspace: workflowWorkspace({}),
        runtime: await standaloneWorkflowRuntime(
          db,
          workflowNodeWithConnectors(
            {
              enabled: true,
              title: 'Effect test',
              schedule: false,
              execute: { steps },
              secret_sources: secretSources,
              connector_sources: connectorSources,
            },
            { ref: '@frames/test.workflows.json#test', contextDocuments: documents },
          ),
        ),
        runId: 'test',
        window: null,
        lookbackLimitMs: null,
        state: null,
        services,
        signal: controller.signal,
        completed,
        progress: null,
        onStepCompleted: async () => {},
        onProgress: async () => {},
        registries,
        timeoutMs: 5000,
      });
    },
  };
}
