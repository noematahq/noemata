import { ts } from '@noemata/tinyschema';

/** Effort values used in serialized agent data; support and ordering belong to each provider. */
export const AGENT_EFFORT_VALUES = [
  'none',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
  'ultra',
] as const;

export type AgentEffortLevel = (typeof AGENT_EFFORT_VALUES)[number];

export const agentEffortLevelSchema = ts.exact<AgentEffortLevel>()(
  ts.string({ enum: ts.enum(...AGENT_EFFORT_VALUES) }),
);

/** A model the agent panel offers in its selector. */
export interface AgentModelOption {
  /** Model id passed to the agent for a turn. */
  name: string;
  /** Human-readable label shown in the selector. */
  label: string;
  /** Effort levels the model accepts. Absent when the model takes no effort level. */
  effort_levels?: AgentEffortLevel[];
}

export const agentModelOptionSchema = ts.exact<AgentModelOption>()(
  ts.object(
    {
      name: ts.string(),
      label: ts.string(),
      effort_levels: ts.array(agentEffortLevelSchema),
    },
    { required: ['name', 'label'] },
  ),
);

/** Default model used when a turn omits its model ID. */
export interface AgentDefaultModel {
  /** Human-readable label of the model. */
  label: string;
  /** Effort levels the model accepts. Absent when the model takes no effort level. */
  effort_levels?: AgentEffortLevel[];
}

export const agentDefaultModelSchema = ts.exact<AgentDefaultModel>()(
  ts.object(
    {
      label: ts.string(),
      effort_levels: ts.array(agentEffortLevelSchema),
    },
    { required: ['label'] },
  ),
);

/** Model options and the default model reported by an agent installation. */
export interface AgentModels {
  models: AgentModelOption[];
  /** Absent when the agent does not report its default model. */
  default_model?: AgentDefaultModel;
}
