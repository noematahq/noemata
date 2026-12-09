import { describe, expect, it } from 'vitest';
import {
  AlwaysOnSampler,
  AlwaysOffSampler,
  TraceIdRatioBasedSampler,
  ParentBasedSampler,
} from '@opentelemetry/sdk-trace-base';
import type { TelemetrySamplerConfig } from '../../shared/config/telemetry_config.ts';
import { createSampler } from './create_sampler.ts';

describe('createSampler', () => {
  it('defaults to ParentBased(TraceIdRatio(1.0)) when no config is given', () => {
    const sampler = createSampler();
    expect(sampler).toBeInstanceOf(ParentBasedSampler);
  });

  it('creates AlwaysOnSampler', () => {
    const config: TelemetrySamplerConfig = { always_on: {} };
    const sampler = createSampler(config);
    expect(sampler).toBeInstanceOf(AlwaysOnSampler);
  });

  it('creates AlwaysOffSampler', () => {
    const config: TelemetrySamplerConfig = { always_off: {} };
    const sampler = createSampler(config);
    expect(sampler).toBeInstanceOf(AlwaysOffSampler);
  });

  it('creates TraceIdRatioBasedSampler', () => {
    const config: TelemetrySamplerConfig = { trace_id_ratio: { ratio: 0.5 } };
    const sampler = createSampler(config);
    expect(sampler).toBeInstanceOf(TraceIdRatioBasedSampler);
  });

  it('creates nested ParentBasedSampler', () => {
    const config: TelemetrySamplerConfig = {
      parent_based: {
        root: { trace_id_ratio: { ratio: 0.1 } },
      },
    };
    const sampler = createSampler(config);
    expect(sampler).toBeInstanceOf(ParentBasedSampler);
  });
});
