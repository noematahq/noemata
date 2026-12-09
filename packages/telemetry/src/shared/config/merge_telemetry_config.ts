import merge from 'lodash-es/merge.js';
import type { TelemetryConfig } from './telemetry_config.ts';

/**
 * Deep-merge a base `TelemetryConfig` with an environment-specific override
 * (`config.server` or `config.browser`). The override wins for scalar values,
 * including `service_version`, `build_id`, `environment` and `role`; objects are merged
 * one level deep. The `server` and `browser` keys
 * themselves are stripped from the result so they don't recurse.
 */
export function mergeTelemetryConfig(
  base: TelemetryConfig | undefined,
  override: TelemetryConfig | undefined,
): TelemetryConfig {
  if (!base) {
    return stripOverrideKeys(override ?? {});
  }
  if (!override) {
    return stripOverrideKeys(base);
  }

  return stripOverrideKeys({
    enabled: override.enabled ?? base.enabled,
    collector: mergeObject(base.collector, override.collector),
    tracing: mergeObject(base.tracing, override.tracing),
    logging: mergeObject(base.logging, override.logging),
    metrics: mergeObject(base.metrics, override.metrics),
    profiling: mergeObject(base.profiling, override.profiling),
    service_version: override.service_version ?? base.service_version,
    build_id: override.build_id ?? base.build_id,
    environment: override.environment ?? base.environment,
    role: override.role ?? base.role,
    attributes: mergeObject(base.attributes, override.attributes),
  });
}

function mergeObject<T>(base: T | undefined, override: T | undefined): T | undefined {
  if (!base) {
    return override;
  }
  if (!override) {
    return base;
  }
  return merge({}, base, override);
}

function stripOverrideKeys(config: TelemetryConfig): TelemetryConfig {
  const { browser: _browser, server: _server, ...rest } = config;
  return rest;
}
