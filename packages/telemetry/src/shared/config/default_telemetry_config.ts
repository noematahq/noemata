import type { TelemetryConfig } from './telemetry_config.ts';

/**
 * Baseline telemetry config. Telemetry is on by default; concrete
 * collector endpoints, samplers and processor tuning come from the
 * Noemata config files / environment layered on top of this.
 */
export const defaultTelemetryConfig: TelemetryConfig = {
  enabled: true,
};
