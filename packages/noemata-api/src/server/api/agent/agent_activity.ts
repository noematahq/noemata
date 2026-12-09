import { join } from 'node:path';
import type { AgentCommandEvent } from '@noemata/specs/api/agent/agent_events.ts';
import type { AgentImage } from '@noemata/specs/api/agent/agent_image.ts';
import { readOptionalFile } from './agent_session_files.ts';

/** Environment variable that identifies the agent session to the agent and its commands. */
export const NOEMATA_AGENT_SESSION_ID_ENV = 'NOEMATA_AGENT_SESSION_ID';

/** A `noemata` command that the agent ran, before the server finds its tool call. */
export interface AgentCommandActivity extends Omit<
  AgentCommandEvent['command'],
  'tool_use_id' | 'image'
> {
  /** The image file that the command wrote. Absent when the command recorded none. */
  image?: AgentImage;
}

/** One line of a session's activity log. */
export interface AgentActivityEntry {
  /** Time the entry was written, in milliseconds since the epoch. */
  at: number;
  /** Index of the session's latest turn when the command started. */
  turn: number;
  /** Size in bytes of the turn's events file when the command started. */
  events_offset: number;
  command: AgentCommandActivity;
}

/** Returns the path to the session's activity log, which stores one JSON entry per line. */
export function agentActivityFile(sessionDir: string): string {
  return join(sessionDir, 'activity.jsonl');
}

/** Serializes `entry` as one line of an activity log. */
export function serializeAgentActivity(entry: AgentActivityEntry): string {
  return `${JSON.stringify(entry)}\n`;
}

/**
 * Returns one activity entry per command, ordered by command start time. The
 * end entry replaces the start entry when both entries are present.
 */
export async function readAgentActivity(sessionDir: string): Promise<AgentActivityEntry[]> {
  const text = await readOptionalFile(agentActivityFile(sessionDir));
  const entries = new Map<string, AgentActivityEntry>();
  for (const line of text?.split('\n') ?? []) {
    // A process that is still writing can leave a partial last line.
    const entry = parseAgentActivity(line);
    if (entry !== null) {
      entries.set(entry.command.id, entry);
    }
  }
  return [...entries.values()];
}

function parseAgentActivity(line: string): AgentActivityEntry | null {
  if (!line) {
    return null;
  }
  try {
    return JSON.parse(line);
  } catch {
    return null;
  }
}
