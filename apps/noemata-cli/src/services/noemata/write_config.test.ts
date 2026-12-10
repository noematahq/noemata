import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import yaml from 'yaml';
import type { AuthenticationConfig } from '@noemata/app-config/config/api/authentication_config.ts';
import type { TelemetryConfig } from '@noemata/telemetry';
import type { ProjectConfig } from '@noemata/project-config/project_config.ts';
import type { ProjectPaths } from '../../project/project_paths.ts';
import { getBuildId } from '../../build_id.ts';
import { getCliVersion } from '../../version.ts';
import { buildNoemataConfig, writeNoemataConfig } from './write_config.ts';

interface NoemataYml {
  workers?: ProjectConfig['workers'];
  db?: { clickhouse?: { hosts?: string; default_database?: string } };
  coordination?: { clickhouse_keeper?: {}; local?: { path?: string } };
  workflows?: ProjectConfig['workflows'];
  telemetry?: TelemetryConfig;
  api?: { server?: { port?: number; tls?: { file?: { cert_path?: string; key_path?: string } } } };
  agents?: { claude_code?: { cwd?: string } };
}

describe('writeNoemataConfig', () => {
  let tmpDir: string;
  let paths: ProjectPaths;

  it('maps authored authentication, session and coordination', () => {
    const authentication: AuthenticationConfig = [
      { sign_in: { run_as: 'instance', verify: 'sign_in' } },
      { basic: { run_as: 'user' } },
    ];
    expect(
      buildNoemataConfig(
        paths,
        {
          db: { clickhouse: { binary: {} } },
          api: { authentication, session: { lifetime: '30m' } },
          coordination: { local: { path: '/custom-coordination' } },
        },
        null,
      ),
    ).toMatchObject({
      api: { authentication, session: { lifetime: '30m' } },
      coordination: { local: { path: '/custom-coordination' } },
    });
  });

  beforeEach(async () => {
    tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'noemata-write-config-test-'));
    paths = {
      root: tmpDir,
      coordinationDir: path.join(tmpDir, '.data/coordination'),
      server: {
        dir: path.join(tmpDir, 'config/server'),
        configFile: path.join(tmpDir, 'config/server/server.yml'),
        overridesFile: path.join(tmpDir, 'config/server/server.overrides.yml'),
      },
      tls: {
        dir: path.join(tmpDir, '.data/tls'),
        cert_path: path.join(tmpDir, '.data/tls/cert.pem'),
        key_path: path.join(tmpDir, '.data/tls/key.pem'),
      },
    } as ProjectPaths;
  });

  afterEach(async () => {
    await fsp.rm(tmpDir, { recursive: true, force: true });
  });

  async function readConfig(): Promise<NoemataYml> {
    return yaml.parse(await fsp.readFile(paths.server.configFile, 'utf-8')) as NoemataYml;
  }

  it('writes ClickHouse database pointing at the configured HTTP port for local binary mode', async () => {
    const project: ProjectConfig = {
      db: {
        clickhouse: {
          binary: { version: '26.4', http_port: 8124 },
        },
      },
    };

    await writeNoemataConfig(paths, project, null);

    expect(await readConfig()).toEqual({
      instance_id: expect.stringMatching(/^[a-z]+-[a-z]+-[a-f0-9]{12}$/),
      deployment: { name: 'noemata' },
      // No `api.authentication`: the server chooses a login by its listen
      // address. No credentials: the server gets its instance identity from
      // its environment.
      db: {
        clickhouse: {
          hosts: 'http://127.0.0.1:8124',
          default_database: 'default',
        },
      },
      // A project without `fs` is `fs.local`, which keeps its coordination on disk.
      coordination: { local: { path: paths.coordinationDir } },
      // A project without `fs` serves its own directory.
      fs: { local: {} },
      telemetry: {
        build_id: getBuildId(),
        service_version: getCliVersion(),
      },
    });
  });

  it('coordinates an fs.remote deployment through the embedded Keeper of the managed binary', async () => {
    const project: ProjectConfig = {
      db: { clickhouse: { binary: {} } },
      fs: { remote: {} },
    };

    await writeNoemataConfig(paths, project, null);

    expect((await readConfig()).coordination).toEqual({ clickhouse_keeper: {} });
  });

  it.each([false, true])(
    'coordinates external fs.remote with disk=%s through Keeper',
    async (disk) => {
      const project: ProjectConfig = {
        db: { clickhouse: { external: { hosts: 'https://ch.example.com:443' } } },
        fs: { remote: { disk } },
      };

      await writeNoemataConfig(paths, project, null);

      expect((await readConfig()).coordination).toEqual({ clickhouse_keeper: {} });
    },
  );

  it('materializes workflow enablement and retention verbatim', async () => {
    const project: ProjectConfig = {
      workflows: { enabled: true, run_retention_days: 7, schedule_state_retention_days: 365 },
    };

    await writeNoemataConfig(paths, project, null);

    expect((await readConfig()).workflows).toEqual({
      enabled: true,
      run_retention_days: 7,
      schedule_state_retention_days: 365,
    });
  });

  it('materializes worker switches and per-kind limits verbatim', async () => {
    const workers = {
      enabled: false,
      kinds: { sql: { enabled: true, max_threads: 2, max_queue: 8 } },
    };
    await writeNoemataConfig(paths, { workers }, null);
    expect((await readConfig()).workers).toEqual(workers);
  });

  it('materializes workflow delivery limits and HTTP grant verbatim', async () => {
    const workflows: ProjectConfig['workflows'] = {
      http: { allowed_hosts: ['slack.com', 'api.github.com'] },
      delivery: { max_pending_batches: 8, max_pending_bytes: 1048576, overflow: 'drop_oldest' },
    };
    await writeNoemataConfig(paths, { workflows }, null);
    expect((await readConfig()).workflows).toEqual(workflows);
  });

  it('supports disabling workers without a kinds block', async () => {
    await writeNoemataConfig(paths, { workers: { enabled: false } }, null);
    expect((await readConfig()).workers).toEqual({ enabled: false });
  });

  it('uses the local coordinator under the state directory for external ClickHouse (no Keeper promise)', async () => {
    const project: ProjectConfig = {
      db: {
        clickhouse: {
          external: { hosts: 'https://ch.example.com:443' },
        },
      },
    };

    await writeNoemataConfig(paths, project, null);

    expect((await readConfig()).coordination).toEqual({
      local: { path: paths.coordinationDir },
    });
  });

  it('writes the external `hosts` string verbatim for external ClickHouse', async () => {
    const project: ProjectConfig = {
      db: {
        clickhouse: {
          external: { hosts: 'https://ch.example.com:443' },
        },
      },
    };

    await writeNoemataConfig(paths, project, null);

    expect((await readConfig()).db?.clickhouse?.hosts).toBe('https://ch.example.com:443');
  });

  it('emits telemetry.collector.hosts for a local binary collector', async () => {
    const project: ProjectConfig = {
      collect: {
        collector: { binary: { version: '0.151.0', http_port: 4318, grpc_port: 4317 } },
      },
    };

    await writeNoemataConfig(paths, project, null);

    expect((await readConfig()).telemetry?.collector?.hosts).toBe('http://127.0.0.1:4318');
  });

  it('honors a non-default HTTP port', async () => {
    const project: ProjectConfig = {
      collect: {
        collector: { binary: { version: '0.151.0', http_port: 14318, grpc_port: 14317 } },
      },
    };

    await writeNoemataConfig(paths, project, null);

    expect((await readConfig()).telemetry?.collector?.hosts).toBe('http://127.0.0.1:14318');
  });

  it('passes through the external collector `hosts` URL verbatim', async () => {
    const project: ProjectConfig = {
      collect: {
        collector: { external: { hosts: 'http://otel.example:4318' } },
      },
    };

    await writeNoemataConfig(paths, project, null);

    expect((await readConfig()).telemetry?.collector?.hosts).toBe('http://otel.example:4318');
  });

  it('forwards a project-authored telemetry.collector.hosts even with no collect.collector', async () => {
    const project: ProjectConfig = {
      telemetry: {
        collector: { hosts: 'http://collector.example:4318' },
        environment: 'demo',
      },
    };

    await writeNoemataConfig(paths, project, null);

    expect((await readConfig()).telemetry).toEqual({
      build_id: getBuildId(),
      collector: { hosts: 'http://collector.example:4318' },
      environment: 'demo',
      service_version: getCliVersion(),
    });
  });

  it('lets a project-authored telemetry.collector.hosts win over the derived one', async () => {
    const project: ProjectConfig = {
      collect: {
        collector: { binary: { version: '0.151.0', http_port: 4318, grpc_port: 4317 } },
      },
      telemetry: {
        collector: { hosts: 'http://collector.example:4318', protocol: 'grpc' },
      },
    };

    await writeNoemataConfig(paths, project, null);

    expect((await readConfig()).telemetry?.collector).toEqual({
      hosts: 'http://collector.example:4318',
      protocol: 'grpc',
    });
  });

  it('overrides a project-authored telemetry.service_version with the CLI version', async () => {
    const project: ProjectConfig = {
      telemetry: { service_version: '0.0.0-stale' },
    };

    await writeNoemataConfig(paths, project, null);

    expect((await readConfig()).telemetry?.service_version).toBe(getCliVersion());
  });

  it('preserves nested telemetry keys such as server.attributes and browser.enabled', async () => {
    const project: ProjectConfig = {
      telemetry: {
        environment: 'demo',
        attributes: { 'deployment.role': 'readonly' },
        server: {
          attributes: { 'service.name': 'noemata-readonly-demo' },
          tracing: { enabled: true },
        },
        browser: { enabled: false },
      },
    };

    await writeNoemataConfig(paths, project, null);

    expect((await readConfig()).telemetry).toEqual({
      environment: 'demo',
      attributes: { 'deployment.role': 'readonly' },
      server: {
        attributes: { 'service.name': 'noemata-readonly-demo' },
        tracing: { enabled: true },
      },
      browser: { enabled: false },
      build_id: getBuildId(),
      service_version: getCliVersion(),
    });
  });

  it('resolves the server port and omits TLS for a local app with no TLS choice', async () => {
    const project: ProjectConfig = {
      app: { local: { port: 4123 } },
    };

    await writeNoemataConfig(paths, project, null);

    expect((await readConfig()).api?.server).toEqual({ port: 4123 });
  });

  it('points tls.file at the generated cert when the local app opts into TLS', async () => {
    const project: ProjectConfig = {
      app: { local: { port: 4123, tls: 'mkcert' } },
    };

    await writeNoemataConfig(paths, project, null);

    expect((await readConfig()).api?.server).toEqual({
      port: 4123,
      tls: { file: { cert_path: paths.tls.cert_path, key_path: paths.tls.key_path } },
    });
  });

  it('resolves a relative agent cwd against the project dir', async () => {
    const project: ProjectConfig = {
      agents: { claude_code: { cwd: 'sub/dir' } },
    };

    await writeNoemataConfig(paths, project, null);

    expect((await readConfig()).agents?.claude_code?.cwd).toBe(path.join(tmpDir, 'sub/dir'));
  });

  it('keeps an absolute agent cwd verbatim', async () => {
    const project: ProjectConfig = {
      agents: { claude_code: { cwd: '/abs/agent/dir' } },
    };

    await writeNoemataConfig(paths, project, null);

    expect((await readConfig()).agents?.claude_code?.cwd).toBe('/abs/agent/dir');
  });

  it('passes the agents block through untouched when no cwd is set', async () => {
    const project: ProjectConfig = {
      agents: { claude_code: {} },
    };

    await writeNoemataConfig(paths, project, null);

    expect((await readConfig()).agents).toEqual({ claude_code: {} });
  });

  it('omits the db section but still stamps the version when the project has neither db nor collector', async () => {
    await writeNoemataConfig(paths, {}, null);

    const cfg = await readConfig();
    expect(cfg.db).toBeUndefined();
    expect(cfg.telemetry).toEqual({ build_id: getBuildId(), service_version: getCliVersion() });
  });
});
