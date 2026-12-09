import { describe, expect, it, vi } from 'vitest';
import type { Logger } from '@noemata/telemetry/logger';
import { ts } from '@noemata/tinyschema';
import { parseEnvVars } from './parse_env_vars.ts';

function createLogger(): Logger {
  return {
    debug: vi.fn(),
    warn: vi.fn(),
    child: vi.fn(),
    error: vi.fn(),
    fatal: vi.fn(),
    info: vi.fn(),
    trace: vi.fn(),
    isLogLevelEnabled: vi.fn(),
  };
}

// Mirrors the real app config closely enough to cover every shape the resolver
// has to handle: `snake_case` keys, a nested union, and an open map.
const schema = ts.robject({
  encryption: ts.robject({
    server_key: ts.string(),
    credential_key: ts.oneOf([ts.string(), ts.null()]),
  }),
  api: ts.robject({
    server: ts.object({ hostname: ts.string(), port: ts.number() }, { required: [] }),
    security: ts.robject({
      principal: ts.oneOf([
        ts.robject({ user: ts.object({}, { required: [] }) }),
        ts.robject({
          instance_identity: ts.robject({ basic: ts.robject({ username: ts.string() }) }),
        }),
      ]),
    }),
  }),
  db: ts.robject({
    clickhouse: ts.object(
      {
        hosts: ts.string(),
        default_database: ts.string(),
        request_timeout: ts.number(),
        query_settings: ts.object({}, { additionalProperties: ts.number() }),
      },
      { required: ['hosts'] },
    ),
  }),
  telemetry: ts.robject({ enabled: ts.boolean(), service_version: ts.string() }),
});

function parse(env: Record<string, string | undefined>, logger: Logger = createLogger()) {
  return parseEnvVars({ schema, logger, env });
}

describe('parseEnvVars', () => {
  it('resolves independent server and credential keys', () => {
    expect(
      parse({
        NOEMATA_ENCRYPTION_SERVER_KEY: 'ab'.repeat(32),
        NOEMATA_ENCRYPTION_CREDENTIAL_KEY: 'cd'.repeat(32),
      }),
    ).toEqual({ encryption: { server_key: 'ab'.repeat(32), credential_key: 'cd'.repeat(32) } });
  });

  it('resolves a snake_case key instead of splitting on every underscore', () => {
    // Used to produce `db.clickhouse.default.database`, a path that does not
    // exist — the setting was dropped and the config file's value stood.
    expect(parse({ NOEMATA_DB_CLICKHOUSE_DEFAULT_DATABASE: 'default' })).toEqual({
      db: { clickhouse: { default_database: 'default' } },
    });
  });

  it('resolves other snake_case keys', () => {
    expect(
      parse({
        NOEMATA_DB_CLICKHOUSE_REQUEST_TIMEOUT: '120',
        NOEMATA_TELEMETRY_SERVICE_VERSION: '1.2.3',
      }),
    ).toEqual({
      db: { clickhouse: { request_timeout: 120 } },
      telemetry: { service_version: '1.2.3' },
    });
  });

  it('keeps single-word nested paths working', () => {
    expect(
      parse({
        NOEMATA_API_SERVER_PORT: '4000',
        NOEMATA_API_SERVER_HOSTNAME: 'envhost.local',
        NOEMATA_TELEMETRY_ENABLED: 'false',
      }),
    ).toEqual({
      api: { server: { port: 4000, hostname: 'envhost.local' } },
      telemetry: { enabled: false },
    });
  });

  it('keeps a plain string value a string', () => {
    expect(parse({ NOEMATA_DB_CLICKHOUSE_HOSTS: 'ch.local' })).toEqual({
      db: { clickhouse: { hosts: 'ch.local' } },
    });
  });

  it('takes a JSON value for a whole subtree', () => {
    const principal = { instance_identity: { basic: { username: 'sa' } } };

    expect(parse({ NOEMATA_API_SECURITY_PRINCIPAL: JSON.stringify(principal) })).toEqual({
      api: { security: { principal } },
    });
  });

  it('resolves a key through a union variant', () => {
    expect(
      parse({ NOEMATA_API_SECURITY_PRINCIPAL_INSTANCE_IDENTITY_BASIC_USERNAME: 'sa' }),
    ).toEqual({
      api: { security: { principal: { instance_identity: { basic: { username: 'sa' } } } } },
    });
  });

  it('treats the rest of the name as one key under an open map', () => {
    expect(parse({ NOEMATA_DB_CLICKHOUSE_QUERY_SETTINGS_MAX_EXECUTION_TIME: '30' })).toEqual({
      db: { clickhouse: { query_settings: { max_execution_time: 30 } } },
    });
  });

  it('ignores non-config NOEMATA_* variables silently', () => {
    const logger = createLogger();

    const result = parse(
      {
        NOEMATA_PROJECT_DIR: '/projects/demo',
        NOEMATA_PASSWORD: 'secret',
        NOEMATA_ROOT_DIR: '/opt/noemata',
        NOEMATA_WORKTREE_OFFSET: '7',
        NOEMATA_SERVER_CONFIG: '{"instance_id":"abc"}',
      },
      logger,
    );

    expect(result).toEqual({});
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('warns when a variable addresses the config but matches no key', () => {
    const logger = createLogger();

    const result = parse({ NOEMATA_DB_CLICKHOUSE_DEFAULT_DB: 'default' }, logger);

    expect(result).toEqual({});
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(vi.mocked(logger.warn).mock.calls[0][0]).toMatchInlineSnapshot(
      `"Ignoring NOEMATA_DB_CLICKHOUSE_DEFAULT_DB: \`db.clickhouse\` resolves, but \`default_db\` matches no key under it (known keys: default_database, hosts, query_settings, request_timeout)."`,
    );
  });

  it('warns when only the first segment resolves', () => {
    const logger = createLogger();

    expect(parse({ NOEMATA_TELEMETRY_NOPE: 'x' }, logger)).toEqual({});
    expect(vi.mocked(logger.warn).mock.calls[0][0]).toMatchInlineSnapshot(
      `"Ignoring NOEMATA_TELEMETRY_NOPE: \`telemetry\` resolves, but \`nope\` matches no key under it (known keys: enabled, service_version)."`,
    );
  });

  it('ignores the bare NOEMATA_ prefix', () => {
    const logger = createLogger();

    expect(parse({ NOEMATA_: 'x' }, logger)).toEqual({});
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('skips variables with no value', () => {
    expect(parse({ NOEMATA_API_SERVER_PORT: undefined })).toEqual({});
  });
});
