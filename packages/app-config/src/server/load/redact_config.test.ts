import { describe, expect, it } from 'vitest';
import { REDACTED } from '@noemata/std/secret_fields.ts';
import { redactConfig } from './redact_config.ts';

describe('redactConfig', () => {
  it('masks every secret in a representative config', () => {
    const config = {
      encryption: {
        server_key: '7cf629955d785119261b3a1e50bac2f5',
        credential_key: 'sensitive',
        key: 'legacy-secret',
      },
      api: { server: { hostname: 'localhost', port: 3210 } },
      db: {
        clickhouse: {
          hosts: 'http://localhost:8123',
          instance_identity: { basic: { username: 'viewer', password: 'ro-secret' } },
        },
      },
      collect: { exporters: [{ token: 'abc' }, { endpoint: 'http://localhost:4318' }] },
    };

    expect(redactConfig(config)).toEqual({
      encryption: { server_key: REDACTED, credential_key: REDACTED, key: REDACTED },
      api: { server: { hostname: 'localhost', port: 3210 } },
      db: {
        clickhouse: {
          hosts: 'http://localhost:8123',
          instance_identity: { basic: { username: 'viewer', password: REDACTED } },
        },
      },
      collect: { exporters: [{ token: REDACTED }, { endpoint: 'http://localhost:4318' }] },
    });
  });

  it('leaves a non-secret `key` outside `encryption` alone', () => {
    expect(redactConfig({ flags: { key: 'checkout-v2' } })).toEqual({
      flags: { key: 'checkout-v2' },
    });
  });

  it('does not mutate the input', () => {
    const config = { encryption: { server_key: 'real-key' } };
    redactConfig(config);
    expect(config.encryption.server_key).toBe('real-key');
  });

  it('leaves a non-plain object whole rather than walking it into `{}`', () => {
    const stamp = new Date('2026-01-01T00:00:00Z');
    expect(redactConfig({ data: { built_at: stamp } })).toEqual({ data: { built_at: stamp } });
  });

  it('passes primitives and null through untouched', () => {
    expect(redactConfig({ port: 3210, tls: null, enabled: true })).toEqual({
      port: 3210,
      tls: null,
      enabled: true,
    });
  });
});
