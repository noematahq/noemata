import type {
  AgentEffortLevel,
  AgentModelOption,
  AgentModels,
} from '@noemata/specs/model/agent/model_option.ts';

export type { AgentEffortLevel, AgentModelOption, AgentModels };

/** The empty option name selects the agent's default model and omits the model from the request. */
export const DEFAULT_MODEL_NAME = '';

/** Label for the default option when the server does not identify the default model. */
export const DEFAULT_LABEL = 'Default';

/** Initial and fallback effort level when the selected model supports it. */
export const DEFAULT_EFFORT: AgentEffortLevel = 'medium';

export const EFFORT_LABELS: Record<AgentEffortLevel, string> = {
  none: 'None',
  minimal: 'Minimal',
  ultra: 'Ultra',
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'Extra high',
  max: 'Max',
};

/**
 * Returns the default option followed by the models from the server, sorted by
 * label. The default option takes the label and effort levels of the agent's
 * default model.
 */
export function buildModelOptions({ models, default_model }: AgentModels): AgentModelOption[] {
  return [
    { name: DEFAULT_MODEL_NAME, label: DEFAULT_LABEL, ...default_model },
    ...[...models].sort((left, right) =>
      left.label.localeCompare(right.label, undefined, { numeric: true }),
    ),
  ];
}

/**
 * Returns `effort` when `model` accepts it. Otherwise returns
 * {@link DEFAULT_EFFORT} when supported, then the model's first supported
 * level. Returns `undefined` when the model has no effort levels.
 */
export function supportedEffort(
  model: AgentModelOption | undefined,
  effort: AgentEffortLevel,
): AgentEffortLevel | undefined {
  const levels = model?.effort_levels ?? [];
  return [effort, DEFAULT_EFFORT].find((level) => levels.includes(level)) ?? levels[0];
}
