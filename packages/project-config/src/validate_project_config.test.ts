import { expect, it } from 'vitest';
import { validateProjectConfig } from './validate_project_config.ts';

it('preserves authored values and omissions without mutating the document', () => {
  const document = Object.freeze({
    $schema: './schema.json',
    deployment: { name: 'example' },
    db: { clickhouse: { external: { hosts: 'http://localhost:8123' } } },
    integrations: { installed: { custom: { arbitrary_setting: 42 } } },
  });
  const { $schema: _schema, ...config } = document;
  expect(validateProjectConfig(document)).toEqual({ config });
  expect(document.$schema).toBe('./schema.json');
  expect(validateProjectConfig({})).toEqual({ config: {} });
});

it.each(['replicas', false])('accepts the cluster %j', (cluster) => {
  const document = { db: { clickhouse: { external: { hosts: 'http://ch:8123', cluster } } } };
  expect(validateProjectConfig(document)).toEqual({ config: document });
});

it.each([
  { noemata: {} },
  { noemata: { default_retention: '45s' } },
  { noemata: { default_retention: '90m' } },
  { noemata: { default_retention: '36h' } },
  { noemata: { default_retention: '7d' } },
  { collector: {} },
])('accepts collect.schema %j', (schema) => {
  const document = { collect: { schema } };
  expect(validateProjectConfig(document)).toEqual({ config: document });
});

it.each([
  null,
  [],
  'config',
  42,
  { deployment: { name: 42 } },
  { app: { local: { port: 'wrong' } } },
  { fs: { local: {}, remote: {} } },
  { telemetry: { enabled: 'yes' } },
  { collect: { schema: 'noemata' } },
  { collect: { schema: {} } },
  { collect: { schema: { clickhouse: {} } } },
  { collect: { schema: { noemata: {}, collector: {} } } },
  { collect: { schema: { noemata: { ttl: '7d' } } } },
  { collect: { schema: { noemata: { retention: '7d' } } } },
  { collect: { schema: { collector: { default_retention: '7d' } } } },
  { collect: { schema: { noemata: { default_retention: '7 days' } } } },
  { collect: { schema: { noemata: { default_retention: '500ms' } } } },
  { collect: { schema: { noemata: { default_retention: 7 } } } },
  { worktrees: {} },
  { api: { authentication: 'wrong' } },
  { api: { session: { lifetime: 'wrong' } } },
  { api: { server: { port: 1234 } } },
  { api: { authentication: 'sign_in' } },
  { api: { authentication: { sign_in: {} } } },
  { api: { authentication: { basic: { run_as: 'wrong' } } } },
  { $schema: 42 },
  { db: { clickhouse: { external: { hosts: 'http://ch:8123', readonly: 0 } } } },
  { db: { clickhouse: { external: { hosts: 'http://ch:8123', cluster: true } } } },
  { db: { clickhouse: { external: { hosts: 'http://ch:8123', cluster: '' } } } },
  {
    db: { clickhouse: { external: { hosts: 'http://ch:8123', query_settings: { readonly: 1 } } } },
  },
])('rejects invalid authored configuration %j', (document) => {
  const result = validateProjectConfig(document);
  expect(result).toHaveProperty('issues');
  if ('issues' in result) {
    expect(result.issues.length).toBeGreaterThan(0);
    expect(
      result.issues.every(
        ({ path, message }) => (path === '' || path.startsWith('/')) && message.length > 0,
      ),
    ).toBe(true);
  }
});

it('provides field locations for hosts that render validation errors', () => {
  const result = validateProjectConfig({ deployment: { name: 42 } });
  expect(result).toMatchObject({
    issues: expect.arrayContaining([{ path: '/deployment/name', message: expect.any(String) }]),
  });
});

it('retains the diagnostic for obsolete nested integrations', () => {
  expect(validateProjectConfig({ collect: { integrations: {} } })).toEqual({
    issues: [
      {
        path: '/collect/integrations',
        message:
          '"collect.integrations" is no longer read; move it to the top-level "integrations" key',
      },
    ],
  });
});

it('accepts explicit worktree policies and an unset app port', () => {
  expect(validateProjectConfig({ deployment: { worktree: {} }, app: { local: {} } })).toEqual({
    config: { deployment: { worktree: {} }, app: { local: {} } },
  });
  expect(validateProjectConfig({ app: { local: { port: 'worktree' } } })).toEqual({
    config: { app: { local: { port: 'worktree' } } },
  });
  expect(
    validateProjectConfig({ deployment: { worktree: {}, name: 'conflicting' } }),
  ).toHaveProperty('issues');
});

it('accepts explicit default ports for every local service', () => {
  const config = {
    db: {
      clickhouse: {
        binary: {
          http_port: 'default',
          native_port: 'default',
          keeper_port: 'default',
          keeper_raft_port: 'default',
        },
      },
    },
    collect: { collector: { binary: { http_port: 'default', grpc_port: 'default' } } },
    app: { local: { port: 'default' } },
  };
  expect(validateProjectConfig(config)).toEqual({ config });
});

it('preserves authored authentication, session and coordination policy', () => {
  const config = {
    api: {
      authentication: [
        { sign_in: { run_as: 'instance', verify: 'sign_in' } },
        { basic: { run_as: 'user' } },
      ],
      session: { lifetime: '30m' },
    },
    coordination: { local: { path: '/coordination' } },
  };
  expect(validateProjectConfig(config)).toEqual({ config });
});
