import type { AgentEvent, AgentFileChangesEvent } from '@noemata/specs/api/agent/agent_events.ts';

/** The file changes of one ended turn. */
export interface TurnFileChanges {
  /** ID of the prompt that started the turn. */
  message_id: string;
  event: AgentFileChangesEvent;
}

/**
 * Inserts each turn's file changes after its last event in `events`. A turn
 * starts at its user event and ends before the next user event. Changes are
 * omitted when the turn's first message ID is absent from `events`.
 */
export function insertAgentFileChangeEvents(
  events: readonly AgentEvent[],
  changes: readonly TurnFileChanges[],
): AgentEvent[] {
  const byMessage = new Map(changes.map((change) => [change.message_id, change.event]));
  const result: AgentEvent[] = [];
  let pending: AgentFileChangesEvent | undefined;
  for (const event of events) {
    if ('user' in event) {
      if (pending !== undefined) {
        result.push(pending);
      }
      pending = byMessage.get(event.user.prompts[0]?.message_id ?? '');
    }
    result.push(event);
  }
  return pending === undefined ? result : [...result, pending];
}
