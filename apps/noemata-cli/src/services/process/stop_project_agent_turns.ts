import * as clack from '@clack/prompts';
import { stopAgentTurns } from '@noemata/noemata-api/api/agent/stop_agent_turns.ts';

/** Stops the project's running agent turns and removes queued prompts. */
export async function stopProjectAgentTurns(projectDir: string): Promise<void> {
  const stopped = await stopAgentTurns(projectDir);
  if (stopped > 0) {
    clack.log.info(`Stopped ${stopped} agent ${stopped === 1 ? 'turn' : 'turns'}.`);
  }
}
