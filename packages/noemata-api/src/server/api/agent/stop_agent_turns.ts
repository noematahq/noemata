import { writeFile } from 'node:fs/promises';
import {
  agentSessionDir,
  latestAgentTurn,
  listAgentSessionIds,
  runningTurnPID,
} from './agent_session_files.ts';
import { removeQueuedMessages } from './agent_sessions.ts';
import { stopAgentTurnProcess } from './agent_turn_process.ts';

/** Stops running turns, removes queued prompts, and returns the number stopped. */
export async function stopAgentTurns(projectDir: string): Promise<number> {
  const sessionIds = await listAgentSessionIds(projectDir);
  const stopped = await Promise.all(
    sessionIds.map(async (sessionId) => {
      const sessionDir = agentSessionDir(projectDir, sessionId);
      removeQueuedMessages(sessionDir);
      const turn = await latestAgentTurn(sessionDir);
      const pid = turn === null ? null : await runningTurnPID(turn);
      if (turn === null || pid === null) {
        return false;
      }
      await writeFile(turn.stopped, '');
      stopAgentTurnProcess(pid);
      return true;
    }),
  );
  return stopped.filter(Boolean).length;
}
