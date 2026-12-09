import { describe, expect, it } from 'vitest';
import type { ProjectCollectorConfig } from '@noemata/project-config/collect/collect_config.ts';
import { deriveOTLPTarget } from './derive_otlp_target.ts';

describe('deriveOTLPTarget', () => {
  it('targets localhost for binary collectors using the configured http port', () => {
    const collector: ProjectCollectorConfig = {
      binary: { version: '0.151.0', http_port: 14318, grpc_port: 14317 },
    };
    expect(deriveOTLPTarget(collector, 0)).toEqual({
      endpoint: 'http://127.0.0.1:14318',
      protocol: 'http/protobuf',
    });
  });

  it('falls back to the base port when the binary collector omits httpPort', () => {
    const collector: ProjectCollectorConfig = { binary: { version: '0.151.0' } };
    expect(deriveOTLPTarget(collector, 0).endpoint).toBe('http://127.0.0.1:4318');
  });

  it('offsets the base port by the worktree offset for `auto`', () => {
    const collector: ProjectCollectorConfig = { binary: { version: '0.151.0', http_port: 'auto' } };
    expect(deriveOTLPTarget(collector, 7).endpoint).toBe('http://127.0.0.1:4325');
  });

  it('targets the external hosts URL verbatim', () => {
    const collector: ProjectCollectorConfig = {
      external: { hosts: 'https://otel.example:4318' },
    };
    expect(deriveOTLPTarget(collector, 0)).toEqual({
      endpoint: 'https://otel.example:4318',
      protocol: 'http/protobuf',
    });
  });
});
