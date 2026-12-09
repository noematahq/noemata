import { createHash } from 'node:crypto';
import { ensureError } from '@noemata/std/error.ts';
import type { AgentProviderId } from '@noemata/specs/model/agent/agent_provider.ts';
import { AgentSessionEffectError } from '@noemata/frames/shared/effects/agent_session_errors.ts';
import type { AgentSessionService } from '@noemata/frames/shared/effects/agent_session_service.ts';
import type { AgentSessions } from './agent_sessions.ts';
import type { EnabledAgent } from './resolve_enabled_agent.ts';

/** RFC 9562 version 5 namespace of the session and message IDs that workflow steps derive. */
const WORKFLOW_SESSION_NAMESPACE = 'b0a0f3a4-6f0b-5c58-9a35-7d3c1f6e2c11';

/** Returns the RFC 9562 version 5 UUID of `name` in {@link WORKFLOW_SESSION_NAMESPACE}. */
function workflowUUID(name: string): string {
  const bytes = createHash('sha1')
    .update(Buffer.from(WORKFLOW_SESSION_NAMESPACE.replaceAll('-', ''), 'hex'))
    .update(name)
    .digest()
    .subarray(0, 16);
  bytes[6] = (bytes[6]! & 0x0f) | 0x50;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/**
 * Starts `@expr/agent_session` requests through the server's agent sessions.
 * The service resolves when every prompt is queued and starts the turns in the
 * background.
 *
 * A session ID derives from the step's idempotency key, driver, model, effort,
 * row position, title, and prompt. `AgentSessions.accept` ignores a message ID
 * already queued or used by a turn. A replay therefore queues no second prompt
 * when the inputs are unchanged. Expressions with the same values in one step
 * or branch share their sessions.
 *
 * After the API server closes, prompts are still queued. Their turns start
 * when a server next starts.
 */
export function createAgentSessionEffectService(options: {
  sessions: Pick<AgentSessions, 'accept' | 'startQueued' | 'keepTitle'>;
  /** Returns the enabled agent of `provider`, or `null` when this server offers none. */
  enabledAgent: (provider: AgentProviderId) => EnabledAgent | null;
}): AgentSessionService {
  const { sessions, enabledAgent } = options;
  return async ({ driver, model, effort, sessions: starts }, context, signal) => {
    signal.throwIfAborted();
    const agent = enabledAgent(driver);
    if (agent === null) {
      throw new AgentSessionEffectError('agent', { driver });
    }
    const queued = await Promise.allSettled(
      starts.map(async ({ prompt, title }, row) => {
        const name = JSON.stringify([
          context.idempotencyKey,
          driver,
          model,
          effort,
          row,
          title,
          prompt,
        ]);
        const sessionId = workflowUUID(`session:${name}`);
        await sessions.accept(
          agent,
          {
            sessionId,
            messageId: workflowUUID(`message:${name}`),
            newSession: true,
            text: prompt,
            model: model ?? undefined,
            effort: effort ?? undefined,
          },
          signal,
        );
        if (title !== null) {
          await sessions.keepTitle(sessionId, title);
        }
        return sessionId;
      }),
    );
    // Prompts queued before a failure stay queued, so their turns start as well.
    sessions.startQueued();
    return queued.map((result) => {
      if (result.status === 'rejected') {
        throw ensureError(result.reason);
      }
      return result.value;
    });
  };
}
