import type { AgentProviderId } from '@noemata/specs/model/agent/agent_provider.ts';
import { piTurnAdapter } from './pi/pi_turn_adapter.ts';
import { codexTurnAdapter } from './codex/codex_turn_adapter.ts';
import type { AgentTurnAdapter } from './agent_turn_adapter.ts';
import { claudeCodeTurnAdapter } from './claude_code/claude_code_turn_adapter.ts';

/** Turn adapters must not import a provider SDK into the API server process. */
export const agentTurnAdapters: Record<AgentProviderId, AgentTurnAdapter> = {
  claude_code: claudeCodeTurnAdapter,
  codex: codexTurnAdapter,
  pi: piTurnAdapter,
};
