import type { ModelInfo } from '@anthropic-ai/claude-agent-sdk';
import type { AgentModelOption, AgentModels } from '@noemata/specs/model/agent/model_option.ts';

import { CLAUDE_CODE_EFFORT_LEVELS } from './claude_code_effort.ts';

/** Model ID Claude Code returns for its default option. */
const DEFAULT_MODEL_ID = 'default';

function effortLevels(model: ModelInfo): Pick<AgentModelOption, 'effort_levels'> {
  const levels = CLAUDE_CODE_EFFORT_LEVELS.filter((level) =>
    model.supportedEffortLevels?.includes(level),
  );
  return levels.length ? { effort_levels: levels } : {};
}

/**
 * Converts the models Claude Code reports to selector options and the default
 * model. Uses the label of an option with the same resolved model ID, or the
 * resolved ID when no option matches.
 */
export function toAgentModels(reported: readonly ModelInfo[]): AgentModels {
  const options = reported.filter((model) => model.value !== DEFAULT_MODEL_ID);
  const models = options.map((model) => ({
    name: model.value,
    label: model.displayName,
    ...effortLevels(model),
  }));
  const defaultModel = reported.find((model) => model.value === DEFAULT_MODEL_ID);
  if (!defaultModel?.resolvedModel) {
    return { models };
  }
  const resolved = options.find((model) => model.resolvedModel === defaultModel.resolvedModel);
  return {
    models,
    default_model: {
      label: resolved?.displayName ?? defaultModel.resolvedModel,
      ...effortLevels(defaultModel),
    },
  };
}
