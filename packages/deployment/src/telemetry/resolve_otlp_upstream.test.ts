import { describe, expect, it } from 'vitest';
import type { TelemetryConfig } from '@noemata/telemetry';
import { OTLPUpstreamConfigError } from './otlp_errors.ts';
import { resolveOTLPUpstream } from './resolve_otlp_upstream.ts';

describe('resolveOTLPUpstream', () => {
  it('resolves the configured collector', () => {
    expect(resolveOTLPUpstream({ collector: { hosts: 'http://127.0.0.1:4318' } })).toBe(
      'http://127.0.0.1:4318',
    );
  });

  it('accepts a single-element array', () => {
    expect(resolveOTLPUpstream({ collector: { hosts: ['http://127.0.0.1:4318'] } })).toBe(
      'http://127.0.0.1:4318',
    );
  });

  it('prefers the server override, since the server is what reaches the collector', () => {
    const config: TelemetryConfig = {
      collector: { hosts: 'http://base:4318' },
      server: { collector: { hosts: 'http://from-server:4318' } },
    };
    expect(resolveOTLPUpstream(config)).toBe('http://from-server:4318');
  });

  it('ignores the browser override, which is the view the proxy replaces', () => {
    const config: TelemetryConfig = {
      collector: { hosts: 'http://base:4318' },
      browser: { collector: { hosts: 'http://from-browser:4318' } },
    };
    expect(resolveOTLPUpstream(config)).toBe('http://base:4318');
  });

  it('keeps forwarding when only the server’s own telemetry is disabled', () => {
    // `telemetry.server` governs what the server exports about itself. The
    // proxy carries the browser's telemetry, so it must survive that being off.
    const config: TelemetryConfig = {
      enabled: true,
      collector: { hosts: 'http://127.0.0.1:4318' },
      server: { enabled: false },
    };
    expect(resolveOTLPUpstream(config)).toBe('http://127.0.0.1:4318');
  });

  describe('disables the proxy', () => {
    it.each([
      ['telemetry is off', { enabled: false, collector: { hosts: 'http://127.0.0.1:4318' } }],
      ['no config at all', undefined],
      ['no collector', {}],
      ['no hosts', { collector: {} }],
      ['an empty host list', { collector: { hosts: [] } }],
      ['a blank host', { collector: { hosts: '  ' } }],
    ] satisfies Array<[string, TelemetryConfig | undefined]>)('when %s', (_name, config) => {
      expect(resolveOTLPUpstream(config)).toBeNull();
    });
  });

  describe('fails loudly rather than guessing', () => {
    it('when more than one collector is configured', () => {
      expect(() =>
        resolveOTLPUpstream({ collector: { hosts: ['http://a:4318', 'http://b:4318'] } }),
      ).toThrow(OTLPUpstreamConfigError);
    });

    it('when the collector speaks gRPC, which the proxy cannot forward to', () => {
      expect(() =>
        resolveOTLPUpstream({ collector: { hosts: 'http://127.0.0.1:4317', protocol: 'grpc' } }),
      ).toThrow(OTLPUpstreamConfigError);
    });

    it('when the host is not a URL', () => {
      expect(() => resolveOTLPUpstream({ collector: { hosts: 'not a url' } })).toThrow(
        OTLPUpstreamConfigError,
      );
    });

    it('when the host is not addressable over HTTP', () => {
      expect(() => resolveOTLPUpstream({ collector: { hosts: 'unix:///tmp/otel.sock' } })).toThrow(
        OTLPUpstreamConfigError,
      );
    });
  });

  it.each(['http/protobuf', 'http/json'] as const)('allows the %s protocol', (protocol) => {
    expect(resolveOTLPUpstream({ collector: { hosts: 'http://127.0.0.1:4318', protocol } })).toBe(
      'http://127.0.0.1:4318',
    );
  });
});
