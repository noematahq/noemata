import { resolve as resolvePath } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { AuthenticationConfig } from '@noemata/app-config/config/api/authentication_config.ts';
import { resolveAppConfig } from '@noemata/app-config/load/resolve_app_config.ts';
import { loadConfig } from '@noemata/app-config/load/load.ts';
import type { Logger } from '@noemata/telemetry/logger';
import { createValidatorFromSchema } from '@noemata/tinyschema';
import { singleTenantAppConfigSchema } from '@noemata/app-config/config/app/single_tenant_config.ts';
import { resolveProjectConfig } from './resolve_project_config.ts';
import { projectAppConfig, type ProjectAppConfigContext } from './project_app_config.ts';
import type { ProjectConfig } from './project_config.ts';

let lifetime: AbortController;
beforeEach(() => {
  lifetime = new AbortController();
});
afterEach(() => {
  lifetime.abort();
  vi.unstubAllEnvs();
});
const host: ProjectAppConfigContext = {
  instanceId: null,
  serviceVersion: '1.2.3',
  buildID: 'test-build',
  coordinationDir: '/project/.data/coordination',
  tlsFiles: { cert_path: '/project/.data/tls/cert.pem', key_path: '/project/.data/tls/key.pem' },
};
const authored: ProjectConfig = {
  db: {
    clickhouse: {
      binary: {
        request_timeout: 25,
        readonly: 2,
        cluster: false,
        query_settings: { max_threads: 2 },
      },
    },
  },
  app: { local: { port: 'worktree', tls: 'self-signed' } },
  collect: { collector: { binary: {} } },
  fs: { remote: {} },
  deployment: { worktree: {} },
  workers: { server: {}, browser: {} },
  shared_memory: {},
  workflows: { enabled: true },
  agents: { claude_code: { cwd: '/project/agent' } },
};
async function resolve(config: ProjectConfig) {
  return resolveProjectConfig(config, {
    worktreeName: 'feature',
    portOffset: 4,
    serverBasePort: 3210,
    resolvePath: (path) => resolvePath('/project', path),
    isPortAvailable: async () => true,
    signal: lifetime.signal,
  });
}
function logger(): Logger {
  return {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    fatal: vi.fn(),
    trace: vi.fn(),
    child: vi.fn(),
    isLogLevelEnabled: vi.fn(),
  };
}

it('maps project settings without leaking service-management fields or mutating input', async () => {
  const project = await resolve(authored);
  const before = structuredClone(project);
  expect(projectAppConfig(project, host)).toEqual({
    instance_id: null,
    multi_tenancy: { enabled: false },
    deployment: { name: 'noemata_wt_feature' },
    data: { dir: '/project/.data' },
    db: {
      clickhouse: {
        hosts: 'http://127.0.0.1:8123',
        default_database: 'default',
        request_timeout: 25,
        readonly: 2,
        cluster: false,
        query_settings: { max_threads: 2 },
      },
    },
    fs: { remote: { disk: false } },
    coordination: { clickhouse_keeper: {} },
    api: {
      server: {
        enabled: true,
        port: 3214,
        tls: { file: host.tlsFiles },
      },
    },
    telemetry: {
      service_version: '1.2.3',
      build_id: 'test-build',
      collector: { hosts: 'http://127.0.0.1:4318' },
    },
    workers: authored.workers,
    workflows: authored.workflows,
    agents: authored.agents,
  });
  expect(project).toEqual(before);
});

it('disables a local API for external apps and preserves external endpoints and telemetry', async () => {
  const project = await resolve({
    ...authored,
    db: {
      clickhouse: {
        external: {
          hosts: 'https://db.example',
          max_client_connections: 3,
          max_server_connections: 5,
        },
      },
    },
    app: { external: { hosts: 'https://app.example' } },
    collect: {},
    telemetry: { collector: { hosts: 'https://otel.example' } },
    agents: false,
  });
  const layer = projectAppConfig(project, { ...host, tlsFiles: null });
  expect(layer).toMatchObject({
    api: { server: { enabled: false } },
    coordination: { local: { path: '/project/.data/coordination' } },
    db: {
      clickhouse: {
        hosts: 'https://db.example',
        max_client_connections: 3,
        max_server_connections: 5,
      },
    },
    telemetry: { collector: { hosts: 'https://otel.example' } },
  });
  expect(layer).not.toHaveProperty('agents');
});

