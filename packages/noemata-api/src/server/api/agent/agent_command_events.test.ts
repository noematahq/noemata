import { appendFile, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AgentCommandEvent, AgentEvent } from '@noemata/specs/api/agent/agent_events.ts';
import { agentActivityFile, serializeAgentActivity } from './agent_activity.ts';
import { insertAgentCommandEvents, readAgentCommandEvents } from './agent_command_events.ts';
import { agentTurnFiles } from './agent_session_files.ts';

function toolUseLine(id: string): string {
  return `call:${id}:noemata run task\n`;
}

function parseLine(line: string): AgentEvent[] {
  if (!line.startsWith('call:')) {
    return [];
  }
  return [{ tool_use: { id: line.split(':')[1], name: 'shell', input: { command: 'noemata' } } }];
}

describe('readAgentCommandEvents', () => {
  let sessionDir: string;

  beforeEach(async () => {
    sessionDir = await mkdtemp(join(tmpdir(), 'agent-command-events-'));
  });

  afterEach(async () => {
    await rm(sessionDir, { recursive: true, force: true });
  });

  /** Appends a command entry that started when the turn's events file held `eventsOffset` bytes. */
  async function record(
    turn: number,
    eventsOffset: number,
    id: string,
    exitCode: number | null,
  ): Promise<void> {
    await appendFile(
      agentActivityFile(sessionDir),
      serializeAgentActivity({
        at: 1,
        turn,
        events_offset: eventsOffset,
        command: {
          id,
          argv: ['run', id],
          exit_code: exitCode,
          duration_ms: exitCode === null ? null : 20,
        },
      }),
    );
  }

  it('names the last tool call written before each command started', async () => {
    const first = toolUseLine('tool-1');
    const second = toolUseLine('tool-2');
    await writeFile(agentTurnFiles(sessionDir, 1).events, `${first}not JSON\n${second}`);
    await writeFile(agentTurnFiles(sessionDir, 2).events, toolUseLine('tool-3'));

    await record(1, 0, 'before-tools', 0);
    await record(1, Buffer.byteLength(first), 'under-first', null);
    await record(1, Buffer.byteLength(first) + 20, 'under-second', 1);
    await record(1, Buffer.byteLength(first), 'under-first', 0);
    await record(2, 500, 'next-turn', 0);
    // A command that is being recorded can leave a partial line.
    await appendFile(agentActivityFile(sessionDir), '{"at":');

    const command = (id: string, toolUseId: string, exitCode: number) => ({
      command: {
        id,
        tool_use_id: toolUseId,
        argv: ['run', id],
        exit_code: exitCode,
        duration_ms: 20,
      },
    });
    expect(await readAgentCommandEvents(sessionDir, null, parseLine)).toEqual([
      command('under-first', 'tool-1', 0),
      command('under-second', 'tool-1', 1),
      command('next-turn', 'tool-3', 0),
    ]);
    expect(await readAgentCommandEvents(sessionDir, 2, parseLine)).toEqual([
      command('next-turn', 'tool-3', 0),
    ]);
  });

  it("uses the stored screenshot's file name as its image ID", async () => {
    await writeFile(agentTurnFiles(sessionDir, 1).events, toolUseLine('tool-1'));
    const command = { id: 'shot', argv: ['screenshot'], exit_code: 0, duration_ms: 20 };
    const image = { name: 'checkout.png', media_type: 'image/png' as const };
    await appendFile(
      agentActivityFile(sessionDir),
      serializeAgentActivity({
        at: 1,
        turn: 1,
        events_offset: 500,
        command: {
          ...command,
          image: { ...image, path: join(sessionDir, 'images', 'image-1.png') },
        },
      }),
    );

    expect(await readAgentCommandEvents(sessionDir, null, parseLine)).toEqual([
      { command: { ...command, tool_use_id: 'tool-1', image: { ...image, id: 'image-1' } } },
    ]);
  });

  it('returns no events for a session without an activity log', async () => {
    expect(await readAgentCommandEvents(sessionDir, null, parseLine)).toEqual([]);
  });
});

describe('insertAgentCommandEvents', () => {
  it('places each command after its tool call and drops commands of other tool calls', () => {
    const command = (id: string, toolUseId: string): AgentCommandEvent => ({
      command: { id, tool_use_id: toolUseId, argv: [id], exit_code: 0, duration_ms: 1 },
    });
    const toolUse = (id: string): AgentEvent => ({ tool_use: { id, name: 'Bash', input: {} } });
    const result: AgentEvent = { tool_result: { tool_use_id: 'a', is_error: false, text: '' } };

    expect(
      insertAgentCommandEvents(
        [toolUse('a'), result, toolUse('b')],
        [command('1', 'a'), command('2', 'missing'), command('3', 'a')],
      ),
    ).toEqual([toolUse('a'), command('1', 'a'), command('3', 'a'), result, toolUse('b')]);
  });
});
