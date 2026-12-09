import type { AgentTurnAdapter } from '../agent_turn_adapter.ts';
import {
  agentCreatedFile,
  agentTurnFiles,
  exists,
  latestAgentTurn,
  readTurnEvents,
} from '../agent_session_files.ts';
import { CLAUDE_CODE_EFFORT_LEVELS } from './claude_code_effort.ts';
import {
  claudeCodeLineToEvents,
  claudeCodeTurnCommand,
  claudeCodeTurnInput,
} from './claude_code_turn.ts';

export const claudeCodeTurnAdapter: AgentTurnAdapter<'claude_code'> = {
  effortLevels: CLAUDE_CODE_EFFORT_LEVELS,
  capabilities: (agent) => (agent.config.open_in_desktop ? ['open_in_desktop'] : []),
  command: claudeCodeTurnCommand,
  input: claudeCodeTurnInput,
  parseLine: claudeCodeLineToEvents,
  async hasStoredSession(sessionDir) {
    // Sessions discovered through the SDK already exist outside Noemata's queue.
    if (!(await exists(agentCreatedFile(sessionDir)))) {
      return true;
    }
    const latest = await latestAgentTurn(sessionDir);
    for (let index = latest?.index ?? 0; index > 0; index--) {
      const events = await readTurnEvents(
        agentTurnFiles(sessionDir, index),
        claudeCodeLineToEvents,
      );
      if (events.some((event) => 'system' in event)) {
        return true;
      }
    }
    return false;
  },
};
