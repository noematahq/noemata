import type { Logger } from '@noemata/telemetry/logger';
import type { AppConfig } from '../../shared/config/app/app_config.ts';
import { loadConfigSources, type ConfigSource } from './load_config_sources.ts';
import { resolveAppConfig } from './resolve_app_config.ts';

export type { AppConfig } from '../../shared/config/app/app_config.ts';

/** Loads ordered file/inline layers and applies environment overrides through the shared resolver. */
export async function loadConfig({
  sources,
  logger,
  env,
}: {
  sources: ConfigSource[];
  logger: Logger;
  /** Environment selected by the host; pass an empty object to ignore environment overrides. */
  env: Record<string, string | undefined>;
}): Promise<AppConfig> {
  const layers = await loadConfigSources({ sources, logger });
  return resolveAppConfig({ layers, env, logger });
}
