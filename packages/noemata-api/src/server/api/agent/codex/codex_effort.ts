import type { AgentEffortLevel } from '@noemata/specs/model/agent/model_option.ts';

/** Recognized Codex effort levels, from lowest to highest; models may support a subset. */
export const CODEX_EFFORT_LEVELS = [
  'none',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
  'ultra',
] as const satisfies readonly AgentEffortLevel[];
