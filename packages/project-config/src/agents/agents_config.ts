import { ts } from '@noemata/tinyschema';
import {
  agentsConfigSchema,
  type AgentsConfig,
} from '@noemata/app-config/config/app/agents_config.ts';

/** Enabled providers copied into the generated server configuration. */
export type ProjectEnabledAgents = AgentsConfig;

/** Omit to offer detected providers during setup; false records a declined offer. */
export type ProjectAgentsConfig = false | ProjectEnabledAgents;

export const projectAgentsConfigSchema = ts.exact<ProjectAgentsConfig>()(
  ts.def('ProjectAgentsConfig', ts.oneOf([ts.boolean(false), agentsConfigSchema])),
);
