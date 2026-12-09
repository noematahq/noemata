import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { closeSync, openSync, writeFileSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { StringDecoder } from 'node:string_decoder';
import { isAbortError, sleep } from '@noemata/std/abort.ts';
import {
  isProcessAlive,
  runningTurnPID,
  serializeTurnProcess,
  type AgentTurnFiles,
} from './agent_session_files.ts';

/** Command and working directory for one agent turn. */
export interface AgentTurnCommand {
  executable: string;
  args: string[];
  env: NodeJS.ProcessEnv;
  /** The directory the process runs in. */
  cwd: string;
}

/** Interval between checks for new turn output. */
const POLL_INTERVAL_MS = 100;

/** Starts a turn process and records its PID. The process reads its prompt and writes its output. */
export async function spawnAgentTurn(
  command: AgentTurnCommand,
  turn: AgentTurnFiles,
): Promise<void> {
  const output = openSync(turn.events, 'a');
  const input = openSync(turn.input, 'r');
  try {
    const child = spawn(command.executable, command.args, {
      cwd: command.cwd,
      env: command.env,
      detached: true,
      stdio: [input, output, output],
    });
    if (child.pid === undefined) {
      const [error] = await once(child, 'error');
      throw error;
    }
    writeFileSync(turn.pid, serializeTurnProcess(child.pid));
    child.unref();
  } finally {
    closeSync(output);
    closeSync(input);
  }
}

/** Sends `SIGTERM` to the agent process group. */
export function stopAgentTurnProcess(pid: number): void {
  try {
    process.kill(-pid, 'SIGTERM');
  } catch {
    // The process ended between the caller's check and the signal.
  }
}

/** Yields complete output lines until the process exits or `signal` aborts. */
export async function* followAgentTurn(
  turn: AgentTurnFiles,
  signal: AbortSignal,
): AsyncGenerator<string, void, undefined> {
  const file = await open(turn.events, 'r');
  const decoder = new StringDecoder('utf8');
  const chunk = Buffer.alloc(64 * 1024);
  let position = 0;
  let rest = '';
  let ended = false;
  // The turn's process, confirmed by its start time once. Undefined before the
  // first check, and null when the process has ended.
  let pid: number | null | undefined;
  try {
    for (;;) {
      const { bytesRead } = await file.read(chunk, 0, chunk.length, position);
      if (bytesRead > 0) {
        position += bytesRead;
        const lines = (rest + decoder.write(chunk.subarray(0, bytesRead))).split('\n');
        rest = lines.pop() ?? '';
        yield* lines;
        continue;
      }
      // Read again after exit to capture output written after the last poll.
      if (ended) {
        if (rest) {
          yield rest;
        }
        return;
      }
      pid ??= await runningTurnPID(turn);
      if (pid === null || !isProcessAlive(pid)) {
        ended = true;
        continue;
      }
      await sleep(POLL_INTERVAL_MS, signal);
    }
  } catch (error) {
    if (!isAbortError(error)) {
      throw error;
    }
  } finally {
    await file.close();
  }
}
