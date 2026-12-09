import type { Logger } from './logging/logger.ts';

/**
 * Handle returned by `initTelemetry`. Holds the configured logger, the
 * process's resource attributes, and a shutdown callback that flushes all
 * pending telemetry data.
 */
export interface TelemetryHandle<TLogger extends Logger = Logger> {
  logger: TLogger;
  /**
   * The resource attributes telemetry runs under (`service.name`,
   * `service.instance.id`, …) — for consumers that emit telemetry outside
   * the SDK's own exporters and must carry the same process identity, e.g.
   * the workflow event emitter's OTLP/JSON POSTs. `null` when telemetry is
   * disabled (`enabled: false`), where no resource is ever built.
   */
  resourceAttributes: Record<string, unknown> | null;
  shutdown(): Promise<void>;
}
