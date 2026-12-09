import { mergeSchemaValues } from '@noemata/tinyschema';
import { defaultTelemetryConfig } from '../../shared/config/default_telemetry_config.ts';
import {
  telemetryConfigSchema,
  type TelemetryConfig,
} from '../../shared/config/telemetry_config.ts';
import { defaultTelemetryEnvironment } from './default_telemetry_environment.ts';

/**
 * Environment variable for `telemetry.logging.level`. The `run` harness sets
 * it from `--debug` or `--trace`.
 */
export const LOG_LEVEL_ENV = 'NOEMATA_TELEMETRY_LOGGING_LEVEL';

/**
 * Environment variable for `telemetry.logging.format`. `noemata compose up` sets it
 * when the CLI runs in a terminal and the server writes to a pipe.
 */
export const LOG_FORMAT_ENV = 'NOEMATA_TELEMETRY_LOGGING_FORMAT';

/**
 * Environment variable that sets the server's deployment role
 * (`telemetry.role`, emitted as `noemata.role`). The noemata-app server
 * defaults it to `server`; a deployment running the workflow scheduler or a
 * read-only viewer sets `runner` or `viewer`.
 */
export const TELEMETRY_ROLE_ENV = 'NOEMATA_TELEMETRY_ROLE';

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function telemetrySlice(config: Record<string, unknown>): Record<string, unknown> {
  return isObject(config.telemetry) ? config.telemetry : {};
}

/**
 * Merge parsed config sources into a {@link TelemetryConfig}. Schema-aware
 * merging replaces external-variant fields such as the tracing `sampler`.
 * Config files and environment variables override the launch-mode default for
 * `environment`.
 */
export function resolveServerTelemetryConfig({
  fileConfigs,
  env,
  defaults,
}: {
  fileConfigs: Record<string, unknown>[];
  env: Record<string, unknown>;
  /** Runtime defaults overridden by files and environment variables. */
  defaults?: TelemetryConfig;
}): TelemetryConfig {
  const slices = [
    defaultTelemetryConfig,
    { environment: defaultTelemetryEnvironment(import.meta.url) },
    defaults ?? {},
    ...fileConfigs.map(telemetrySlice),
    telemetrySlice(env),
  ];

  return mergeSchemaValues(slices, telemetryConfigSchema) as TelemetryConfig;
}
