import type { AgentEffortLevel } from '@noemata/specs/model/agent/model_option.ts';

/** Recognized Claude Code effort levels, from lowest to highest; models may support a subset. */
export const CLAUDE_CODE_EFFORT_LEVELS = [
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
] as const satisfies readonly AgentEffortLevel[];
