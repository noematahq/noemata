import { afterEach, beforeEach, expect, it } from 'vitest';
import { temporaryLocalCoordinator } from '@noemata/std/server/coordination/testing/temporary_local_coordinator.ts';
import type { CredentialReference } from '../shared/credential_client.ts';
import { AtomicCredentialStore } from './atomic_credential_store.ts';
import { createCredentialClient } from './create_credential_client.ts';
import { CredentialCipher } from './credential_cipher.ts';
import {
  CredentialConflictError,
  CredentialWriteUnavailableError,
} from './credential_store_errors.ts';
import { fixedSecretEnvironment } from './secret_environment.ts';

let lifetime: AbortController;
beforeEach(() => {
  lifetime = new AbortController();
});
afterEach(() => lifetime.abort());

const DECLARATIONS = [
  { path: '@frames/slack.secret.json', source: { managed: { revision: 'r1' } } },
  { path: '@frames/.local/pager.secret.json', source: { managed: { revision: 'r1' } } },
  { path: '@frames/github.secret.json', source: { managed: { revision: 'r2' } } },
  { path: '@frames/set.secret.json', source: { env: { name: 'NOEMATA_SECRET_SET' } } },
  { path: '@frames/empty.secret.json', source: { env: { name: 'NOEMATA_SECRET_EMPTY' } } },
];

it('reads each scope from its records in one call, and checks environment sources', async () => {
  const calls: Record<string, readonly CredentialReference[]> = {};
  const client = createCredentialClient({
    records: {
      local: null,
      shared: {
        statuses: async (references) => {
          calls.shared = references;
          return references.map((reference) =>
            reference.revision === 'r1' ? { stored: { hash: 'a' } } : { deleted: { hash: 'b' } },
          );
        },
      },
    },
    stores: { local: null, shared: null },
    environment: fixedSecretEnvironment({ NOEMATA_SECRET_SET: 'token', NOEMATA_SECRET_EMPTY: '' }),
  });
  expect({ statuses: await client.statuses(DECLARATIONS, lifetime.signal), calls }).toEqual({
    statuses: ['available', 'unavailable', 'deleted', 'available', 'missing'],
    calls: {
      shared: [
        { path: '@frames/slack.secret.json', revision: 'r1' },
        { path: '@frames/github.secret.json', revision: 'r2' },
      ],
    },
  });
});

it('reports environment sources as unavailable on a host without environment secrets', async () => {
  const client = createCredentialClient({
    records: { local: null, shared: null },
    stores: { local: null, shared: null },
    environment: null,
  });
  expect(await client.statuses(DECLARATIONS.slice(3), lifetime.signal)).toEqual([
    'unavailable',
    'unavailable',
  ]);
});

it('sets and deletes managed revisions through the store of their scope', async () => {
  const shared = new AtomicCredentialStore(
    'deployment',
    'shared',
    temporaryLocalCoordinator(),
    new CredentialCipher('test', new Map([['test', 'ab'.repeat(32)]])),
  );
  const opened: string[] = [];
  const client = createCredentialClient({
    records: { local: null, shared },
    stores: {
      local: null,
      shared: (use) => {
        opened.push('shared');
        return use(shared);
      },
    },
    environment: null,
  });
  const declaration = {
    path: '@frames/slack.secret.json',
    source: { managed: { revision: 'r1' } },
  };
  const local = {
    path: '@frames/.local/pager.secret.json',
    source: { managed: { revision: 'r1' } },
  };
  await client.set(declaration, 'token', lifetime.signal);
  const stored = await client.statuses([declaration], lifetime.signal);
  await expect(client.set(declaration, 'other', lifetime.signal)).rejects.toSatisfy(
    CredentialConflictError.is,
  );
  await client.delete(declaration, lifetime.signal);
  await client.delete(declaration, lifetime.signal);
  expect({
    stored,
    deleted: await client.statuses([declaration], lifetime.signal),
    capabilities: await client.capabilities(lifetime.signal),
    opened,
  }).toEqual({
    stored: ['available'],
    deleted: ['deleted'],
    capabilities: { managed: { local: 'none', shared: 'write' }, env: 'none' },
    opened: ['shared', 'shared', 'shared', 'shared'],
  });
  await expect(client.set(local, 'token', lifetime.signal)).rejects.toSatisfy(
    CredentialWriteUnavailableError.is,
  );
});

it('writes environment sources through the env file, and refuses them without one', async () => {
  const writes: [string, string | undefined][] = [];
  const environment = {
    current: async () => new Map<string, string>(),
    file: {
      write: async (name: string, value: string | undefined) => void writes.push([name, value]),
    },
  };
  const declaration = {
    path: '@frames/github.secret.json',
    source: { env: { name: 'NOEMATA_SECRET_GITHUB' } },
  };
  const writable = createCredentialClient({
    records: { local: null, shared: null },
    stores: { local: null, shared: null },
    environment,
  });
  await writable.set(declaration, 'token', lifetime.signal);
  await writable.delete(declaration, lifetime.signal);
  const readOnly = createCredentialClient({
    records: { local: null, shared: null },
    stores: { local: null, shared: null },
    environment: fixedSecretEnvironment({}),
  });
  expect({
    writes,
    capabilities: [
      (await writable.capabilities(lifetime.signal)).env,
      (await readOnly.capabilities(lifetime.signal)).env,
    ],
  }).toEqual({
    writes: [
      ['NOEMATA_SECRET_GITHUB', 'token'],
      ['NOEMATA_SECRET_GITHUB', undefined],
    ],
    capabilities: ['write', 'status'],
  });
  await expect(readOnly.set(declaration, 'token', lifetime.signal)).rejects.toSatisfy(
    CredentialWriteUnavailableError.is,
  );
});
