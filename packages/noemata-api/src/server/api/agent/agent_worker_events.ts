import type { AgentEvent } from '@noemata/specs/api/agent/agent_events.ts';

/** Keys of the events that the Codex and Pi turn workers write. */
const WORKER_EVENT_KEYS = [
  'system',
  'text',
  'thinking',
  'tool_use',
  'tool_result',
  'usage',
  'context_window',
  'result',
  'error',
  'login_required',
] as const;

/** Reads an event written by a Noemata turn worker; ignores process diagnostics. */
export function workerLineToEvents(line: string): AgentEvent[] {
  try {
    const event: unknown = JSON.parse(line);
    if (
      typeof event === 'object' &&
      event !== null &&
      WORKER_EVENT_KEYS.some((key) => key in event)
    ) {
      return [event as AgentEvent];
    }
  } catch {
    /* Process diagnostics are not events. */
  }
  return [];
}
