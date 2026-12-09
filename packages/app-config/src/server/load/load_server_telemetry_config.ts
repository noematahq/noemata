import { ts } from '@noemata/tinyschema';
import { telemetryConfigSchema, type TelemetryConfig } from '@noemata/telemetry';
import type { Logger } from '@noemata/telemetry/logger';
import { resolveServerTelemetryConfig } from '@noemata/telemetry/server/config/resolve_server_telemetry_config.ts';
import { type ConfigSource, loadConfigSources } from './load_config_sources.ts';
import { parseEnvVars } from './parse_env_vars.ts';

/** Load telemetry settings from application config files and environment variables. */
export async function loadServerTelemetryConfig({
  sources,
  logger,
  defaults,
}: {
  sources: ConfigSource[];
  logger: Logger;
  /** Runtime defaults overridden by files and environment variables. */
  defaults?: TelemetryConfig;
}): Promise<TelemetryConfig> {
  const fileConfigs = await loadConfigSources({ sources, logger });
  const env = parseEnvVars({ schema: ts.robject({ telemetry: telemetryConfigSchema }), logger });
  return resolveServerTelemetryConfig({ fileConfigs, env, defaults });
}
