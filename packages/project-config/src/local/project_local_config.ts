import { ts } from '@noemata/tinyschema';
import { projectAgentsConfigSchema, type ProjectAgentsConfig } from '../agents/agents_config.ts';

/**
 * Settings for one machine, authored in `noemata.local.json` beside
 * `noemata.json` and ignored by Git. A project without the file has an empty
 * local config.
 */
export interface ProjectLocalConfig {
  /** Editor schema reference; parsing strips it. */
  $schema?: string;
  /**
   * Coding agents enabled on this machine. An object lists the enabled
   * providers; each provider's settings override matching settings from
   * `noemata.json`. `false` disables every provider. Omit to use `agents` from
   * `noemata.json`.
   */
  agents?: ProjectAgentsConfig;
}

export const projectLocalConfigSchema = ts.exact<ProjectLocalConfig>()(
  ts.def(
    'ProjectLocalConfig',
    ts.object(
      { $schema: ts.string(), agents: projectAgentsConfigSchema },
      { additionalProperties: false },
    ),
  ),
);
