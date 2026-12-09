import type {
  AgentSessionDriverId,
  CodexSessionEffort,
} from '@noemata/frames-schema/effects/agent_session_schema.ts';
import { AgentSessionEffectError } from './agent_session_errors.ts';
import { PreviewStop } from './preview_stop.ts';
import type { TriggerContextValue } from './trigger_context.ts';

/** The first turn of one session: the values rendered for one input row. */
export interface AgentSessionStart {
  prompt: string;
  /** The session's title, or `null` when the agent names the session. */
  title: string | null;
}

/** One session start per input row, in row order. */
export interface AgentSessionOperation {
  driver: AgentSessionDriverId;
  /** Model ID of each first turn, or `null` for the agent's default. */
  model: string | null;
  /** Effort of each first turn, or `null` for the agent's default. */
  effort: CodexSessionEffort | null;
  sessions: readonly AgentSessionStart[];
}

/**
 * Host service for `@expr/agent_session`. Resolves with one session ID per
 * entry of `operation.sessions`, in order, once every first prompt is queued.
 * It does not wait for a turn to start or finish. Rejects when any session
 * cannot be queued; sessions queued before the failure stay queued. A prompt
 * that is not yet queued when `signal` aborts is not queued.
 */
export type AgentSessionService = (
  operation: AgentSessionOperation,
  context: TriggerContextValue,
  signal: AbortSignal,
) => Promise<string[]>;

/** Denies agent sessions on hosts without an agent. */
export const unavailableAgentSessionService: AgentSessionService = async () => {
  throw new AgentSessionEffectError('unavailable');
};

/**
 * Exposes a service before the API server has started. The scheduler receives
 * {@link service} at construction, and the API server calls {@link provide}
 * after startup. The service denies sessions until then. The service remains
 * available during shutdown so the scheduler can finish its workflow runs.
 */
export class AgentSessionServiceSlot {
  #provided: AgentSessionService = unavailableAgentSessionService;

  readonly service: AgentSessionService = (operation, context, signal) =>
    this.#provided(operation, context, signal);

  /** Routes later operations to `service`. */
  provide(service: AgentSessionService): void {
    this.#provided = service;
  }
}

/** Safe report metadata; prompts and titles may contain row data. */
export interface AgentSessionPreview {
  driver: AgentSessionDriverId;
  model: string | null;
  effort: CodexSessionEffort | null;
  /** The number of sessions the step would start. */
  sessions: number;
  /** The UTF-8 size of all prompts together. */
  promptBytes: number;
  runId: string;
  stepIndex: number;
}

/** Reports the sessions a step would start without queueing prompts or assigning session IDs. */
export function createPreviewAgentSessionService(
  report: (preview: AgentSessionPreview) => void,
): AgentSessionService {
  return async ({ driver, model, effort, sessions }, context, signal) => {
    signal.throwIfAborted();
    const encoder = new TextEncoder();
    report({
      driver,
      model,
      effort,
      sessions: sessions.length,
      promptBytes: sessions.reduce(
        (sum, session) => sum + encoder.encode(session.prompt).byteLength,
        0,
      ),
      runId: context.runId,
      stepIndex: context.stepIndex,
    });
    throw new PreviewStop();
  };
}
