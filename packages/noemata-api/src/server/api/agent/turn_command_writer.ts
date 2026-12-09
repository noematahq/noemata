import { stat } from 'node:fs/promises';
import type { AgentEvent } from '@noemata/specs/api/agent/agent_events.ts';
import type { AgentLineParser } from './agent_turn_adapter.ts';
import { agentActivityFile } from './agent_activity.ts';
import { readAgentCommandEvents } from './agent_command_events.ts';

/** Writes the command events of one turn while the turn's events are followed. */
export class TurnCommandWriter {
  readonly #sessionDir: string;
  readonly #turn: number;
  readonly #parseLine: AgentLineParser;
  readonly #write: (event: AgentEvent) => void;
  /** Tool calls already written to the stream. */
  readonly #toolUses = new Set<string>();
  /** The last event written for each command ID, serialized. */
  readonly #written = new Map<string, string>();
  /**
   * Size of the activity log at the last read, or -1 when a tool call was
   * written since. A command waits for its tool call, so the log is read again.
   */
  #size = 0;

  constructor(
    sessionDir: string,
    turn: number,
    parseLine: AgentLineParser,
    write: (event: AgentEvent) => void,
  ) {
    this.#sessionDir = sessionDir;
    this.#turn = turn;
    this.#parseLine = parseLine;
    this.#write = write;
  }

  /** Records a tool call that was written to the stream. */
  wrote(event: AgentEvent): void {
    if ('tool_use' in event) {
      this.#toolUses.add(event.tool_use.id);
      this.#size = -1;
    }
  }

  /**
   * Writes the turn's new and changed command events. An event is written
   * after its tool call, so the panel can place the command under that call.
   */
  async write(): Promise<void> {
    const size = await stat(agentActivityFile(this.#sessionDir)).then(
      (stats) => stats.size,
      () => 0,
    );
    // An empty or missing log holds no command, so the turn's events are not read.
    if (size === this.#size || size === 0) {
      this.#size = size;
      return;
    }
    this.#size = size;
    for (const event of await readAgentCommandEvents(
      this.#sessionDir,
      this.#turn,
      this.#parseLine,
    )) {
      if (!this.#toolUses.has(event.command.tool_use_id)) {
        continue;
      }
      const serialized = JSON.stringify(event);
      if (this.#written.get(event.command.id) !== serialized) {
        this.#written.set(event.command.id, serialized);
        this.#write(event);
      }
    }
  }
}
