import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AgentEvent } from '@noemata/specs/api/agent/agent_events.ts';
import {
  agentTurnFiles,
  readEndedTurnState,
  runningTurnPID,
  serializeTurnProcess,
} from './agent_session_files.ts';

function parseLine(line: string): AgentEvent[] {
  return line === 'completed'
    ? [{ result: { session_id: 'session', is_error: false, total_cost_usd: 0, num_turns: 1 } }]
    : [];
}

describe('agent session files', () => {
  let sessionDir: string;

  beforeEach(async () => {
    sessionDir = await mkdtemp(join(tmpdir(), 'agent-session-files-'));
  });

  afterEach(async () => {
    await rm(sessionDir, { recursive: true, force: true });
  });

  it('returns the recorded PID for a live process', async () => {
    const turn = agentTurnFiles(sessionDir, 1);
    await writeFile(turn.pid, serializeTurnProcess(process.pid));

    expect(await runningTurnPID(turn)).toBe(process.pid);
  });

  it('returns null when the PID belongs to a process with another start time', async () => {
    const turn = agentTurnFiles(sessionDir, 1);
    await writeFile(turn.pid, JSON.stringify({ pid: process.pid, started: 'another time' }));

    expect(await runningTurnPID(turn)).toBeNull();
    expect(await readEndedTurnState(turn, parseLine)).toBe('interrupted');
  });

  it('accepts the recorded PID when the start time is null', async () => {
    const turn = agentTurnFiles(sessionDir, 1);
    await writeFile(turn.pid, JSON.stringify({ pid: process.pid, started: null }));

    expect(await runningTurnPID(turn)).toBe(process.pid);
  });

  it('returns null when the turn has no PID file', async () => {
    expect(await runningTurnPID(agentTurnFiles(sessionDir, 1))).toBeNull();
  });
  it('uses the provider parser to recognize completion before a stop marker', async () => {
    const turn = agentTurnFiles(sessionDir, 1);
    await Promise.all([
      writeFile(turn.events, 'diagnostic\ncompleted\n'),
      writeFile(turn.stopped, ''),
    ]);
    expect(await readEndedTurnState(turn, parseLine)).toBe('finished');
  });

  it('does not infer completion from another provider format', async () => {
    const turn = agentTurnFiles(sessionDir, 1);
    await writeFile(turn.events, '{"type":"result"}\n');
    expect(await readEndedTurnState(turn, parseLine)).toBe('interrupted');
    await writeFile(turn.stopped, '');
    expect(await readEndedTurnState(turn, parseLine)).toBe('stopped');
  });
});
