import { describe, expect, it } from 'vitest';
import { resolveServerTelemetryConfig } from './resolve_server_telemetry_config.ts';

describe('resolveServerTelemetryConfig', () => {
  it('defaults environment from the launch mode', () => {
    expect(resolveServerTelemetryConfig({ fileConfigs: [], env: {} }).environment).toBe(
      'development',
    );
  });

  it('lets a config file environment win over the launch-mode default', () => {
    const config = resolveServerTelemetryConfig({
      fileConfigs: [{ telemetry: { environment: 'demo' } }],
      env: {},
    });
    expect(config.environment).toBe('demo');
  });

  it('lets NOEMATA_TELEMETRY_ENVIRONMENT win over a config file', () => {
    const config = resolveServerTelemetryConfig({
      fileConfigs: [{ telemetry: { environment: 'demo' } }],
      env: { telemetry: { environment: 'staging' } },
    });
    expect(config.environment).toBe('staging');
  });
});

it('replaces tracing sampler variants without merging their tags', () => {
  const config = resolveServerTelemetryConfig({
    fileConfigs: [{ telemetry: { tracing: { sampler: { always_on: {} } } } }],
    env: { telemetry: { tracing: { sampler: { always_off: {} } } } },
  });
  expect(config.tracing?.sampler).toEqual({ always_off: {} });
});
