import type { OTLPProtocol } from './config/telemetry_config.ts';

/**
 * OTLP endpoint + protocol pair. Used by integrations that need to wire
 * their own instrumentation (SDK env vars, fileEdits setting
 * `OTEL_EXPORTER_OTLP_*`, etc.) at the collector resolved from the current
 * `server.yml`'s `telemetry.collector.*` (falling back to local defaults).
 */
export interface OTLPTarget {
  endpoint: string;
  protocol: OTLPProtocol;
}
