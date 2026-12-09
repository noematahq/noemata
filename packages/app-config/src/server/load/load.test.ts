import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Logger } from '@noemata/telemetry/logger';
import {
  InvalidReadOnlyLevelError,
  ReservedQuerySettingError,
} from '@noemata/specs/model/db/clickhouse_query_settings_errors.ts';
import { loadConfig } from './load.ts';
import { loadServerTelemetryConfig } from './load_server_telemetry_config.ts';

// Create a mock logger
function createMockLogger(): Logger {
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

describe('loadConfig', () => {
  let tmpDir: string;
  let logger: Logger;
  const originalEnv = process.env;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'loadconfig-test-'));
    logger = createMockLogger();
    // Reset env to a clean state
    process.env = { ...originalEnv };
  });

  afterEach(async () => {
    process.env = originalEnv;
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it('loads nested encryption keys from the environment over file configuration', async () => {
    process.env.NOEMATA_ENCRYPTION_SERVER_KEY = 'ab'.repeat(32);
    process.env.NOEMATA_ENCRYPTION_CREDENTIAL_KEY = 'cd'.repeat(32);
    const config = await loadConfig({
      env: process.env,
      sources: [{ encryption: { server_key: 'ef'.repeat(32), credential_key: null } }],
      logger,
    });
    expect(config.encryption).toEqual({
      server_key: 'ab'.repeat(32),
      credential_key: 'cd'.repeat(32),
    });
  });

  describe('file loading', () => {
    it('loads JSON config files', async () => {
      const configPath = path.join(tmpDir, 'config.json');
      await fs.writeFile(configPath, JSON.stringify({ api: { server: { port: 9000 } } }));

      const config = await loadConfig({ env: process.env, sources: [configPath], logger });

      expect(config.api.server.port).toBe(9000);
    });

    it('loads YAML config files with .yaml extension', async () => {
      const configPath = path.join(tmpDir, 'config.yaml');
      await fs.writeFile(configPath, 'api:\n  server:\n    port: 9001\n');

      const config = await loadConfig({ env: process.env, sources: [configPath], logger });

      expect(config.api.server.port).toBe(9001);
    });

    it('loads YAML config files with .yml extension', async () => {
      const configPath = path.join(tmpDir, 'config.yml');
      await fs.writeFile(configPath, 'api:\n  server:\n    hostname: custom.host\n');

      const config = await loadConfig({ env: process.env, sources: [configPath], logger });

      expect(config.api.server.hostname).toBe('custom.host');
    });

    it('processes files in order, later overriding earlier', async () => {
      const config1Path = path.join(tmpDir, 'config1.json');
      const config2Path = path.join(tmpDir, 'config2.json');
      await fs.writeFile(
        config1Path,
        JSON.stringify({ api: { server: { port: 8001, hostname: 'first' } } }),
      );
      await fs.writeFile(config2Path, JSON.stringify({ api: { server: { port: 8002 } } }));

      const config = await loadConfig({
        env: process.env,
        sources: [config1Path, config2Path],
        logger,
      });

      expect(config.api.server.port).toBe(8002);
      expect(config.api.server.hostname).toBe('first'); // Not overridden
    });

    it('skips non-existent files silently', async () => {
      const existingPath = path.join(tmpDir, 'exists.json');
      const nonExistentPath = path.join(tmpDir, 'does-not-exist.json');
      await fs.writeFile(existingPath, JSON.stringify({ api: { server: { port: 7777 } } }));

      const config = await loadConfig({
        env: process.env,
        sources: [nonExistentPath, existingPath],
        logger,
      });

      expect(config.api.server.port).toBe(7777);
      expect(logger.debug).toHaveBeenCalledWith(expect.stringContaining('not found'));
    });

    it('throws for unsupported file extensions', async () => {
      const configPath = path.join(tmpDir, 'config.txt');
      await fs.writeFile(configPath, 'some content');

      await expect(loadConfig({ env: process.env, sources: [configPath], logger })).rejects.toThrow(
        'Unsupported config file extension: .txt',
      );
    });
  });

  describe('default config', () => {
    it('uses default values when no files provided', async () => {
      const config = await loadConfig({ env: process.env, sources: [], logger });

      expect(config.telemetry.enabled).toBe(true);
      expect(config.api.server.hostname).toBe('localhost');
      expect(config.api.server.port).toBe('auto');
    });

    it('serves the project directory with the local coordinator by default', async () => {
      const config = await loadConfig({ env: process.env, sources: [], logger });

      expect({ fs: config.fs, coordination: config.coordination }).toEqual({
        fs: { local: {} },
        coordination: { local: {} },
      });
    });

    it('merges file config with defaults', async () => {
      const configPath = path.join(tmpDir, 'config.json');
      await fs.writeFile(configPath, JSON.stringify({ api: { server: { port: 9999 } } }));

      const config = await loadConfig({ env: process.env, sources: [configPath], logger });

      expect(config.api.server.port).toBe(9999);
      expect(config.api.server.hostname).toBe('localhost'); // Default preserved
      expect(config.telemetry.enabled).toBe(true); // Default preserved
    });
  });

  describe('default authentication', () => {
    it('requires no login only on a server that this machine alone reaches', async () => {
      const authentication = async (api: Record<string, unknown>) =>
        (await loadConfig({ env: {}, sources: [{ api }], logger })).api.authentication;
      const signIn = { sign_in: { run_as: 'instance' } };

      expect({
        'default address': await authentication({}),
        '127.0.0.1': await authentication({ server: { hostname: '127.0.0.1' } }),
        '0.0.0.0': await authentication({ server: { hostname: '0.0.0.0' } }),
        'a name': await authentication({ server: { hostname: 'noemata.internal' } }),
        'localhost behind a TLS proxy': await authentication({ server: { tls: 'external' } }),
        'explicit none on 0.0.0.0': await authentication({
          authentication: 'none',
          server: { hostname: '0.0.0.0' },
        }),
        'explicit basic on localhost': await authentication({
          authentication: { basic: { run_as: 'user' } },
        }),
      }).toEqual({
        'default address': 'none',
        '127.0.0.1': 'none',
        '0.0.0.0': signIn,
        'a name': signIn,
        'localhost behind a TLS proxy': signIn,
        'explicit none on 0.0.0.0': 'none',
        'explicit basic on localhost': { basic: { run_as: 'user' } },
      });
    });

    it('follows a listen address set from the environment', async () => {
      const config = await loadConfig({
        env: { NOEMATA_API_SERVER_HOSTNAME: '0.0.0.0' },
        sources: [],
        logger,
      });

      expect(config.api.authentication).toEqual({ sign_in: { run_as: 'instance' } });
    });
  });

  describe('environment variables', () => {
    it('parses simple env vars', async () => {
      process.env.NOEMATA_TELEMETRY_ENABLED = 'false';

      const config = await loadConfig({ env: process.env, sources: [], logger });

      expect(config.telemetry.enabled).toBe(false);
    });

    it('parses nested env vars with underscore separator', async () => {
      process.env.NOEMATA_API_SERVER_PORT = '4000';
      process.env.NOEMATA_API_SERVER_HOSTNAME = 'envhost.local';

      const config = await loadConfig({ env: process.env, sources: [], logger });

      expect(config.api.server.port).toBe(4000);
      expect(config.api.server.hostname).toBe('envhost.local');
    });

    it('env vars override file configs', async () => {
      const configPath = path.join(tmpDir, 'config.json');
      await fs.writeFile(configPath, JSON.stringify({ api: { server: { port: 5000 } } }));
      process.env.NOEMATA_API_SERVER_PORT = '6000';

      const config = await loadConfig({ env: process.env, sources: [configPath], logger });

      expect(config.api.server.port).toBe(6000);
    });

    it('parses JSON values in env vars', async () => {
      process.env.NOEMATA_DB_CLICKHOUSE_HOSTS = 'ch.local';

      const config = await loadConfig({ env: process.env, sources: [], logger });

      expect(config.db).toEqual({
        clickhouse: { hosts: 'ch.local' },
      });
    });

    it('sets a snake_case config key from the environment', async () => {
      const configPath = path.join(tmpDir, 'config.json');
      await fs.writeFile(
        configPath,
        JSON.stringify({ db: { clickhouse: { hosts: 'ch.local', default_database: 'otel' } } }),
      );
      process.env.NOEMATA_DB_CLICKHOUSE_DEFAULT_DATABASE = 'default';

      const config = await loadConfig({ env: process.env, sources: [configPath], logger });

      // Splitting on every underscore produced `db.clickhouse.default.database`,
      // so the file's `otel` silently stood and the server booted against a
      // database that doesn't exist.
      expect(config.db).toEqual({
        clickhouse: { hosts: 'ch.local', default_database: 'default' },
      });
    });

    it.each([
      ['NOEMATA_DB_CLICKHOUSE_READONLY', '0', InvalidReadOnlyLevelError],
      ['NOEMATA_DB_CLICKHOUSE_QUERY_SETTINGS_READONLY', '0', ReservedQuerySettingError],
    ])('rejects %s=%s', async (name, value, error) => {
      process.env.NOEMATA_DB_CLICKHOUSE_HOSTS = 'ch.local';
      process.env[name] = value;

      await expect(loadConfig({ env: process.env, sources: [], logger })).rejects.toThrow(error);
    });

    it('ignores process-level NOEMATA_* variables without polluting the config', async () => {
      process.env.NOEMATA_PROJECT_DIR = '/projects/demo';
      process.env.NOEMATA_PASSWORD = 'secret';

      const config = await loadConfig({ env: process.env, sources: [], logger });

      expect(config).not.toHaveProperty('project');
      expect(config).not.toHaveProperty('ch');
      expect(logger.warn).not.toHaveBeenCalled();
    });
  });

  describe('merge order', () => {
    it('applies configs in correct order: defaults -> files -> env', async () => {
      // Default: port 6501
      const config1Path = path.join(tmpDir, 'config1.json');
      const config2Path = path.join(tmpDir, 'config2.json');

      await fs.writeFile(config1Path, JSON.stringify({ api: { server: { port: 1111 } } }));
      await fs.writeFile(config2Path, JSON.stringify({ api: { server: { port: 2222 } } }));
      process.env.NOEMATA_API_SERVER_PORT = '3333';

      const config = await loadConfig({
        env: process.env,
        sources: [config1Path, config2Path],
        logger,
      });

      // env (3333) overrides file2 (2222) overrides file1 (1111) overrides default (6501)
      expect(config.api.server.port).toBe(3333);
    });
  });

  describe('complex scenarios', () => {
    it('handles mixed JSON and YAML files', async () => {
      const jsonPath = path.join(tmpDir, 'base.json');
      const yamlPath = path.join(tmpDir, 'override.yaml');

      await fs.writeFile(
        jsonPath,
        JSON.stringify({
          api: { server: { hostname: 'json-host', port: 1000 } },
          telemetry: { enabled: true },
        }),
      );
      await fs.writeFile(
        yamlPath,
        'api:\n  server:\n    port: 2000\ntelemetry:\n  enabled: false\n',
      );

      const config = await loadConfig({ env: process.env, sources: [jsonPath, yamlPath], logger });

      expect(config.api.server.hostname).toBe('json-host');
      expect(config.api.server.port).toBe(2000);
      expect(config.telemetry.enabled).toBe(false);
    });

    it('replaces the default authentication with the configured method', async () => {
      const configPath = path.join(tmpDir, 'config.json');
      await fs.writeFile(configPath, JSON.stringify({ api: { authentication: { basic: {} } } }));

      const config = await loadConfig({ env: process.env, sources: [configPath], logger });

      expect(config.api.authentication).toEqual({ basic: {} });
    });

    it('merges clickhouse db properties normally', async () => {
      const configPath = path.join(tmpDir, 'config.json');
      await fs.writeFile(
        configPath,
        JSON.stringify({
          db: {
            clickhouse: {
              hosts: 'ch.example.com',
            },
          },
        }),
      );

      const config = await loadConfig({ env: process.env, sources: [configPath], logger });

      expect(config.db).toEqual({
        clickhouse: { hosts: 'ch.example.com' },
      });
    });

    it('merges an fs override into the variant the generated config selected', async () => {
      const generatedPath = path.join(tmpDir, 'server.json');
      const overridesPath = path.join(tmpDir, 'server.overrides.json');

      // What `noemata compose up` generates for a project with `fs: { sync: {} }`.
      await fs.writeFile(generatedPath, JSON.stringify({ fs: { sync: {} } }));
      // What the user hand-authors to also pin the file store's database.
      await fs.writeFile(overridesPath, JSON.stringify({ fs: { sync: { database: 'default' } } }));

      const config = await loadConfig({
        env: process.env,
        sources: [generatedPath, overridesPath],
        logger,
      });

      expect(config.fs).toEqual({ sync: { database: 'default' } });
    });

    it('still replaces fs when the override switches variant', async () => {
      const generatedPath = path.join(tmpDir, 'server.json');
      const overridesPath = path.join(tmpDir, 'server.overrides.json');

      await fs.writeFile(generatedPath, JSON.stringify({ fs: { sync: {} } }));
      await fs.writeFile(
        overridesPath,
        JSON.stringify({ fs: { remote: { database: 'default' } } }),
      );

      const config = await loadConfig({
        env: process.env,
        sources: [generatedPath, overridesPath],
        logger,
      });

      expect(config.fs).toEqual({ remote: { database: 'default' } });
    });

    it('reads the instance identity from its two variables, over the files', async () => {
      const generatedPath = path.join(tmpDir, 'server.json');
      await fs.writeFile(
        generatedPath,
        JSON.stringify({
          db: {
            clickhouse: {
              hosts: 'ch.local',
              instance_identity: { basic: { username: 'file', password: 'file' } },
            },
          },
        }),
      );
      vi.stubEnv('NOEMATA_INSTANCE_IDENTITY_USERNAME', 'svc');
      // A numeric password stays a string.
      vi.stubEnv('NOEMATA_INSTANCE_IDENTITY_PASSWORD', '12345');

      const config = await loadConfig({ env: process.env, sources: [generatedPath], logger });

      expect(config.db?.clickhouse.instance_identity).toEqual({
        basic: { username: 'svc', password: '12345' },
      });
    });

    it('refuses one instance identity variable without the other', async () => {
      vi.stubEnv('NOEMATA_INSTANCE_IDENTITY_USERNAME', 'svc');
      vi.stubEnv('NOEMATA_INSTANCE_IDENTITY_PASSWORD', undefined);

      await expect(loadConfig({ env: process.env, sources: [], logger })).rejects.toThrow(
        'NOEMATA_INSTANCE_IDENTITY_PASSWORD is not set.',
      );
    });

    it('replaces the authentication method across files', async () => {
      const signInPath = path.join(tmpDir, 'sign_in.json');
      const basicPath = path.join(tmpDir, 'basic.json');
      const clickhouse = {
        hosts: 'ch.local',
        instance_identity: { basic: { username: 'sa', password: 'pass' } },
      };

      await fs.writeFile(
        signInPath,
        JSON.stringify({
          db: { clickhouse },
          api: { authentication: { sign_in: { run_as: 'instance', verify: 'sign_in' } } },
        }),
      );
      await fs.writeFile(
        basicPath,
        JSON.stringify({ api: { authentication: { basic: { run_as: 'user' } } } }),
      );

      const config = await loadConfig({
        env: process.env,
        sources: [signInPath, basicPath],
        logger,
      });

      expect(config.api.authentication).toEqual({ basic: { run_as: 'user' } });
    });
  });
});

it('loads identical telemetry for process startup and full application config', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'telemetry-config-test-'));
  const file = path.join(dir, 'server.yml');
  vi.stubEnv('NOEMATA_TELEMETRY_ENVIRONMENT', 'staging');
  vi.stubEnv('NOEMATA_TELEMETRY_LOGGING_LEVEL', 'debug');
  vi.stubEnv('NOEMATA_TELEMETRY_METRICS_QUERY_PREPARATION', 'true');
  try {
    await fs.writeFile(
      file,
      'telemetry:\n  environment: demo\n  tracing:\n    sampler:\n      always_off: {}\n',
    );
    const logger = createMockLogger();
    const [appConfig, telemetryConfig] = await Promise.all([
      loadConfig({ env: process.env, sources: [file], logger }),
      loadServerTelemetryConfig({ sources: [file], logger }),
    ]);
    expect(appConfig.telemetry).toEqual(telemetryConfig);
    expect(telemetryConfig).toMatchObject({
      environment: 'staging',
      logging: { level: 'debug' },
      metrics: { query_preparation: true },
      tracing: { sampler: { always_off: {} } },
    });
  } finally {
    vi.unstubAllEnvs();
    await fs.rm(dir, { recursive: true, force: true });
  }
});
