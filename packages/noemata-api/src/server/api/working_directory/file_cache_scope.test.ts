import { expect, it } from 'vitest';
import { TEST_INSTANCE_IDENTITY } from '@noemata/deployment/auth/testing/test_instance_identity.ts';
import { fileCacheScope } from './file_cache_scope.ts';

it('isolates tenant, namespace, deployment, and server secret', () => {
  const context: Parameters<typeof fileCacheScope>[0] = {
    tenantId: 'tenant',
    namespaceId: 'namespace',
    projectDir: '/workspace/a',
    config: {
      encryption: { server_key: '01'.repeat(32), credential_key: null },
      deployment: { name: 'noemata' },
      fs: { remote: {} },
      db: {
        clickhouse: {
          hosts: 'http://db:8123',
          instance_identity: TEST_INSTANCE_IDENTITY,
        },
      },
    },
  };
  const scope = fileCacheScope(context);
  expect(fileCacheScope(structuredClone(context))).toBe(scope);
  const variants = [
    { ...context, tenantId: 'other' },
    { ...context, namespaceId: 'other' },
    { ...context, config: { ...context.config, deployment: { name: 'other' } } },
    {
      ...context,
      config: {
        ...context.config,
        db: {
          clickhouse: {
            hosts: 'http://other:8123',
            instance_identity: TEST_INSTANCE_IDENTITY,
          },
        },
      },
    },
    {
      ...context,
      config: {
        ...context.config,
        encryption: { server_key: '02'.repeat(32), credential_key: null },
      },
    },
  ];
  expect(new Set([scope, ...variants.map(fileCacheScope)]).size).toBe(variants.length + 1);
  expect(scope).toMatch(/^[0-9a-f]{64}$/);
  expect(
    fileCacheScope({
      ...context,
      config: {
        ...context.config,
        db: {
          clickhouse: {
            hosts: 'http://db:8123',
            instance_identity: TEST_INSTANCE_IDENTITY,
            default_database: 'default',
            request_timeout: 30,
            max_server_connections: 2,
          },
        },
      },
    }),
  ).toBe(scope);
  const alice = { ...context, auth: { username: 'alice', password: 'one' } };
  const bob = { ...context, auth: { username: 'bob', password: 'two' } };
  expect(fileCacheScope(alice)).toBe(fileCacheScope(bob));
  const local = {
    ...context,
    config: { ...context.config, fs: { local: {} } },
  };
  // The partition of a draft on disk depends only on the project directory.
  // The store of the deployment does not affect it.
  const remoteOnDisk = {
    ...context,
    config: {
      ...context.config,
      deployment: { name: 'unused' },
      fs: { remote: { disk: true } },
      db: {
        clickhouse: {
          hosts: 'http://other:8123',
          instance_identity: TEST_INSTANCE_IDENTITY,
        },
      },
    },
  };
  expect(fileCacheScope(remoteOnDisk)).toBe(fileCacheScope(local));
  expect(fileCacheScope(local)).not.toBe(fileCacheScope({ ...local, projectDir: '/workspace/b' }));
});
