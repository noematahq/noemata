import {
  AlwaysOnSampler,
  AlwaysOffSampler,
  TraceIdRatioBasedSampler,
  ParentBasedSampler,
} from '@opentelemetry/sdk-trace-base';
import type { Sampler } from '@opentelemetry/sdk-trace-base';
import type { TelemetrySamplerConfig } from '../../shared/config/telemetry_config.ts';

/**
 * Create an OTel Sampler from a config external variant.
 * Defaults to `ParentBased(TraceIdRatio(1.0))` when no config is given.
 */
export function createSampler(config?: TelemetrySamplerConfig): Sampler {
  if (!config) {
    return new ParentBasedSampler({
      root: new TraceIdRatioBasedSampler(1.0),
    });
  }

  if ('always_on' in config) {
    return new AlwaysOnSampler();
  }

  if ('always_off' in config) {
    return new AlwaysOffSampler();
  }

  if ('trace_id_ratio' in config) {
    return new TraceIdRatioBasedSampler(config.trace_id_ratio.ratio);
  }

  if ('parent_based' in config) {
    return new ParentBasedSampler({
      root: createSampler(config.parent_based.root),
    });
  }

  // Exhaustiveness check — should be unreachable
  throw new Error(`Unknown sampler config: ${JSON.stringify(config)}`);
}