it('requires TLS paths only for a local TLS server', async () => {
  const secure = await resolve(authored);
  expect(() => projectAppConfig(secure, { ...host, tlsFiles: null })).toThrow(
    'certificate and key paths',
  );
  const plain = await resolve({
    ...authored,
    fs: { local: {} },
    app: { local: { tls: 'none' } },
    collect: {},
  });
  expect(projectAppConfig(plain, { ...host, tlsFiles: null })).toMatchObject({
    api: { server: { tls: 'none' } },
    coordination: { local: { path: '/project/.data/coordination' } },
    telemetry: { service_version: '1.2.3', build_id: 'test-build' },
  });
  expect(projectAppConfig(plain, host).telemetry).not.toHaveProperty('collector');
  expect(projectAppConfig(plain, { ...host, buildID: null }).telemetry).not.toHaveProperty(
    'build_id',
  );
});

it('shares override and environment precedence with the server loader', async () => {
  const project = await resolve({
    ...authored,
    api: { authentication: { sign_in: { run_as: 'instance' } } },
  });
  const layer = projectAppConfig(project, host);
  const layers = [
    layer,
    {
      api: { authentication: { basic: { run_as: 'user' } }, server: { port: 4000, tls: 'none' } },
      fs: { local: {} },
      coordination: { local: { path: '/override' } },
    },
  ];
  const env = {
    NOEMATA_API_AUTHENTICATION: 'none',
    NOEMATA_API_SERVER_PORT: '5000',
    NOEMATA_INSTANCE_IDENTITY_USERNAME: 'service',
    NOEMATA_INSTANCE_IDENTITY_PASSWORD: '12345',
    NOEMATA_DB_CLICKHOUSE_INSTANCE_IDENTITY_BASIC_USERNAME: 'explicit',
    NOEMATA_TELEMETRY_COLLECTOR_HOSTS: 'https://override.example',
  };
  const before = structuredClone(layers);
  vi.stubEnv('NOEMATA_API_SERVER_PORT', '6000');
  const log = logger();
  const [direct, loaded] = await Promise.all([
    resolveAppConfig({ layers, env, logger: log }),
    loadConfig({ sources: layers, env, logger: log }),
  ]);
  expect(direct).toEqual(loaded);
  expect(direct).toMatchObject({
    api: { authentication: 'none', server: { port: 5000, tls: 'none', hostname: 'localhost' } },
    db: {
      clickhouse: { instance_identity: { basic: { username: 'explicit', password: '12345' } } },
    },
    fs: { local: {} },
    coordination: { local: { path: '/override' } },
    telemetry: { collector: { hosts: 'https://override.example' } },
  });
  expect(createValidatorFromSchema(singleTenantAppConfigSchema).validate(direct).valid).toBe(true);
  expect(layers).toEqual(before);
});

it.each(['binary', 'external'] as const)(
  'maps the authored API policy of a %s database through shared configuration',
  async (kind) => {
    const db: ProjectConfig['db'] =
      kind === 'binary'
        ? { clickhouse: { binary: {} } }
        : { clickhouse: { external: { hosts: 'https://db.example' } } };
    const authentication: AuthenticationConfig = [
      { sign_in: { run_as: 'user', verify: 'sign_in' } },
      { basic: { run_as: 'user' } },
    ];
    const config: ProjectConfig = {
      ...authored,
      db,
      api: { authentication, session: { lifetime: '30m' } },
      coordination: { local: { path: '/custom-coordination' } },
    };
    const project = await resolve(config);
    const layer = projectAppConfig(project, host);
    expect(layer).toMatchObject({
      api: { authentication, session: { lifetime: '30m' } },
      coordination: { local: { path: '/custom-coordination' } },
    });
    const result = await resolveAppConfig({ layers: [layer], env: {}, logger: logger() });
    expect(result.api.session).toMatchObject({ lifetime: '30m' });
    expect(result.api.session.storage).toBeDefined();
    expect(config.api?.session).toEqual({ lifetime: '30m' });
  },
);
