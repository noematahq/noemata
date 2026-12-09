import { describe, expect, it } from 'vitest';
import type { TelemetryConfig } from './telemetry_config.ts';
import { mergeTelemetryConfig } from './merge_telemetry_config.ts';

describe('mergeTelemetryConfig', () => {
  it('allows independent browser and server preparation diagnostics', () => {
    const base: TelemetryConfig = {
      metrics: { enabled: true, query_preparation: true },
      browser: { metrics: { query_preparation: false } },
      server: { metrics: { query_preparation: true } },
    };
    expect([
      mergeTelemetryConfig(undefined, undefined).metrics?.query_preparation,
      mergeTelemetryConfig(base, base.browser).metrics,
      mergeTelemetryConfig(base, base.server).metrics,
    ]).toEqual([
      undefined,
      { enabled: true, query_preparation: false },
      { enabled: true, query_preparation: true },
    ]);
  });

  it('returns empty config when both inputs are undefined', () => {
    expect(mergeTelemetryConfig(undefined, undefined)).toEqual({});
  });

  it('returns base when override is undefined', () => {
    const base: TelemetryConfig = {
      enabled: true,
      collector: { hosts: 'http://localhost:4318' },
    };
    expect(mergeTelemetryConfig(base, undefined)).toEqual({
      enabled: true,
      collector: { hosts: 'http://localhost:4318' },
    });
  });

  it('returns override when base is undefined', () => {
    const override: TelemetryConfig = {
      enabled: false,
    };
    expect(mergeTelemetryConfig(undefined, override)).toEqual({
      enabled: false,
    });
  });

  it('override scalars win over base', () => {
    const base: TelemetryConfig = {
      enabled: true,
      logging: { level: 'info' },
    };
    const override: TelemetryConfig = {
      enabled: false,
      logging: { level: 'debug' },
    };
    expect(mergeTelemetryConfig(base, override)).toEqual({
      enabled: false,
      logging: { level: 'debug' },
    });
  });

  it('keeps the base resource identity when an override sets other fields', () => {
    const base: TelemetryConfig = {
      service_version: '1.2.3',
      build_id: 'abc123',
      environment: 'demo',
      role: 'runner',
    };
    const override: TelemetryConfig = {
      attributes: { 'service.name': 'noemata-workflow-runner' },
    };
    expect(mergeTelemetryConfig(base, override)).toEqual({
      service_version: '1.2.3',
      build_id: 'abc123',
      environment: 'demo',
      role: 'runner',
      attributes: { 'service.name': 'noemata-workflow-runner' },
    });
  });

  it('override resource identity wins over base', () => {
    const base: TelemetryConfig = { environment: 'demo', service_version: '1.2.3' };
    const override: TelemetryConfig = { environment: 'staging' };
    expect(mergeTelemetryConfig(base, override)).toEqual({
      environment: 'staging',
      service_version: '1.2.3',
    });
  });

  it('merges objects one level deep', () => {
    const base: TelemetryConfig = {
      collector: { hosts: 'http://localhost:4318', protocol: 'http/protobuf' },
      logging: { enabled: true, level: 'info' },
    };
    const override: TelemetryConfig = {
      collector: { hosts: 'http://prod:4318' },
    };
    const result = mergeTelemetryConfig(base, override);
    expect(result).toEqual({
      collector: { hosts: 'http://prod:4318', protocol: 'http/protobuf' },
      logging: { enabled: true, level: 'info' },
    });
  });

  it('merges attributes from both base and override', () => {
    const base: TelemetryConfig = {
      attributes: { 'service.name': 'base-svc' },
    };
    const override: TelemetryConfig = {
      attributes: { 'service.namespace': 'noemata' },
    };
    const result = mergeTelemetryConfig(base, override);
    expect(result.attributes).toEqual({
      'service.name': 'base-svc',
      'service.namespace': 'noemata',
    });
  });

  it('strips browser and server keys from result', () => {
    const base: TelemetryConfig = {
      enabled: true,
      browser: { collector: { hosts: 'http://browser:4318' } },
      server: { collector: { hosts: 'http://server:4318' } },
    };
    const result = mergeTelemetryConfig(base, undefined);
    expect(result).toEqual({ enabled: true });
    expect('browser' in result).toBe(false);
    expect('server' in result).toBe(false);
  });
});
