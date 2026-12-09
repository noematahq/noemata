/**
 * The telemetry config can't be resolved to a single OTLP/HTTP collector for
 * the browser proxy to forward to. Thrown at startup rather than per-request:
 * the alternative is guessing an upstream, and a proxy that silently ships
 * browser telemetry to the wrong place is harder to diagnose than a server that
 * refuses to boot.
 */
export class OTLPUpstreamConfigError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'OTLPUpstreamConfigError';
  }

  static is(value: unknown): value is OTLPUpstreamConfigError {
    return value instanceof OTLPUpstreamConfigError;
  }
}
