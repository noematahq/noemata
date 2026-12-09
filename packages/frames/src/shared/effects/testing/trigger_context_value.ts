import { unavailableAgentSessionService } from '../agent_session_service.ts';
import { unavailableHTTPService } from '../http_service.ts';
import type { TriggerContextValue } from '../trigger_context.ts';
import { unavailableCommandRunner } from '../../commands/unavailable_command_runner.ts';

/** Builds a trigger context for a step on a host that grants neither HTTP nor agent sessions. */
export function testTriggerContextValue(
  runId: string,
  stepIndex: number,
  signal: AbortSignal,
): TriggerContextValue {
  return {
    http: unavailableHTTPService,
    agentSessions: unavailableAgentSessionService,
    commands: unavailableCommandRunner,
    log: () => {},
    emit: { send: () => {}, available: false },
    secretDefinitions: new Map(),
    connectors: new Map(),
    runId,
    stepIndex,
    workflowRef: '@frames/test.workflows.json#test',
    workflowTitle: 'Test',
    intervalMs: null,
    workflowHash: 'hash',
    workflowFrame: null,
    idempotencyKey: `${runId}/${stepIndex}`,
    signal,
  };
}
