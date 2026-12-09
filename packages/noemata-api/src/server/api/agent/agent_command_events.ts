import { readFile } from 'node:fs/promises';
import type { AgentCommandEvent, AgentEvent } from '@noemata/specs/api/agent/agent_events.ts';
import { readAgentActivity } from './agent_activity.ts';
import { agentImageRef, agentTurnFiles, isMissingFileError } from './agent_session_files.ts';
import type { AgentLineParser } from './agent_turn_adapter.ts';

/** A tool call in a turn's events file. */
interface TurnToolUse {
  id: string;
  /** Offset in bytes of the end of the tool call's line. */
  end: number;
}

const NEWLINE = 0x0a;

/** Returns a turn's tool calls in file order, or an empty array when its events file is missing. */
async function readTurnToolUses(
  sessionDir: string,
  turn: number,
  parseLine: AgentLineParser,
): Promise<TurnToolUse[]> {
  let content: Buffer;
  try {
    content = await readFile(agentTurnFiles(sessionDir, turn).events);
  } catch (error) {
    if (isMissingFileError(error)) {
      return [];
    }
    throw error;
  }
  const toolUses: TurnToolUse[] = [];
  let start = 0;
  for (;;) {
    const end = content.indexOf(NEWLINE, start);
    if (end === -1) {
      return toolUses;
    }
    for (const event of parseLine(content.toString('utf8', start, end))) {
      if ('tool_use' in event) {
        toolUses.push({ id: event.tool_use.id, end: end + 1 });
      }
    }
    start = end + 1;
  }
}

/**
 * Returns activity entries as command events, ordered by command start time.
 * Each event names the last tool call in that turn's events file when the
 * command started. Commands started before the first tool call have no event.
 * When `turn` is a number, returns events for that turn only.
 */
export async function readAgentCommandEvents(
  sessionDir: string,
  turn: number | null,
  parseLine: AgentLineParser,
): Promise<AgentCommandEvent[]> {
  const entries = (await readAgentActivity(sessionDir)).filter(
    (entry) => turn === null || entry.turn === turn,
  );
  const turns = [...new Set(entries.map((entry) => entry.turn))];
  const toolUses = new Map(
    await Promise.all(
      turns.map(
        async (index) => [index, await readTurnToolUses(sessionDir, index, parseLine)] as const,
      ),
    ),
  );
  return entries.flatMap((entry) => {
    const toolUse = toolUses
      .get(entry.turn)
      ?.findLast((candidate) => candidate.end <= entry.events_offset);
    if (toolUse === undefined) {
      return [];
    }
    const { image, ...command } = entry.command;
    return [
      {
        command: {
          ...command,
          tool_use_id: toolUse.id,
          ...(image !== undefined && { image: agentImageRef(image) }),
        },
      },
    ];
  });
}

/** Returns `events` with each command event after the tool call that the command names. */
export function insertAgentCommandEvents(
  events: readonly AgentEvent[],
  commands: readonly AgentCommandEvent[],
): AgentEvent[] {
  const byToolUse = Map.groupBy(commands, (event) => event.command.tool_use_id);
  return events.flatMap((event): AgentEvent[] =>
    'tool_use' in event ? [event, ...(byToolUse.get(event.tool_use.id) ?? [])] : [event],
  );
}
