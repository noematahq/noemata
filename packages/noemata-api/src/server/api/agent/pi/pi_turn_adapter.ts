import { fileURLToPath } from 'node:url';
import { agentTurnEnvironment } from '../agent_turn_environment.ts';
import { exists } from '../agent_session_files.ts';
import type { AgentTurnAdapter } from '../agent_turn_adapter.ts';
import { workerLineToEvents } from '../agent_worker_events.ts';
import { PI_EFFORT_LEVELS } from './pi_effort.ts';
import { piSessionFile } from './pi_session.ts';

export const piTurnAdapter: AgentTurnAdapter<'pi'> = {
  effortLevels: PI_EFFORT_LEVELS,
  capabilities: () => [],
  async command(agent, turn) {
    return {
      executable: process.execPath,
      args: [
        fileURLToPath(turn.workerFilename),
        'pi-turn',
        turn.sessionDir,
        JSON.stringify({
          model: turn.model,
          effort: turn.effort,
          thinking: turn.thinking,
          resume: turn.resume,
        }),
      ],
      env: {
        ...agentTurnEnvironment(process.env, turn.sessionId),
        NOEMATA_PROJECT_DIR: agent.projectDir,
      },
      cwd: agent.cwd,
    };
  },
  input(sessionId, messageId, prompts) {
    return JSON.stringify({ session_id: sessionId, message_id: messageId, prompts });
  },
  parseLine: workerLineToEvents,
  hasStoredSession(sessionDir) {
    return exists(piSessionFile(sessionDir));
  },
};
