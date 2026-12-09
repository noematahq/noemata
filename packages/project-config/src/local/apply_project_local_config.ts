import { createValidatorFromSchema } from '@noemata/tinyschema';
import {
  agentsConfigSchema,
  type AgentsConfig,
} from '@noemata/app-config/config/app/agents_config.ts';
import { AGENT_PROVIDERS } from '@noemata/specs/model/agent/agent_provider.ts';
import type { ProjectAgentsConfig } from '../agents/agents_config.ts';
import type { ProjectConfig } from '../project_config.ts';
import { InvalidProjectLocalConfigError } from '../project_config_errors.ts';
import type { ProjectLocalConfig } from './project_local_config.ts';

let validator: ReturnType<typeof createValidatorFromSchema> | undefined;

/**
 * The agents of this machine: `shared` from `noemata.json` with `local` from
 * `noemata.local.json` applied. A local object enables the providers it lists
 * and no others, and each listed provider's settings replace the shared
 * settings of the same name. `source` names the local file in the error for
 * settings that are invalid once combined, such as two Codex permission modes.
 */
export function resolveProjectAgents(
  shared: ProjectAgentsConfig | undefined,
  local: ProjectAgentsConfig | undefined,
  source: string,
): ProjectAgentsConfig | undefined {
  if (local === undefined || local === false) {
    return local ?? shared;
  }
  const defaults: AgentsConfig = shared === undefined || shared === false ? {} : shared;
  const merged: Record<string, unknown> = {};
  for (const { id } of AGENT_PROVIDERS) {
    const settings = local[id];
    if (settings !== undefined) {
      merged[id] = { ...defaults[id], ...settings };
    }
  }
  validator ??= createValidatorFromSchema(agentsConfigSchema);
  const result = validator.validate(merged);
  if (!result.valid) {
    throw new InvalidProjectLocalConfigError(
      source,
      [
        'The agents settings are invalid when combined with the agents of noemata.json.',
        ...result.errors.map(
          ({ instanceLocation, error }) => `/agents${instanceLocation.replace(/^#/, '')}: ${error}`,
        ),
      ].join('\n'),
    );
  }
  // The schema establishes the shape of the combined settings.
  return merged as AgentsConfig;
}

/**
 * Returns `config` as this machine runs it, with `local` applied. Don't write
 * the result to `noemata.json`: it holds this machine's agents.
 */
export function applyProjectLocalConfig(
  config: ProjectConfig,
  local: ProjectLocalConfig,
  source: string,
): ProjectConfig {
  const agents = resolveProjectAgents(config.agents, local.agents, source);
  return agents === undefined || agents === config.agents ? config : { ...config, agents };
}
