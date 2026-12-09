import { BadRequestError } from '@noemata/tinyschema/oats';
import type { AgentEffortLevel } from '@noemata/specs/model/agent/model_option.ts';
import { agentTurnAdapters } from './agent_turn_adapters.ts';
import type { EnabledAgent } from './resolve_enabled_agent.ts';

/** Rejects effort values outside the provider's vocabulary or a configured model's subset. */
export function validateAgentEffort(
  agent: EnabledAgent,
  model: string | undefined,
  effort: AgentEffortLevel | undefined,
): void {
  if (effort === undefined) {
    return;
  }
  if (!agentTurnAdapters[agent.provider].effortLevels.includes(effort)) {
    throw new BadRequestError(`Agent ${agent.provider} does not support effort ${effort}`);
  }
  const configured = agent.config.models?.find((option) => option.name === model);
  if (configured && !configured.effort_levels?.includes(effort)) {
    throw new BadRequestError(`Model ${model} does not support effort ${effort}`);
  }
}
